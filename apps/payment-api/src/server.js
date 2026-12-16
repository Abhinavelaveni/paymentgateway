import http from 'node:http';
import { URL } from 'node:url';
import { Readable } from 'node:stream';
import { WebSocketServer } from 'ws';

/** Security headers applied to every response emitted by the gateway. */
const BASE_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN'
});

/** Observer routes the phone app may call over its WebSocket. Nothing else is reachable that way. */
const OBSERVER_WS_PATH = '/api/v1/observers/ws';
const OBSERVER_HEARTBEAT = '/api/v1/pollers/android/heartbeat';
const OBSERVER_WS_ROUTES = new Set([
  '/api/v1/pollers/android/events',
  '/api/v1/observers/sms',
  OBSERVER_HEARTBEAT
]);
const OBSERVER_WS_HEADERS = ['x-device-id', 'x-timestamp', 'x-signature', 'authorization', 'content-type'];

/**
 * Lightweight, high-performance HTTP router and server with native SSE and CORS.
 */
export class HttpServer {
  constructor() {
    this.routes = [];
    this.guards = [];
    this.sseClients = new Map(); // sessionId -> Set of res objects
    this.observerSockets = new Map(); // deviceId -> open observer sockets
    this.onObserverAlive = null; // (deviceId) => void, set by the app
    this.onObserverOffline = null; // (deviceId) => void, set by the app
  }

  /**
   * Registers a route.
   * @param {'GET'|'POST'|'PUT'|'DELETE'} method
   * @param {string} pattern E.g. "/api/v1/checkout/:id/state"
   * @param {(req: any, res: any, params: Record<string, string>) => void} handler
   */
  register(method, pattern, handler) {
    const paramNames = [];
    const regexPattern = pattern.replace(/:([a-zA-Z0-9_]+)/g, (_, name) => {
      paramNames.push(name);
      return '([^/]+)';
    });

    this.routes.push({
      method: method.toUpperCase(),
      regex: new RegExp(`^${regexPattern}$`),
      paramNames,
      handler
    });
  }

  /**
   * Registers a guard that runs before routing. Return true when the guard has
   * already answered the request (e.g. 401), so no route handler runs.
   * @param {(req: any, res: any, pathname: string, url: URL) => boolean|Promise<boolean>} guard
   */
  use(guard) {
    this.guards.push(guard);
  }

  get(pattern, handler) {
    this.register('GET', pattern, handler);
  }

  post(pattern, handler) {
    this.register('POST', pattern, handler);
  }

  delete(pattern, handler) {
    this.register('DELETE', pattern, handler);
  }

  /**
   * Dispatches SSE event to all connected clients listening on a specific topic/key.
   * @param {string} topic
   * @param {string} event
   * @param {any} data
   */
  broadcastSse(topic, event, data) {
    const clients = this.sseClients.get(topic);
    if (!clients || clients.size === 0) return;

    const safeJson = (obj) => JSON.stringify(obj, (k, v) => typeof v === 'bigint' ? v.toString() : v);
    const namedPayload = `event: ${event}\ndata: ${safeJson(data)}\n\n`;
    const defaultPayload = `data: ${safeJson({ type: event, ...data, event })}\n\n`;
    const combinedPayload = namedPayload + defaultPayload;
    for (const res of clients) {
      try {
        // WebSocket clients sit in the same set as SSE responses.
        if (typeof res.send === 'function') res.send(safeJson({ type: event, ...data, event }));
        else res.write(combinedPayload);
      } catch {
        clients.delete(res);
      }
    }
  }

  /**
   * Sets up SSE connection for a client response.
   * @param {string} topic
   * @param {http.ServerResponse} res
   */
  initSse(topic, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      ...BASE_SECURITY_HEADERS
    });

    res.write('event: connected\ndata: {"status":"connected"}\n\n');

    if (!this.sseClients.has(topic)) {
      this.sseClients.set(topic, new Set());
    }
    const set = this.sseClients.get(topic);
    set.add(res);

    const pingInterval = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(pingInterval);
      }
    }, 15000);
    if (pingInterval.unref) pingInterval.unref();

    res.on('close', () => {
      clearInterval(pingInterval);
      set.delete(res);
      if (set.size === 0) {
        this.sseClients.delete(topic);
      }
    });
  }

  /**
   * Helper to send JSON responses with standard headers.
   */
  static json(res, statusCode, data) {
    const jsonStr = JSON.stringify(data, (key, value) =>
      typeof value === 'bigint' ? value.toString() : value
    );
    res.writeHead(statusCode, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key, X-Device-Id, X-Timestamp, X-Signature',
      ...BASE_SECURITY_HEADERS
    });
    res.end(jsonStr);
  }

  /**
   * Parses JSON body from request.
   */
  static async parseBody(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      let tooLarge = false;
      req.on('data', chunk => {
        if (tooLarge) return;
        body += chunk;
        if (body.length > 2 * 1024 * 1024) { // 2MB limit
          tooLarge = true;
          body = '';
          reject(new Error('Payload Too Large'));
        }
      });
      req.on('end', () => {
        if (tooLarge) return;
        if (!body.trim()) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error('Malformed JSON body'));
        }
      });
      req.on('error', reject);
    });
  }

  /**
   * Runs a route in-process, as if the request had arrived over HTTP, so guards, device
   * token and HMAC checks are the same. Resolves with the status and body the route wrote.
   */
  dispatch(method, pathname, headers, rawBody, socket) {
    return new Promise((resolve) => {
      const req = Readable.from([Buffer.from(rawBody, 'utf8')]);
      Object.assign(req, { method, url: pathname, headers, socket });
      let status = 200;
      let body = '';
      let done = false;
      const finish = () => { if (!done) { done = true; resolve({ status, body }); } };
      const res = {
        writeHead(code) { status = code; return res; },
        setHeader() {},
        write(chunk) { body += chunk; },
        end(chunk) { if (chunk) body += chunk; finish(); },
        on() {}
      };
      this.handleRequest(req, res).then(finish, finish);
    });
  }

  /**
   * One phone's WebSocket. Each message is {id, path, headers, body}; the reply is
   * {id, status, body}. Delivery is immediate and the open socket is a live connection signal.
   */
  serveObserverSocket(ws, socket) {
    let inFlight = 0;
    let missed = 0;
    let deviceId = null;
    let lastHeartbeat = 0;
    // Ping every 5 s; two unanswered pings drop the socket, which takes the phone offline.
    const ping = setInterval(() => {
      if (missed >= 2) { ws.terminate(); return; }
      missed++;
      ws.ping();
    }, 5000);
    ping.unref?.();
    ws.on('pong', () => {
      missed = 0;
      // An answering socket bridges late app heartbeats, but only for 60 s: a proxy may answer
      // pings for a phone that is already off.
      if (deviceId && Date.now() - lastHeartbeat <= 60_000) this.onObserverAlive?.(deviceId);
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      clearInterval(ping);
      // The phone's connection dropped: stop its store taking payments now, not after the heartbeat times out.
      if (deviceId) {
        const n = (this.observerSockets.get(deviceId) || 1) - 1;
        if (n > 0) this.observerSockets.set(deviceId, n);
        else {
          this.observerSockets.delete(deviceId);
          this.onObserverOffline?.(deviceId);
        }
      }
    });
    ws.on('message', async (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      const reply = (status, body) => ws.readyState === ws.OPEN
        && ws.send(JSON.stringify({ id: msg.id, status, body: typeof body === 'string' ? body : JSON.stringify(body) }));
      if (typeof msg.id !== 'string' || !OBSERVER_WS_ROUTES.has(msg.path) || typeof msg.body !== 'string') {
        reply(400, { error: 'Unsupported observer socket request.' });
        return;
      }
      if (inFlight >= 8) { reply(429, { error: 'Too many requests in flight.' }); return; }
      const headers = { 'content-type': 'application/json' };
      for (const name of OBSERVER_WS_HEADERS) {
        const value = msg.headers?.[name];
        if (typeof value === 'string') headers[name] = value;
      }
      inFlight++;
      try {
        const out = await this.dispatch('POST', msg.path, headers, msg.body, socket);
        if (msg.path === OBSERVER_HEARTBEAT && out.status === 200) {
          lastHeartbeat = Date.now();
          if (!deviceId && headers['x-device-id']) {
            deviceId = headers['x-device-id'];
            this.observerSockets.set(deviceId, (this.observerSockets.get(deviceId) || 0) + 1);
          }
        }
        reply(out.status, out.body);
      } finally {
        inFlight--;
      }
    });
  }

  /**
   * Creates native HTTP server.
   */
  createServer() {
    this.handleRequest = async (req, res) => {
      // Handle CORS preflight
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key, X-Device-Id, X-Timestamp, X-Signature',
          ...BASE_SECURITY_HEADERS
        });
        res.end();
        return;
      }

      let parsedUrl;
      try {
        // Fixed base: the Host header is attacker-controlled and can make URL parsing throw.
        parsedUrl = new URL(req.url, 'http://localhost');
      } catch {
        HttpServer.json(res, 400, { error: 'Malformed request URL' });
        return;
      }
      const pathname = parsedUrl.pathname;
      const method = req.method.toUpperCase();

      try {
        for (const guard of this.guards) {
          if (await guard(req, res, pathname, parsedUrl)) return;
        }
      } catch (err) {
        console.error(`Guard Error [${method} ${pathname}]:`, err);
        HttpServer.json(res, 500, { error: 'Internal Server Error' });
        return;
      }

      for (const route of this.routes) {
        if (route.method === method) {
          const match = pathname.match(route.regex);
          if (match) {
            const params = {};
            route.paramNames.forEach((name, index) => {
              params[name] = match[index + 1];
            });

            req.query = Object.fromEntries(parsedUrl.searchParams.entries());

            try {
              await route.handler(req, res, params);
            } catch (err) {
              // Log the detail server-side; never echo stack/SQL text to an anonymous caller.
              console.error(`Route Error [${method} ${pathname}]:`, err);
              HttpServer.json(res, 500, { error: 'Internal Server Error' });
            }
            return;
          }
        }
      }

      // Not found
      HttpServer.json(res, 404, { error: `Route not found: ${method} ${pathname}` });
    };
    const httpServer = http.createServer(this.handleRequest);
    const observerSockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
    httpServer.on('upgrade', (req, socket, head) => {
      if (new URL(req.url, 'http://localhost').pathname === OBSERVER_WS_PATH) {
        observerSockets.handleUpgrade(req, socket, head, (ws) => this.serveObserverSocket(ws, req.socket));
      } else if (this.upgradeHandler) this.upgradeHandler(req, socket, head);
      else socket.destroy();
    });
    return httpServer;
  }
}

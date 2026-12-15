package com.HPG.observer;

import android.util.Base64;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * A live connection to the gateway. Alerts and heartbeats go through it the moment they exist,
 * with no new connection per request. The gateway runs each message through the same route and
 * checks as HTTP. Every caller falls back to HTTP when {@link #request} returns null.
 * shortcut: text frames only, no extensions; upgrade if the gateway ever sends compressed frames.
 */
final class HpgSocket {
    private static final String TAG = "HpgSocket";
    private static final String PATH = "/api/v1/observers/ws";
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final long RECONNECT_GAP_MS = 5000;

    /** Routes the gateway accepts over the socket. */
    static final Set<String> ROUTES = new HashSet<>(Arrays.asList(
        "/api/v1/pollers/android/events",
        "/api/v1/observers/sms",
        "/api/v1/pollers/android/heartbeat"));

    private static final HpgSocket INSTANCE = new HpgSocket();
    static HpgSocket get() { return INSTANCE; }

    /** A reply from the gateway: its HTTP-style status and body. */
    static final class Reply {
        final int status;
        final String body;
        Reply(int status, String body) { this.status = status; this.body = body; }
    }

    private final SecureRandom random = new SecureRandom();
    private final Object writeLock = new Object();
    private final Map<String, LinkedBlockingQueue<String>> pending = new ConcurrentHashMap<>();
    private volatile Socket socket;
    private volatile OutputStream out;
    private volatile String connectedTo = "";
    private long lastAttemptAt = 0;

    boolean isOpen() {
        Socket s = socket;
        return s != null && !s.isClosed();
    }

    /** Sends one request and waits for the reply. Null means "use HTTP instead". */
    Reply request(String baseUrl, String path, Map<String, String> headers, String body, long timeoutMs) {
        if (!ensureOpen(baseUrl)) return null;
        String id = UUID.randomUUID().toString();
        LinkedBlockingQueue<String> inbox = new LinkedBlockingQueue<>(1);
        pending.put(id, inbox);
        try {
            JSONObject msg = new JSONObject();
            msg.put("id", id);
            msg.put("path", path);
            msg.put("headers", new JSONObject(headers));
            msg.put("body", body);
            sendFrame(0x1, msg.toString().getBytes(StandardCharsets.UTF_8));
            String raw = inbox.poll(timeoutMs, TimeUnit.MILLISECONDS);
            if (raw == null || raw.isEmpty()) return null;
            JSONObject reply = new JSONObject(raw);
            return new Reply(reply.getInt("status"), reply.optString("body", ""));
        } catch (Exception e) {
            Log.w(TAG, "request failed: " + e.getMessage());
            closeSocket();
            return null;
        } finally {
            pending.remove(id);
        }
    }

    private synchronized boolean ensureOpen(String baseUrl) {
        if (isOpen() && connectedTo.equals(baseUrl)) return true;
        closeSocket();
        long now = System.currentTimeMillis();
        if (now - lastAttemptAt < RECONNECT_GAP_MS) return false;
        lastAttemptAt = now;
        try {
            connect(baseUrl);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "connect failed: " + e.getMessage());
            closeSocket();
            return false;
        }
    }

    private void connect(String baseUrl) throws Exception {
        URL url = new URL(baseUrl);
        boolean tls = "https".equalsIgnoreCase(url.getProtocol());
        int port = url.getPort() > 0 ? url.getPort() : (tls ? 443 : 80);
        String host = url.getHost();

        Socket raw = new Socket();
        raw.connect(new InetSocketAddress(host, port), 8000);
        Socket s = raw;
        if (tls) {
            SSLSocket ssl = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(raw, host, port, true);
            ssl.startHandshake();
            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.getSession())) {
                ssl.close();
                throw new java.io.IOException("certificate does not match " + host);
            }
            s = ssl;
        }
        s.setTcpNoDelay(true);
        s.setSoTimeout(45000); // the gateway pings every 20 s, so silence this long means a dead link

        byte[] keyBytes = new byte[16];
        random.nextBytes(keyBytes);
        String key = Base64.encodeToString(keyBytes, Base64.NO_WRAP);
        String hostHeader = (url.getPort() > 0) ? host + ":" + url.getPort() : host;
        String prefix = url.getPath() == null ? "" : url.getPath().replaceAll("/+$", "");
        String handshake = "GET " + prefix + PATH + " HTTP/1.1\r\n"
            + "Host: " + hostHeader + "\r\n"
            + "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            + "Sec-WebSocket-Key: " + key + "\r\n"
            + "Sec-WebSocket-Version: 13\r\n\r\n";
        OutputStream os = s.getOutputStream();
        os.write(handshake.getBytes(StandardCharsets.US_ASCII));
        os.flush();

        InputStream in = s.getInputStream();
        StringBuilder head = new StringBuilder();
        while (!head.toString().endsWith("\r\n\r\n")) {
            int b = in.read();
            if (b < 0 || head.length() > 8192) throw new java.io.IOException("handshake closed");
            head.append((char) b);
        }
        String headText = head.toString();
        String accept = Base64.encodeToString(
            MessageDigest.getInstance("SHA-1").digest((key + GUID).getBytes(StandardCharsets.US_ASCII)), Base64.NO_WRAP);
        if (!headText.startsWith("HTTP/1.1 101") || !headText.toLowerCase().contains("sec-websocket-accept: " + accept.toLowerCase())) {
            throw new java.io.IOException("gateway refused the socket: " + headText.split("\r\n")[0]);
        }

        socket = s;
        out = os;
        connectedTo = baseUrl;
        final Socket mine = s;
        Thread reader = new Thread(() -> readLoop(mine, in), "hpg-socket-reader");
        reader.setDaemon(true);
        reader.start();
        Log.i(TAG, "connected to " + host);
    }

    private void readLoop(Socket mine, InputStream in) {
        ByteArrayOutputStream fragments = new ByteArrayOutputStream();
        try {
            while (true) {
                int b0 = in.read();
                int b1 = in.read();
                if (b0 < 0 || b1 < 0) break;
                int opcode = b0 & 0x0f;
                boolean fin = (b0 & 0x80) != 0;
                long len = b1 & 0x7f;
                if (len == 126) len = (in.read() << 8) | in.read();
                else if (len == 127) { len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | in.read(); }
                byte[] mask = (b1 & 0x80) != 0 ? readFully(in, 4) : null;
                if (len > 1_000_000) break;
                byte[] payload = readFully(in, (int) len);
                if (mask != null) for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];

                if (opcode == 0x8) break;
                if (opcode == 0x9) { sendFrame(0xA, payload); continue; }
                if (opcode == 0x1 || opcode == 0x0) {
                    fragments.write(payload);
                    if (fin) {
                        deliver(new String(fragments.toByteArray(), StandardCharsets.UTF_8));
                        fragments.reset();
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "socket closed: " + e.getMessage());
        } finally {
            if (socket == mine) closeSocket();
        }
    }

    private void deliver(String raw) {
        try {
            LinkedBlockingQueue<String> inbox = pending.get(new JSONObject(raw).optString("id"));
            if (inbox != null) inbox.offer(raw);
        } catch (Exception ignored) {}
    }

    private static byte[] readFully(InputStream in, int n) throws java.io.IOException {
        byte[] buf = new byte[n];
        int got = 0;
        while (got < n) {
            int r = in.read(buf, got, n - got);
            if (r < 0) throw new java.io.EOFException();
            got += r;
        }
        return buf;
    }

    private void sendFrame(int opcode, byte[] payload) throws java.io.IOException {
        ByteArrayOutputStream f = new ByteArrayOutputStream(payload.length + 14);
        f.write(0x80 | opcode);
        int len = payload.length;
        if (len < 126) {
            f.write(0x80 | len);
        } else if (len < 65536) {
            f.write(0x80 | 126);
            f.write(len >> 8);
            f.write(len & 0xff);
        } else {
            f.write(0x80 | 127);
            for (int i = 7; i >= 0; i--) f.write((int) (((long) len >> (8 * i)) & 0xff));
        }
        byte[] mask = new byte[4];
        random.nextBytes(mask);
        f.write(mask);
        for (int i = 0; i < len; i++) f.write(payload[i] ^ mask[i % 4]);
        OutputStream o = out;
        if (o == null) throw new java.io.IOException("socket is closed");
        synchronized (writeLock) {
            o.write(f.toByteArray());
            o.flush();
        }
    }

    private void closeSocket() {
        Socket s = socket;
        socket = null;
        out = null;
        if (s != null) {
            try { s.close(); } catch (Exception ignored) {}
        }
        // Wake every waiter so it falls back to HTTP right away.
        for (LinkedBlockingQueue<String> inbox : pending.values()) inbox.offer("");
    }
}

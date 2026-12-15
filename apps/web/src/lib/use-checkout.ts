"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CheckoutState, Customer, PaymentMethod } from "./checkout-types";
import { TERMINAL_STATUSES } from "./checkout-types";
import { ensureDevice, getDevice, resetDevice } from "./device-identity";
import { postToMerchant } from "./merchant-bridge";

const FALLBACK_POLL_MS = 2000;
const QUEUE_POLL_MS = 1200;
const isPageVisible = () => document.visibilityState === "visible";

/** Auth + device headers, identical to getApiHeaders() in the legacy checkout. */
export function apiHeaders(token: string | null, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { ...extra };
  const dev = getDevice();
  if (dev.deviceId) headers["X-Device-Id"] = dev.deviceId;
  if (dev.deviceToken) headers["X-Device-Token"] = dev.deviceToken;
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
    headers["x-customer-token"] = token;
  }
  return headers;
}

export function useCheckout(paymentId: string) {
  const [state, setState] = useState<CheckoutState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [duplicate, setDuplicate] = useState<Record<string, unknown> | null>(null);
  const [method, setMethod] = useState<PaymentMethod>("UPI");
  const deviceRetried = useRef(false);
  const [guestName, setGuestNameState] = useState("");
  useEffect(() => {
    try {
      setGuestNameState(localStorage.getItem("youpi.guest.name") || "");
    } catch {}
  }, []);
  const setGuestName = useCallback((n: string) => {
    const clean = n.replace(/[^\p{L}\p{N} .-]/gu, "").trim().slice(0, 30);
    setGuestNameState(clean);
    try {
      localStorage.setItem("youpi.guest.name", clean);
    } catch {}
  }, []);

  const stateRef = useRef<CheckoutState | null>(null);
  const hooked = useRef<Set<string>>(new Set());

  const emitHook = useCallback(
    (action: string, details: Record<string, unknown> = {}) => {
      postToMerchant({
        type: "YOUPI_PAYMENT_HOOK",
        action,
        paymentId,
        orderId: stateRef.current?.orderId,
        details,
      });
      fetch(`/api/v1/checkout/${paymentId}/trigger-hook`, {
        method: "POST",
        headers: apiHeaders(null, { "Content-Type": "application/json" }),
        body: JSON.stringify({ action, details }),
      }).catch(() => {});
    },
    [paymentId],
  );

  /** Fires a hook once per (action,status) so polling does not spam the backend. */
  const emitHookOnce = useCallback(
    (action: string, details: Record<string, unknown> = {}) => {
      const key = `${action}:${String(details.status ?? "")}`;
      if (hooked.current.has(key)) return;
      hooked.current.add(key);
      emitHook(action, details);
    },
    [emitHook],
  );

  const loadState = useCallback(async () => {
    try {
      await ensureDevice();
      const res = await fetch(`/api/v1/checkout/${paymentId}/state`, {
        headers: apiHeaders(null),
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      // The backend reports an unregistered/revoked *requesting* device as
      // error=DUPLICATE_SESSION_DETECTED with code=DEVICE_REVOKED. Forget the stale stored device,
      // register a fresh one and retry once; only then fall through to the restart screen.
      const badDevice = ["DEVICE_REVOKED", "DEVICE_SIGNATURE_INVALID", "DEVICE_ID_REQUIRED"];
      if (badDevice.includes(data.code) || badDevice.includes(data.error)) {
        if (!deviceRetried.current) {
          deviceRetried.current = true;
          await resetDevice();
          return loadState();
        }
        setDuplicate(data);
        setLoaded(true);
        return;
      }
      if (res.status === 409 || data.error === "DUPLICATE_SESSION_DETECTED") {
        setDuplicate(data);
        setLoaded(true);
        return;
      }
      if (!res.ok) {
        setLoaded(true);
        return;
      }
      setDuplicate(null);
      stateRef.current = data;
      setState(data);
      setLoaded(true);
    } catch {
      setLoaded(true);
    }
  }, [paymentId]);

  // One fallback poll loop avoids duplicate queue requests and never overlaps a slow request.
  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (stopped || inFlight || !isPageVisible()) return;
      const s = stateRef.current;
      if (s && ((TERMINAL_STATUSES as readonly string[]).includes(s.status) || s.status === "BLOCKED" || s.isBanned)) return;
      inFlight = true;
      try {
        await loadState();
      } finally {
        inFlight = false;
      }
      if (stopped || !isPageVisible()) return;
      const nextState = stateRef.current;
      if (nextState && ((TERMINAL_STATUSES as readonly string[]).includes(nextState.status) || nextState.status === "BLOCKED" || nextState.isBanned)) return;
      timer = setTimeout(poll, nextState?.status === "QUEUED" ? QUEUE_POLL_MS : FALLBACK_POLL_MS);
    };
    const onVisibilityChange = () => {
      if (!isPageVisible()) return;
      if (timer) clearTimeout(timer);
      void poll();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadState]);

  // Realtime stream.
  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      await ensureDevice();
      if (closed) return;
      const dev = getDevice();
      const params = new URLSearchParams();
      if (dev.deviceId) params.set("deviceId", dev.deviceId);
      if (dev.deviceToken) params.set("deviceToken", dev.deviceToken);
      const qs = params.toString();
      es = new EventSource(`/api/v1/checkout/${paymentId}/stream${qs ? `?${qs}` : ""}`);
      const onPayload = (event: MessageEvent) => {
        try {
          const data = JSON.parse(event.data);
          if (data && (data.error === "DUPLICATE_SESSION_DETECTED" || data.type === "DUPLICATE_SESSION_DETECTED")) {
            setDuplicate(data);
          } else if (data?.type === "STATE_CHANGE" && data.payload) {
            stateRef.current = data.payload;
            setState(data.payload);
          } else {
            loadState();
          }
        } catch {
          loadState();
        }
      };
      es.onmessage = onPayload;
      for (const name of [
        "status_change",
        "state_change",
        "account_blocked",
        "fraud_detected",
        "counter_payment_confirmed",
        "counter_payment_declined",
        "payment_success",
        "queue_cleared",
        "session_expired",
      ]) {
        es.addEventListener(name, onPayload as EventListener);
      }
      es.onerror = () => {
        es?.close();
        es = null;
        if (!closed) retry = setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      es?.close();
    };
  }, [paymentId, loadState]);

  // Start checkout with the customer's name; no account or messaging login is required.
  const signedIn = guestName.trim().length > 0;
  const starting = useRef(false);
  const startAttempts = useRef(0);
  useEffect(() => {
    if (!guestName || state?.status !== "INITIATED" || starting.current || startAttempts.current >= 5) return;
    starting.current = true;
    startAttempts.current += 1;
    (async () => {
      try {
        await ensureDevice();
        await fetch(`/api/v1/checkout/${paymentId}/start`, {
          method: "POST",
          headers: apiHeaders(null, { "Content-Type": "application/json" }),
          body: JSON.stringify({ name: guestName }),
        });
        await loadState();
      } catch {
      } finally {
        starting.current = false;
      }
    })();
  }, [guestName, state?.status, paymentId, loadState]);

  const customer = state?.customer as Customer | null | undefined;

  const post = useCallback(
    async (suffix: string, body?: unknown) => {
      await ensureDevice();
      return fetch(`/api/v1/checkout/${paymentId}/${suffix}`, {
        method: "POST",
        headers: apiHeaders(null, body ? { "Content-Type": "application/json" } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
    },
    [paymentId],
  );

  const selectMethod = useCallback(
    async (m: PaymentMethod) => {
      setMethod(m);
      try {
        const dev = await ensureDevice();
        const res = await post("select-method", { method: m, deviceId: dev.deviceId });
        const data = await res.json();
        if (res.ok && data) {
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  method: m,
                  ...(data.timeRemainingSeconds !== undefined ? { timeRemainingSeconds: data.timeRemainingSeconds } : {}),
                  ...(data.status ? { status: data.status } : {}),
                }
              : prev,
          );
          loadState();
        }
      } catch {}
    },
    [post, loadState],
  );

  return {
    state,
    loaded,
    duplicate,
    method,
    setMethod,
    signedIn,
    guestName,
    setGuestName,
    customer,
    loadState,
    emitHook,
    emitHookOnce,
    post,
    selectMethod,
  };
}

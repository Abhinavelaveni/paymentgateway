"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QRCodeCanvas } from "qrcode.react";
import { toast, Toaster } from "sonner";
import { AlertTriangle, Banknote, CheckCircle2, Clock, CreditCard, HelpCircle, Loader2, ShieldCheck, User, XCircle, Download } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CheckoutState, PaymentMethod } from "@/lib/checkout-types";
import { last10 } from "@/lib/phone-number";
import { ensureDevice } from "@/lib/device-identity";
import {
  announceClose,
  buildUpiIntent,
  getFailedRedirectUrl,
  getStoreReturnUrl,
  isEmbedded,
  postToMerchant,
  resolveMerchantOrigin,
  sanitizeRedirectUrl,
  withoutUpiNote,
} from "@/lib/merchant-bridge";
import { composeQrCard, saveImage } from "@/lib/save-qr";
import { useCheckout } from "@/lib/use-checkout";
import { Logo } from "@/components/logo";
import { toJpegDataUrl } from "@/lib/image";

function formatTime(total: number) {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Counts down to `expiresAt` (or `fallbackSec` from now); re-anchors whenever the target changes. */
function useCountdown(expiresAt: string | undefined, fallbackSec: number | undefined, active: boolean, onExpire?: () => void) {
  const [remaining, setRemaining] = useState<number | null>(null);
  const target = useRef<number | null>(null);
  const fired = useRef(false);
  const expireRef = useRef(onExpire);
  expireRef.current = onExpire;

  useEffect(() => {
    if (!active) {
      setRemaining(null);
      return;
    }
    let t: number | null = null;
    if (expiresAt) {
      const parsed = new Date(expiresAt).getTime();
      if (!Number.isNaN(parsed)) t = parsed;
    }
    if (t === null && fallbackSec !== undefined && fallbackSec !== null) t = Date.now() + Number(fallbackSec) * 1000;
    target.current = t;
    fired.current = false;
    const tick = () => {
      if (target.current === null) return setRemaining(null);
      const sec = Math.max(0, Math.ceil((target.current - Date.now()) / 1000));
      setRemaining(sec);
      if (sec <= 0 && !fired.current) {
        fired.current = true;
        expireRef.current?.();
      }
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [expiresAt, fallbackSec, active]);

  return remaining;
}

function applyBrandColor(color?: string) {
  return color && /^#[0-9a-fA-F]{6}$/.test(color)
    ? ({ "--primary": color, "--primary-foreground": "#ffffff", "--ring": color } as React.CSSProperties)
    : undefined;
}

export default function CheckoutClient({ paymentId }: { paymentId: string }) {
  const c = useCheckout(paymentId);
  const { state, loaded, duplicate, signedIn, customer } = c;
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [processing, setProcessing] = useState(false);
  const screenshotInput = useRef<HTMLInputElement>(null);
  const upiQr = useRef<HTMLDivElement>(null);
  const [wallet, setWallet] = useState<{ label: string; image: string } | null>(null);
  const [byWallet, setByWallet] = useState(false);
  useEffect(() => {
    fetch(`/api/v1/checkout/${paymentId}/wallet-qr`)
      .then((res) => res.json())
      .then((data) => setWallet(data.label ? data : null))
      .catch(() => {});
  }, [paymentId]);
  const [busy, setBusy] = useState(false);
  const embedded = useMemo(() => (typeof window === "undefined" ? false : isEmbedded()), []);

  const status = state?.status ?? "";
  const branding = state?.branding ?? {};
  const appName = branding.appName || "HPG";
  const sellingMode = state?.sellingMode || branding.sellingMode || "ONLINE";
  const enabled = (state?.enabledMethods || branding.enabledPaymentMethods || ["UPI"]) as PaymentMethod[];
  const methodOptions = useMemo(() => {
    const opts: { id: PaymentMethod; label: string }[] = [{ id: "UPI", label: "UPI QR" }];
    if (sellingMode === "OFFLINE" && enabled.includes("CASH_COUNTER")) opts.push({ id: "CASH_COUNTER", label: "Cash" });
    if (sellingMode === "OFFLINE" && enabled.includes("CARD_COUNTER")) opts.push({ id: "CARD_COUNTER", label: "Card" });
    return opts;
  }, [sellingMode, enabled]);

  useEffect(() => {
    if (state) document.title = `${state.merchantName || "Merchant Checkout"} · ${appName} Checkout`;
  }, [state, appName]);

  // Tell the storefront the iframe is ready.
  useEffect(() => {
    if (isEmbedded()) postToMerchant({ event: "HPG.modal_ready", paymentId });
  }, [paymentId]);

  // The storefront's close (X) button asks us to confirm cancellation first.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!e.data || e.data.event !== "HPG.request_cancel") return;
      const origin = resolveMerchantOrigin();
      if (origin && e.origin !== origin) return;
      setCancelOpen(true);
      c.emitHook("CANCEL_CLICKED");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const expire = useCallback(() => {
    c.post("expire").catch(() => {});
    setTimeout(c.loadState, 300);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.post, c.loadState]);

  const isActiveLike = status === "ACTIVE"; // never run the expiry clock for INITIATED (no slot yet)
  const upiTimerRemaining = useCountdown(state?.expiresAt, state?.timeRemainingSeconds, isActiveLike && c.method === "UPI" && signedIn, () => {
    setProcessing(false);
    expire();
  });
  const queueRemaining = useCountdown(state?.expiresAt, state?.timeRemainingSeconds, status === "QUEUED" && signedIn, c.loadState);
  const procRemaining = useCountdown(state?.expiresAt, state?.timeRemainingSeconds, status === "PROCESSING" && signedIn, c.loadState);

  // Hooks + merchant events on terminal transitions (once per status).
  useEffect(() => {
    if (!state) return;
    const s = state.status;
    if (s === "CANCELLED") c.emitHookOnce("CANCEL_CONFIRMED", { status: s });
    if (s === "FAILED" || s === "EXPIRED") c.emitHookOnce("PAYMENT_FAILED", { status: s });
    if (s === "MANUAL_REVIEW") postToMerchant({ event: "HPG.payment_manual_review", data: state });
    if (s === "SUCCESS" || s === "OBSERVED_SUCCESS" || s === "RECONCILED") {
      c.emitHookOnce("PAYMENT_COMPLETED", { amount: state.amount, method: state.method, status: s });
      const event = s === "OBSERVED_SUCCESS" ? "HPG.payment_observed" : s === "RECONCILED" ? "HPG.payment_reconciled" : "HPG.payment_success";
      postToMerchant({ event, data: state });
    }
    if (s === "BLOCKED" || state.isBanned || state.fraudDetected) {
      c.emitHookOnce("PAYMENT_BLOCKED", { status: "BLOCKED", reason: state.blockedNotice?.reason || "FRAUDULENT_PAYMENT_INJECTION", orderId: state.orderId });
      postToMerchant({ event: "HPG.payment_blocked", data: { status: "BLOCKED", isBanned: true, orderId: state.orderId, paymentId } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.status]);

  useEffect(() => {
    if (status === "SUCCESS" || status === "OBSERVED_SUCCESS" || status === "RECONCILED") setProcessing(false);
    if (status === "FAILED" || status === "EXPIRED" || status === "CANCELLED") setProcessing(false);
  }, [status]);

  // Auto-redirect to the merchant store when the page is standalone (not embedded).
  const successReturn = sanitizeRedirectUrl(state?.returnUrl);
  useEffect(() => {
    if (!successReturn || embedded) return;
    if (!["SUCCESS", "OBSERVED_SUCCESS", "RECONCILED"].includes(status)) return;
    const t = setTimeout(() => {
      window.location.href = successReturn;
    }, 2000);
    return () => clearTimeout(t);
  }, [successReturn, embedded, status]);

  async function confirmCancel() {
    c.emitHook("CANCEL_CONFIRMED");
    setCancelling(true);
    try {
      await c.post("cancel");
    } catch {}
    setTimeout(() => {
      setCancelling(false);
      setCancelOpen(false);
      setProcessing(false);
      if (embedded) announceClose(getStoreReturnUrl(state));
      c.loadState();
    }, 500);
  }

  async function paymentDone() {
    setProcessing(true);
    c.emitHook("PAYMENT_DONE_CLICKED");
    try {
      const res = await c.post("payment-done");
      if (res.ok) c.loadState();
    } catch {}
  }

  async function uploadScreenshot(file: File | undefined) {
    if (!file) return;
    setProcessing(true);
    try {
      const res = await c.post("screenshot", { image: await toJpegDataUrl(file) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error);
      toast.success("Screenshot uploaded. Checking your payment.");
      await paymentDone();
    } catch (error) {
      toast.error((error as Error).message || "Could not upload that image. Choose your payment screenshot again.");
    }
    setProcessing(false);
  }

  function retryNewPayment() {
    if (embedded) {
      const redirectUrl = getFailedRedirectUrl(state, paymentId);
      const reason = state?.status || "FAILED";
      postToMerchant({
        event: "HPG.payment_failed",
        data: { orderId: state?.orderId, reason, paymentId, status: reason, redirectUrl },
        orderId: state?.orderId,
        reason,
        paymentId,
        status: reason,
        redirectUrl,
      });
      postToMerchant({ event: "HPG.modal_close", action: "payment_failed", redirectUrl });
    } else {
      window.location.href = getFailedRedirectUrl(state, paymentId);
    }
  }

  async function endAndRestart() {
    setBusy(true);
    try {
      const dev = await ensureDevice();
      const res = await c.post("end-and-restart-payment", {
        deviceId: dev.deviceId,
        deviceToken: dev.deviceToken,
        conflictingSessionId: (duplicate?.conflicting_session_id as string) || state?.conflictingSession?.id || null,
      });
      const data = await res.json();
      if (data.success && (data.checkoutUrl || data.newSessionId)) {
        window.location.href = data.checkoutUrl || `/checkout/${data.newSessionId}`;
      } else {
        toast.error(data.error || "Failed to start new payment session. Please try again.");
      }
    } catch {
      toast.error("Network error while starting new payment session.");
    } finally {
      setBusy(false);
    }
  }

  async function retrySameSession() {
    setBusy(true);
    try {
      const res = await c.post("retry-new-payment");
      if (res.ok) await c.loadState();
      else toast.error(((await res.json().catch(() => ({}))) as { error?: string }).error || "Failed to retry payment");
    } catch {
      toast.error("Network error while retrying payment");
    } finally {
      setBusy(false);
    }
  }

  // Opens the chosen app straight on the payment. Android: an intent aimed at that app's package, with its
  // Play Store page as the fallback when it is not installed. shortcut: iOS only knows gpay:// here; other apps
  // get the generic upi:// link, upgrade when their iOS schemes are confirmed.
  const UPI_APPS = [
    { id: "gpay", label: "Google Pay", icon: "/icons/gpay.png", pkg: "com.google.android.apps.nbu.paisa.user", ios: "gpay://upi/pay" },
    { id: "amazonpay", label: "Amazon Pay", icon: "/icons/amazonpay.png", pkg: "in.amazon.mShop.android.shopping", ios: "" },
    { id: "mobikwik", label: "MobiKwik", icon: "/icons/mobikwik.svg", pkg: "com.mobikwik_new", ios: "" },
  ];
  function openUpiApp(app: (typeof UPI_APPS)[number]) {
    const upiUri = buildUpiIntent(state, paymentId);
    if (!upiUri) return;
    const query = upiUri.slice("upi://pay?".length);
    const ua = navigator.userAgent;
    if (/Android/i.test(ua)) {
      const store = encodeURIComponent(`https://play.google.com/store/apps/details?id=${app.pkg}`);
      window.location.assign(`intent://pay?${query}#Intent;scheme=upi;package=${app.pkg};S.browser_fallback_url=${store};end`);
    } else if (/iPhone|iPad|iPod/i.test(ua)) {
      window.location.assign(app.ios ? `${app.ios}?${query}` : upiUri);
    } else {
      toast(`Open this checkout on your phone to pay with ${app.label}.`);
    }
  }

  function payeeUpiId() {
    return new URLSearchParams((buildUpiIntent(state, paymentId) || "").split("?")[1] || "").get("pa") || "";
  }

  async function copyUpiId() {
    try {
      await navigator.clipboard.writeText(payeeUpiId());
      toast.success("UPI ID copied. Paste it in your UPI app's Pay to UPI ID.");
    } catch {
      toast.error("Could not copy. Select the UPI ID and copy it by hand.");
    }
  }

  async function saveQr() {
    const qrSrc = byWallet && wallet ? wallet.image : upiQr.current?.querySelector("canvas")?.toDataURL("image/png");
    if (!qrSrc || !state) return toast.error("The QR is not ready yet. Try again in a moment.");
    try {
      const upi = new URLSearchParams((buildUpiIntent(state, paymentId) || "").split("?")[1] || "");
      const rows: Array<[string, string]> = [["Order", `#${state.orderId ?? state.id}`]];
      if (refCode) rows.push(["Reference", refCode]);
      if (!byWallet && upi.get("pa")) rows.push(["Pay to (UPI ID)", upi.get("pa") as string]);
      rows.push(["Payment ID", paymentId.slice(0, 8)]);
      const blob = await composeQrCard(qrSrc, {
        merchant: state.merchantName || "Merchant",
        amount: String(state.amount ?? ""),
        rows,
        footer: `Pay exactly ₹${state.amount}. Scan with any UPI app.`,
      });
      const how = await saveImage(blob, `payment-qr-${paymentId.slice(0, 8)}.png`);
      toast.success(how === "downloaded" ? "QR saved to your downloads." : "Choose Save to gallery or Save image.");
    } catch {
      toast.error("Could not save the QR. Take a screenshot of it instead.");
    }
  }

  // ---------- render ----------
  const shell = (children: React.ReactNode) => (
    <div className="checkout-shell min-h-screen bg-background" style={applyBrandColor(branding.primaryColor)}>
      <Toaster position="top-center" richColors />
      <div className="mx-auto flex max-w-4xl flex-col gap-4 p-3 sm:p-6">{children}</div>
    </div>
  );

  if (!loaded && !duplicate) {
    return shell(
      <Card>
        <CardContent className="space-y-3 p-6" data-testid="checkout-loading">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-40 w-full" />
        </CardContent>
      </Card>,
    );
  }

  if (duplicate) {
    return shell(
      <Card data-testid="view-duplicate">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5" /> Device Security Verification
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {String(duplicate.message || "This payment session cannot be continued from this device. For security, start a new payment.")}
          </p>
          <Button onClick={endAndRestart} disabled={busy} className="w-full">
            {busy ? "Creating new payment…" : "End session & start new payment"}
          </Button>
        </CardContent>
      </Card>,
    );
  }

  if (!state) {
    return shell(
      <Alert variant="destructive" data-testid="checkout-not-found">
        <AlertTriangle className="size-4" />
        <AlertTitle>Payment not found</AlertTitle>
        <AlertDescription>This checkout link is invalid or the payment session no longer exists.</AlertDescription>
      </Alert>,
    );
  }

  const tier = state.upiServerIndicator?.tier || (state.upiServerIndicator?.status === "WORKING" ? "GREEN" : state.upiServerIndicator?.status === "BUSY" ? "YELLOW" : state.upiServerIndicator ? "RED" : "GREEN");
  const healthLabel = state.upiServerIndicator?.label || (tier === "GREEN" ? "Server is working" : tier === "YELLOW" ? "UPI server busy" : "Server facing issues");
  const healthColor = tier === "GREEN" ? "bg-emerald-500" : tier === "YELLOW" ? "bg-amber-500" : "bg-red-500";
  const isTerminal = ["SUCCESS", "OBSERVED_SUCCESS", "RECONCILED", "MANUAL_REVIEW", "CANCELLED", "EXPIRED", "FAILED"].includes(status);
  const blocked = status === "BLOCKED" || state.isBanned || state.fraudDetected;
  const up = state.uniquePaise;
  const refCode = typeof state.referenceCode === "string" ? state.referenceCode : "";

  const header = (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 p-4">
        {branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={branding.logoUrl} alt="" className="order-1 size-10 rounded-full object-cover" />
        ) : (
          <div className="order-1 flex size-10 items-center justify-center rounded-full bg-primary text-primary-foreground font-semibold">
            {(state.merchantName || "M").charAt(0).toUpperCase()}
          </div>
        )}
        <div className="order-1 min-w-0 flex-1">
          <div className="break-words font-semibold" data-testid="merchant-name">
            {state.merchantName || "Merchant Checkout"}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {!branding.hideTrustBadge && (
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="size-3.5" /> {branding.trustBadgeText || `${appName} Verified Business`}
              </span>
            )}
            {!branding.hideSubbanner && <span className="hidden sm:inline">{branding.subbannerText || branding.sidebarNotice || `Verified & protected by ${appName}`}</span>}
          </div>
        </div>
        <span className="order-3 inline-flex basis-full items-center justify-center gap-1.5 rounded-full border px-2 py-1 text-xs sm:order-2 sm:basis-auto" data-testid="server-health">
          <span className={`size-2 rounded-full ${healthColor}`} /> {healthLabel}
        </span>
        <div className="order-2 text-right sm:order-3">
          <div className="text-xs text-muted-foreground">Amount</div>
          <div className="text-xl font-bold" data-testid="amount">
            ₹{state.amount}
          </div>
        </div>
      </CardContent>
    </Card>
  );

  const orderSummary = (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Order summary</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1.5 text-sm">
        <Row label="Order" value={`#${state.orderId ?? state.id}`} />
        <Row label="Total" value={`₹${state.amount}`} bold />
        {refCode && (
          <div className="pt-1 text-xs text-muted-foreground" data-testid="reference-code">
            Order code: <b className="select-all text-foreground">{refCode}</b>
            <div>Add this as the payment note/comment in your UPI app so we can match your payment.</div>
          </div>
        )}
        {up && Number(up.discountPaise) > 0 && (
          <div className="pt-1 text-xs text-muted-foreground" data-testid="unique-paise-note">
            Pay exactly ₹{state.amount} (₹{up.baseAmount} less {up.discountPaise} paise, so we can identify your payment).
          </div>
        )}
      </CardContent>
    </Card>
  );

  const payer = state?.payer;
  const accountBar = payer ? (
    <div className="space-y-1 rounded-md border p-3 text-sm" data-testid="payer-info">
      {payer.name && <Row label="Name" value={payer.name} />}
      {payer.username && <Row label="Username" value={payer.username} />}
      {payer.phone && <Row label="Phone" value={payer.phone} />}
      {payer.email && <Row label="Email" value={payer.email} />}
    </div>
  ) : signedIn && customer && (
    <div className="flex items-center justify-between text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <User className="size-3.5" />
        Using as {customer.fullName || customer.name || "Customer"}
        {last10(customer.mobileNumber || customer.phoneNumber || customer.phone) ? ` (+91 ${last10(customer.mobileNumber || customer.phoneNumber || customer.phone)})` : ""}
      </span>
      <Button size="sm" variant="ghost" onClick={() => setHelpOpen(true)}>
        <HelpCircle className="size-3.5" /> Help
      </Button>
    </div>
  );

  let body: React.ReactNode = null;

  if (state.hasActiveSessionConflict) {
    body = (
      <Card data-testid="view-conflict">
        <CardHeader>
          <CardTitle>Active payment session found</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            You already have an active payment session
            {state.conflictingSession ? ` (#${state.conflictingSession.orderId || state.conflictingSession.id.slice(0, 8)}) for ₹${state.conflictingSession.amount}` : ""}. For
            security, only one active payment session is allowed per customer.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            {state.conflictingSession?.id && (
              <Button variant="outline" onClick={() => (window.location.href = `/checkout/${state.conflictingSession!.id}`)}>
                Continue existing payment
              </Button>
            )}
            <Button onClick={retrySameSession} disabled={busy}>
              End session & start new payment
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  } else if (isTerminal) {
    body = <TerminalView state={state} embedded={embedded} onRetry={retryNewPayment} paymentId={paymentId} />;
  } else if (blocked) {
    body = (
      <Card className="border-destructive" data-testid="view-blocked">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-5" /> {state.blockedNotice?.title || "Security Incident Investigation"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>{state.blockedNotice?.subtitle || "This payment session has been blocked."}</p>
          <p className="text-muted-foreground">
            {state.blockedNotice?.message || "Our security systems flagged this session. Please contact the merchant for assistance."}
          </p>
          <div className="rounded-md border p-3 text-xs">
            <Row label="Order" value={`#${state.orderId ?? "N/A"}`} />
            <Row label="Session" value={String(state.id || paymentId)} />
            <Row label="Time" value={new Date().toLocaleTimeString()} />
          </div>
          <Button
            variant="outline"
            onClick={() => {
              if (window.parent !== window) postToMerchant({ event: "HPG.payment_blocked_exit", data: { status: "BLOCKED", isBanned: true, orderId: state.orderId } });
              window.location.href = getFailedRedirectUrl(state, paymentId);
            }}
          >
            Exit
          </Button>
        </CardContent>
      </Card>
    );
  } else if (status === "QUEUED") {
    body = (
      <Card data-testid="view-queued">
        <CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <Clock className="size-8 text-muted-foreground" />
          <div className="text-sm text-muted-foreground">Another customer is paying right now. You are in the queue.</div>
          <div className="text-4xl font-bold" data-testid="queue-position">
            #{state.queuePosition || 1}
          </div>
          <div className="text-sm">Estimated wait {queueRemaining !== null ? formatTime(queueRemaining) : "…"}</div>
          <Button variant="ghost" onClick={() => setCancelOpen(true)}>
            Leave queue
          </Button>
        </CardContent>
      </Card>
    );
  } else if (status === "PROCESSING") {
    body = (
      <Card data-testid="view-processing">
        <CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <Loader2 className="size-8 animate-spin" />
          <div className="font-semibold">Verifying your payment</div>
          <div className="text-sm text-muted-foreground">This will only take a few seconds. {procRemaining !== null ? `${procRemaining}s` : ""}</div>
        </CardContent>
      </Card>
    );
  } else {
    // ACTIVE / INITIATED: choose method.
    body = (
      <div className="space-y-4" data-testid="view-methods">
        {(c.method === "UPI" ? tier === "RED" : tier !== "GREEN") && (
          <Alert variant={tier === "RED" ? "destructive" : "default"} data-testid="downtime-alert">
            <AlertTriangle className="size-4" />
            <AlertTitle>{tier === "YELLOW" ? "UPI server busy" : "UPI server facing issues"}</AlertTitle>
            <AlertDescription className="space-y-2">
              <p>
                {state.upiServerIndicator?.warning ||
                  (tier === "YELLOW"
                    ? "Your payment may take a few extra seconds."
                    : "It is not recommended to pay by UPI right now as the server is facing downtime. We recommend paying by cash instead.")}
              </p>
            </AlertDescription>
          </Alert>
        )}

        {methodOptions.length > 1 && (
          <Tabs value={c.method} onValueChange={(v) => c.selectMethod(v as PaymentMethod)}>
            <TabsList className="w-full">
              {methodOptions.map((m) => (
                <TabsTrigger key={m.id} value={m.id} data-testid={`tab-${m.id}`}>
                  {m.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}

        {c.method === "UPI" && tier === "RED" && (
          <Card data-testid="upi-paused">
            <CardContent className="p-5 text-sm">
              <div className="font-semibold">Payments are paused</div>
              <div className="text-muted-foreground">This store cannot accept UPI payments right now. Please try again in a moment; this page will update by itself.</div>
            </CardContent>
          </Card>
        )}

        {c.method === "UPI" && tier !== "RED" && (
          <Card data-testid="view-upi">
            <CardContent className="flex flex-col items-center gap-3 p-4 sm:gap-4 sm:p-6">
              <div className="flex items-center gap-2 text-lg font-semibold" data-testid="upi-timer">
                <Clock className="size-4" /> {upiTimerRemaining !== null ? (upiTimerRemaining <= 0 ? "Expired" : formatTime(upiTimerRemaining)) : "--:--"}
              </div>
              {wallet && (
                <div className="grid w-full grid-cols-2 gap-2" role="group" aria-label="Payment type">
                  <Button variant={byWallet ? "outline" : "default"} aria-pressed={!byWallet} onClick={() => setByWallet(false)}>UPI</Button>
                  <Button variant={byWallet ? "default" : "outline"} aria-pressed={byWallet} onClick={() => setByWallet(true)} data-testid="btn-wallet">{wallet.label}</Button>
                </div>
              )}
              {wallet && byWallet ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={wallet.image} alt={`${wallet.label} QR code`} className="w-64 rounded-xl border bg-white p-3" data-testid="wallet-qr" />
              ) : (
                <>
                  <div ref={upiQr} className="w-full max-w-[250px] rounded-xl border bg-white p-1" data-testid="upi-qr">
                    <QRCodeCanvas value={withoutUpiNote(buildUpiIntent(state, paymentId)) || "upi://pay"} size={240} marginSize={4} style={{ width: "100%", height: "auto" }} />
                  </div>
                  <div className="w-full space-y-2" data-testid="upi-apps">
                    <div className="text-center text-sm font-medium">Pay with UPI apps</div>
                    <div className="grid grid-cols-3 gap-2">
                      {UPI_APPS.map((app) => (
                        <button
                          key={app.id}
                          type="button"
                          onClick={() => openUpiApp(app)}
                          data-testid={`btn-pay-${app.id}`}
                          className="flex flex-col items-center gap-1.5 rounded-xl border bg-card p-3 text-xs font-medium transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={app.icon} alt="" className="size-10 rounded-lg object-contain" />
                          {app.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {payeeUpiId() && (
                    <div className="w-full space-y-1.5 rounded-lg border bg-muted/40 p-2.5 text-xs" data-testid="upi-id-fallback">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 break-all">
                          UPI ID: <b>{payeeUpiId()}</b>
                        </span>
                        <Button type="button" size="sm" variant="outline" onClick={copyUpiId} data-testid="btn-copy-upi">Copy</Button>
                      </div>
                      <p className="text-muted-foreground">App says the payment was declined? Some apps block links to personal UPI IDs. Copy the UPI ID and pay it from your app, or save the QR and scan it from your gallery.</p>
                    </div>
                  )}
                </>
              )}
              <Button variant="outline" className="w-full" onClick={saveQr} data-testid="btn-save-qr">
                <Download className="size-4" /> Save QR
              </Button>
              <ol className="w-full list-decimal space-y-1 pl-5 text-sm text-muted-foreground" data-testid="upi-instructions">
                <li>{byWallet && wallet ? `Scan this QR with ${wallet.label}, or save it and open it there.` : "Tap your UPI app above, or save the QR and scan it from your gallery in your UPI app."}</li>
                <li>Pay exactly ₹{state.amount}.</li>
                <li>{byWallet && wallet ? "Upload a screenshot of the successful payment below. The store will check it." : "If the payment is not verified, take a screenshot of the successful payment and upload it below."}</li>
              </ol>
              <input ref={screenshotInput} type="file" accept="image/*" className="hidden" data-testid="screenshot-input" onChange={(e) => { uploadScreenshot(e.target.files?.[0]); e.target.value = ""; }} />
              <Button size="lg" variant="outline" className="w-full" onClick={() => screenshotInput.current?.click()} disabled={processing} data-testid="btn-payment-done">
                {processing ? "Checking…" : "I have paid — upload screenshot"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCancelOpen(true)}>
                Cancel payment
              </Button>
            </CardContent>
          </Card>
        )}

        {(c.method === "CASH_COUNTER" || c.method === "CARD_COUNTER") && (
          <Card data-testid="view-counter">
            <CardContent className="space-y-4 p-6 text-center">
              {c.method === "CASH_COUNTER" ? <Banknote className="mx-auto size-8" /> : <CreditCard className="mx-auto size-8" />}
              <div className="font-semibold">{c.method === "CASH_COUNTER" ? "Pay cash at the counter" : "Pay by card at the counter"}</div>
              <p className="text-sm text-muted-foreground">
                {c.method === "CASH_COUNTER"
                  ? branding.counterInstructions || "Please visit the billing counter and present this screen to the cashier."
                  : branding.cardCounterInstructions || branding.counterInstructions || "Please visit the billing counter and present this screen to the cashier."}
              </p>
              <div className="text-2xl font-bold">#{state.orderId}</div>
              <div className="text-sm text-muted-foreground">Waiting for the cashier to confirm your payment…</div>
              <Button variant="ghost" size="sm" onClick={() => setCancelOpen(true)}>
                Cancel
              </Button>
            </CardContent>
          </Card>
        )}
      </div>
    );
  }

  // The UPI screen is kept short: no account bar or footer, and a single column.
  const qrOnly = signedIn && !isTerminal && !blocked && !state.hasActiveSessionConflict && status !== "QUEUED" && status !== "PROCESSING" && c.method === "UPI";

  return shell(
    <>
      <Logo className="mx-auto block" />
      {header}
      {(!qrOnly || payer) && accountBar}
      <div className={qrOnly ? "mx-auto w-full max-w-sm" : "grid gap-4 md:grid-cols-[1fr_280px]"}>
        <div>{body}</div>
        <div className="space-y-4">{orderSummary}</div>
      </div>
      <p className={qrOnly ? "hidden" : "pt-2 text-center text-xs text-muted-foreground"}>
        {branding.footerGuarantee || (branding.hidePoweredBy ? "Secured by 256-bit bank encryption" : `Secured by ${appName} & 256-bit bank encryption`)}
        {branding.privacyPolicyUrl && sanitizeRedirectUrl(branding.privacyPolicyUrl) ? (
          <>
            {" · "}
            <a className="underline" href={sanitizeRedirectUrl(branding.privacyPolicyUrl)!} target="_blank" rel="noreferrer">
              Privacy
            </a>
          </>
        ) : null}
        {branding.termsUrl && sanitizeRedirectUrl(branding.termsUrl) ? (
          <>
            {" · "}
            <a className="underline" href={sanitizeRedirectUrl(branding.termsUrl)!} target="_blank" rel="noreferrer">
              Terms
            </a>
          </>
        ) : null}
      </p>

      <Dialog open={cancelOpen} onOpenChange={(o) => !cancelling && setCancelOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel payment?</DialogTitle>
            <DialogDescription>
              Your order with {state.merchantName || "the merchant"} will not be completed if you cancel now.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)} disabled={cancelling}>
              Keep paying
            </Button>
            <Button variant="destructive" onClick={confirmCancel} disabled={cancelling} data-testid="btn-confirm-cancel">
              {cancelling ? "Cancelling…" : "Yes, cancel"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{appName} Help & Support</DialogTitle>
            <DialogDescription>Quote these details if you contact the merchant.</DialogDescription>
          </DialogHeader>
          <HelpBody state={state} paymentId={paymentId} />
        </DialogContent>
      </Dialog>
    </>,
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className={bold ? "font-semibold" : ""}>{value}</span>
    </div>
  );
}

function HelpBody({ state, paymentId }: { state: CheckoutState; paymentId: string }) {
  const b = state.branding || {};
  const emails = b.supportEmails || (b.supportEmail ? [b.supportEmail] : []);
  const phones = b.supportMobiles || (b.supportMobile ? [b.supportMobile] : []);
  const caseInfo = `PAYMENT_ID: ${paymentId}\nORDER_ID: ${state.orderId || "N/A"}\nAMOUNT: ₹${state.amount || "N/A"}\nSTATUS: ${state.status || "N/A"}`;
  return (
    <div className="space-y-3 text-sm">
      {emails.length > 0 && (
        <div>
          <b>Email:</b> {emails.join(", ")}
        </div>
      )}
      {phones.length > 0 && (
        <div>
          <b>Phone:</b> {phones.join(", ")}
        </div>
      )}
      <Separator />
      <pre className="whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{caseInfo}</pre>
      <Button variant="outline" size="sm" onClick={() => navigator.clipboard?.writeText(caseInfo).then(() => toast.success("Copied"))}>
        Copy case info
      </Button>
    </div>
  );
}

function TerminalView({
  state,
  embedded,
  onRetry,
  paymentId,
}: {
  state: CheckoutState;
  embedded: boolean;
  onRetry: () => void;
  paymentId: string;
}) {
  const s = state.status;
  const success = s === "SUCCESS" || s === "OBSERVED_SUCCESS" || s === "RECONCILED";

  if (success) {
    const title = s === "OBSERVED_SUCCESS" ? "Payment verified" : s === "RECONCILED" ? "Payment reconciled" : "Payment successful!";
    const ret = sanitizeRedirectUrl(state.returnUrl);
    return (
      <Card data-testid="view-success">
        <CardContent className="flex flex-col items-center gap-3 p-8 text-center">
          <CheckCircle2 className="size-12 text-emerald-500" />
          <div className="text-xl font-semibold">{title}</div>
          <div className="text-3xl font-bold">₹{state.amount}</div>
          {ret && !embedded && <p className="text-sm text-muted-foreground">Redirecting to the merchant store…</p>}
          {ret && (
            <Button onClick={() => (window.location.href = ret)}>
              Return to store
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  const cfg =
    s === "CANCELLED"
      ? { title: "Payment cancelled", desc: "You cancelled this payment session. Click below to return to the store.", action: "Back to store" }
      : s === "EXPIRED"
        ? { title: "Payment session expired", desc: "The 5-minute active payment window elapsed before verification was completed. Please return to the store and start a new order.", action: "Start new payment" }
        : s === "MANUAL_REVIEW"
          ? { title: "Waiting for the store", desc: "Your payment is not confirmed yet. The store is checking it. Refresh this page later to see the result.", action: "" }
          : { title: "Payment not confirmed", desc: "No matching UPI bank confirmation was detected during the verification window.", action: "Try again" };

  const onAction = () => {
    if (s === "CANCELLED") {
      const store = getStoreReturnUrl(state);
      if (embedded) announceClose(store);
      else if (sanitizeRedirectUrl(store)) window.location.href = sanitizeRedirectUrl(store)!;
      else window.history.back();
      return;
    }
    onRetry();
  };

  return (
    <Card data-testid="view-failed">
      <CardContent className="flex flex-col items-center gap-3 p-8 text-center">
        {s === "MANUAL_REVIEW" ? <AlertTriangle className="size-12 text-amber-500" /> : <XCircle className="size-12 text-destructive" />}
        <div className="text-xl font-semibold">{cfg.title}</div>
        <p className="text-sm text-muted-foreground">{cfg.desc}</p>
        <Badge variant="outline">{s}</Badge>
        <span className="sr-only">{paymentId}</span>
        {cfg.action && <Button onClick={onAction}>{cfg.action}</Button>}
      </CardContent>
    </Card>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import { toast } from "sonner";
import { KeyRound, LogOut, Moon, Pencil, Plus, RefreshCw, Smartphone, Sun, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AdminProvider, useAdmin } from "@/lib/admin-api";
import { DeveloperHub } from "./developer-hub";
import { Operations } from "./operations";
import { Security } from "./security";
import { StoreSettings, useMerchantSettings } from "./store-settings";
import { Logo } from "@/components/logo";
import { toJpegDataUrl } from "@/lib/image";
import { WebhookDeliveries } from "./webhook-deliveries";

const THEME_KEY = "HPG-theme";

function TokenDialog({ open, onMerchantLogin }: { open: boolean; onMerchantLogin: () => void }) {
  const admin = useAdmin();
  const [value, setValue] = useState("");
  const [useToken, setUseToken] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  async function signIn() {
    setError("");
    try {
      const res = await fetch("/api/v1/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) return setError(data.error || "Sign-in failed.");
      setPassword("");
      admin.setToken(data.token);
    } catch {
      setError("Could not reach the server.");
    }
  }
  return (
    <Dialog open={open} onOpenChange={() => {}}>
      <DialogContent showCloseButton={false} data-testid="token-dialog">
        <DialogHeader>
          <Logo className="mb-2 h-14 self-center" />
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-4" /> Admin sign in
          </DialogTitle>
          <DialogDescription>
            {admin.rejected && "Your sign-in ended or was rejected. Sign in again. "}
            {useToken
              ? "Enter the admin API token (ADMIN_API_TOKEN, or the contents of data/.secrets/admin_api_token on the server)."
              : "Sign in with the admin email and password. First time? Use the admin token, then set them under Admin sign-in."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!useToken) {
              void signIn();
              return;
            }
            if (value.trim()) {
              admin.setToken(value); setUseToken(false);
              setValue("");
            }
          }}
        >
          {useToken ? (
            <Input type="password" autoComplete="off" autoFocus placeholder="Admin token" aria-label="Admin token" value={value} onChange={(e) => setValue(e.target.value)} />
          ) : (
            <>
              <Input type="email" required autoFocus autoComplete="username" placeholder="Admin email" aria-label="Admin email" value={email} onChange={(e) => setEmail(e.target.value)} />
              <Input type="password" required autoComplete="current-password" placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </>
          )}
          {error && !useToken && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <div className="flex w-full flex-col gap-2">
              <Button type="submit" className="w-full">{useToken ? "Unlock admin panel" : "Sign in"}</Button>
              <Button type="button" variant="ghost" className="w-full" onClick={() => { setUseToken((v) => !v); setError(""); }}>{useToken ? "Use email and password" : "Use admin token"}</Button>
              <Button type="button" variant="ghost" className="w-full" onClick={onMerchantLogin}>Merchant user sign in</Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AdminLoginSettings() {
  const admin = useAdmin();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  async function show() {
    setPassword("");
    setOpen(true);
    const r = await admin.json<{ email?: string }>("/api/v1/admin/login-settings");
    if (r.ok) setEmail(r.data.email || "");
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const r = await admin.send<{ error?: string }>("POST", "/api/v1/admin/login-settings", { email, password });
    if (!r.ok) return toast.error(r.data.error || "Could not save the sign-in");
    toast.success("Admin sign-in saved");
    setOpen(false);
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => void show()}>Admin sign-in</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Admin sign-in</DialogTitle>
            <DialogDescription>Set the email and password for this admin panel. Other signed-in admin sessions are ended.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={save}>
            <div className="space-y-1.5"><Label htmlFor="admin-login-email">Email</Label><Input id="admin-login-email" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="admin-login-password">New password (at least 10 characters)</Label><Input id="admin-login-password" type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            <DialogFooter><Button type="submit">Save</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

const MERCHANT_SESSION_KEY = "HPG_merchant_session";

type MerchantSession = { token: string; user?: { id: string; merchantId: string; name: string; email: string; role: string; mustChangePassword?: boolean }; merchant?: { id: string; businessName: string; slug?: string } };
type MerchantStore = { id: string; name: string; slug: string; status: string; isDefault: boolean };
type StoreWithUpi = MerchantStore & { upiId?: string; payeeName?: string };

// One store and the UPI ID its money goes to. Owners also confirm with their password; the admin does not.
function WalletQrRow({ storeId, storeName, token }: { storeId: string; storeName: string; token: string }) {
  const [label, setLabel] = useState("");
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File | null>(null);
  async function save(remove: boolean) {
    if (!password) return void toast.error("Enter your password to confirm.");
    try {
      const image = remove ? "" : await toJpegDataUrl(file!, 900);
      const response = await fetch(`/api/v1/merchant/stores/${encodeURIComponent(storeId)}/wallet-qr`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ image, label, currentPassword: password }) });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error);
      toast.success(remove ? "Wallet QR removed." : "Wallet QR saved. It now shows on this store's payment screens.");
      setPassword("");
    } catch (error) {
      toast.error((error as Error).message || "Could not save the wallet QR.");
    }
  }
  return (
    <form className="space-y-2 rounded border p-3" onSubmit={(event) => { event.preventDefault(); void save(false); }}>
      <p className="text-sm font-medium">{storeName}</p>
      <Input aria-label={`Wallet name for ${storeName}`} placeholder="Wallet name, e.g. Paytm Wallet" maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} />
      <Input aria-label={`Wallet QR image for ${storeName}`} type="file" accept="image/*" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <Input aria-label="Your password" type="password" autoComplete="current-password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <div className="flex gap-2"><Button type="submit" size="sm">Save QR</Button><Button type="button" size="sm" variant="outline" onClick={() => void save(true)}>Remove</Button></div>
    </form>
  );
}

function StoreUpiRow({ store, onSave, onDelete, needsPassword }: { store: StoreWithUpi; onSave: (upiId: string, currentPassword: string) => Promise<void>; onDelete?: () => void; needsPassword?: boolean }) {
  const [upiId, setUpiId] = useState(store.upiId || "");
  const [password, setPassword] = useState("");
  useEffect(() => { setUpiId(store.upiId || ""); }, [store.id, store.upiId]);
  return <form className="grid gap-2 rounded-md border p-3 text-sm sm:grid-cols-[1fr_1fr_auto] sm:items-center" onSubmit={(event) => { event.preventDefault(); if (window.confirm(`Send ${store.name} payments to ${upiId.trim()}?`)) void onSave(upiId.trim(), password).then(() => setPassword("")); }}>
    <div><p className="font-medium">{store.name}{store.isDefault ? " (default)" : ""}</p><p className="break-all text-xs text-muted-foreground">Store ID: {store.id}</p>{!store.upiId && <p className="text-xs text-destructive">No UPI ID: this store cannot take payments yet.</p>}</div>
    <Input aria-label={`UPI ID for ${store.name}`} placeholder="name@bank" required value={upiId} onChange={(event) => setUpiId(event.target.value)} />
    <Button type="submit" variant="outline" disabled={upiId.trim() === (store.upiId || "")}>Save UPI ID</Button>
    {needsPassword && upiId.trim() !== (store.upiId || "") && <Input className="sm:col-start-2" type="password" autoComplete="current-password" required aria-label="Your password" placeholder="Your password, to confirm" value={password} onChange={(event) => setPassword(event.target.value)} />}
    {onDelete && <Button type="button" variant="outline" className="text-destructive sm:col-start-3" onClick={onDelete}><Trash2 className="mr-2 size-4" />Delete store</Button>}
  </form>;
}

function OwnerIntegration({ token, storeId }: { token: string; storeId: string }) {
  const [info, setInfo] = useState<{ merchantId: string; webhookUrl: string; webhookSecret: string } | null>(null);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  useEffect(() => {
    fetch("/api/v1/merchant/integration", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { if (data) { setInfo(data); setWebhookUrl(data.webhookUrl); } });
  }, [token]);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/v1/merchant/webhook", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ webhookUrl }) });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not save webhook URL");
    toast.success("Webhook URL saved");
  }
  if (!info) return null;
  const example = `curl -X POST ${typeof window === "undefined" ? "" : window.location.origin}/api/v1/payments \\
  -H "Content-Type: application/json" \\
  -H "X-Merchant-Id: ${info.merchantId}" \\
  -H "X-Merchant-Key: YOUR_API_KEY" \\
  -d '{"orderId":"ORDER-1","amount":"1.00","storeId":"${storeId}"}'`;
  return <Card><CardHeader><CardTitle className="text-base">Payment API</CardTitle><CardDescription>Create payments from your server with your API key, then send the customer to the returned checkoutUrl.</CardDescription></CardHeader><CardContent className="space-y-3 text-sm">
    <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{example}</pre>
    <form className="flex flex-col gap-2 sm:flex-row" onSubmit={save}><Input aria-label="Webhook URL" type="url" placeholder="https://your-site.example/payment/webhook" value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} /><Button type="submit" variant="outline">Save webhook URL</Button></form>
    <p className="break-all">Webhook signing secret: {showSecret ? <code>{info.webhookSecret}</code> : <Button size="sm" variant="ghost" type="button" onClick={() => setShowSecret(true)}>Show</Button>}</p>
  </CardContent></Card>;
}
type Total = { count: number; amount: string };
type Dashboard = {
  store?: MerchantStore;
  receivingAccount?: { upiId: string; payeeName: string };
  summary?: { today: Total; week: Total; month: Total; all: Total; needsReview: number; pending: number };
  payments?: Array<{ paymentId: string; orderId: string; amount: string; status: string; method: string; createdAt: string; utr: string | null; payerVpa: string | null; hasScreenshot?: boolean; reviewDecision?: "APPROVE" | "REJECT" | null }>;
};
const STATUS_LABELS: Record<string, string> = { SUCCESS: "Success", OBSERVED_SUCCESS: "Verified", RECONCILED: "Reconciled", MANUAL_REVIEW: "Needs review", ACTIVE: "Waiting for payment", PROCESSING: "Checking", QUEUED: "Queued", INITIATED: "Not started", FAILED: "Failed", EXPIRED: "Expired", CANCELLED: "Cancelled" };
type MerchantUser = { id: string; name: string; email: string; role: string; status: string; storeIds?: string[] };
type AdminMerchantUser = { id: string; name: string; email: string; role: "OWNER" | "MEMBER"; status: string; lastLoginAt?: string | null; storeIds: string[] };
type MerchantUserEdit = { id: string; name: string; email: string; role: "OWNER" | "MEMBER"; storeIds: string[] };
type MerchantDevice = { id: string; name: string; model: string; status: "ONLINE" | "OFFLINE" | "REVOKED"; lastSeenAt: string | null; lastObservationAt: string | null; createdAt: string };
type DailySummaryRow = { day: string; receivedCount: number; receivedAmountPaise: string; reviewCount: number; reviewAmountPaise: string };
type PlanUsage = { plan: { code: string; name: string; isActive: boolean }; usage: { activeStores: number; activeDevices: number }; limits: { stores: number | null; devices: number | null } };
type AuditEntry = { id: string; storeId: string | null; entityType: string; entityId: string; action: string; actorType: string; actorId: string | null; createdAt: string };
type SupportTicket = { id: string; paymentId: string | null; subject: string; status: string; createdAt: string | Date; updatedAt: string | Date };
type TicketMessage = { id: string; senderType: string; senderId: string; message: string; createdAt: string | Date };
type AdminMerchant = { id: string; businessName: string; slug: string; isDefault?: boolean; status?: string; verificationStatus?: string; planCode?: string };
type AdminPlan = { code: string; name: string; maxStores: number | null; maxDevices: number | null; isActive: boolean };

function formatPaise(paise: string) {
  const amount = BigInt(paise || "0");
  const whole = (amount / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${whole}.${(amount % 100n).toString().padStart(2, "0")}`;
}

function MerchantLoginDialog({ open, onBack, onLogin }: { open: boolean; onBack: () => void; onLogin: (session: MerchantSession) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch("/api/v1/merchant-auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok || !data.token) throw new Error(data.error || "Sign-in failed");
      const session = { token: data.token, user: data.user, merchant: data.merchant } as MerchantSession;
      try { sessionStorage.setItem(MERCHANT_SESSION_KEY, JSON.stringify(session)); } catch {}
      onLogin(session);
      setPassword("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }
  return <Dialog open={open} onOpenChange={() => {}}><DialogContent showCloseButton={false}>
    <DialogHeader><Logo className="mb-2 h-14 self-center" /><DialogTitle>Merchant sign in</DialogTitle><DialogDescription>Sign in with the merchant account provided by your administrator.</DialogDescription></DialogHeader>
    <form className="space-y-3" onSubmit={submit}>
      <div className="space-y-1.5"><Label htmlFor="merchant-login-email">Email</Label><Input id="merchant-login-email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
      <div className="space-y-1.5"><Label htmlFor="merchant-login-password">Password</Label><Input id="merchant-login-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
      <DialogFooter><div className="flex w-full flex-col gap-2"><Button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button><Button type="button" variant="ghost" onClick={onBack}>Administrator sign in</Button></div></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

function MerchantPortal({ session, onSession, onSignOut }: { session: MerchantSession; onSession: (session: MerchantSession) => void; onSignOut: () => void }) {
  const [identity, setIdentity] = useState<MerchantSession | null>(session);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [range, setRange] = useState({ from: "", to: "" });
  const [limit, setLimit] = useState(50);
  const lastReceived = useRef<{ storeId: string; count: number } | null>(null);
  const [stores, setStores] = useState<StoreWithUpi[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState("");
  const [devices, setDevices] = useState<MerchantDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [revokingDeviceId, setRevokingDeviceId] = useState("");
  const devicesRequestId = useRef(0);
  const [users, setUsers] = useState<MerchantUser[]>([]);
  const [dailySummary, setDailySummary] = useState<DailySummaryRow[]>([]);
  const [planUsage, setPlanUsage] = useState<PlanUsage | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [supportTickets, setSupportTickets] = useState<SupportTicket[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState("");
  const [ticketMessages, setTicketMessages] = useState<TicketMessage[]>([]);
  const [ticketReply, setTicketReply] = useState("");
  const [ticketDraft, setTicketDraft] = useState({ subject: "", message: "", paymentId: "" });
  const [reportsLoading, setReportsLoading] = useState(false);
  const [deviceForm, setDeviceForm] = useState({ name: "", model: "" });
  const [newDeviceCredentials, setNewDeviceCredentials] = useState<{ deviceToken: string; signingKey: string } | null>(null);
  const [editingTeamStores, setEditingTeamStores] = useState<MerchantUser | null>(null);
  const [teamStoreIds, setTeamStoreIds] = useState<string[]>([]);
  const [resetTarget, setResetTarget] = useState<MerchantUser | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [amount, setAmount] = useState("1.00");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [storeForm, setStoreForm] = useState({ name: "", slug: "" });
  const [busy, setBusy] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [teamForm, setTeamForm] = useState({ name: "", email: "", password: "", storeIds: [] as string[] });
  const [passwordForm, setPasswordForm] = useState({ currentPassword: "", newPassword: "" });
  const [tab, setTab] = useState("payments");
  function openFeature(nextTab: string | null, id: string) {
    if (nextTab) setTab(nextTab);
    setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }), 50);
  }
  const [changingPassword, setChangingPassword] = useState(false);

  const authHeaders = useCallback(() => ({ Authorization: `Bearer ${session.token}` }), [session.token]);
  const [screenshot, setScreenshot] = useState<{ url: string; paymentId: string } | null>(null);
  async function viewScreenshot(paymentId: string) {
    const response = await fetch(`/api/v1/merchant/payments/${encodeURIComponent(paymentId)}/screenshot`, { headers: authHeaders(), cache: "no-store" });
    if (!response.ok) return void toast.error("Screenshot could not be loaded.");
    const url = URL.createObjectURL(await response.blob());
    setScreenshot({ url, paymentId });
  }
  function closeScreenshot() {
    if (screenshot) URL.revokeObjectURL(screenshot.url);
    setScreenshot(null);
  }
  async function reviewPayment(decision: "APPROVE" | "REJECT") {
    if (!screenshot || !window.confirm(`${decision === "APPROVE" ? "Record an approval" : "Record a rejection"} for this screenshot review? This will not mark the payment received.`)) return;
    const response = await fetch(`/api/v1/merchant/payments/${encodeURIComponent(screenshot.paymentId)}/review`, { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ decision }) });
    if (!response.ok) return void toast.error(((await response.json().catch(() => ({}))) as { error?: string }).error || "Could not save your decision.");
    toast.success("Review decision recorded. Payment status is unchanged.");
    closeScreenshot();
    await loadPortal();
  }
  const loadDevices = useCallback(async (quiet = false) => {
    if (!selectedStoreId) {
      devicesRequestId.current++;
      setDevices([]);
      setDevicesLoading(false);
      return;
    }
    const requestId = ++devicesRequestId.current;
    if (!quiet) { setDevices([]); setDevicesLoading(true); }
    try {
      const params = new URLSearchParams({ storeId: selectedStoreId });
      const response = await fetch(`/api/v1/merchant/devices?${params}`, { headers: authHeaders(), cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load HPG devices");
      if (requestId === devicesRequestId.current) setDevices(Array.isArray(data.devices) ? data.devices : []);
    } catch (error) {
      if (requestId === devicesRequestId.current && !quiet) {
        setDevices([]);
        toast.error(error instanceof Error ? error.message : "Could not load HPG devices");
      }
    } finally {
      if (requestId === devicesRequestId.current) setDevicesLoading(false);
    }
  }, [authHeaders, selectedStoreId]);
  useEffect(() => { void loadDevices(); }, [loadDevices]);

  const filterParams = useCallback((storeId: string) => {
    const params = new URLSearchParams({ storeId });
    if (search.trim()) params.set("search", search.trim());
    if (statusFilter) params.set("status", statusFilter);
    if (range.from) params.set("from", range.from);
    if (range.to) params.set("to", range.to);
    return params;
  }, [search, statusFilter, range]);

  const loadPortal = useCallback(async () => {
    const meResponse = await fetch("/api/v1/merchant-auth/me", { headers: authHeaders(), cache: "no-store" });
    // Only a rejected session signs out; a server hiccup during auto-refresh must not.
    if (meResponse.status === 401 || meResponse.status === 403) { onSignOut(); return; }
    if (!meResponse.ok) return;
    const me = await meResponse.json();
    const current = { ...session, user: me.user, merchant: me.merchant } as MerchantSession;
    setIdentity(current);
    onSession(current);
    const storesResponse = await fetch("/api/v1/merchant/stores", { headers: authHeaders(), cache: "no-store" });
    const storeData = storesResponse.ok ? await storesResponse.json() : { stores: [] };
    const availableStores = storeData.stores || [];
    setStores(availableStores);
    const activeStoreId = selectedStoreId && availableStores.some((store: MerchantStore) => store.id === selectedStoreId)
      ? selectedStoreId
      : availableStores[0]?.id || "";
    if (activeStoreId) {
      setSelectedStoreId(activeStoreId);
      const params = filterParams(activeStoreId);
      params.set("limit", String(limit));
      const [dashboardResponse, summaryResponse] = await Promise.all([
        fetch(`/api/v1/merchant/dashboard?${params}`, { headers: authHeaders(), cache: "no-store" }),
        fetch(`/api/v1/merchant/daily-summary?storeId=${encodeURIComponent(activeStoreId)}`, { headers: authHeaders(), cache: "no-store" })
      ]);
      if (dashboardResponse.ok) {
        const next: Dashboard = await dashboardResponse.json();
        const count = next.summary?.all.count ?? 0;
        const previous = lastReceived.current;
        if (previous && previous.storeId === activeStoreId && count > previous.count) toast.success("New payment received");
        lastReceived.current = { storeId: activeStoreId, count };
        setDashboard(next);
      }
      if (summaryResponse.ok) setDailySummary((await summaryResponse.json()).days || []);
    } else {
      setDashboard(null);
      setDailySummary([]);
    }
    if (me.user?.role === "OWNER") {
      const usersResponse = await fetch("/api/v1/merchant/users", { headers: authHeaders(), cache: "no-store" });
      if (usersResponse.ok) setUsers((await usersResponse.json()).users || []);
    } else {
      setUsers([]);
    }
  }, [session, authHeaders, onSession, onSignOut, selectedStoreId, filterParams, limit]);
  useEffect(() => { loadPortal().catch(() => {}); }, [loadPortal]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      loadPortal().catch(() => {});
      void loadDevices(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [loadPortal, loadDevices]);

  const loadOwnerReports = useCallback(async () => {
    if (identity?.user?.role !== "OWNER") return;
    setReportsLoading(true);
    try {
      const [usageResponse, auditResponse, ticketsResponse] = await Promise.all([
        fetch("/api/v1/merchant/plan-usage", { headers: authHeaders(), cache: "no-store" }),
        fetch("/api/v1/merchant/audit-log", { headers: authHeaders(), cache: "no-store" }),
        fetch("/api/v1/merchant/tickets", { headers: authHeaders(), cache: "no-store" }),
      ]);
      if (usageResponse.ok) setPlanUsage(await usageResponse.json());
      if (auditResponse.ok) setAuditEntries((await auditResponse.json()).entries || []);
      if (ticketsResponse.ok) setSupportTickets((await ticketsResponse.json()).tickets || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load merchant reports");
    } finally {
      setReportsLoading(false);
    }
  }, [authHeaders, identity?.user?.role]);

  useEffect(() => {
    if (tab === "reports" && identity?.user?.role === "OWNER") void loadOwnerReports();
  }, [tab, identity?.user?.role, loadOwnerReports]);

  async function exportDailySummary() {
    const response = await fetch(`/api/v1/merchant/daily-summary.csv?storeId=${encodeURIComponent(selectedStoreId)}`, { headers: authHeaders() });
    if (!response.ok) {
      const data = await response.json();
      return toast.error(data.error || "Could not export daily summary");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `daily-summary-${dashboard?.store?.slug || "store"}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function loadTicket(ticketId: string) {
    setSelectedTicketId(ticketId);
    const response = await fetch(`/api/v1/merchant/tickets/${encodeURIComponent(ticketId)}/messages`, { headers: authHeaders(), cache: "no-store" });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not load support ticket");
    setTicketMessages(data.messages || []);
  }

  async function replyToTicket(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTicketId || !ticketReply.trim()) return;
    const response = await fetch(`/api/v1/merchant/tickets/${encodeURIComponent(selectedTicketId)}/messages`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ message: ticketReply }),
    });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not send support reply");
    setTicketReply("");
    await loadTicket(selectedTicketId);
    await loadOwnerReports();
  }

  async function createSupportTicket(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/v1/merchant/tickets", {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(ticketDraft),
    });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not create support ticket");
    setTicketDraft({ subject: "", message: "", paymentId: "" });
    await loadOwnerReports();
    if (data.ticket?.id) await loadTicket(data.ticket.id);
    toast.success("Support ticket created");
  }

  async function registerDevice(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/v1/merchant/devices/register", {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ storeId: selectedStoreId, deviceName: deviceForm.name, deviceModel: deviceForm.model }),
    });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not add phone");
    setNewDeviceCredentials({ deviceToken: data.deviceToken, signingKey: data.signingKey });
    setDeviceForm({ name: "", model: "" });
    toast.success("Phone added");
    await loadDevices();
  }

  async function saveTeamStoreAccess(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingTeamStores) return;
    const response = await fetch(`/api/v1/merchant/users/${encodeURIComponent(editingTeamStores.id)}/store-access`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ storeIds: teamStoreIds }),
    });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not update store access");
    setEditingTeamStores(null);
    await loadPortal();
    toast.success("Member store access updated");
  }

  async function saveUpi(storeId: string, upiId: string, currentPassword: string) {
    const response = await fetch(`/api/v1/merchant/stores/${encodeURIComponent(storeId)}/upi`, { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ upiId, currentPassword }) });
    const data = await response.json();
    if (!response.ok) { toast.error(data.error || "Could not save UPI ID"); return; }
    toast.success("UPI ID saved");
    await loadPortal();
  }

  async function submitPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setChangingPassword(true);
    try {
      const response = await fetch("/api/v1/merchant-auth/change-password", { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(passwordForm) });
      const data = await response.json();
      if (!response.ok || !data.token) throw new Error(data.error || "Password update failed");
      const updated = { ...session, token: data.token, user: { ...identity?.user, mustChangePassword: false } } as MerchantSession;
      onSession(updated);
      setPasswordForm({ currentPassword: "", newPassword: "" });
      toast.success("Password updated");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Password update failed"); }
    finally { setChangingPassword(false); }
  }

  async function createPayment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      const response = await fetch("/api/v1/payments", { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ orderId, amount, currency: "INR", method: "UPI", storeId: selectedStoreId }) });
      const data = await response.json();
      if (!response.ok || !data.checkoutUrl) throw new Error(data.error || "Payment creation failed");
      setCheckoutUrl(data.checkoutUrl);
      setAmount("1.00");
      loadPortal();
      toast.success("Payment checkout created");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Payment creation failed"); }
    finally { setBusy(false); }
  }

  async function rotateKey() {
    if (!window.confirm("Rotate this merchant’s API key? Existing integrations using the current key will stop working.")) return;
    const response = await fetch("/api/v1/merchant/api-key/rotate", { method: "POST", headers: authHeaders() });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "API key rotation failed");
    setApiKey(data.apiKey);
    toast.success("New API key generated. Copy it now.");
  }

  async function addTeamUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/v1/merchant/users", { method: "POST", headers: { ...authHeaders(), "Content-Type": "application/json" }, body: JSON.stringify(teamForm) });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not add user");
    setTeamForm({ name: "", email: "", password: "", storeIds: [] });
    loadPortal();
    toast.success("Team login created");
  }

  async function manageTeamUser(user: MerchantUser, action: "disable" | "enable" | "reset-password" | "delete") {
    if (action === "reset-password") {
      setResetTarget(user);
      setResetPassword("");
      return;
    }
    const question = {
      disable: `Disable ${user.name}? They are signed out and their HPG devices disconnected.`,
      enable: "",
      "reset-password": `Reset the password for ${user.name}? They are signed out and their HPG devices disconnected.`,
      delete: `Delete ${user.name} (${user.email})? This cannot be undone here.`,
    }[action];
    if (question && !window.confirm(question)) return;
    const base = `/api/v1/merchant/users/${encodeURIComponent(user.id)}`;
    const response = await fetch(action === "delete" ? base : `${base}/${action}`, { method: action === "delete" ? "DELETE" : "POST", headers: authHeaders() });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not update the team member");
    loadPortal();
    toast.success("Team member updated");
  }

  async function resetTeamPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resetTarget) return;
    const response = await fetch(`/api/v1/merchant/users/${encodeURIComponent(resetTarget.id)}/reset-password`, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ password: resetPassword }),
    });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not reset the password");
    setResetTarget(null);
    setResetPassword("");
    toast.success("Password reset; the user has been signed out");
  }

  async function createStore(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/v1/merchant/stores", {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(storeForm),
    });
    const data = await response.json();
    if (!response.ok) return toast.error(data.error || "Could not create store");
    setStoreForm({ name: "", slug: "" });
    setSelectedStoreId(data.store.id);
    toast.success("Store created");
  }

  async function exportTransactions() {
    const response = await fetch(`/api/v1/merchant/transactions/export.csv?${filterParams(selectedStoreId)}`, { headers: authHeaders() });
    if (!response.ok) {
      const data = await response.json();
      return toast.error(data.error || "Could not export transactions");
    }
    const name = `transactions-${dashboard?.store?.slug || "store"}.csv`;
    // The HPG phone app cannot download blob links, so it saves the file itself.
    const app = (window as unknown as { HPGApp?: { saveFile(name: string, text: string): void } }).HPGApp;
    if (app) return app.saveFile(name, await response.text());
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const summary = dashboard?.summary;
  const needsUpi = Boolean(stores.find((store) => store.id === selectedStoreId && !store.upiId));
  const noPhone = !devicesLoading && !devices.some((device) => device.status === "ONLINE");

  async function revokeDevice(device: MerchantDevice) {
    if (!window.confirm(`Disconnect ${device.name}? The device will need to sign in and connect again.`)) return;
    setRevokingDeviceId(device.id);
    try {
      const response = await fetch(`/api/v1/merchant/devices/${encodeURIComponent(device.id)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not disconnect device");
      toast.success("HPG device disconnected");
      await loadDevices();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not disconnect device");
    } finally {
      setRevokingDeviceId("");
    }
  }

  return <div className="min-h-screen bg-background text-foreground"><header className="admin-topbar border-b"><div className="admin-page flex min-h-16 items-center justify-between gap-4 py-3"><div><h1 className="font-semibold">{identity?.merchant?.businessName || "Merchant portal"}</h1><p className="text-xs text-muted-foreground">{identity?.user?.name} · {identity?.user?.email}</p></div><Button variant="outline" size="sm" onClick={onSignOut}><LogOut className="mr-2 size-4" />Sign out</Button></div></header>
    <main className="admin-page space-y-4 py-6">
      <Card id="f-store"><CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-end sm:justify-between"><div className="min-w-0 space-y-1.5"><Label htmlFor="merchant-store">Active store</Label><select id="merchant-store" className="h-10 w-full sm:w-auto sm:min-w-56 rounded-md border bg-background px-3 text-sm" value={selectedStoreId} onChange={(event) => setSelectedStoreId(event.target.value)}>{stores.map((store) => <option key={store.id} value={store.id}>{store.name}{store.isDefault ? " (default)" : ""}</option>)}</select></div>{identity?.user?.role === "OWNER" && <form className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={createStore}><Input aria-label="Store name" placeholder="Store name" required value={storeForm.name} onChange={(event) => { const name = event.target.value; setStoreForm({ name, slug: name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") }); }} /><Input aria-label="Store slug" placeholder="store-slug" required value={storeForm.slug} onChange={(event) => setStoreForm((value) => ({ ...value, slug: event.target.value }))} /><Button type="submit"><Plus className="mr-2 size-4" />Add store</Button></form>}</CardContent></Card>
      {needsUpi && <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">This store has no UPI ID, so it cannot take payments. {identity?.user?.role === "OWNER" ? "Add one under Settings." : "Ask the merchant owner to add one."}</p>}
      {noPhone && <p role="alert" className="rounded-md border p-3 text-sm text-amber-600">No HPG phone is online for this store, so UPI payments may not be accepted or confirmed. Install the HPG app on the phone that receives bank alerts for this UPI ID and sign in with your merchant login.</p>}
      {Boolean(summary?.needsReview) && <p role="alert" className="rounded-md border p-3 text-sm text-amber-600">{summary?.needsReview} payment(s) need review. The bank alert did not match clearly: check your bank statement and contact the administrator before delivering.</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{([["Received today", summary?.today], ["Last 7 days", summary?.week], ["This month", summary?.month], ["All time", summary?.all]] as const).map(([title, total]) => <Card key={title}><CardContent className="pt-6"><p className="text-xs text-muted-foreground">{title}</p><p className="text-2xl font-semibold tabular-nums">₹{total?.amount ?? "–"}</p><p className="text-xs text-muted-foreground">{total ? `${total.count} payment(s)` : " "}</p></CardContent></Card>)}</div>
      <Card><CardHeader><CardTitle className="text-base">Everything you can do</CardTitle></CardHeader><CardContent className="grid grid-cols-2 gap-2 lg:grid-cols-4">{([
        ["See and search payments", "payments", "f-payments", true],
        ["Check payer screenshots", "payments", "f-payments", true],
        ["Download payments (CSV)", "payments", "f-payments", true],
        ["Create and share a payment link", "collect", "f-collect", true],
        [identity?.user?.role === "OWNER" ? "Set store UPI IDs" : "View receiving UPI ID", "settings", "f-upi", true],
        ["Upload a wallet QR", "settings", "f-wallet", identity?.user?.role === "OWNER"],
        [identity?.user?.role === "OWNER" ? "Manage HPG phones" : "View phone status", "settings", "f-phones", true],
        ["Connect your website or CRM", "settings", "f-integration", identity?.user?.role === "OWNER"],
        ["API key", "settings", "f-key", identity?.user?.role === "OWNER"],
        ["Team users", "settings", "f-team", identity?.user?.role === "OWNER"],
        ["Daily summary and reports", "reports", "f-reports", true],
        ["Add a store", null, "f-store", identity?.user?.role === "OWNER"],
        ["Change password", "settings", "f-password", true],
      ] as const).filter((feature) => feature[3]).map(([label, nextTab, id]) => <Button key={label} type="button" variant="outline" className="h-auto whitespace-normal py-2" onClick={() => openFeature(nextTab, id)}>{label}</Button>)}</CardContent></Card>
      <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
        <TabsList className="mb-4"><TabsTrigger value="payments">Payments</TabsTrigger><TabsTrigger value="collect">Collect money</TabsTrigger><TabsTrigger value="reports">Reports</TabsTrigger><TabsTrigger value="settings">Settings</TabsTrigger></TabsList>
        <TabsContent value="payments" className="space-y-4">
      <Card id="f-payments"><CardHeader><CardTitle className="text-base">Payments · {dashboard?.store?.name || "Store"}</CardTitle><CardDescription>Updates every 10 seconds. Dates are filtered by when the payment was created.</CardDescription></CardHeader><CardContent className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap"><Input className="sm:w-56" aria-label="Search transactions" placeholder="Search order or payment ID" value={search} onChange={(event) => setSearch(event.target.value)} /><select aria-label="Transaction status" className="h-10 rounded-md border bg-background px-3 text-sm" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="">All statuses</option>{Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><Input className="sm:w-40" type="date" aria-label="From date" value={range.from} onChange={(event) => setRange((value) => ({ ...value, from: event.target.value }))} /><Input className="sm:w-40" type="date" aria-label="To date" value={range.to} onChange={(event) => setRange((value) => ({ ...value, to: event.target.value }))} /><Button variant="outline" onClick={exportTransactions}>Export CSV</Button></div>
        {screenshot && <div className="space-y-2 rounded border p-3"><p className="text-xs text-muted-foreground">Uploaded by the payer. A screenshot can be faked, so check your bank or wallet before delivering. Saving a decision does not change payment status.</p>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={screenshot.url} alt="Payment screenshot" className="max-h-96 rounded" /><div className="flex flex-wrap gap-2">{dashboard?.payments?.some((p) => p.paymentId === screenshot.paymentId && p.status === "MANUAL_REVIEW" && !p.reviewDecision) && <><Button size="sm" onClick={() => reviewPayment("APPROVE")}>Record approval</Button><Button size="sm" variant="destructive" onClick={() => reviewPayment("REJECT")}>Record rejection</Button></>}<Button size="sm" variant="outline" onClick={closeScreenshot}>Close</Button></div></div>}
        {dashboard?.payments?.map((payment) => <div key={payment.paymentId} className="grid gap-1 rounded border p-3 text-sm sm:grid-cols-4"><div><p className="break-all font-medium">{payment.orderId}</p>{(payment.utr || payment.payerVpa) && <p className="break-all text-xs text-muted-foreground">{[payment.utr && `UTR ${payment.utr}`, payment.payerVpa].filter(Boolean).join(" · ")}</p>}{payment.hasScreenshot && <button type="button" className="text-xs underline" onClick={() => viewScreenshot(payment.paymentId)}>View screenshot</button>}</div><span className="font-medium">₹{payment.amount}</span><span className={payment.status === "MANUAL_REVIEW" ? "text-amber-600" : ""}>{payment.method === "COD" ? "Legacy order" : STATUS_LABELS[payment.status] || payment.status}{payment.reviewDecision ? ` · Review ${payment.reviewDecision === "APPROVE" ? "approved" : "rejected"}` : ""}</span><span>{new Date(payment.createdAt).toLocaleString()}</span></div>)}
        {!dashboard?.payments?.length && <p className="text-sm text-muted-foreground">No payments found.</p>}
        {dashboard?.payments?.length === limit && limit < 500 && <Button variant="outline" onClick={() => setLimit((value) => value + 50)}>Show more</Button>}
      </CardContent></Card>
        </TabsContent>
        <TabsContent value="collect" className="space-y-4">
        <Card id="f-collect"><CardHeader><CardTitle className="text-base">Create payment</CardTitle><CardDescription>Payments are created for {identity?.merchant?.businessName}. Bank observation is required to confirm payment.</CardDescription></CardHeader><CardContent><form className="space-y-3" onSubmit={createPayment}><div className="space-y-1.5"><Label htmlFor="merchant-payment-amount">Amount (INR)</Label><Input id="merchant-payment-amount" type="number" min="0.01" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></div><Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create UPI checkout"}</Button></form>{checkoutUrl && <p className="mt-3 break-all text-sm"><a className="text-primary underline" href={checkoutUrl} target="_blank" rel="noreferrer">{checkoutUrl}</a></p>}{checkoutUrl && <div className="mt-2 flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => void navigator.clipboard?.writeText(checkoutUrl).then(() => toast.success("Link copied"))}>Copy link</Button><a className="inline-flex h-8 items-center rounded-md border px-3 text-sm" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(`Pay here: ${checkoutUrl}`)}`}>Share on WhatsApp</a></div>}</CardContent></Card>
        </TabsContent>
        <TabsContent value="reports" className="space-y-4">
          <Card id="f-reports"><CardHeader className="flex flex-row items-start justify-between gap-3"><div><CardTitle className="text-base">Daily summary · {dashboard?.store?.name || "Store"}</CardTitle><CardDescription>Payments grouped by Indian Standard Time for the last 30 days. Received totals use the dashboard’s received-payment rule.</CardDescription></div><Button type="button" variant="outline" onClick={() => void exportDailySummary()} disabled={!selectedStoreId}>Download CSV</Button></CardHeader><CardContent className="space-y-2">{dailySummary.map((day) => <div key={day.day} className="grid gap-1 rounded border p-3 text-sm sm:grid-cols-[1fr_1fr_1fr]"><span className="font-medium">{day.day} (IST)</span><span>Received: {day.receivedCount} · ₹{formatPaise(day.receivedAmountPaise)}</span><span className="text-amber-700">Needs review: {day.reviewCount} · ₹{formatPaise(day.reviewAmountPaise)}</span></div>)}{!dailySummary.length && <p className="text-sm text-muted-foreground">No summary data for this store.</p>}</CardContent></Card>
          {identity?.user?.role === "OWNER" && <><Card><CardHeader><CardTitle className="text-base">Plan and usage</CardTitle></CardHeader><CardContent>{reportsLoading && !planUsage ? <p className="text-sm text-muted-foreground">Loading…</p> : planUsage ? <p className="text-sm">{planUsage.plan.name} · {planUsage.usage.activeStores}/{planUsage.limits.stores ?? "unlimited"} stores · {planUsage.usage.activeDevices}/{planUsage.limits.devices ?? "unlimited"} phones</p> : <p className="text-sm text-muted-foreground">Usage is unavailable.</p>}</CardContent></Card>
            <WebhookDeliveries ownerToken={session.token} />
            <Card><CardHeader><CardTitle className="text-base">Support tickets</CardTitle></CardHeader><CardContent className="space-y-4"><form className="grid gap-2 rounded border p-3" onSubmit={createSupportTicket}><Label htmlFor="ticket-subject">New ticket subject</Label><Input id="ticket-subject" maxLength={160} required value={ticketDraft.subject} onChange={(event) => setTicketDraft((value) => ({ ...value, subject: event.target.value }))} /><Label htmlFor="ticket-payment-id">Related payment ID (optional)</Label><Input id="ticket-payment-id" value={ticketDraft.paymentId} onChange={(event) => setTicketDraft((value) => ({ ...value, paymentId: event.target.value }))} /><Label htmlFor="ticket-message">Message</Label><Input id="ticket-message" maxLength={5000} required value={ticketDraft.message} onChange={(event) => setTicketDraft((value) => ({ ...value, message: event.target.value }))} /><Button className="justify-self-start" size="sm" type="submit">Create ticket</Button></form><div className="grid gap-4 md:grid-cols-2"><div className="space-y-2">{supportTickets.map((ticket) => <button key={ticket.id} type="button" className={`block w-full rounded border p-3 text-left text-sm ${selectedTicketId === ticket.id ? "border-primary" : ""}`} onClick={() => void loadTicket(ticket.id)}><span className="font-medium">{ticket.subject}</span><span className="block text-muted-foreground">{ticket.status} · {new Date(ticket.updatedAt).toLocaleString()}</span></button>)}{!supportTickets.length && <p className="text-sm text-muted-foreground">No support tickets.</p>}</div><div className="space-y-3">{ticketMessages.map((message) => <div key={message.id} className="rounded border p-3 text-sm"><p>{message.message}</p><p className="mt-1 text-xs text-muted-foreground">{message.senderType} · {new Date(message.createdAt).toLocaleString()}</p></div>)}{selectedTicketId && <form className="space-y-2" onSubmit={replyToTicket}><Label htmlFor="ticket-reply">Reply</Label><Input id="ticket-reply" required value={ticketReply} onChange={(event) => setTicketReply(event.target.value)} /><Button size="sm" type="submit">Send reply</Button></form>}</div></div></CardContent></Card>
            <Card><CardHeader><CardTitle className="text-base">Audit log</CardTitle></CardHeader><CardContent className="space-y-2">{auditEntries.map((entry) => <div key={entry.id} className="rounded border p-3 text-sm"><p className="font-medium">{entry.action}</p><p className="text-muted-foreground">{entry.entityType} · {entry.entityId} · {entry.actorType} · {new Date(entry.createdAt).toLocaleString()}</p></div>)}{!auditEntries.length && <p className="text-sm text-muted-foreground">No audit entries.</p>}</CardContent></Card>
          </>}
        </TabsContent>
        <TabsContent value="settings" className="space-y-4">
      {identity?.user?.role === "OWNER"
        ? <Card id="f-upi"><CardHeader><CardTitle className="text-base">UPI IDs</CardTitle><CardDescription>Money for each store goes straight to its UPI ID. The HPG phone must receive the bank alerts for that account.</CardDescription></CardHeader><CardContent className="space-y-3">{stores.map((store) => <StoreUpiRow key={store.id} store={store} needsPassword onSave={(upiId, password) => saveUpi(store.id, upiId, password)} />)}</CardContent></Card>
        : <Card id="f-upi"><CardHeader><CardTitle className="text-base">Receiving account</CardTitle></CardHeader><CardContent>{dashboard?.receivingAccount ? <><p className="font-medium">{dashboard.receivingAccount.payeeName}</p><p className="text-sm text-muted-foreground">{dashboard.receivingAccount.upiId}</p></> : <p className="text-sm text-destructive">No UPI ID is set. Ask the merchant owner to add one.</p>}</CardContent></Card>}
      {identity?.user?.role === "OWNER" && <Card id="f-wallet"><CardHeader><CardTitle className="text-base">Wallet QR</CardTitle><CardDescription>Payers can switch between UPI and this QR. Wallet payments are confirmed from the payer's screenshot, so check your wallet before approving.</CardDescription></CardHeader><CardContent className="space-y-3">{stores.map((store) => <WalletQrRow key={store.id} storeId={store.id} storeName={store.name} token={session.token} />)}</CardContent></Card>}
      <Card id="f-phones"><CardHeader className="flex flex-row items-start justify-between gap-3"><div><CardTitle className="text-base">HPG devices · {dashboard?.store?.name || "Store"}</CardTitle><CardDescription>Devices connected to this store. Online means a heartbeat was received in the last 10 seconds.</CardDescription></div><Button type="button" variant="outline" size="sm" onClick={() => void loadDevices()} disabled={devicesLoading}><RefreshCw className={`mr-2 size-4 ${devicesLoading ? "animate-spin" : ""}`} />Refresh</Button></CardHeader><CardContent className="space-y-3">{identity?.user?.role === "OWNER" && <form className="grid gap-2 border-b pb-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={registerDevice}><Input aria-label="Phone name" placeholder="Phone name" required value={deviceForm.name} onChange={(event) => setDeviceForm((value) => ({ ...value, name: event.target.value }))} /><Input aria-label="Phone model" placeholder="Model" required value={deviceForm.model} onChange={(event) => setDeviceForm((value) => ({ ...value, model: event.target.value }))} /><Button type="submit">Add phone</Button></form>}{newDeviceCredentials && <div className="break-all rounded bg-muted p-3 text-sm"><p className="font-medium">Copy these credentials into the HPG phone app now.</p><p>Device token: <code>{newDeviceCredentials.deviceToken}</code></p><p>Signing key: <code>{newDeviceCredentials.signingKey}</code></p><Button type="button" size="sm" variant="ghost" onClick={() => setNewDeviceCredentials(null)}>Hide credentials</Button></div>}{devicesLoading && !devices.length ? <p className="text-sm text-muted-foreground">Loading devices…</p> : devices.map((device) => <div key={device.id} className="flex flex-col gap-3 rounded border p-3 sm:flex-row sm:items-center sm:justify-between"><div className="flex items-start gap-3"><Smartphone className="mt-0.5 size-4 text-muted-foreground" /><div className="space-y-1 text-sm"><p className="font-medium">{device.name} <span className="font-normal text-muted-foreground">· {device.model}</span></p><p className="text-muted-foreground">Last seen: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : "Never"}{device.lastObservationAt ? ` · Last observation: ${new Date(device.lastObservationAt).toLocaleString()}` : ""}</p><p className={device.status === "ONLINE" ? "text-emerald-600" : device.status === "REVOKED" ? "text-destructive" : "text-amber-600"}>{device.status === "ONLINE" ? "Connected and sending heartbeats." : device.status === "REVOKED" ? "Disconnected. Sign in and reconnect this device to restore access." : "No recent heartbeat. Check internet, background access, and notification permissions."}</p></div></div>{identity?.user?.role === "OWNER" && device.status !== "REVOKED" && <Button type="button" variant="outline" size="sm" onClick={() => void revokeDevice(device)} disabled={revokingDeviceId === device.id}><Trash2 className="mr-2 size-4" />{revokingDeviceId === device.id ? "Disconnecting…" : "Disconnect"}</Button>}</div>)}{!devicesLoading && !devices.length && <p className="text-sm text-muted-foreground">No HPG devices are connected to this store.</p>}</CardContent></Card>
      {identity?.user?.role === "OWNER" && <div id="f-integration"><OwnerIntegration token={session.token} storeId={selectedStoreId} /></div>}
      {identity?.user?.role === "OWNER" && <Card id="f-key"><CardHeader><CardTitle className="text-base">API key</CardTitle><CardDescription>Use this key only from your server. It is shared by authorized users of this merchant account.</CardDescription></CardHeader><CardContent className="space-y-3"><Button variant="outline" onClick={rotateKey}>Generate / rotate API key</Button>{apiKey && <div className="break-all rounded bg-muted p-3 font-mono text-sm"><p>{apiKey}</p><Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(apiKey)}>Copy key</Button></div>}</CardContent></Card>}
      <Card id="f-password"><CardHeader><CardTitle className="text-base">Change password</CardTitle></CardHeader><CardContent><form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={submitPassword}><div className="space-y-1.5"><Label htmlFor="change-current">Current password</Label><Input id="change-current" type="password" autoComplete="current-password" required value={passwordForm.currentPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, currentPassword: e.target.value }))} /></div><div className="space-y-1.5"><Label htmlFor="change-new">New password (12+ characters)</Label><Input id="change-new" type="password" autoComplete="new-password" minLength={12} required value={passwordForm.newPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, newPassword: e.target.value }))} /></div><div className="flex items-end"><Button type="submit" disabled={changingPassword}>{changingPassword ? "Saving…" : "Change"}</Button></div></form></CardContent></Card>
      {identity?.user?.role === "OWNER" && <Card id="f-team"><CardHeader><CardTitle className="text-base">Team users</CardTitle><CardDescription>Members can create payments and record screenshot reviews for their assigned stores. Screenshot reviews never mark payments received.</CardDescription></CardHeader><CardContent className="space-y-3">{users.map((user) => <div key={user.id} className="rounded border p-3 text-sm"><span className="font-medium">{user.name}</span><span className="text-muted-foreground"> · {user.email} · {user.role} · {user.status}</span>{user.role === "MEMBER" && <><p className="mt-1 text-xs text-muted-foreground">Stores: {user.storeIds?.map((id) => stores.find((store) => store.id === id)?.name || id).join(", ") || "None assigned"}</p><div className="mt-2 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => { setEditingTeamStores(user); setTeamStoreIds(user.storeIds || []); }}>Store access</Button>{user.status === "ACTIVE" && <><Button size="sm" variant="outline" onClick={() => manageTeamUser(user, "reset-password")}>Reset password</Button><Button size="sm" variant="outline" onClick={() => manageTeamUser(user, "disable")}>Disable</Button></>}{user.status === "DISABLED" && <Button size="sm" variant="outline" onClick={() => manageTeamUser(user, "enable")}>Enable</Button>}<Button size="sm" variant="outline" className="text-destructive" onClick={() => manageTeamUser(user, "delete")}>Delete</Button></div></>}</div>)}<form className="grid gap-3 border-t pt-4" onSubmit={addTeamUser}><div className="grid gap-3 sm:grid-cols-3"><div className="space-y-1.5"><Label htmlFor="team-name">Name</Label><Input id="team-name" required value={teamForm.name} onChange={(e) => setTeamForm((v) => ({ ...v, name: e.target.value }))} /></div><div className="space-y-1.5"><Label htmlFor="team-email">Email</Label><Input id="team-email" type="email" required value={teamForm.email} onChange={(e) => setTeamForm((v) => ({ ...v, email: e.target.value }))} /></div><div className="space-y-1.5"><Label htmlFor="team-password">Password (10+ characters)</Label><Input id="team-password" type="password" autoComplete="new-password" minLength={10} required value={teamForm.password} onChange={(e) => setTeamForm((v) => ({ ...v, password: e.target.value }))} /></div></div><div className="space-y-2"><Label>Store access</Label><div className="flex flex-wrap gap-3">{stores.map((store) => <label key={store.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={teamForm.storeIds.includes(store.id)} onChange={(event) => setTeamForm((value) => ({ ...value, storeIds: event.target.checked ? [...value.storeIds, store.id] : value.storeIds.filter((id) => id !== store.id) }))} />{store.name}</label>)}</div></div><Button className="justify-self-start" type="submit">Create member</Button></form>
        {editingTeamStores && <form className="space-y-3 rounded border p-3" onSubmit={saveTeamStoreAccess}><p className="font-medium">Store access for {editingTeamStores.name}</p><div className="flex flex-wrap gap-3">{stores.map((store) => <label key={store.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={teamStoreIds.includes(store.id)} onChange={(event) => setTeamStoreIds((value) => event.target.checked ? [...value, store.id] : value.filter((id) => id !== store.id))} />{store.name}</label>)}</div><div className="flex gap-2"><Button size="sm" type="submit">Save access</Button><Button size="sm" variant="outline" type="button" onClick={() => setEditingTeamStores(null)}>Cancel</Button></div></form>}
        {resetTarget && <form className="space-y-3 rounded border p-3" onSubmit={resetTeamPassword}><p className="font-medium">Set a new password for {resetTarget.name}</p><Input aria-label="New member password" type="password" autoComplete="new-password" minLength={10} required value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} /><div className="flex gap-2"><Button size="sm" type="submit">Reset password</Button><Button size="sm" variant="outline" type="button" onClick={() => setResetTarget(null)}>Cancel</Button></div></form>}
      </CardContent></Card>}
        </TabsContent>
      </Tabs>
    </main></div>;
}

function Dashboard() {
  const admin = useAdmin();
  const { merchant, reload } = useMerchantSettings();
  const [dark, setDark] = useState(false);
  const [merchantMode, setMerchantMode] = useState(false);
  const [merchantSession, setMerchantSession] = useState<MerchantSession | null>(null);
  const [merchants, setMerchants] = useState<AdminMerchant[]>([]);
  const [plans, setPlans] = useState<AdminPlan[]>([]);
  const [newPlan, setNewPlan] = useState({ code: "", name: "", maxStores: "", maxDevices: "" });
  const [createOpen, setCreateOpen] = useState(false);
  const [newMerchant, setNewMerchant] = useState({ ownerName: "", businessName: "", slug: "", contactEmail: "", contactPhone: "", upiId: "", ownerPassword: "" });
  const [createdCredentials, setCreatedCredentials] = useState<{ merchantId: string; apiKey: string; webhookSecret: string; ownerEmail: string; ownerPassword: string } | null>(null);
  const [merchantUsers, setMerchantUsers] = useState<AdminMerchantUser[]>([]);
  const [merchantStores, setMerchantStores] = useState<StoreWithUpi[]>([]);
  const [selectedAdminStoreId, setSelectedAdminStoreId] = useState("");
  const [adminDailySummary, setAdminDailySummary] = useState<DailySummaryRow[]>([]);
  const [editingMerchantUser, setEditingMerchantUser] = useState<MerchantUserEdit | null>(null);
  const [savingMerchantUser, setSavingMerchantUser] = useState(false);
  const [newUser, setNewUser] = useState({ name: "", email: "", password: "" });
  const [newUserPassword, setNewUserPassword] = useState("");
  const [resetAdminUserId, setResetAdminUserId] = useState("");
  const [newStoreName, setNewStoreName] = useState("");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState("1.00");
  const [paymentCreating, setPaymentCreating] = useState(false);
  const [createdPayment, setCreatedPayment] = useState<{ paymentId: string; orderId: string; amount: string; status: string; checkoutUrl: string } | null>(null);

  const loadMerchants = useCallback(async () => {
    if (!admin.token) return;
    const r = await admin.json<{ merchants?: AdminMerchant[] }>("/api/v1/admin/merchants");
    if (!r.ok || !Array.isArray(r.data.merchants)) return;
    const live = r.data.merchants.filter((item) => item.status !== "DELETED");
    setMerchants(live);
    const saved = live.find((item) => item.id === admin.merchantId);
    if (!saved && live.length) {
      const preferred = live.find((item) => item.isDefault) || live[0];
      admin.setMerchantId(preferred.id);
    }
  }, [admin.token, admin.merchantId, admin.json, admin.setMerchantId]);

  useEffect(() => { loadMerchants(); }, [loadMerchants]);

  const loadPlans = useCallback(async () => {
    if (!admin.token) return;
    const response = await admin.json<{ plans?: AdminPlan[] }>("/api/v1/admin/plans");
    if (response.ok && Array.isArray(response.data.plans)) setPlans(response.data.plans);
  }, [admin.token, admin.json]);
  useEffect(() => { loadPlans(); }, [loadPlans]);

  const loadMerchantUsers = useCallback(async () => {
    if (!admin.token || !admin.merchantId) return;
    const r = await admin.json<{ users?: AdminMerchantUser[]; stores?: MerchantStore[] }>(`/api/v1/admin/merchants/${encodeURIComponent(admin.merchantId)}/users`);
    const s = await admin.json<{ stores?: StoreWithUpi[] }>(`/api/v1/admin/merchants/${encodeURIComponent(admin.merchantId)}/stores`);
    if (r.ok) setMerchantUsers(r.data.users || []);
    if (s.ok) setMerchantStores((s.data.stores || []).filter((store) => store.status === "ACTIVE"));
  }, [admin.token, admin.merchantId, admin.json]);
  useEffect(() => { loadMerchantUsers(); }, [loadMerchantUsers]);
  useEffect(() => {
    if (!merchantStores.some((store) => store.id === selectedAdminStoreId)) {
      setSelectedAdminStoreId(merchantStores.find((store) => store.isDefault)?.id || merchantStores[0]?.id || "");
    }
  }, [merchantStores, selectedAdminStoreId]);
  useEffect(() => {
    if (!admin.token || !admin.merchantId || !selectedAdminStoreId) {
      setAdminDailySummary([]);
      return;
    }
    let active = true;
    const query = new URLSearchParams({ merchantId: admin.merchantId, storeId: selectedAdminStoreId });
    void admin.json<{ days?: DailySummaryRow[] }>(`/api/v1/admin/daily-summary?${query}`).then((response) => {
      if (active && response.ok) setAdminDailySummary(response.data.days || []);
    });
    return () => { active = false; };
  }, [admin.token, admin.merchantId, admin.json, selectedAdminStoreId]);
  useEffect(() => { setNewUserPassword(""); setResetAdminUserId(""); }, [admin.merchantId]);

  function openMerchantUserEditor(user: AdminMerchantUser) {
    setEditingMerchantUser({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      storeIds: user.role === "OWNER" ? merchantStores.map((store) => store.id) : user.storeIds || [],
    });
  }

  async function saveMerchantUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingMerchantUser) return;
    setSavingMerchantUser(true);
    try {
      const response = await admin.send<{ error?: string; sessionsRevoked?: boolean }>(
        "POST",
        `/api/v1/admin/merchant-users/${encodeURIComponent(editingMerchantUser.id)}/update`,
        {
          name: editingMerchantUser.name,
          email: editingMerchantUser.email,
          role: editingMerchantUser.role,
          storeIds: editingMerchantUser.storeIds,
        },
      );
      if (!response.ok) {
        toast.error(response.data.error || "Could not update merchant user");
        return;
      }
      setEditingMerchantUser(null);
      await loadMerchantUsers();
      toast.success(response.data.sessionsRevoked
        ? "User updated; their sessions and registered HPG devices were disconnected."
        : "Merchant user updated");
    } finally {
      setSavingMerchantUser(false);
    }
  }

  async function addStore(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const r = await admin.send<{ error?: string }>("POST", `/api/v1/admin/merchants/${encodeURIComponent(admin.merchantId)}/stores`, { name: newStoreName });
    if (!r.ok) return toast.error(r.data.error || "Could not add store");
    setNewStoreName("");
    toast.success("Store added. Set its UPI ID to take payments.");
    await loadMerchantUsers();
  }

  async function saveStoreUpi(storeId: string, upiId: string) {
    const r = await admin.send<{ error?: string }>("POST", `/api/v1/admin/merchants/${encodeURIComponent(admin.merchantId)}/stores/${encodeURIComponent(storeId)}/upi`, { upiId });
    if (!r.ok) { toast.error(r.data.error || "Could not save UPI ID"); return; }
    toast.success("UPI ID saved");
    await loadMerchantUsers();
  }

  async function deleteStore(store: StoreWithUpi) {
    if (!window.confirm(`Delete the store ${store.name}? It stops taking payments and its HPG devices are disconnected. Past payments are kept.`)) return;
    const r = await admin.send<{ error?: string }>("DELETE", `/api/v1/admin/merchants/${encodeURIComponent(admin.merchantId)}/stores/${encodeURIComponent(store.id)}`);
    if (!r.ok) return toast.error(r.data.error || "Could not delete store");
    toast.success("Store deleted");
    await loadMerchantUsers();
  }

  async function deleteMerchant(id: string, name: string) {
    if (!window.confirm(`Delete ${name}? All its logins and stores stop working. Past payments are kept. This cannot be undone here.`)) return;
    const r = await admin.send<{ error?: string }>("DELETE", `/api/v1/admin/merchants/${encodeURIComponent(id)}`);
    if (!r.ok) return toast.error(r.data.error || "Could not delete user");
    toast.success(`${name} deleted`);
    await loadMerchants();
  }

  async function createMerchant(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const r = await admin.send<{ error?: string; merchant?: { id: string; businessName: string; slug: string; apiKey: string; webhookSecret: string; contactEmail: string } }>(
      "POST",
      "/api/v1/admin/merchants",
      {
        userName: newMerchant.ownerName.trim(),
        businessName: newMerchant.businessName.trim(),
        slug: newMerchant.slug.trim() || undefined,
        contactEmail: newMerchant.contactEmail.trim() || undefined,
        contactPhone: newMerchant.contactPhone.trim() || undefined,
        upiId: newMerchant.upiId.trim(),
        ownerPassword: newMerchant.ownerPassword,
      },
    );
    if (!r.ok || !r.data.merchant) {
      toast.error(r.data.error || "Could not add merchant");
      return;
    }
    const added = r.data.merchant;
    setMerchants((current) => [...current, { id: added.id, businessName: added.businessName, slug: added.slug, status: "ACTIVE", verificationStatus: "UNVERIFIED", planCode: "starter" }]);
    admin.setMerchantId(added.id);
    setCreatedCredentials({ merchantId: added.id, apiKey: added.apiKey, webhookSecret: added.webhookSecret, ownerEmail: added.contactEmail, ownerPassword: newMerchant.ownerPassword });
    setNewMerchant({ ownerName: "", businessName: "", slug: "", contactEmail: "", contactPhone: "", upiId: "", ownerPassword: "" });
    setCreateOpen(false);
    toast.success(`${added.businessName} is ready for payment setup`);
    reload();
  }

  async function addMerchantUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!admin.merchantId) return;
    const r = await admin.send<{ error?: string; user?: AdminMerchantUser }>("POST", `/api/v1/admin/merchants/${encodeURIComponent(admin.merchantId)}/users`, newUser);
    if (!r.ok || !r.data.user) {
      toast.error(r.data.error || "Could not create merchant user");
      return;
    }
    setNewUser({ name: "", email: "", password: "" });
    loadMerchantUsers();
    toast.success("Merchant login created");
  }

  async function setMerchantUserEnabled(user: AdminMerchantUser, enabled: boolean) {
    if (!enabled && !window.confirm(`Disable ${user.name} (${user.email})? They are signed out and their HPG devices disconnected.`)) return;
    const r = await admin.send<{ error?: string }>("POST", `/api/v1/admin/merchant-users/${encodeURIComponent(user.id)}/${enabled ? "enable" : "disable"}`);
    if (!r.ok) return toast.error(r.data.error || "Could not update merchant user");
    toast.success(enabled ? "Merchant user enabled" : "Merchant user disabled");
    await loadMerchantUsers();
  }

  async function deleteMerchantUser(user: { id: string; name: string; email: string; role: string; status: string }) {
    if (!window.confirm(`Delete ${user.name} (${user.email})? This revokes their sessions and registered HPG devices. The last active merchant owner cannot be deleted.`)) return;
    const response = await admin.send<{ error?: string }>(
      "DELETE",
      `/api/v1/admin/merchant-users/${encodeURIComponent(user.id)}`,
    );
    if (!response.ok) {
      toast.error(response.data.error || "Could not delete merchant user");
      return;
    }
    toast.success("Merchant user deleted");
    await loadMerchantUsers();
  }

  function resetMerchantUserPassword(userId: string) {
    setResetAdminUserId(userId);
    setNewUserPassword("");
  }

  async function submitAdminUserPasswordReset(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resetAdminUserId) return;
    const r = await admin.send<{ error?: string }>("POST", `/api/v1/admin/merchant-users/${encodeURIComponent(resetAdminUserId)}/reset-password`, { password: newUserPassword });
    if (!r.ok) return toast.error(r.data.error || "Could not reset user password");
    setResetAdminUserId("");
    setNewUserPassword("");
    toast.success("Password reset; the user has been signed out");
  }

  async function updateMerchantLifecycle(merchantId: string, field: "status" | "verification", value: string) {
    if (field === "status" && value !== "ACTIVE") {
      const merchantName = merchants.find((merchantItem) => merchantItem.id === merchantId)?.businessName || "this merchant";
      if (!window.confirm(`Suspend ${merchantName}? This revokes merchant-user sessions and deactivates registered HPG devices.`)) return;
    }
    const response = await admin.send<{ error?: string }>(
      "POST",
      `/api/v1/admin/merchants/${encodeURIComponent(merchantId)}/${field}`,
      { status: value },
    );
    if (!response.ok) {
      toast.error(response.data.error || "Could not update merchant");
      return;
    }
    toast.success(field === "verification" ? "Merchant verification updated" : "Merchant status updated");
    await loadMerchants();
  }

  async function assignMerchantPlan(merchantId: string, planCode: string) {
    const response = await admin.send<{ error?: string }>(
      "POST",
      `/api/v1/admin/merchants/${encodeURIComponent(merchantId)}/plan`,
      { planCode },
    );
    if (!response.ok) return toast.error(response.data.error || "Could not assign plan");
    toast.success("Merchant plan updated");
    await loadMerchants();
  }

  async function savePlan(plan: AdminPlan, creating = false) {
    const path = creating
      ? "/api/v1/admin/plans"
      : `/api/v1/admin/plans/${encodeURIComponent(plan.code)}/update`;
    const response = await admin.send<{ error?: string }>("POST", path, plan);
    if (!response.ok) return toast.error(response.data.error || "Could not save plan");
    if (creating) setNewPlan({ code: "", name: "", maxStores: "", maxDevices: "" });
    await loadPlans();
    toast.success(creating ? "Plan created" : "Plan limits saved");
  }

  function updatePlanDraft(code: string, updates: Partial<AdminPlan>) {
    setPlans((current) => current.map((plan) => plan.code === code ? { ...plan, ...updates } : plan));
  }

  async function exportAdminDailySummary() {
    const query = new URLSearchParams({ merchantId: admin.merchantId, storeId: selectedAdminStoreId });
    const response = await fetch(`/api/v1/admin/daily-summary.csv?${query}`, { headers: { Authorization: `Bearer ${admin.token}` } });
    if (!response.ok) {
      const data = await response.json();
      return toast.error(data.error || "Could not export daily summary");
    }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `daily-summary-${merchantStores.find((store) => store.id === selectedAdminStoreId)?.slug || "store"}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function createPayment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!merchant?.merchantId || merchant.merchantId !== admin.merchantId) {
      toast.error("Merchant settings are still loading. Try again in a moment.");
      return;
    }
    setPaymentCreating(true);
    const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const r = await admin.send<{ error?: string; paymentId?: string; orderId?: string; amount?: string; status?: string; checkoutUrl?: string }>(
      "POST",
      "/api/v1/payments",
      { merchantId: merchant.merchantId, orderId, amount: paymentAmount, currency: "INR", method: "UPI" },
    );
    setPaymentCreating(false);
    if (!r.ok || !r.data.paymentId || !r.data.checkoutUrl) {
      toast.error(r.data.error || "Could not create payment");
      return;
    }
    setCreatedPayment({ paymentId: r.data.paymentId, orderId: r.data.orderId || orderId, amount: r.data.amount || paymentAmount, status: r.data.status || "INITIATED", checkoutUrl: r.data.checkoutUrl });
    setPaymentAmount("1.00");
    toast.success(`Payment created for ${merchant.businessName}`);
  }

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(MERCHANT_SESSION_KEY);
      if (saved) setMerchantSession(JSON.parse(saved));
    } catch {}
  }, []);

  const acceptMerchantSession = useCallback((next: MerchantSession) => {
    setMerchantSession((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    try { sessionStorage.setItem(MERCHANT_SESSION_KEY, JSON.stringify(next)); } catch {}
  }, []);

  const signOutMerchant = useCallback(() => {
    if (merchantSession?.token) {
      fetch("/api/v1/merchant-auth/logout", { method: "POST", headers: { Authorization: `Bearer ${merchantSession.token}` } }).catch(() => {});
    }
    setMerchantSession(null);
    try { sessionStorage.removeItem(MERCHANT_SESSION_KEY); } catch {}
    setMerchantMode(true);
  }, [merchantSession]);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      const isDark = stored ? stored === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
      setDark(isDark);
    } catch {}
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const sellingMode = merchant?.sellingMode || merchant?.branding?.sellingMode || "ONLINE";
  const hashTab = typeof window !== "undefined" ? window.location.hash.replace("#", "") : "";
  const initial = ["operations", "reports", "storeSettings", "merchantUsers", "developerHub", "security"].includes(hashTab) ? hashTab : "operations";

  if (merchantSession) {
    return (
      <>
        <Toaster position="top-right" richColors />
        <MerchantPortal session={merchantSession} onSession={acceptMerchantSession} onSignOut={signOutMerchant} />
      </>
    );
  }

  if (!admin.token) return (
    <>
      <Toaster position="top-right" richColors />
      <TokenDialog open={admin.needsToken && !merchantMode} onMerchantLogin={() => setMerchantMode(true)} />
      <MerchantLoginDialog open={merchantMode} onBack={() => setMerchantMode(false)} onLogin={(session) => { acceptMerchantSession(session); setMerchantMode(false); }} />
    </>
  );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Toaster position="top-right" richColors />
      <TokenDialog open={admin.needsToken && !merchantMode} onMerchantLogin={() => setMerchantMode(true)} />
      <MerchantLoginDialog open={merchantMode} onBack={() => setMerchantMode(false)} onLogin={(session) => { acceptMerchantSession(session); setMerchantMode(false); }} />
      <header className="admin-topbar border-b">
        <div className="admin-page !py-3">
          <div className="flex min-h-12 flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Logo className="h-10 shrink-0" />
              <div className="min-w-0">
                <h1 className="truncate text-base font-semibold tracking-tight">{merchant?.branding?.appName || "HPG"}</h1>
                <p className="truncate text-xs text-muted-foreground">{merchant?.businessName || "Default store"} <span aria-hidden="true">·</span> Merchant admin</p>
              </div>
            </div>
            {admin.token && (
              <div className="flex items-center gap-2">
                <Label className="sr-only" htmlFor="active-merchant">Active merchant</Label>
                <select
                  id="active-merchant"
                  aria-label="Active merchant"
                  value={admin.merchantId}
                  onChange={(event) => { admin.setMerchantId(event.target.value); }}
                  className="h-9 max-w-52 rounded-md border border-input bg-background px-3 text-sm"
                >
                  {merchants.map((item) => <option key={item.id} value={item.id}>{item.businessName}{item.status && item.status !== "ACTIVE" ? ` · ${item.status}` : ""}</option>)}
                </select>
                <Button variant="outline" size="sm" onClick={() => { setCreatedCredentials(null); setCreateOpen(true); }}>
                  <Plus className="mr-1 size-4" /> Add merchant
                </Button>
                <Button size="sm" disabled={!merchant?.merchantId || merchant.merchantId !== admin.merchantId} onClick={() => { setCreatedPayment(null); setPaymentOpen(true); }}>
                  Create payment
                </Button>
                <a className="inline-flex h-9 items-center rounded-md border px-3 text-sm" href="/merchant">Merchant user page</a>
              </div>
            )}
            <Button variant="ghost" size="icon" aria-label="Toggle theme" onClick={() => {
              const next = !dark;
              setDark(next);
              try {
                localStorage.setItem(THEME_KEY, next ? "dark" : "light");
              } catch {}
            }}>
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </Button>
            {admin.token && <AdminLoginSettings />}
            {admin.token && (
              <Button variant="outline" size="sm" onClick={() => { void admin.send("POST", "/api/v1/admin/logout").finally(admin.signOut); }}>
                Lock
              </Button>
            )}
          </div>
        </div>
      </header>
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a merchant</DialogTitle>
            <DialogDescription>Create an isolated merchant profile, owner login with a password you choose, UPI receiving account, and API key.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={createMerchant}>
            <div className="space-y-1.5"><Label htmlFor="merchant-owner-name">Full name</Label><Input id="merchant-owner-name" required pattern=".*\S.*" value={newMerchant.ownerName} onChange={(e) => setNewMerchant((v) => ({ ...v, ownerName: e.target.value }))} /></div>
            <div className="space-y-1.5"><Label htmlFor="merchant-business-name">Business name</Label><Input id="merchant-business-name" required value={newMerchant.businessName} onChange={(e) => setNewMerchant((v) => ({ ...v, businessName: e.target.value }))} /></div>
            <div className="space-y-1.5"><Label htmlFor="merchant-slug">Slug (optional)</Label><Input id="merchant-slug" value={newMerchant.slug} onChange={(e) => setNewMerchant((v) => ({ ...v, slug: e.target.value }))} placeholder="my-store" /></div>
            <div className="space-y-1.5"><Label htmlFor="merchant-upi-id">UPI ID</Label><Input id="merchant-upi-id" required value={newMerchant.upiId} onChange={(e) => setNewMerchant((v) => ({ ...v, upiId: e.target.value }))} placeholder="store@bank" pattern="\s*[^@\s]+@[^@\s]+\s*" title="A UPI ID such as name@bank" /></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="merchant-email">Owner login email</Label><Input id="merchant-email" type="email" required value={newMerchant.contactEmail} onChange={(e) => setNewMerchant((v) => ({ ...v, contactEmail: e.target.value }))} /></div>
              <div className="space-y-1.5"><Label htmlFor="merchant-phone">Mobile number</Label><Input id="merchant-phone" type="tel" required pattern="(\+91)?[6-9][0-9]{9}" title="10-digit Indian mobile number, with or without +91" value={newMerchant.contactPhone} onChange={(e) => setNewMerchant((v) => ({ ...v, contactPhone: e.target.value }))} /></div>
            </div>
            <div className="space-y-1.5"><Label htmlFor="merchant-owner-password">Owner password (10+ characters)</Label><Input id="merchant-owner-password" type="password" autoComplete="new-password" minLength={10} required value={newMerchant.ownerPassword} onChange={(e) => setNewMerchant((v) => ({ ...v, ownerPassword: e.target.value }))} /></div>
            <DialogFooter><Button type="submit">Create merchant</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(createdCredentials)} onOpenChange={(open) => { if (!open) setCreatedCredentials(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save merchant credentials</DialogTitle>
            <DialogDescription>Save the owner login and API credentials now. The password below is the one you entered for the owner.</DialogDescription>
          </DialogHeader>
          {createdCredentials && <div className="space-y-3 break-all text-sm">
            <div><Label>Merchant ID / publishable identifier</Label><p className="rounded bg-muted p-2 font-mono">{createdCredentials.merchantId}</p></div>
            <div><Label>Owner login</Label><p className="rounded bg-muted p-2 font-mono">{createdCredentials.ownerEmail}</p></div>
            <div><Label>Owner password</Label><p className="rounded bg-muted p-2 font-mono">{createdCredentials.ownerPassword}</p></div>
            <div><Label>Secret API key</Label><p className="rounded bg-muted p-2 font-mono">{createdCredentials.apiKey}</p></div>
            <div><Label>Webhook signing secret</Label><p className="rounded bg-muted p-2 font-mono">{createdCredentials.webhookSecret}</p></div>
          </div>}
          <DialogFooter><Button onClick={() => setCreatedCredentials(null)}>I saved these</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={paymentOpen} onOpenChange={(open) => { if (!open && !paymentCreating) setPaymentOpen(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create a payment for {merchant?.businessName || "this merchant"}</DialogTitle>
            <DialogDescription>This payment uses the selected merchant’s receiving UPI account. It remains pending until a bank observation verifies payment.</DialogDescription>
          </DialogHeader>
          {createdPayment ? (
            <div className="space-y-3 text-sm">
              <p>₹{createdPayment.amount} · {createdPayment.status}</p>
              <p className="text-muted-foreground">Order {createdPayment.orderId}</p>
              <a className="break-all text-primary underline" href={createdPayment.checkoutUrl} target="_blank" rel="noreferrer">{createdPayment.checkoutUrl}</a>
              <DialogFooter><Button onClick={() => setPaymentOpen(false)}>Done</Button></DialogFooter>
            </div>
          ) : (
            <form className="space-y-3" onSubmit={createPayment}>
              <div className="space-y-1.5"><Label htmlFor="payment-amount">Amount (INR)</Label><Input id="payment-amount" type="number" min="0.01" step="0.01" required value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} /></div>
              <DialogFooter><Button type="submit" disabled={paymentCreating}>{paymentCreating ? "Creating…" : "Create UPI payment"}</Button></DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(editingMerchantUser)}
        onOpenChange={(open) => { if (!open && !savingMerchantUser) setEditingMerchantUser(null); }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit merchant user</DialogTitle>
            <DialogDescription>
              Changes to email, role, or store access revoke this user’s sessions and registered HPG devices.
            </DialogDescription>
          </DialogHeader>
          {editingMerchantUser && <form className="space-y-4" onSubmit={saveMerchantUser}>
            <div className="space-y-1.5">
              <Label htmlFor="edit-merchant-user-name">Name</Label>
              <Input id="edit-merchant-user-name" required value={editingMerchantUser.name} onChange={(event) => setEditingMerchantUser((current) => current && ({ ...current, name: event.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-merchant-user-email">Email</Label>
              <Input id="edit-merchant-user-email" type="email" required value={editingMerchantUser.email} onChange={(event) => setEditingMerchantUser((current) => current && ({ ...current, email: event.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-merchant-user-role">Role</Label>
              <select id="edit-merchant-user-role" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={editingMerchantUser.role} onChange={(event) => setEditingMerchantUser((current) => current && ({ ...current, role: event.target.value === "OWNER" ? "OWNER" : "MEMBER" }))}>
                <option value="OWNER">Owner — all active stores</option>
                <option value="MEMBER">Member — selected stores</option>
              </select>
            </div>
            {editingMerchantUser.role === "OWNER"
              ? <p className="rounded border bg-muted p-3 text-sm text-muted-foreground">Owners can access every active store for this merchant.</p>
              : <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Store access</legend>
                <div className="max-h-48 space-y-2 overflow-y-auto rounded border p-3">
                  {merchantStores.map((store) => <label key={store.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={editingMerchantUser.storeIds.includes(store.id)}
                      onChange={(event) => setEditingMerchantUser((current) => {
                        if (!current) return current;
                        const storeIds = event.target.checked
                          ? [...new Set([...current.storeIds, store.id])]
                          : current.storeIds.filter((id) => id !== store.id);
                        return { ...current, storeIds };
                      })}
                    />
                    <span>{store.name}{store.isDefault ? " (default)" : ""}</span>
                  </label>)}
                  {!merchantStores.length && <p className="text-sm text-muted-foreground">No active stores are available.</p>}
                </div>
              </fieldset>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={savingMerchantUser} onClick={() => setEditingMerchantUser(null)}>Cancel</Button>
              <Button type="submit" disabled={savingMerchantUser}>{savingMerchantUser ? "Saving…" : "Save changes"}</Button>
            </DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>
      <main className="admin-page">
        {admin.token ? (
          <Tabs defaultValue={initial} onValueChange={(v) => { try { history.replaceState(null, "", `#${v}`); } catch {} }}>
            <TabsList className="mb-4 flex-wrap">
              <TabsTrigger value="operations">Operations</TabsTrigger>
              <TabsTrigger value="reports">Daily summary</TabsTrigger>
              <TabsTrigger value="storeSettings">Store settings</TabsTrigger>
              <TabsTrigger value="merchantUsers">Merchant users</TabsTrigger>
              <TabsTrigger value="developerHub">Developer hub</TabsTrigger>
              <TabsTrigger value="security">Security</TabsTrigger>
            </TabsList>
            <TabsContent value="operations">
              <Operations sellingMode={sellingMode} />
            </TabsContent>
            <TabsContent value="reports" className="space-y-4">
              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-3">
                  <div><CardTitle className="text-base">Daily summary</CardTitle><CardDescription>Last 30 days by Indian Standard Time; received totals follow the dashboard’s received-payment rule.</CardDescription></div>
                  <Button type="button" variant="outline" onClick={() => void exportAdminDailySummary()} disabled={!selectedAdminStoreId}>Download CSV</Button>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="space-y-1.5"><Label htmlFor="admin-summary-store">Store</Label><select id="admin-summary-store" className="h-10 w-full rounded-md border bg-background px-3 text-sm sm:w-auto sm:min-w-56" value={selectedAdminStoreId} onChange={(event) => setSelectedAdminStoreId(event.target.value)}>{merchantStores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}</select></div>
                  {adminDailySummary.map((day) => <div key={day.day} className="grid gap-1 rounded border p-3 text-sm sm:grid-cols-[1fr_1fr_1fr]"><span className="font-medium">{day.day} (IST)</span><span>Received: {day.receivedCount} · ₹{formatPaise(day.receivedAmountPaise)}</span><span className="text-amber-700">Needs review: {day.reviewCount} · ₹{formatPaise(day.reviewAmountPaise)}</span></div>)}
                  {!adminDailySummary.length && <p className="text-sm text-muted-foreground">No summary data for the selected store.</p>}
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="storeSettings">
              <StoreSettings merchant={merchant} reload={reload} />
            </TabsContent>
            <TabsContent value="merchantUsers">
              <Card className="mb-4">
                <CardHeader>
                  <CardTitle className="text-base">Plans and limits</CardTitle>
                  <CardDescription>Blank limits mean unlimited. Store limits are enforced now; device limits will apply to account-based HPG app sign-in.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {plans.map((plan) => <form key={plan.code} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_1fr_1fr_auto_auto]" onSubmit={(event) => { event.preventDefault(); savePlan(plan); }}>
                    <div className="space-y-1"><Label>{plan.code}</Label><Input aria-label={`${plan.code} plan name`} value={plan.name} onChange={(event) => updatePlanDraft(plan.code, { name: event.target.value })} /></div>
                    <div className="space-y-1"><Label>Maximum stores</Label><Input aria-label={`${plan.code} maximum stores`} type="number" min="1" value={plan.maxStores ?? ""} onChange={(event) => updatePlanDraft(plan.code, { maxStores: event.target.value ? Number(event.target.value) : null })} /></div>
                    <div className="space-y-1"><Label>Maximum devices</Label><Input aria-label={`${plan.code} maximum devices`} type="number" min="1" value={plan.maxDevices ?? ""} onChange={(event) => updatePlanDraft(plan.code, { maxDevices: event.target.value ? Number(event.target.value) : null })} /></div>
                    <select aria-label={`${plan.code} plan availability`} className="h-10 self-end rounded-md border bg-background px-2 text-sm" value={plan.isActive ? "true" : "false"} onChange={(event) => updatePlanDraft(plan.code, { isActive: event.target.value === "true" })}><option value="true">Active</option><option value="false">Inactive</option></select>
                    <Button className="self-end" type="submit" variant="outline">Save limits</Button>
                  </form>)}
                  <form className="grid gap-2 border-t pt-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]" onSubmit={(event) => {
                    event.preventDefault();
                    savePlan({
                      code: newPlan.code.trim().toLowerCase(),
                      name: newPlan.name.trim(),
                      maxStores: newPlan.maxStores ? Number(newPlan.maxStores) : null,
                      maxDevices: newPlan.maxDevices ? Number(newPlan.maxDevices) : null,
                      isActive: true,
                    }, true);
                  }}>
                    <Input aria-label="New plan code" placeholder="plan-code" required value={newPlan.code} onChange={(event) => setNewPlan((value) => ({ ...value, code: event.target.value }))} />
                    <Input aria-label="New plan name" placeholder="Plan name" required value={newPlan.name} onChange={(event) => setNewPlan((value) => ({ ...value, name: event.target.value }))} />
                    <Input aria-label="New plan maximum stores" placeholder="Max stores" type="number" min="1" value={newPlan.maxStores} onChange={(event) => setNewPlan((value) => ({ ...value, maxStores: event.target.value }))} />
                    <Input aria-label="New plan maximum devices" placeholder="Max devices" type="number" min="1" value={newPlan.maxDevices} onChange={(event) => setNewPlan((value) => ({ ...value, maxDevices: event.target.value }))} />
                    <Button type="submit">Add plan</Button>
                  </form>
                </CardContent>
              </Card>
              <Card className="mb-4">
                <CardHeader>
                  <CardTitle className="text-base">Merchant status and verification</CardTitle>
                  <CardDescription>Suspension revokes merchant-user sessions and deactivates registered HPG devices. Verification changes are recorded in the admin audit trail.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-3 md:grid-cols-2">
                  {merchants.map((item) => <div key={item.id} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_auto_auto_auto_auto] sm:items-center">
                    <div><p className="font-medium">{item.businessName}</p><p className="text-xs text-muted-foreground">{item.slug} · {item.planCode || "starter"}</p></div>
                    <select aria-label={`${item.businessName} plan`} className="h-9 rounded-md border bg-background px-2 text-sm" value={item.planCode || "starter"} onChange={(event) => assignMerchantPlan(item.id, event.target.value)}>{plans.filter((plan) => plan.isActive).map((plan) => <option key={plan.code} value={plan.code}>{plan.name}</option>)}</select>
                    <select aria-label={`${item.businessName} status`} className="h-9 rounded-md border bg-background px-2 text-sm" value={item.status || "ACTIVE"} onChange={(event) => updateMerchantLifecycle(item.id, "status", event.target.value)}>
                      <option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option>
                    </select>
                    <select aria-label={`${item.businessName} verification`} className="h-9 rounded-md border bg-background px-2 text-sm" value={item.verificationStatus || "UNVERIFIED"} onChange={(event) => updateMerchantLifecycle(item.id, "verification", event.target.value)}>
                      <option value="UNVERIFIED">Unverified</option><option value="PENDING">Pending</option><option value="VERIFIED">Verified</option><option value="REJECTED">Rejected</option>
                    </select>
                    {item.isDefault ? <span /> : <Button size="sm" variant="outline" className="text-destructive" onClick={() => void deleteMerchant(item.id, item.businessName)}><Trash2 className="mr-2 size-4" />Delete</Button>}
                  </div>)}
                </CardContent>
              </Card>
              <Card className="mb-4">
                <CardHeader>
                  <CardTitle className="text-base">Stores for {merchant?.businessName || "selected merchant"}</CardTitle>
                  <CardDescription>Each store collects payments on its own UPI ID.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {merchantStores.map((store) => <StoreUpiRow key={store.id} store={store} onSave={(upiId) => saveStoreUpi(store.id, upiId)} onDelete={store.isDefault ? undefined : () => void deleteStore(store)} />)}
                  <form className="flex flex-col gap-2 border-t pt-4 sm:flex-row" onSubmit={addStore}>
                    <Input aria-label="New store name" placeholder="New store name" required value={newStoreName} onChange={(e) => setNewStoreName(e.target.value)} />
                    <Button type="submit">Add store</Button>
                  </form>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Users for {merchant?.businessName || "selected merchant"}</CardTitle>
                  <CardDescription>Manage identity, role, and store access. Passwords are set directly by the administrator.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {merchantUsers.map((user) => <div key={user.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm"><div><p className="font-medium">{user.name} <span className="text-muted-foreground">· {user.role}</span></p><p className="text-muted-foreground">{user.email} · {user.status}{user.role === "OWNER" ? " · All active stores" : ` · ${(user.storeIds || []).length} stores`}</p></div><div className="flex flex-wrap gap-2">{user.status !== "DELETED" && <Button size="sm" variant="outline" onClick={() => openMerchantUserEditor(user)}><Pencil className="mr-2 size-4" />Edit</Button>}{user.status === "ACTIVE" && <Button size="sm" variant="outline" onClick={() => resetMerchantUserPassword(user.id)}>Reset password</Button>}{user.status === "ACTIVE" && <Button size="sm" variant="outline" onClick={() => setMerchantUserEnabled(user, false)}>Disable</Button>}{user.status === "DISABLED" && <Button size="sm" variant="outline" onClick={() => setMerchantUserEnabled(user, true)}>Enable</Button>}{user.status !== "DELETED" && <Button size="sm" variant="outline" className="text-destructive" onClick={() => deleteMerchantUser(user)}>Delete</Button>}</div></div>)}
                  {!merchantUsers.length && <p className="text-sm text-muted-foreground">No merchant users have been created for this merchant.</p>}
                  <form className="grid gap-3 border-t pt-4 sm:grid-cols-[1fr_1fr_1fr_auto]" onSubmit={addMerchantUser}>
                    <div className="space-y-1.5"><Label htmlFor="merchant-user-name">User name</Label><Input id="merchant-user-name" required value={newUser.name} onChange={(e) => setNewUser((v) => ({ ...v, name: e.target.value }))} /></div>
                    <div className="space-y-1.5"><Label htmlFor="merchant-user-email">User email</Label><Input id="merchant-user-email" type="email" required value={newUser.email} onChange={(e) => setNewUser((v) => ({ ...v, email: e.target.value }))} /></div>
                    <div className="space-y-1.5"><Label htmlFor="merchant-user-password">Password (10+ characters)</Label><Input id="merchant-user-password" type="password" autoComplete="new-password" minLength={10} required value={newUser.password} onChange={(e) => setNewUser((v) => ({ ...v, password: e.target.value }))} /></div>
                    <div className="flex items-end"><Button type="submit">Add user</Button></div>
                  </form>
                  {resetAdminUserId && <form className="space-y-2 rounded-md border p-3" onSubmit={submitAdminUserPasswordReset}><Label htmlFor="admin-reset-password">New password (10+ characters)</Label><Input id="admin-reset-password" type="password" autoComplete="new-password" minLength={10} required value={newUserPassword} onChange={(event) => setNewUserPassword(event.target.value)} /><div className="flex gap-2"><Button size="sm" type="submit">Set password</Button><Button size="sm" variant="outline" type="button" onClick={() => setResetAdminUserId("")}>Cancel</Button></div></form>}
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="developerHub">
              <DeveloperHub merchant={merchant} reload={reload} />
            </TabsContent>
            <TabsContent value="security">
              <Security />
            </TabsContent>
          </Tabs>
        ) : (
          <p className="py-20 text-center text-sm text-muted-foreground">Locked. Enter the admin token to continue.</p>
        )}
      </main>
    </div>
  );
}

export default function AdminShell() {
  return (
    <AdminProvider>
      <Dashboard />
    </AdminProvider>
  );
}

export function MerchantUserPage() {
  const [session, setSession] = useState<MerchantSession | null>(null);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(MERCHANT_SESSION_KEY);
      if (saved) setSession(JSON.parse(saved));
    } catch {}
  }, []);

  const acceptSession = useCallback((next: MerchantSession) => {
    setSession((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    try { sessionStorage.setItem(MERCHANT_SESSION_KEY, JSON.stringify(next)); } catch {}
  }, []);

  const signOut = useCallback(() => {
    if (session?.token) fetch("/api/v1/merchant-auth/logout", { method: "POST", headers: { Authorization: `Bearer ${session.token}` } }).catch(() => {});
    setSession(null);
    try { sessionStorage.removeItem(MERCHANT_SESSION_KEY); } catch {}
  }, [session]);

  return <>
    <Toaster position="top-right" richColors />
    {session
      ? <MerchantPortal session={session} onSession={acceptSession} onSignOut={signOut} />
      : <MerchantLoginDialog open onBack={() => { window.location.href = "/admin"; }} onLogin={acceptSession} />}
  </>;
}

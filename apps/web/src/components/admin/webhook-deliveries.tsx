"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAdmin } from "@/lib/admin-api";

type Delivery = {
  deliveryId: string | null;
  merchantId?: string;
  storeId?: string | null;
  paymentId: string;
  orderId: string;
  event: string | null;
  time: string;
  attemptNumber: number | null;
  httpStatus: number | null;
  error: string | null;
  deliveryState: "DELIVERED" | "FAILED" | "NOT_SENT";
  paymentStatus: string;
  explanation: string | null;
};

function DeliveryLog({ ownerToken, adminToken }: { ownerToken?: string; adminToken?: string }) {
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState("");
  const ownerMode = Boolean(ownerToken);

  const load = useCallback(async () => {
    const token = ownerToken || adminToken;
    if (!token) return;
    setLoading(true);
    try {
      const response = await fetch(ownerMode ? "/api/v1/merchant/webhook-deliveries" : "/api/v1/admin/webhook-deliveries", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load webhook deliveries");
      setDeliveries(Array.isArray(data.deliveries) ? data.deliveries : []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load webhook deliveries");
    } finally {
      setLoading(false);
    }
  }, [adminToken, ownerMode, ownerToken]);

  useEffect(() => { void load(); }, [load]);

  async function resend(deliveryId: string) {
    const token = ownerToken || adminToken;
    if (!token || !window.confirm("Resend this stored webhook event? The payment status will not change.")) return;
    setResending(deliveryId);
    try {
      const response = await fetch(ownerMode
        ? `/api/v1/merchant/webhook-deliveries/${encodeURIComponent(deliveryId)}/resend`
        : `/api/v1/admin/webhook-deliveries/${encodeURIComponent(deliveryId)}/resend`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Webhook resend failed");
      toast.success("Stored webhook event resent");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Webhook resend failed");
      await load();
    } finally {
      setResending("");
    }
  }

  return (
    <Card>
      <CardHeader className="flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="text-base">Webhook delivery log</CardTitle>
          <CardDescription>Resends use the stored event and do not change payment status. Signing secrets and signatures are never shown.</CardDescription>
        </div>
        <Button className="w-full shrink-0 sm:w-auto" type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </CardHeader>
      <CardContent>
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow>
              {!ownerMode && <TableHead>Merchant</TableHead>}
              <TableHead>Payment / order</TableHead>
              <TableHead>Event / time</TableHead>
              <TableHead>Attempt</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Why not paid</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {deliveries.map((delivery, index) => (
              <TableRow key={`${delivery.deliveryId || delivery.paymentId}-${delivery.attemptNumber ?? "none"}-${index}`}>
                {!ownerMode && <TableCell className="font-mono text-xs">{delivery.merchantId || "—"}<br />{delivery.storeId || "—"}</TableCell>}
                <TableCell className="max-w-56 break-all text-xs">{delivery.paymentId}<br />Order {delivery.orderId}</TableCell>
                <TableCell className="text-xs">{delivery.event || "—"}<br />{delivery.time ? new Date(delivery.time).toLocaleString() : "—"}</TableCell>
                <TableCell>{delivery.attemptNumber ?? "—"}</TableCell>
                <TableCell className="text-xs">
                  {delivery.deliveryState === "DELIVERED" ? `Delivered · HTTP ${delivery.httpStatus ?? "—"}` : delivery.deliveryState === "FAILED" ? `Failed · ${delivery.error || (delivery.httpStatus ? `HTTP ${delivery.httpStatus}` : "Network error")}` : "Not sent"}
                </TableCell>
                <TableCell className="text-xs">{delivery.explanation || "—"}</TableCell>
                <TableCell>
                  {delivery.deliveryId && <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={resending === delivery.deliveryId}
                    onClick={() => void resend(delivery.deliveryId!)}
                  >{resending === delivery.deliveryId ? "Sending…" : "Resend"}</Button>}
                </TableCell>
              </TableRow>
            ))}
            {!deliveries.length && <TableRow><TableCell colSpan={ownerMode ? 6 : 7} className="text-center text-muted-foreground">No webhook deliveries or payment events found.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function AdminDeliveryLog() {
  const admin = useAdmin();
  return <DeliveryLog adminToken={admin.token} />;
}

export function WebhookDeliveries({ ownerToken }: { ownerToken?: string }) {
  return ownerToken ? <DeliveryLog ownerToken={ownerToken} /> : <AdminDeliveryLog />;
}

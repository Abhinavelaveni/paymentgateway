import { NextRequest } from "next/server";
import { CONTROL_CENTER_URL, relay } from "@/lib/proxy";

export const dynamic = "force-dynamic";

export function GET(req: NextRequest) {
  if (!/^Bearer\s+\S+/i.test(req.headers.get("authorization") || "")) {
    return Response.json({ error: "Unauthorized", code: "AUTH_REQUIRED" }, { status: 401 });
  }
  return relay(req, CONTROL_CENTER_URL);
}

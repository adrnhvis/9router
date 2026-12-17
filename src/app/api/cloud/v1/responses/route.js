import { handleGatewayRequest } from "@/cloud/gateway/route.js";
import { preflight } from "@/cloud/http.js";
import { FORMATS } from "open-sse/translator/formats.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS() {
  return preflight();
}

export function POST(request) {
  return handleGatewayRequest(request, { sourceFormat: FORMATS.OPENAI_RESPONSES, endpoint: "responses" });
}

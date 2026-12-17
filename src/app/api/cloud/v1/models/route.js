import { authenticateApiKey } from "@/cloud/auth/apiKeyAuth.js";
import { enforceKeyRateLimit } from "@/cloud/coordination/rateLimiter.js";
import { listProviders } from "@/cloud/db/repositories.js";
import { listAvailableModels } from "@/cloud/gateway/models.js";
import { gatewayErrorResponse } from "@/cloud/gateway/runner.js";
import { preflight, CORS_HEADERS } from "@/cloud/http.js";
import { FORMATS } from "open-sse/translator/formats.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return preflight();
}

export async function GET(request) {
  try {
    const { key } = await authenticateApiKey(request);
    const rate = await enforceKeyRateLimit(key);
    const providers = await listProviders({ activeOnly: true });
    const activeProviders = [...new Set(providers.map((p) => p.provider))];
    const data = await listAvailableModels({
      activeProviders,
      allowedModels: key.allowedModels || [],
    });
    return new Response(JSON.stringify({ object: "list", data }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...CORS_HEADERS,
        ...rate.headers,
      },
    });
  } catch (error) {
    return gatewayErrorResponse(error, FORMATS.OPENAI);
  }
}

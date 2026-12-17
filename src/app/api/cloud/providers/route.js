import { isKnownProvider } from "@/cloud/gateway/providers.js";
import { requireAdmin } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import { listProviders, createProvider, logAudit } from "@/cloud/db/repositories.js";
import { parseProviderInput } from "@/cloud/validation.js";
import {
  readJsonBody,
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    ensureCloudConfigured();
    await requireAdmin(request);
    const providers = await listProviders();
    return jsonResponse({ providers });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function POST(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireAdmin(request);
    const body = await readJsonBody(request);
    const parsed = parseProviderInput(body);
    if (parsed.error) return errorResponse(400, "invalid_request", parsed.error);
    const { provider, authType, name, priority, isActive, baseUrl, credentials } = parsed.value;
    if (!isKnownProvider(provider)) {
      return errorResponse(400, "unknown_provider", `Unknown provider "${provider}"`);
    }
    if (authType === "apikey" && (!credentials || Object.keys(credentials).length === 0)) {
      return errorResponse(400, "invalid_request", "credentials are required for apiKey connections");
    }

    const record = await createProvider({
      provider,
      name: name ?? null,
      authType,
      priority: priority ?? 1,
      isActive: isActive ?? true,
      baseUrl: baseUrl ?? null,
      credentials: credentials || {},
      ownerUserId: user.id,
    });
    await logAudit({
      actorUserId: user.id,
      action: "provider_created",
      targetType: "provider",
      targetId: record.id,
      ip: getClientIp(request),
      metadata: { provider },
    });
    return jsonResponse({ provider: record }, { status: 201 });
  } catch (error) {
    return handleCloudError(error);
  }
}

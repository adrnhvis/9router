import { requireUser } from "@/cloud/auth/guards.js";
import { listProviders, listAliases, listCombos } from "@/cloud/db/repositories.js";
import { listAvailableModels } from "@/cloud/gateway/models.js";
import { jsonResponse, handleCloudError, ensureCloudConfigured } from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    ensureCloudConfigured();
    await requireUser(request);
    const [providers, aliases, combos] = await Promise.all([
      listProviders({ activeOnly: true }),
      listAliases(),
      listCombos(),
    ]);
    const activeProviders = [...new Set(providers.map((p) => p.provider))];
    const models = await listAvailableModels({ activeProviders });
    return jsonResponse({
      providers: providers.map((p) => ({ id: p.id, provider: p.provider, name: p.name, priority: p.priority, authType: p.authType })),
      models: models.filter((m) => m.owned_by !== "alias" && m.owned_by !== "combo"),
      aliases,
      combos,
    });
  } catch (error) {
    return handleCloudError(error);
  }
}

// Model resolution for the Cloud Edition gateway.
// Resolution order: explicit `provider/model` → admin alias → combo.
// Provider aliases are resolved through open-sse's registry so behavior matches
// the local 9Router engine.

import { getProviderModels } from "open-sse/config/providerModels.js";
import { isKnownProvider } from "./providers.js";
import { parseModel } from "open-sse/services/model.js";
import { listAliases, listCombos } from "../db/repositories.js";

export class ModelError extends Error {
  constructor(message, status = 404, code = "model_not_found") {
    super(message);
    this.name = "ModelError";
    this.status = status;
    this.code = code;
  }
}

function candidatesFromTarget(target) {
  if (typeof target === "string") {
    const parsed = parseModel(target);
    return parsed.provider && parsed.model ? [{ provider: parsed.provider, model: parsed.model }] : [];
  }
  if (target && typeof target === "object" && target.provider && target.model) {
    return [{ provider: target.provider, model: target.model }];
  }
  return [];
}

export async function resolveModelCandidates(requestedModel) {
  if (typeof requestedModel !== "string" || !requestedModel.trim()) {
    throw new ModelError("A model is required", 400, "invalid_request");
  }
  const requested = requestedModel.trim();
  const [aliases, combos] = await Promise.all([listAliases(), listCombos()]);

  const alias = aliases.find((entry) => entry.alias === requested);
  if (alias) {
    const candidates = candidatesFromTarget(alias.target);
    if (!candidates.length) throw new ModelError(`Alias "${requested}" has an invalid target`);
    for (const c of candidates) assertProviderKnown(c.provider);
    return { requestedModel: requested, kind: "alias", candidates };
  }

  const combo = combos.find((entry) => entry.name === requested);
  if (combo) {
    const candidates = [];
    for (const item of combo.models || []) {
      const parsed = parseModel(typeof item === "string" ? item : item?.model);
      if (parsed.provider && parsed.model) {
        const target = typeof item === "object" && item.priority !== undefined ? [item] : [null];
        candidates.push({ provider: parsed.provider, model: parsed.model, priorityRank: target[0]?.priority });
      }
    }
    if (!candidates.length) throw new ModelError(`Combo "${requested}" has no usable models`);
    for (const c of candidates) assertProviderKnown(c.provider);
    return { requestedModel: requested, kind: "combo", candidates };
  }

  const parsed = parseModel(requested);
  if (!parsed.provider || !parsed.model) {
    throw new ModelError(
      `Model "${requested}" must be in "provider/model" format or match a configured alias/combo`,
      400,
      "invalid_model"
    );
  }
  assertProviderKnown(parsed.provider);
  return {
    requestedModel: requested,
    kind: "direct",
    candidates: [{ provider: parsed.provider, model: parsed.model }],
  };
}

function assertProviderKnown(provider) {
  if (!isKnownProvider(provider)) {
    throw new ModelError(`Unknown provider "${provider}"`, 404, "unknown_provider");
  }
}

export function modelsForProvider(provider) {
  if (!isKnownProvider(provider)) return [];
  try {
    const list = getProviderModels(provider);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function listAvailableModels({ activeProviders, allowedModels = [] }) {
  const [aliases, combos] = await Promise.all([listAliases(), listCombos()]);
  const active = new Set(activeProviders);
  const allowed = Array.isArray(allowedModels) ? allowedModels : [];

  const isAllowed = (id) =>
    !allowed.length ||
    allowed.some((entry) => entry === "*" || entry === id || (entry.endsWith("*") && id.startsWith(entry.slice(0, -1))));

  const items = [];
  const seen = new Set();
  const push = (item) => {
    if (seen.has(item.id) || !isAllowed(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };

  for (const provider of active) {
    for (const model of modelsForProvider(provider)) {
      if (!model?.id) continue;
      push({
        id: `${provider}/${model.id}`,
        object: "model",
        owned_by: provider,
        name: model.name || model.id,
      });
    }
  }
  for (const alias of aliases) {
    push({
      id: alias.alias,
      object: "model",
      owned_by: "alias",
      target: alias.target,
    });
  }
  for (const combo of combos) {
    push({ id: combo.name, object: "model", owned_by: "combo", models: combo.models });
  }
  return items;
}

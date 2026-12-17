import { describe, it, expect } from "vitest";
import {
  CLOUD_V1_ROUTES,
  standardV1RoutingEnabled,
  cloudRuntimeEnabled,
  isStandardV1Path,
  cloudV1Target,
  resolveCloudV1Request,
} from "@/cloud/routing.js";

describe("cloud standard /v1 routing", () => {
  it("is opt-in only", () => {
    expect(standardV1RoutingEnabled({})).toBe(false);
    expect(standardV1RoutingEnabled({ CLOUD_STANDARD_V1: "false" })).toBe(false);
    expect(standardV1RoutingEnabled({ CLOUD_STANDARD_V1: "" })).toBe(false);
    expect(standardV1RoutingEnabled({ CLOUD_STANDARD_V1: "yes" })).toBe(false);
    expect(standardV1RoutingEnabled({ CLOUD_STANDARD_V1: "true" })).toBe(true);
    expect(standardV1RoutingEnabled({ CLOUD_STANDARD_V1: "1" })).toBe(true);
  });

  it("detects cloud runtime mode for skipping local-only startup", () => {
    expect(cloudRuntimeEnabled({})).toBe(false);
    expect(cloudRuntimeEnabled({ CLOUD_TRUST_PROXY: "false" })).toBe(false);
    expect(cloudRuntimeEnabled({ CLOUD_STANDARD_V1: "true" })).toBe(true);
    expect(cloudRuntimeEnabled({ CLOUD_TRUST_PROXY: "true" })).toBe(true);
  });

  it("maps only the four supported Cloud gateway endpoints", () => {
    expect(CLOUD_V1_ROUTES).toEqual({
      "/v1/models": "/api/cloud/v1/models",
      "/v1/chat/completions": "/api/cloud/v1/chat/completions",
      "/v1/messages": "/api/cloud/v1/messages",
      "/v1/responses": "/api/cloud/v1/responses",
    });
    for (const [source, target] of Object.entries(CLOUD_V1_ROUTES)) {
      expect(resolveCloudV1Request(source)).toEqual({ action: "rewrite", target });
      expect(resolveCloudV1Request(`${source}/`)).toEqual({ action: "rewrite", target });
      expect(cloudV1Target(source)).toBe(target);
    }
  });

  it("does not rewrite non-/v1 paths", () => {
    for (const path of ["/", "/api/v1/models", "/api/cloud/v1/models", "/dashboard", "/v1beta/models"]) {
      expect(isStandardV1Path(path)).toBe(false);
      expect(resolveCloudV1Request(path)).toEqual({ action: "passthrough" });
    }
  });

  it("returns not_found for unsupported /v1 paths in cloud mode", () => {
    for (const path of ["/v1", "/v1/", "/v1/embeddings", "/v1/audio/speech", "/v1/chat/completions/extra"]) {
      expect(resolveCloudV1Request(path)).toEqual({ action: "not_found" });
    }
  });
});

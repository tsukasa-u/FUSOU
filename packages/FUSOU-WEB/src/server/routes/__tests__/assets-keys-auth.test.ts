import { beforeEach, describe, expect, it, vi } from "vitest";

const validateJWTMock = vi.fn();
const validateDatasetTokenWithConstraintsMock = vi.fn();
const getAssetSyncKeysResponseMock = vi.fn();

vi.mock("../../utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils")>();
  return {
    ...actual,
    validateJWT: (...args: unknown[]) => validateJWTMock(...args),
    validateDatasetTokenWithConstraints: (...args: unknown[]) =>
      validateDatasetTokenWithConstraintsMock(...args),
    resolveDatasetTokenRevocationConfig: () => ({
      supabaseUrl: "https://supabase.example",
      serviceRoleKey: "service-role-key",
    }),
  };
});

vi.mock("../../utils/asset-index-cache", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../utils/asset-index-cache")>();
  return {
    ...actual,
    getAssetSyncKeysResponse: (...args: unknown[]) =>
      getAssetSyncKeysResponseMock(...args),
  };
});

import assetsApp from "../assets";

const TEST_ENV = {
  DATASET_TOKEN_SECRET: "a".repeat(32),
  ASSET_INDEX_DB: {} as never,
  ASSET_SYNC_INDEX_KV: {} as never,
};

describe("GET /keys dual auth (X-Dataset-Token + legacy Supabase JWT)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAssetSyncKeysResponseMock.mockResolvedValue({
      items: [{ key: "assets/kcs2/a.png", size: 123, uploaded_at: 1700000000000 }],
      count: 1,
      incremental: false,
      cached: true,
      degraded: false,
      last_sync: 1700000000000,
    });
  });

  it("accepts a valid X-Dataset-Token without a Supabase JWT", async () => {
    validateDatasetTokenWithConstraintsMock.mockResolvedValue({
      ok: true,
      token: {
        dataset_id: "11111111-1111-4111-8111-111111111111",
        user_id: "canonical-user",
        device_id: "22222222-2222-4222-8222-222222222222",
      },
    });

    const response = await assetsApp.request(
      "https://fusou.dev/keys",
      {
        headers: {
          "X-Dataset-Token": "valid-dataset-token",
        },
      },
      TEST_ENV as never,
    );

    expect(response.status).toBe(200);
    expect(validateDatasetTokenWithConstraintsMock).toHaveBeenCalledOnce();
    expect(validateJWTMock).not.toHaveBeenCalled();
    const json = (await response.json()) as { count: number };
    expect(json.count).toBe(1);
  });

  it("rejects an invalid or revoked X-Dataset-Token with 401", async () => {
    validateDatasetTokenWithConstraintsMock.mockResolvedValue({
      ok: false,
      status: 401,
      error: "Invalid or revoked dataset_token",
    });

    const response = await assetsApp.request(
      "https://fusou.dev/keys",
      {
        headers: {
          "X-Dataset-Token": "revoked-dataset-token",
        },
      },
      TEST_ENV as never,
    );

    expect(response.status).toBe(401);
    expect(validateJWTMock).not.toHaveBeenCalled();
  });

  it("preserves backward compatibility for legacy Supabase Bearer JWT", async () => {
    validateJWTMock.mockResolvedValue({ id: "legacy-user" });

    const response = await assetsApp.request(
      "https://fusou.dev/keys",
      {
        headers: {
          Authorization: "Bearer legacy-supabase-jwt",
        },
      },
      TEST_ENV as never,
    );

    expect(response.status).toBe(200);
    expect(validateJWTMock).toHaveBeenCalledWith("legacy-supabase-jwt");
    expect(validateDatasetTokenWithConstraintsMock).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests with 401", async () => {
    const response = await assetsApp.request(
      "https://fusou.dev/keys",
      {},
      TEST_ENV as never,
    );

    expect(response.status).toBe(401);
  });
});

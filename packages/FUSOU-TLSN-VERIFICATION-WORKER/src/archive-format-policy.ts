export type QueueArchiveFormat = "identity" | "gzip" | "result-reference" | "deflate-raw-result-reference" | "brotli-result-reference";

type ArchiveBindings = {
  TLSN_ENVIRONMENT: string;
  TLSN_DEPLOYMENT_ROLE?: string;
  TLSN_PRODUCTION_EXECUTION_MODE?: string;
  TLSN_PRODUCTION_ARCHIVE_FORMAT?: string;
  TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_FORMAT?: string;
  TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT?: string;
};

const formats = new Set<string>(["identity", "gzip", "result-reference", "deflate-raw-result-reference", "brotli-result-reference"]);

export function queueArchiveFormat(env: ArchiveBindings, productionInventoryMode: boolean, profile: "complete" | "sparse"): QueueArchiveFormat {
  const production = env.TLSN_PRODUCTION_ARCHIVE_FORMAT;
  const local = env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_FORMAT;
  if (production === undefined && local === undefined) return "identity";
  if (production !== undefined && local !== undefined) throw new Error("ambiguous archive format policy");
  const requested = production ?? local!;
  if (env.TLSN_ENVIRONMENT !== "production" || env.TLSN_DEPLOYMENT_ROLE !== "production" ||
      env.TLSN_PRODUCTION_EXECUTION_MODE !== "queue" || !productionInventoryMode || !formats.has(requested)) {
    throw new Error("invalid Production Queue archive format policy");
  }
  if (local !== undefined && env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT !== "true") {
    throw new Error("local archive format override is restricted to the synthetic Production Queue test runtime");
  }
  // Range-reference restoration has only been implemented for Complete Results.
  if (profile === "sparse" && requested.endsWith("result-reference")) return "gzip";
  return requested as QueueArchiveFormat;
}

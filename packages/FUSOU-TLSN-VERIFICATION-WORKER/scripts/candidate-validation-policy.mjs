export const A109_CROSS_REVISION_POLICY = Object.freeze({
  product_sha: "a109fd4c26ee83b2d4d9a231c4ccbbb867f859f6",
  worker_wasm_name: "fusou_tlsn_verifier_bg.wasm",
  worker_wasm_bytes: 805_136,
  worker_wasm_sha256: "jIgJtJbtIKg6ib5Ma9KII6XNQj350D589HNiG0lIrNs",
  worker_domain: "tlsn-verify.fusou.dev",
  original_provenance_sha256_hex: "15a8626c86439bdebb9c1d05545da3e3131dfec909b1e5db01ba0de46ebb910e",
  original_provenance_path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/fixtures/cross-revision/a109-wasm-provenance.json",
});

export const CANDIDATE_WORKFLOW_PATH = ".github/workflows/tlsn-testplay-candidate.yml";
export const CANDIDATE_REQUIRED_JOBS = Object.freeze([
  "node-contract-tests",
  "rust-tlsn-preflight",
  "proxy-capture-source-unit-tests",
  "Linux verification APP artifact",
]);
export const CANDIDATE_BRANCH = "tlsn-first-testplay-candidate";
export const CROSS_REVISION_CONFIG_PATH = "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.fixed-testplay.toml";

export function isCrossRevisionRunEvent(event, configPath) {
  return event === "workflow_dispatch" ||
    (event === "push" && configPath === CROSS_REVISION_CONFIG_PATH);
}

export const CROSS_REVISION_REQUIRED_JOB = "cross-revision-worker-validation";
export const WORKER_REQUIRED_CHECKS = Object.freeze([
  "product-checkout-start",
  "verifier-lockfile-tracked",
  "verifier-cargo-metadata",
  "verifier-cargo-fetch-locked",
  "worker-import-closure",
  "node-source-regressions",
  "worker-wrangler-config",
  "worker-wrangler-dry-run",
  "fixed-worker-wasm-proof",
  "product-checkout-end",
  "validation-checkout",
  "deployment-target-binding",
]);
export const CANDIDATE_REQUIRED_CHECKS = Object.freeze([
  "product-checkout-start",
  "proxy-lockfile-tracked",
  "verifier-lockfile-tracked",
  "proxy-cargo-metadata",
  "proxy-cargo-fetch-locked",
  "verifier-cargo-metadata",
  "verifier-cargo-fetch-locked",
  "worker-import-closure",
  "node-source-regressions",
  "worker-wrangler-config",
  "worker-wrangler-dry-run",
  "fixed-worker-wasm-proof",
  "product-checkout-end",
  "validation-checkout",
  "deployment-target-binding",
]);

/* tslint:disable */
/* eslint-disable */

export function attach_sparse_verifier_result_signature(unsigned_result_json: string, signature: Uint8Array): string;

export function attach_verifier_result_signature(unsigned_result_json: string, signature: Uint8Array): string;

export function derive_sparse_verifier_result_signing_bytes(unsigned_result_json: string): Uint8Array;

export function derive_verifier_result_signing_bytes(unsigned_result_json: string): Uint8Array;

export function inspect_alpha15_presentation(presentation_bytes: Uint8Array, trusted_notary_key: Uint8Array): string;

export function inspect_alpha15_server_identity(presentation_bytes: Uint8Array, trusted_notary_key: Uint8Array): string;

export function inspect_synthetic_alpha15_presentation_with_root(presentation_bytes: Uint8Array, trust_anchor_der: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_experimental_sortie_battleresult_complete_presentation_with_root(presentation_bytes: Uint8Array, expected_server_identity: string, trust_anchor_der: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_require_info_presentation(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_require_info_session_extension_presentation(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, session_authority_key_id: string, session_authority_public_key_spki: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_sparse_require_info_presentation(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_sparse_require_info_session_extension_presentation(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, session_authority_key_id: string, session_authority_public_key_spki: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_synthetic_require_info_presentation_with_root(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, trust_anchor_der: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_synthetic_require_info_session_extension_presentation_with_root(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, session_authority_key_id: string, session_authority_public_key_spki: Uint8Array, trust_anchor_der: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_synthetic_sparse_require_info_presentation_with_root(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, trust_anchor_der: Uint8Array, trusted_notary_key: Uint8Array): string;

export function verify_synthetic_sparse_require_info_session_extension_presentation_with_root(presentation_bytes: Uint8Array, expected_server_identity: string, profile_sha256: Uint8Array, verifier_key_id: string, notary_key_id: string, canonical_user_id: string, canonical_device_id: string, device_challenge: Uint8Array, origin_inventory_sha256: Uint8Array, target_approval_artifact_sha256: Uint8Array, session_authority_key_id: string, session_authority_public_key_spki: Uint8Array, trust_anchor_der: Uint8Array, trusted_notary_key: Uint8Array): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly attach_sparse_verifier_result_signature: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly attach_verifier_result_signature: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly derive_sparse_verifier_result_signing_bytes: (a: number, b: number) => [number, number, number, number];
    readonly derive_verifier_result_signing_bytes: (a: number, b: number) => [number, number, number, number];
    readonly inspect_alpha15_presentation: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly inspect_alpha15_server_identity: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly inspect_synthetic_alpha15_presentation_with_root: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly verify_experimental_sortie_battleresult_complete_presentation_with_root: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly verify_require_info_presentation: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number) => [number, number, number, number];
    readonly verify_require_info_session_extension_presentation: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number) => [number, number, number, number];
    readonly verify_sparse_require_info_presentation: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number) => [number, number, number, number];
    readonly verify_sparse_require_info_session_extension_presentation: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number) => [number, number, number, number];
    readonly verify_synthetic_require_info_presentation_with_root: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number) => [number, number, number, number];
    readonly verify_synthetic_require_info_session_extension_presentation_with_root: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number, a1: number, b1: number) => [number, number, number, number];
    readonly verify_synthetic_sparse_require_info_presentation_with_root: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number) => [number, number, number, number];
    readonly verify_synthetic_sparse_require_info_session_extension_presentation_with_root: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number, x: number, y: number, z: number, a1: number, b1: number) => [number, number, number, number];
    readonly ring_core_0_17_14__bn_mul_mont: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;

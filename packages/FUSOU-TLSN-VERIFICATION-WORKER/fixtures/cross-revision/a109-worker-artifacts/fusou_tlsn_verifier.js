/* @ts-self-types="./fusou_tlsn_verifier.d.ts" */

/**
 * @param {string} unsigned_result_json
 * @param {Uint8Array} signature
 * @returns {string}
 */
export function attach_sparse_verifier_result_signature(unsigned_result_json, signature) {
    let deferred4_0;
    let deferred4_1;
    try {
        const ptr0 = passStringToWasm0(unsigned_result_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(signature, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.attach_sparse_verifier_result_signature(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * @param {string} unsigned_result_json
 * @param {Uint8Array} signature
 * @returns {string}
 */
export function attach_verifier_result_signature(unsigned_result_json, signature) {
    let deferred4_0;
    let deferred4_1;
    try {
        const ptr0 = passStringToWasm0(unsigned_result_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(signature, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.attach_verifier_result_signature(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * @param {string} unsigned_result_json
 * @returns {Uint8Array}
 */
export function derive_sparse_verifier_result_signing_bytes(unsigned_result_json) {
    const ptr0 = passStringToWasm0(unsigned_result_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.derive_sparse_verifier_result_signing_bytes(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * @param {string} unsigned_result_json
 * @returns {Uint8Array}
 */
export function derive_verifier_result_signing_bytes(unsigned_result_json) {
    const ptr0 = passStringToWasm0(unsigned_result_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.derive_verifier_result_signing_bytes(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function inspect_alpha15_presentation(presentation_bytes, trusted_notary_key) {
    let deferred4_0;
    let deferred4_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.inspect_alpha15_presentation(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function inspect_alpha15_server_identity(presentation_bytes, trusted_notary_key) {
    let deferred4_0;
    let deferred4_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.inspect_alpha15_server_identity(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {Uint8Array} trust_anchor_der
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function inspect_synthetic_alpha15_presentation_with_root(presentation_bytes, trust_anchor_der, trusted_notary_key) {
    let deferred5_0;
    let deferred5_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(trust_anchor_der, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.inspect_synthetic_alpha15_presentation_with_root(ptr0, len0, ptr1, len1, ptr2, len2);
        var ptr4 = ret[0];
        var len4 = ret[1];
        if (ret[3]) {
            ptr4 = 0; len4 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred5_0 = ptr4;
        deferred5_1 = len4;
        return getStringFromWasm0(ptr4, len4);
    } finally {
        wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} trust_anchor_der
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_experimental_sortie_battleresult_complete_presentation_with_root(presentation_bytes, expected_server_identity, trust_anchor_der, trusted_notary_key) {
    let deferred6_0;
    let deferred6_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(trust_anchor_der, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.verify_experimental_sortie_battleresult_complete_presentation_with_root(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
        var ptr5 = ret[0];
        var len5 = ret[1];
        if (ret[3]) {
            ptr5 = 0; len5 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred6_0 = ptr5;
        deferred6_1 = len5;
        return getStringFromWasm0(ptr5, len5);
    } finally {
        wasm.__wbindgen_free(deferred6_0, deferred6_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_require_info_presentation(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, trusted_notary_key) {
    let deferred13_0;
    let deferred13_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len10 = WASM_VECTOR_LEN;
        const ret = wasm.verify_require_info_presentation(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
        var ptr12 = ret[0];
        var len12 = ret[1];
        if (ret[3]) {
            ptr12 = 0; len12 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred13_0 = ptr12;
        deferred13_1 = len12;
        return getStringFromWasm0(ptr12, len12);
    } finally {
        wasm.__wbindgen_free(deferred13_0, deferred13_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {string} session_authority_key_id
 * @param {Uint8Array} session_authority_public_key_spki
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_require_info_session_extension_presentation(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, session_authority_key_id, session_authority_public_key_spki, trusted_notary_key) {
    let deferred15_0;
    let deferred15_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passStringToWasm0(session_authority_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArray8ToWasm0(session_authority_public_key_spki, wasm.__wbindgen_malloc);
        const len11 = WASM_VECTOR_LEN;
        const ptr12 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len12 = WASM_VECTOR_LEN;
        const ret = wasm.verify_require_info_session_extension_presentation(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11, ptr12, len12);
        var ptr14 = ret[0];
        var len14 = ret[1];
        if (ret[3]) {
            ptr14 = 0; len14 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred15_0 = ptr14;
        deferred15_1 = len14;
        return getStringFromWasm0(ptr14, len14);
    } finally {
        wasm.__wbindgen_free(deferred15_0, deferred15_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_sparse_require_info_presentation(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, trusted_notary_key) {
    let deferred13_0;
    let deferred13_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len10 = WASM_VECTOR_LEN;
        const ret = wasm.verify_sparse_require_info_presentation(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10);
        var ptr12 = ret[0];
        var len12 = ret[1];
        if (ret[3]) {
            ptr12 = 0; len12 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred13_0 = ptr12;
        deferred13_1 = len12;
        return getStringFromWasm0(ptr12, len12);
    } finally {
        wasm.__wbindgen_free(deferred13_0, deferred13_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {string} session_authority_key_id
 * @param {Uint8Array} session_authority_public_key_spki
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_sparse_require_info_session_extension_presentation(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, session_authority_key_id, session_authority_public_key_spki, trusted_notary_key) {
    let deferred15_0;
    let deferred15_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passStringToWasm0(session_authority_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArray8ToWasm0(session_authority_public_key_spki, wasm.__wbindgen_malloc);
        const len11 = WASM_VECTOR_LEN;
        const ptr12 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len12 = WASM_VECTOR_LEN;
        const ret = wasm.verify_sparse_require_info_session_extension_presentation(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11, ptr12, len12);
        var ptr14 = ret[0];
        var len14 = ret[1];
        if (ret[3]) {
            ptr14 = 0; len14 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred15_0 = ptr14;
        deferred15_1 = len14;
        return getStringFromWasm0(ptr14, len14);
    } finally {
        wasm.__wbindgen_free(deferred15_0, deferred15_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {Uint8Array} trust_anchor_der
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_synthetic_require_info_presentation_with_root(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, trust_anchor_der, trusted_notary_key) {
    let deferred14_0;
    let deferred14_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArray8ToWasm0(trust_anchor_der, wasm.__wbindgen_malloc);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len11 = WASM_VECTOR_LEN;
        const ret = wasm.verify_synthetic_require_info_presentation_with_root(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11);
        var ptr13 = ret[0];
        var len13 = ret[1];
        if (ret[3]) {
            ptr13 = 0; len13 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred14_0 = ptr13;
        deferred14_1 = len13;
        return getStringFromWasm0(ptr13, len13);
    } finally {
        wasm.__wbindgen_free(deferred14_0, deferred14_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {string} session_authority_key_id
 * @param {Uint8Array} session_authority_public_key_spki
 * @param {Uint8Array} trust_anchor_der
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_synthetic_require_info_session_extension_presentation_with_root(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, session_authority_key_id, session_authority_public_key_spki, trust_anchor_der, trusted_notary_key) {
    let deferred16_0;
    let deferred16_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passStringToWasm0(session_authority_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArray8ToWasm0(session_authority_public_key_spki, wasm.__wbindgen_malloc);
        const len11 = WASM_VECTOR_LEN;
        const ptr12 = passArray8ToWasm0(trust_anchor_der, wasm.__wbindgen_malloc);
        const len12 = WASM_VECTOR_LEN;
        const ptr13 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len13 = WASM_VECTOR_LEN;
        const ret = wasm.verify_synthetic_require_info_session_extension_presentation_with_root(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11, ptr12, len12, ptr13, len13);
        var ptr15 = ret[0];
        var len15 = ret[1];
        if (ret[3]) {
            ptr15 = 0; len15 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred16_0 = ptr15;
        deferred16_1 = len15;
        return getStringFromWasm0(ptr15, len15);
    } finally {
        wasm.__wbindgen_free(deferred16_0, deferred16_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {Uint8Array} trust_anchor_der
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_synthetic_sparse_require_info_presentation_with_root(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, trust_anchor_der, trusted_notary_key) {
    let deferred14_0;
    let deferred14_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passArray8ToWasm0(trust_anchor_der, wasm.__wbindgen_malloc);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len11 = WASM_VECTOR_LEN;
        const ret = wasm.verify_synthetic_sparse_require_info_presentation_with_root(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11);
        var ptr13 = ret[0];
        var len13 = ret[1];
        if (ret[3]) {
            ptr13 = 0; len13 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred14_0 = ptr13;
        deferred14_1 = len13;
        return getStringFromWasm0(ptr13, len13);
    } finally {
        wasm.__wbindgen_free(deferred14_0, deferred14_1, 1);
    }
}

/**
 * @param {Uint8Array} presentation_bytes
 * @param {string} expected_server_identity
 * @param {Uint8Array} profile_sha256
 * @param {string} verifier_key_id
 * @param {string} notary_key_id
 * @param {string} canonical_user_id
 * @param {string} canonical_device_id
 * @param {Uint8Array} device_challenge
 * @param {Uint8Array} origin_inventory_sha256
 * @param {Uint8Array} target_approval_artifact_sha256
 * @param {string} session_authority_key_id
 * @param {Uint8Array} session_authority_public_key_spki
 * @param {Uint8Array} trust_anchor_der
 * @param {Uint8Array} trusted_notary_key
 * @returns {string}
 */
export function verify_synthetic_sparse_require_info_session_extension_presentation_with_root(presentation_bytes, expected_server_identity, profile_sha256, verifier_key_id, notary_key_id, canonical_user_id, canonical_device_id, device_challenge, origin_inventory_sha256, target_approval_artifact_sha256, session_authority_key_id, session_authority_public_key_spki, trust_anchor_der, trusted_notary_key) {
    let deferred16_0;
    let deferred16_1;
    try {
        const ptr0 = passArray8ToWasm0(presentation_bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(expected_server_identity, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(profile_sha256, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(verifier_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(notary_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(canonical_user_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(canonical_device_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passArray8ToWasm0(device_challenge, wasm.__wbindgen_malloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passArray8ToWasm0(origin_inventory_sha256, wasm.__wbindgen_malloc);
        const len8 = WASM_VECTOR_LEN;
        const ptr9 = passArray8ToWasm0(target_approval_artifact_sha256, wasm.__wbindgen_malloc);
        const len9 = WASM_VECTOR_LEN;
        const ptr10 = passStringToWasm0(session_authority_key_id, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len10 = WASM_VECTOR_LEN;
        const ptr11 = passArray8ToWasm0(session_authority_public_key_spki, wasm.__wbindgen_malloc);
        const len11 = WASM_VECTOR_LEN;
        const ptr12 = passArray8ToWasm0(trust_anchor_der, wasm.__wbindgen_malloc);
        const len12 = WASM_VECTOR_LEN;
        const ptr13 = passArray8ToWasm0(trusted_notary_key, wasm.__wbindgen_malloc);
        const len13 = WASM_VECTOR_LEN;
        const ret = wasm.verify_synthetic_sparse_require_info_session_extension_presentation_with_root(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8, ptr9, len9, ptr10, len10, ptr11, len11, ptr12, len12, ptr13, len13);
        var ptr15 = ret[0];
        var len15 = ret[1];
        if (ret[3]) {
            ptr15 = 0; len15 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred16_0 = ptr15;
        deferred16_1 = len15;
        return getStringFromWasm0(ptr15, len15);
    } finally {
        wasm.__wbindgen_free(deferred16_0, deferred16_1, 1);
    }
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_5d9e815e6fdf150f: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./fusou_tlsn_verifier_bg.js": import0,
    };
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('fusou_tlsn_verifier_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };

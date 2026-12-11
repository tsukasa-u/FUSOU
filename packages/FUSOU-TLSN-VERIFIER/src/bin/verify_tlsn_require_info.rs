use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use fusou_tlsn_verifier::{
    decode_strict_base64url,
    session_context::device_id_commitment,
    tlsn_alpha15::{
        verify_alpha15_presentation_with_trusted_notary_key,
        verify_alpha15_presentation_with_trusted_notary_key_and_trust_anchor,
        RequireInfoDisclosureProfile, SessionExtensionRequireInfoDisclosureProfile,
    },
    ParserLimits,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{env, fs, process};
use uuid::Uuid;

struct Arguments {
    presentation_path: String,
    server_identity: String,
    profile_sha256: [u8; 32],
    origin_inventory_sha256: Option<[u8; 32]>,
    target_approval_artifact_sha256: Option<[u8; 32]>,
    verifier_key_id: String,
    notary_key_id: String,
    canonical_user_id: String,
    canonical_device_id: String,
    expected_session_id: Option<String>,
    device_challenge: [u8; 32],
    notary_key: Vec<u8>,
    trust_anchor_path: Option<String>,
    session_authority_key_id: Option<String>,
    session_authority_public_key_spki: Option<Vec<u8>>,
}

fn usage() -> &'static str {
    "usage: verify_tlsn_require_info --presentation PATH --server-identity HOST --profile-sha256 BASE64URL --verifier-key-id ID --notary-key-id ID --canonical-user-id UUID --canonical-device-id UUID --device-challenge BASE64URL --notary-key-base64url BASE64URL [--origin-inventory-sha256 BASE64URL --target-approval-artifact-sha256 BASE64URL] [--trust-anchor-der PATH] [--session-authority-key-id ID --session-authority-public-key-spki-base64url BASE64URL --expected-session-id UUID]"
}

fn required_value<I>(arguments: &mut I, flag: &str) -> Result<String, String>
where
    I: Iterator<Item = String>,
{
    arguments
        .next()
        .ok_or_else(|| format!("missing value for {flag}\n{}", usage()))
}

fn fixed_base64<const N: usize>(value: &str, label: &str) -> Result<[u8; N], String> {
    let bytes = decode_strict_base64url(value).map_err(|error| format!("{label}: {error}"))?;
    bytes
        .try_into()
        .map_err(|_| format!("{label} must decode to exactly {N} bytes"))
}

fn canonical_session_id(value: &str) -> Result<String, String> {
    let session_id = Uuid::parse_str(value)
        .map_err(|_| "--expected-session-id must be a canonical UUIDv4".to_owned())?;
    if session_id.get_version_num() != 4 || session_id.to_string() != value {
        return Err("--expected-session-id must be a canonical UUIDv4".to_owned());
    }
    Ok(value.to_owned())
}

fn validate_session_device_binding(
    grant_session_id: &str,
    grant_device_commitment: &[u8; 32],
    grant_device_challenge: &[u8; 32],
    expected_session_id: &str,
    canonical_device_id: &str,
    device_challenge: &[u8; 32],
) -> Result<(), String> {
    let expected_device_commitment =
        device_id_commitment(canonical_device_id).map_err(|error| error.to_string())?;
    if grant_session_id != expected_session_id
        || grant_device_commitment != &expected_device_commitment
        || grant_device_challenge != device_challenge
    {
        return Err(
            "Notary session context does not match the authorized device challenge".to_owned(),
        );
    }
    Ok(())
}

fn parse_arguments() -> Result<Arguments, String> {
    let mut arguments = env::args().skip(1);
    let mut presentation_path = None;
    let mut server_identity = None;
    let mut profile_sha256 = None;
    let mut origin_inventory_sha256 = None;
    let mut target_approval_artifact_sha256 = None;
    let mut verifier_key_id = None;
    let mut notary_key_id = None;
    let mut canonical_user_id = None;
    let mut canonical_device_id = None;
    let mut expected_session_id = None;
    let mut device_challenge = None;
    let mut notary_key = None;
    let mut trust_anchor_path = None;
    let mut session_authority_key_id = None;
    let mut session_authority_public_key_spki = None;
    while let Some(flag) = arguments.next() {
        if flag == "--help" {
            println!("{}", usage());
            process::exit(0);
        }
        let value = required_value(&mut arguments, &flag)?;
        match flag.as_str() {
            "--presentation" => presentation_path = Some(value),
            "--server-identity" => server_identity = Some(value),
            "--profile-sha256" => profile_sha256 = Some(fixed_base64(&value, "profile SHA-256")?),
            "--origin-inventory-sha256" => {
                origin_inventory_sha256 = Some(fixed_base64(&value, "Origin inventory SHA-256")?)
            }
            "--target-approval-artifact-sha256" => {
                target_approval_artifact_sha256 =
                    Some(fixed_base64(&value, "Target Approval artifact SHA-256")?)
            }
            "--verifier-key-id" => verifier_key_id = Some(value),
            "--notary-key-id" => notary_key_id = Some(value),
            "--canonical-user-id" => canonical_user_id = Some(value),
            "--canonical-device-id" => canonical_device_id = Some(value),
            "--expected-session-id" => expected_session_id = Some(canonical_session_id(&value)?),
            "--device-challenge" => {
                device_challenge = Some(fixed_base64(&value, "device challenge")?)
            }
            "--notary-key-base64url" => {
                notary_key = Some(
                    decode_strict_base64url(&value)
                        .map_err(|error| format!("Notary key: {error}"))?,
                )
            }
            "--trust-anchor-der" => trust_anchor_path = Some(value),
            "--session-authority-key-id" => session_authority_key_id = Some(value),
            "--session-authority-public-key-spki-base64url" => {
                session_authority_public_key_spki = Some(
                    decode_strict_base64url(&value)
                        .map_err(|error| format!("Session Authority public key: {error}"))?,
                )
            }
            _ => return Err(format!("unknown argument: {flag}\n{}", usage())),
        }
    }
    if session_authority_key_id.is_some() != session_authority_public_key_spki.is_some() {
        return Err(
            "--session-authority-key-id and --session-authority-public-key-spki-base64url must be supplied together"
                .to_owned(),
        );
    }
    if session_authority_key_id.is_some() != expected_session_id.is_some() {
        return Err(
            "--expected-session-id must be supplied with Session Authority verification options"
                .to_owned(),
        );
    }
    if origin_inventory_sha256.is_some() != target_approval_artifact_sha256.is_some() {
        return Err(
            "--origin-inventory-sha256 and --target-approval-artifact-sha256 must be supplied together"
                .to_owned(),
        );
    }
    Ok(Arguments {
        presentation_path: presentation_path
            .ok_or_else(|| format!("missing --presentation\n{}", usage()))?,
        server_identity: server_identity
            .ok_or_else(|| format!("missing --server-identity\n{}", usage()))?,
        profile_sha256: profile_sha256
            .ok_or_else(|| format!("missing --profile-sha256\n{}", usage()))?,
        origin_inventory_sha256,
        target_approval_artifact_sha256,
        verifier_key_id: verifier_key_id
            .ok_or_else(|| format!("missing --verifier-key-id\n{}", usage()))?,
        notary_key_id: notary_key_id
            .ok_or_else(|| format!("missing --notary-key-id\n{}", usage()))?,
        canonical_user_id: canonical_user_id
            .ok_or_else(|| format!("missing --canonical-user-id\n{}", usage()))?,
        canonical_device_id: canonical_device_id
            .ok_or_else(|| format!("missing --canonical-device-id\n{}", usage()))?,
        expected_session_id,
        device_challenge: device_challenge
            .ok_or_else(|| format!("missing --device-challenge\n{}", usage()))?,
        notary_key: notary_key
            .ok_or_else(|| format!("missing --notary-key-base64url\n{}", usage()))?,
        trust_anchor_path,
        session_authority_key_id,
        session_authority_public_key_spki,
    })
}

fn run() -> Result<(), String> {
    let arguments = parse_arguments()?;
    let presentation = fs::read(&arguments.presentation_path)
        .map_err(|error| format!("read Presentation: {error}"))?;
    let presentation_sha256: [u8; 32] = Sha256::digest(&presentation).into();
    let transcript = if let Some(path) = arguments.trust_anchor_path.as_deref() {
        let trust_anchor = fs::read(path).map_err(|error| format!("read trust anchor: {error}"))?;
        verify_alpha15_presentation_with_trusted_notary_key_and_trust_anchor(
            &presentation,
            &trust_anchor,
            &arguments.notary_key,
        )
        .map_err(|error| error.to_string())?
    } else {
        verify_alpha15_presentation_with_trusted_notary_key(&presentation, &arguments.notary_key)
            .map_err(|error| error.to_string())?
    };
    let authenticated = match (
        arguments.session_authority_key_id.as_deref(),
        arguments.session_authority_public_key_spki.as_deref(),
    ) {
        (Some(key_id), Some(public_key_spki)) => {
            let profile =
                SessionExtensionRequireInfoDisclosureProfile::from_server_identity_and_session_authority(
                    &arguments.server_identity,
                    key_id,
                    public_key_spki,
                )
                .map_err(|error| error.to_string())?;
            transcript.verify_require_info_with_session_extension(
                &profile,
                &ParserLimits::default(),
            )
        }
        (None, None) => {
            let profile = RequireInfoDisclosureProfile::from_server_identity(
                &arguments.server_identity,
            )
            .map_err(|error| error.to_string())?;
            transcript.verify_require_info(&profile, &ParserLimits::default())
        }
        _ => unreachable!("Session Authority arguments are paired during parsing"),
    }
    .map_err(|error| error.to_string())?;
    if let Some(session_context) = authenticated.session_context() {
        let expected_session_id = arguments
            .expected_session_id
            .as_deref()
            .expect("Session Authority options require an expected Session ID");
        validate_session_device_binding(
            session_context.grant.session_id(),
            session_context.grant.device_id_sha256(),
            session_context.grant.device_challenge(),
            expected_session_id,
            &arguments.canonical_device_id,
            &arguments.device_challenge,
        )?;
    } else if arguments.expected_session_id.is_some() {
        return Err("verified Notary session context is missing".to_owned());
    }
    let result = authenticated
        .into_verifier_result(
            arguments.profile_sha256,
            arguments.verifier_key_id,
            arguments.notary_key_id,
            arguments.canonical_user_id,
            arguments.canonical_device_id,
            arguments.device_challenge,
            presentation_sha256,
            arguments.origin_inventory_sha256,
            arguments.target_approval_artifact_sha256,
            [0; 64],
        )
        .map_err(|error| error.to_string())?;
    let unsigned_result_canonical_json = result
        .canonical_json()
        .map_err(|error| error.to_string())?;
    let unsigned_result: serde_json::Value =
        serde_json::from_str(&unsigned_result_canonical_json)
            .map_err(|error| format!("serialize unsigned Result: {error}"))?;
    let output = json!({
        "status": "VERIFIED",
        "verification": "REAL_ALPHA15_FUSOU_REQUIRE_INFO",
        "server_identity": &result.server_identity,
        "tlsn_attestation_id": URL_SAFE_NO_PAD.encode(&result.tlsn_attestation_id),
        "notary_key_sha256": URL_SAFE_NO_PAD.encode(transcript.notary_key_sha256()),
        "verified_member_id": &result.verified_member_id,
        "attestation_session_id": result.attestation_session_id.to_string(),
        "binding_value": &result.binding_value,
        "request_transcript_sha256": URL_SAFE_NO_PAD.encode(result.request_transcript_sha256),
        "response_transcript_sha256": URL_SAFE_NO_PAD.encode(result.response_transcript_sha256),
        "unsigned_result": unsigned_result,
        "unsigned_result_canonical_json": unsigned_result_canonical_json,
        "signing_bytes": URL_SAFE_NO_PAD.encode(result.signing_bytes().map_err(|error| error.to_string())?),
    });
    println!(
        "{}",
        serde_json::to_string(&output).map_err(|error| error.to_string())?
    );
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("[verify_tlsn_require_info] {error}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEVICE_ID: &str = "11111111-1111-4111-8111-111111111111";

    #[test]
    fn session_context_binding_rejects_mismatched_session_device_or_challenge() {
        let commitment = device_id_commitment(DEVICE_ID).unwrap();
        let challenge = [0x33; 32];
        let session_id = "123e4567-e89b-42d3-a456-426614174000";
        assert_eq!(
            validate_session_device_binding(
                session_id,
                &commitment,
                &challenge,
                session_id,
                DEVICE_ID,
                &challenge,
            ),
            Ok(())
        );
        assert!(validate_session_device_binding(
            session_id,
            &commitment,
            &challenge,
            "123e4567-e89b-42d3-a456-426614174001",
            DEVICE_ID,
            &challenge,
        )
        .is_err());
        assert!(validate_session_device_binding(
            session_id,
            &commitment,
            &challenge,
            session_id,
            "33333333-3333-4333-8333-333333333333",
            &challenge,
        )
        .is_err());
        assert!(validate_session_device_binding(
            session_id,
            &commitment,
            &challenge,
            session_id,
            DEVICE_ID,
            &[0x34; 32],
        )
        .is_err());
    }
}

use crate::{
    parse_require_info_request_source, parse_require_info_request_sparse_source,
    parse_require_info_response_source, parse_require_info_response_sparse_source,
    parse_sortie_battleresult_response,
    session_context::{
        verify_authenticated_presentation_extensions, SessionContextError, VerifiedSessionContext,
    },
    sha256, validate_require_info_request_headerless_source,
    validate_require_info_request_headerless_sparse_source, validate_server_identity,
    validate_sortie_battleresult_request, verify_transcript_digest, AuthenticatedByteSource,
    ParsedBinding, ParserLimits, RevealedRange, VerifierError, MAX_ATTESTATION_ID_BYTES,
    PROFILE_ID, REQUIRE_INFO_TARGET, SORTIE_BATTLERESULT_TARGET,
};
use std::{io::Cursor, ops::Range};
use thiserror::Error;
use tlsn_attestation::{presentation::Presentation, CryptoProvider};

pub const SELECTED_REVISION: &str = "refs/tags/v0.1.0-alpha.15";
pub const SELECTED_COMMIT: &str = "47aee45b53e06648c1b2ad3689b367b8c923fdec";
pub const PRESENTATION_VERIFY_ENTRY_POINT: &str =
    "presentation.verify(&CryptoProvider::default())?.attestation.header.id.0";
pub const UPSTREAM_PRESENTATION_TYPE: &str = "tlsn_attestation::Presentation";
pub const SESSION_EXTENSION_PROFILE_ID: &str = crate::SESSION_EXTENSION_PROFILE_ID;
pub const SPARSE_SESSION_EXTENSION_PROFILE_ID: &str = crate::SPARSE_SESSION_EXTENSION_PROFILE_ID;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum Alpha15AdapterError {
    #[error("alpha.15 Presentation decoding failed: {0}")]
    PresentationDecode(String),
    #[error("alpha.15 Presentation verification failed: {0}")]
    PresentationVerification(String),
    #[error("alpha.15 Presentation does not disclose an authenticated server identity")]
    MissingServerIdentity,
    #[error("alpha.15 Presentation does not disclose an authenticated transcript")]
    MissingTranscript,
    #[error("verified alpha.15 output is invalid: {0}")]
    InvalidVerifiedOutput(&'static str),
    #[error("authenticated server identity is not in the trusted allowlist")]
    ServerIdentityNotAllowlisted,
    #[error("alpha.15 Presentation Notary key is not in the trusted registry")]
    NotaryKeyNotAllowlisted,
    #[error("alpha.15 trust anchor is invalid: {0}")]
    TrustAnchor(String),
    #[error("authenticated transcript is not covered by the FUSOU disclosure profile: {0}")]
    DisclosureProfileViolation(&'static str),
    #[error("Session Authority/Notary session context is invalid: {0}")]
    SessionContext(String),
    #[error(transparent)]
    Parser(#[from] VerifierError),
}

pub type Result<T> = std::result::Result<T, Alpha15AdapterError>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequireInfoDisclosureProfile {
    server_identity: String,
}

impl RequireInfoDisclosureProfile {
    pub const ID: &'static str = PROFILE_ID;
    pub const TARGET: &'static str = REQUIRE_INFO_TARGET;

    pub fn id(&self) -> &'static str {
        Self::ID
    }

    pub fn server_identity(&self) -> &str {
        &self.server_identity
    }

    pub fn from_server_identity(server_identity: &str) -> Result<Self> {
        validate_server_identity(server_identity)?;
        Ok(Self {
            server_identity: server_identity.to_owned(),
        })
    }

    #[allow(dead_code)]
    pub(crate) fn from_configured_allowlist(server_identity: &str) -> Result<Self> {
        const CONFIGURED_SERVER_IDENTITIES: &[&str] = &[];
        if !CONFIGURED_SERVER_IDENTITIES.contains(&server_identity) {
            return Err(Alpha15AdapterError::ServerIdentityNotAllowlisted);
        }
        validate_server_identity(server_identity)?;
        Ok(Self {
            server_identity: server_identity.to_owned(),
        })
    }

    #[cfg(test)]
    pub(crate) fn for_mock_tlsn_verification(server_identity: &str) -> Result<Self> {
        validate_server_identity(server_identity)?;
        Ok(Self {
            server_identity: server_identity.to_owned(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExperimentalSortieBattleResultProfile {
    server_identity: String,
}

impl ExperimentalSortieBattleResultProfile {
    pub const ID: &'static str = "fusou-sortie-battleresult-complete-local-v1";
    pub const TARGET: &'static str = SORTIE_BATTLERESULT_TARGET;

    pub fn from_server_identity(server_identity: &str) -> Result<Self> {
        validate_server_identity(server_identity)?;
        Ok(Self {
            server_identity: server_identity.to_owned(),
        })
    }

    pub fn server_identity(&self) -> &str {
        &self.server_identity
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SparseRequireInfoDisclosureProfile {
    server_identity: String,
}

impl SparseRequireInfoDisclosureProfile {
    pub const ID: &'static str = "fusou-require-info-v2-sparse";
    pub const VERSION: u16 = 2;
    pub const DISCLOSURE_MODE: &'static str = "sparse";
    pub const TARGET: &'static str = REQUIRE_INFO_TARGET;

    pub fn id(&self) -> &'static str {
        Self::ID
    }

    pub fn version(&self) -> u16 {
        Self::VERSION
    }

    pub fn disclosure_mode(&self) -> &'static str {
        Self::DISCLOSURE_MODE
    }

    pub fn server_identity(&self) -> &str {
        &self.server_identity
    }

    pub fn from_server_identity(server_identity: &str) -> Result<Self> {
        validate_server_identity(server_identity)?;
        Ok(Self {
            server_identity: server_identity.to_owned(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionExtensionRequireInfoDisclosureProfile {
    server_identity: String,
    session_authority_key_id: String,
    session_authority_public_key_spki: Vec<u8>,
}

impl SessionExtensionRequireInfoDisclosureProfile {
    pub fn from_server_identity_and_session_authority(
        server_identity: &str,
        session_authority_key_id: &str,
        session_authority_public_key_spki: &[u8],
    ) -> Result<Self> {
        validate_server_identity(server_identity)?;
        if session_authority_key_id.is_empty()
            || session_authority_key_id.len() > 64
            || !session_authority_key_id.bytes().all(|byte| {
                byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')
            })
            || session_authority_public_key_spki.len() != 44
            || session_authority_public_key_spki[..12]
                != *b"\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00"
        {
            return Err(Alpha15AdapterError::SessionContext(
                "Session Authority pin is invalid".to_owned(),
            ));
        }
        Ok(Self {
            server_identity: server_identity.to_owned(),
            session_authority_key_id: session_authority_key_id.to_owned(),
            session_authority_public_key_spki: session_authority_public_key_spki.to_vec(),
        })
    }

    pub fn server_identity(&self) -> &str {
        &self.server_identity
    }
}

#[derive(Debug, Clone)]
enum AuthenticatedTranscriptStorage {
    Owned {
        sent: Vec<u8>,
        received: Vec<u8>,
    },
    Sparse {
        #[cfg(test)]
        transcript: tlsn_core::transcript::PartialTranscript,
        sent_len: usize,
        sent: Vec<u8>,
        received_len: usize,
        received: Vec<u8>,
    },
}

#[derive(Debug, Clone)]
pub struct AuthenticatedTranscript {
    server_identity: String,
    attestation_id: [u8; MAX_ATTESTATION_ID_BYTES],
    notary_key_sha256: [u8; 32],
    transcript: AuthenticatedTranscriptStorage,
    extensions: Vec<tlsn_attestation::Extension>,
    sent_digest: Option<[u8; 32]>,
    sent_ranges: Vec<Range<usize>>,
    received_digest: Option<[u8; 32]>,
    received_ranges: Vec<Range<usize>>,
}

/// Output produced by the verified alpha.15 adapter.
///
/// Its fields are intentionally not constructible or mutable outside this
/// crate. This type is not itself a signed Result.
///
/// ```compile_fail
/// use fusou_tlsn_verifier::tlsn_alpha15::AuthenticatedRequireInfo;
///
/// let _ = AuthenticatedRequireInfo {
///     verified_member_id: String::new(),
///     ..todo!()
/// };
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthenticatedRequireInfo {
    pub(crate) profile_id: String,
    pub(crate) verified_member_id: String,
    pub(crate) binding: ParsedBinding,
    pub(crate) session_context: Option<VerifiedSessionContext>,
    pub(crate) server_identity: String,
    pub(crate) attestation_id: [u8; MAX_ATTESTATION_ID_BYTES],
    pub(crate) request_transcript_sha256: Option<[u8; 32]>,
    pub(crate) response_transcript_sha256: Option<[u8; 32]>,
    pub(crate) request_transcript_size: u64,
    pub(crate) response_transcript_size: u64,
    pub(crate) revealed_request_ranges: Vec<RevealedRange>,
    pub(crate) revealed_response_ranges: Vec<RevealedRange>,
}

impl AuthenticatedRequireInfo {
    pub fn profile_id(&self) -> &str {
        &self.profile_id
    }

    pub fn verified_member_id(&self) -> &str {
        &self.verified_member_id
    }

    pub fn binding(&self) -> &ParsedBinding {
        &self.binding
    }

    pub fn session_context(&self) -> Option<&VerifiedSessionContext> {
        self.session_context.as_ref()
    }

    pub fn server_identity(&self) -> &str {
        &self.server_identity
    }

    pub fn attestation_id(&self) -> &[u8; MAX_ATTESTATION_ID_BYTES] {
        &self.attestation_id
    }

    pub fn request_transcript_sha256(&self) -> Option<&[u8; 32]> {
        self.request_transcript_sha256.as_ref()
    }

    pub fn response_transcript_sha256(&self) -> Option<&[u8; 32]> {
        self.response_transcript_sha256.as_ref()
    }

    pub const fn request_transcript_size(&self) -> u64 {
        self.request_transcript_size
    }

    pub const fn response_transcript_size(&self) -> u64 {
        self.response_transcript_size
    }

    pub fn revealed_request_ranges(&self) -> &[RevealedRange] {
        &self.revealed_request_ranges
    }

    pub fn revealed_response_ranges(&self) -> &[RevealedRange] {
        &self.revealed_response_ranges
    }

    /// Constructs a Result object using the caller-supplied signature bytes.
    ///
    /// This method neither signs nor verifies the Result. Callers must perform
    /// signature generation and verification through the appropriate authority.
    pub fn into_verifier_result(
        self,
        profile_sha256: [u8; 32],
        verifier_key_id: String,
        notary_key_id: String,
        canonical_user_id: String,
        canonical_device_id: String,
        device_challenge: [u8; 32],
        presentation_sha256: [u8; 32],
        origin_inventory_sha256: Option<[u8; 32]>,
        target_approval_artifact_sha256: Option<[u8; 32]>,
        signature: [u8; 64],
    ) -> Result<crate::VerifierResult> {
        let request_transcript_sha256 = self.request_transcript_sha256.ok_or(
            Alpha15AdapterError::DisclosureProfileViolation(
                "full request transcript digest is unavailable for sparse disclosure",
            ),
        )?;
        let response_transcript_sha256 = self.response_transcript_sha256.ok_or(
            Alpha15AdapterError::DisclosureProfileViolation(
                "full response transcript digest is unavailable for sparse disclosure",
            ),
        )?;
        let result = crate::VerifierResult {
            version: 2,
            profile_id: self.profile_id,
            profile_sha256,
            issuer: crate::ISSUER.to_owned(),
            proof_purpose: crate::PROOF_PURPOSE.to_owned(),
            canonical_user_id,
            canonical_device_id,
            device_challenge,
            verified_member_id: self.verified_member_id,
            attestation_session_id: self.binding.session_id,
            binding_nonce: self.binding.binding_nonce,
            binding_value: self.binding.value,
            verifier_key_id,
            notary_key_id,
            tlsn_attestation_id: self.attestation_id.to_vec(),
            presentation_sha256,
            server_identity: self.server_identity,
            origin_inventory_sha256,
            target_approval_artifact_sha256,
            request_transcript_size: self.request_transcript_size,
            request_transcript_sha256,
            response_transcript_size: self.response_transcript_size,
            response_transcript_sha256,
            revealed_request_ranges: self.revealed_request_ranges,
            revealed_response_ranges: self.revealed_response_ranges,
            signature,
        };
        result.validate().map_err(Alpha15AdapterError::Parser)?;
        Ok(result)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthenticatedSortieBattleResult {
    profile_id: String,
    api_win_rank: String,
    server_identity: String,
    attestation_id: [u8; MAX_ATTESTATION_ID_BYTES],
    notary_key_sha256: [u8; 32],
    request_transcript_sha256: [u8; 32],
    response_transcript_sha256: [u8; 32],
    request_transcript_size: u64,
    response_transcript_size: u64,
}

impl AuthenticatedSortieBattleResult {
    pub fn profile_id(&self) -> &str {
        &self.profile_id
    }

    pub fn api_win_rank(&self) -> &str {
        &self.api_win_rank
    }

    pub fn server_identity(&self) -> &str {
        &self.server_identity
    }

    pub fn attestation_id(&self) -> &[u8; MAX_ATTESTATION_ID_BYTES] {
        &self.attestation_id
    }

    pub fn notary_key_sha256(&self) -> &[u8; 32] {
        &self.notary_key_sha256
    }

    pub fn request_transcript_sha256(&self) -> &[u8; 32] {
        &self.request_transcript_sha256
    }

    pub fn response_transcript_sha256(&self) -> &[u8; 32] {
        &self.response_transcript_sha256
    }

    pub const fn request_transcript_size(&self) -> u64 {
        self.request_transcript_size
    }

    pub const fn response_transcript_size(&self) -> u64 {
        self.response_transcript_size
    }
}

#[allow(dead_code)]
#[derive(Debug)]
pub(crate) struct Alpha15VerifiedOutput {
    pub(crate) server_identity: String,
    pub(crate) attestation_id: [u8; MAX_ATTESTATION_ID_BYTES],
    pub(crate) notary_key_sha256: [u8; 32],
    pub(crate) sent_transcript: Vec<u8>,
    pub(crate) sent_digest: [u8; 32],
    pub(crate) sent_ranges: Vec<RevealedRange>,
    pub(crate) received_transcript: Vec<u8>,
    pub(crate) received_digest: [u8; 32],
    pub(crate) received_ranges: Vec<RevealedRange>,
}

impl AuthenticatedTranscript {
    #[allow(dead_code)]
    fn from_verified_alpha15(output: Alpha15VerifiedOutput) -> Result<Self> {
        if output.attestation_id.len() != MAX_ATTESTATION_ID_BYTES {
            return Err(Alpha15AdapterError::InvalidVerifiedOutput(
                "attestation ID must be exactly 16 bytes",
            ));
        }
        validate_server_identity(&output.server_identity)?;
        validate_authenticated_direction(
            &output.sent_transcript,
            output.sent_digest,
            &output.sent_ranges,
        )?;
        validate_authenticated_direction(
            &output.received_transcript,
            output.received_digest,
            &output.received_ranges,
        )?;
        Self::from_verified_alpha15_parts(
            output.server_identity,
            output.attestation_id,
            output.notary_key_sha256,
            output.sent_transcript,
            output.sent_digest,
            revealed_range_metadata(&output.sent_ranges)?,
            output.received_transcript,
            output.received_digest,
            revealed_range_metadata(&output.received_ranges)?,
        )
    }

    fn from_verified_alpha15_parts(
        server_identity: String,
        attestation_id: [u8; MAX_ATTESTATION_ID_BYTES],
        notary_key_sha256: [u8; 32],
        sent_transcript: Vec<u8>,
        sent_digest: [u8; 32],
        sent_ranges: Vec<Range<usize>>,
        received_transcript: Vec<u8>,
        received_digest: [u8; 32],
        received_ranges: Vec<Range<usize>>,
    ) -> Result<Self> {
        if attestation_id.len() != MAX_ATTESTATION_ID_BYTES {
            return Err(Alpha15AdapterError::InvalidVerifiedOutput(
                "attestation ID must be exactly 16 bytes",
            ));
        }
        validate_server_identity(&server_identity)?;
        validate_authenticated_direction_metadata(&sent_transcript, sent_digest, &sent_ranges)?;
        validate_authenticated_direction_metadata(
            &received_transcript,
            received_digest,
            &received_ranges,
        )?;
        Ok(Self {
            server_identity,
            attestation_id,
            notary_key_sha256,
            transcript: AuthenticatedTranscriptStorage::Owned {
                sent: sent_transcript,
                received: received_transcript,
            },
            extensions: Vec::new(),
            sent_digest: Some(sent_digest),
            sent_ranges,
            received_digest: Some(received_digest),
            received_ranges,
        })
    }

    fn from_verified_alpha15_partial(
        server_identity: String,
        attestation_id: [u8; MAX_ATTESTATION_ID_BYTES],
        notary_key_sha256: [u8; 32],
        transcript: tlsn_core::transcript::PartialTranscript,
    ) -> Result<Self> {
        Self::from_verified_alpha15_partial_with_extensions(
            server_identity,
            attestation_id,
            notary_key_sha256,
            transcript,
            Vec::new(),
        )
    }

    fn from_verified_alpha15_partial_with_extensions(
        server_identity: String,
        attestation_id: [u8; MAX_ATTESTATION_ID_BYTES],
        notary_key_sha256: [u8; 32],
        transcript: tlsn_core::transcript::PartialTranscript,
        extensions: Vec<tlsn_attestation::Extension>,
    ) -> Result<Self> {
        if attestation_id.len() != MAX_ATTESTATION_ID_BYTES {
            return Err(Alpha15AdapterError::InvalidVerifiedOutput(
                "attestation ID must be exactly 16 bytes",
            ));
        }
        validate_server_identity(&server_identity)?;
        let sent_len = transcript.len_sent();
        let received_len = transcript.len_received();
        let sent_metadata = AuthenticatedByteSource::from_partial(
            &transcript,
            tlsn_core::transcript::Direction::Sent,
        )?;
        let received_metadata = AuthenticatedByteSource::from_partial(
            &transcript,
            tlsn_core::transcript::Direction::Received,
        )?;
        let sent_ranges = sent_metadata.ranges();
        let received_ranges = received_metadata.ranges();
        let sent: Vec<u8> = transcript
            .iter(tlsn_core::transcript::Direction::Sent)
            .collect();
        let received: Vec<u8> = transcript
            .iter(tlsn_core::transcript::Direction::Received)
            .collect();
        let sent_source = AuthenticatedByteSource::from_packed(&sent, sent_len, &sent_ranges)?;
        let received_source =
            AuthenticatedByteSource::from_packed(&received, received_len, &received_ranges)?;
        let sent_digest = complete_transcript_digest(&sent_source)?;
        let received_digest = complete_transcript_digest(&received_source)?;
        Ok(Self {
            server_identity,
            attestation_id,
            notary_key_sha256,
            transcript: AuthenticatedTranscriptStorage::Sparse {
                #[cfg(test)]
                transcript,
                sent_len,
                sent,
                received_len,
                received,
            },
            extensions,
            sent_digest,
            sent_ranges,
            received_digest,
            received_ranges,
        })
    }

    fn source(&self, sent: bool) -> Result<AuthenticatedByteSource<'_>> {
        match (&self.transcript, sent) {
            (AuthenticatedTranscriptStorage::Owned { sent, .. }, true) => {
                Ok(AuthenticatedByteSource::new(sent, &self.sent_ranges)?)
            }
            (AuthenticatedTranscriptStorage::Owned { received, .. }, false) => Ok(
                AuthenticatedByteSource::new(received, &self.received_ranges)?,
            ),
            (AuthenticatedTranscriptStorage::Sparse { sent_len, sent, .. }, true) => Ok(
                AuthenticatedByteSource::from_packed(sent, *sent_len, &self.sent_ranges)?,
            ),
            (
                AuthenticatedTranscriptStorage::Sparse {
                    received_len,
                    received,
                    ..
                },
                false,
            ) => Ok(AuthenticatedByteSource::from_packed(
                received,
                *received_len,
                &self.received_ranges,
            )?),
        }
    }

    fn revealed_ranges(&self, sent: bool) -> Vec<RevealedRange> {
        let source = self
            .source(sent)
            .expect("authenticated transcript range metadata was validated at construction");
        source
            .ranges()
            .iter()
            .map(|range| RevealedRange {
                start: range.start as u64,
                length: range.len() as u64,
                bytes: source
                    .read(range.clone())
                    .expect("authenticated range metadata was validated at construction"),
            })
            .collect()
    }

    pub fn server_identity(&self) -> &str {
        &self.server_identity
    }

    pub fn attestation_id(&self) -> &[u8; MAX_ATTESTATION_ID_BYTES] {
        &self.attestation_id
    }

    pub fn notary_key_sha256(&self) -> &[u8; 32] {
        &self.notary_key_sha256
    }

    pub fn request_transcript_sha256(&self) -> Option<&[u8; 32]> {
        self.sent_digest.as_ref()
    }

    pub fn request_transcript_size(&self) -> usize {
        self.source(true)
            .expect("authenticated transcript range metadata was validated at construction")
            .len()
    }

    pub fn response_transcript_sha256(&self) -> Option<&[u8; 32]> {
        self.received_digest.as_ref()
    }

    pub fn response_transcript_size(&self) -> usize {
        self.source(false)
            .expect("authenticated transcript range metadata was validated at construction")
            .len()
    }

    pub fn revealed_request_ranges(&self) -> Vec<RevealedRange> {
        self.revealed_ranges(true)
    }

    pub fn revealed_response_ranges(&self) -> Vec<RevealedRange> {
        self.revealed_ranges(false)
    }

    pub fn verify_require_info(
        &self,
        profile: &RequireInfoDisclosureProfile,
        limits: &ParserLimits,
    ) -> Result<AuthenticatedRequireInfo> {
        if self.server_identity != profile.server_identity {
            return Err(Alpha15AdapterError::ServerIdentityNotAllowlisted);
        }
        let request_source = self.source(true)?;
        let request =
            parse_require_info_request_source(&request_source, &self.server_identity, limits)
                .map_err(Alpha15AdapterError::Parser)?;
        let response_source = self.source(false)?;
        let response = parse_require_info_response_source(&response_source, limits)
            .map_err(Alpha15AdapterError::Parser)?;
        Ok(AuthenticatedRequireInfo {
            profile_id: PROFILE_ID.to_owned(),
            verified_member_id: response.verified_member_id,
            binding: request.binding,
            session_context: None,
            server_identity: self.server_identity.clone(),
            attestation_id: self.attestation_id,
            request_transcript_sha256: self.sent_digest,
            response_transcript_sha256: self.received_digest,
            request_transcript_size: request_source.len() as u64,
            response_transcript_size: response_source.len() as u64,
            revealed_request_ranges: self.revealed_ranges(true),
            revealed_response_ranges: self.revealed_ranges(false),
        })
    }

    pub fn verify_require_info_sparse(
        &self,
        profile: &SparseRequireInfoDisclosureProfile,
        limits: &ParserLimits,
    ) -> Result<AuthenticatedRequireInfo> {
        if self.server_identity != profile.server_identity {
            return Err(Alpha15AdapterError::ServerIdentityNotAllowlisted);
        }
        let request_source = self.source(true)?;
        let request = parse_require_info_request_sparse_source(
            &request_source,
            &self.server_identity,
            limits,
        )
        .map_err(Alpha15AdapterError::Parser)?;
        let response_source = self.source(false)?;
        let response = parse_require_info_response_sparse_source(&response_source, limits)
            .map_err(Alpha15AdapterError::Parser)?;
        Ok(AuthenticatedRequireInfo {
                profile_id: SparseRequireInfoDisclosureProfile::ID.to_owned(),
                verified_member_id: response.verified_member_id,
                binding: request.binding,
                session_context: None,
                server_identity: self.server_identity.clone(),
            attestation_id: self.attestation_id,
            request_transcript_sha256: self.sent_digest,
            response_transcript_sha256: self.received_digest,
            request_transcript_size: request_source.len() as u64,
            response_transcript_size: response_source.len() as u64,
            revealed_request_ranges: self.revealed_ranges(true),
            revealed_response_ranges: self.revealed_ranges(false),
        })
    }

    pub fn verify_experimental_sortie_battleresult_complete(
        &self,
        profile: &ExperimentalSortieBattleResultProfile,
        limits: &ParserLimits,
    ) -> Result<AuthenticatedSortieBattleResult> {
        if self.server_identity != profile.server_identity {
            return Err(Alpha15AdapterError::ServerIdentityNotAllowlisted);
        }
        let request_source = self.source(true)?;
        let response_source = self.source(false)?;
        if !source_covers_full_range(&request_source) || !source_covers_full_range(&response_source)
        {
            return Err(Alpha15AdapterError::DisclosureProfileViolation(
                "local sortie battleresult profile requires complete request and response",
            ));
        }
        let request = request_source.read(0..request_source.len())?;
        validate_sortie_battleresult_request(&request, &self.server_identity, limits)
            .map_err(Alpha15AdapterError::Parser)?;
        let response = response_source.read(0..response_source.len())?;
        let parsed = parse_sortie_battleresult_response(&response, limits)
            .map_err(Alpha15AdapterError::Parser)?;
        let request_transcript_sha256 =
            self.sent_digest
                .ok_or(Alpha15AdapterError::DisclosureProfileViolation(
                    "complete request transcript digest is unavailable",
                ))?;
        let response_transcript_sha256 =
            self.received_digest
                .ok_or(Alpha15AdapterError::DisclosureProfileViolation(
                    "complete response transcript digest is unavailable",
                ))?;
        Ok(AuthenticatedSortieBattleResult {
            profile_id: ExperimentalSortieBattleResultProfile::ID.to_owned(),
            api_win_rank: parsed.api_win_rank,
            server_identity: self.server_identity.clone(),
            attestation_id: self.attestation_id,
            notary_key_sha256: self.notary_key_sha256,
            request_transcript_sha256,
            response_transcript_sha256,
            request_transcript_size: request_source.len() as u64,
            response_transcript_size: response_source.len() as u64,
        })
    }

    pub fn verify_require_info_with_session_extension(
        &self,
        profile: &SessionExtensionRequireInfoDisclosureProfile,
        limits: &ParserLimits,
    ) -> Result<AuthenticatedRequireInfo> {
        self.verify_require_info_session_extension(profile, limits, false)
    }

    pub fn verify_require_info_sparse_with_session_extension(
        &self,
        profile: &SessionExtensionRequireInfoDisclosureProfile,
        limits: &ParserLimits,
    ) -> Result<AuthenticatedRequireInfo> {
        self.verify_require_info_session_extension(profile, limits, true)
    }

    fn verify_require_info_session_extension(
        &self,
        profile: &SessionExtensionRequireInfoDisclosureProfile,
        limits: &ParserLimits,
        sparse: bool,
    ) -> Result<AuthenticatedRequireInfo> {
        if self.server_identity != profile.server_identity {
            return Err(Alpha15AdapterError::ServerIdentityNotAllowlisted);
        }
        let session_context = verify_authenticated_presentation_extensions(
            &self.extensions,
            &profile.session_authority_public_key_spki,
            &profile.session_authority_key_id,
        )
        .map_err(session_context_error)?;
        let request_source = self.source(true)?;
        if sparse {
            validate_require_info_request_headerless_sparse_source(
                &request_source,
                &self.server_identity,
                limits,
            )
        } else {
            validate_require_info_request_headerless_source(
                &request_source,
                &self.server_identity,
                limits,
            )
        }
        .map_err(Alpha15AdapterError::Parser)?;
        let binding = crate::parse_binding_value(session_context.grant.binding_value())
            .map_err(Alpha15AdapterError::Parser)?;
        let response_source = self.source(false)?;
        let response = if sparse {
            crate::parse_require_info_response_sparse_source(&response_source, limits)
        } else {
            parse_require_info_response_source(&response_source, limits)
        }
        .map_err(Alpha15AdapterError::Parser)?;
        Ok(AuthenticatedRequireInfo {
            profile_id: if sparse {
                SPARSE_SESSION_EXTENSION_PROFILE_ID.to_owned()
            } else {
                SESSION_EXTENSION_PROFILE_ID.to_owned()
            },
            verified_member_id: response.verified_member_id,
            binding,
            session_context: Some(session_context),
            server_identity: self.server_identity.clone(),
            attestation_id: self.attestation_id,
            request_transcript_sha256: self.sent_digest,
            response_transcript_sha256: self.received_digest,
            request_transcript_size: request_source.len() as u64,
            response_transcript_size: response_source.len() as u64,
            revealed_request_ranges: self.revealed_ranges(true),
            revealed_response_ranges: self.revealed_ranges(false),
        })
    }
}

fn session_context_error(error: SessionContextError) -> Alpha15AdapterError {
    Alpha15AdapterError::SessionContext(error.to_string())
}

fn complete_transcript_digest(source: &AuthenticatedByteSource<'_>) -> Result<Option<[u8; 32]>> {
    if !source.is_complete() {
        return Ok(None);
    }
    let bytes = source.read(0..source.len())?;
    Ok(Some(sha256(&bytes)))
}

#[allow(dead_code)]
fn validate_authenticated_direction(
    transcript: &[u8],
    digest: [u8; 32],
    ranges: &[RevealedRange],
) -> Result<()> {
    if transcript.is_empty() {
        return Err(Alpha15AdapterError::InvalidVerifiedOutput(
            "authenticated transcript is empty",
        ));
    }
    if sha256(transcript) != digest {
        return Err(Alpha15AdapterError::InvalidVerifiedOutput(
            "transcript digest does not match verified output",
        ));
    }
    verify_transcript_digest(transcript, transcript.len() as u64, &digest, ranges)
        .map_err(|_| Alpha15AdapterError::DisclosureProfileViolation("range bytes or bounds"))
        .and_then(|()| {
            let mut next_start = 0_u64;
            for range in ranges {
                if range.start != next_start {
                    return Err(Alpha15AdapterError::DisclosureProfileViolation(
                        "strict parser input is not fully disclosed",
                    ));
                }
                next_start = range.start + range.length;
            }
            if next_start != transcript.len() as u64 {
                return Err(Alpha15AdapterError::DisclosureProfileViolation(
                    "strict parser input is not fully disclosed",
                ));
            }
            Ok(())
        })
}

fn validate_authenticated_direction_metadata(
    transcript: &[u8],
    digest: [u8; 32],
    ranges: &[Range<usize>],
) -> Result<()> {
    if transcript.is_empty() {
        return Err(Alpha15AdapterError::InvalidVerifiedOutput(
            "authenticated transcript is empty",
        ));
    }
    if sha256(transcript) != digest {
        return Err(Alpha15AdapterError::InvalidVerifiedOutput(
            "transcript digest does not match verified output",
        ));
    }
    let mut next_start = 0;
    for range in ranges {
        if range.start != next_start || range.start >= range.end || range.end > transcript.len() {
            return Err(Alpha15AdapterError::DisclosureProfileViolation(
                "strict parser input is not fully disclosed",
            ));
        }
        next_start = range.end;
    }
    if next_start != transcript.len() {
        return Err(Alpha15AdapterError::DisclosureProfileViolation(
            "strict parser input is not fully disclosed",
        ));
    }
    Ok(())
}

fn revealed_range_metadata(ranges: &[RevealedRange]) -> Result<Vec<Range<usize>>> {
    ranges
        .iter()
        .map(|range| {
            let start = usize::try_from(range.start).map_err(|_| {
                Alpha15AdapterError::DisclosureProfileViolation(
                    "disclosed range start does not fit usize",
                )
            })?;
            let length = usize::try_from(range.length).map_err(|_| {
                Alpha15AdapterError::DisclosureProfileViolation(
                    "disclosed range length does not fit usize",
                )
            })?;
            let end = start.checked_add(length).ok_or(
                Alpha15AdapterError::DisclosureProfileViolation(
                    "disclosed range end overflows usize",
                ),
            )?;
            Ok(start..end)
        })
        .collect()
}

fn source_covers_full_range(source: &AuthenticatedByteSource<'_>) -> bool {
    let mut covered_until = 0;
    for range in source.ranges() {
        if range.start != covered_until {
            return false;
        }
        covered_until = range.end;
    }
    covered_until == source.len()
}

pub fn verify_alpha15_presentation(presentation_bytes: &[u8]) -> Result<AuthenticatedTranscript> {
    verify_alpha15_presentation_with_provider(presentation_bytes, &CryptoProvider::default())
}

pub(crate) fn verify_alpha15_presentation_with_provider(
    presentation_bytes: &[u8],
    provider: &CryptoProvider,
) -> Result<AuthenticatedTranscript> {
    verify_alpha15_presentation_with_provider_and_notary_key(presentation_bytes, provider, None)
}

pub fn verify_alpha15_presentation_with_trusted_notary_key(
    presentation_bytes: &[u8],
    trusted_notary_key: &[u8],
) -> Result<AuthenticatedTranscript> {
    verify_alpha15_presentation_with_provider_and_notary_key(
        presentation_bytes,
        &CryptoProvider::default(),
        Some(trusted_notary_key),
    )
}

pub fn verify_alpha15_presentation_with_trusted_notary_key_and_trust_anchor(
    presentation_bytes: &[u8],
    trust_anchor_der: &[u8],
    trusted_notary_key: &[u8],
) -> Result<AuthenticatedTranscript> {
    if trust_anchor_der.is_empty() {
        return Err(Alpha15AdapterError::TrustAnchor(
            "trust anchor must not be empty".to_owned(),
        ));
    }
    let root_store = tlsn_core::webpki::RootCertStore {
        roots: vec![tlsn_core::webpki::CertificateDer(trust_anchor_der.to_vec())],
    };
    let mut provider = tlsn_attestation::CryptoProvider::default();
    provider.cert = tlsn::verifier::ServerCertVerifier::new(&root_store)
        .map_err(|error| Alpha15AdapterError::TrustAnchor(error.to_string()))?;
    verify_alpha15_presentation_with_provider_and_notary_key(
        presentation_bytes,
        &provider,
        Some(trusted_notary_key),
    )
}

pub(crate) fn verify_alpha15_presentation_with_provider_and_notary_key(
    presentation_bytes: &[u8],
    provider: &CryptoProvider,
    trusted_notary_key: Option<&[u8]>,
) -> Result<AuthenticatedTranscript> {
    let mut cursor = Cursor::new(presentation_bytes);
    let presentation: Presentation = bincode::deserialize_from(&mut cursor)
        .map_err(|error| Alpha15AdapterError::PresentationDecode(error.to_string()))?;
    if cursor.position() != presentation_bytes.len() as u64 {
        return Err(Alpha15AdapterError::PresentationDecode(
            "trailing Presentation bytes".to_owned(),
        ));
    }
    let serialized_notary_key = bincode::serialize(presentation.verifying_key())
        .map_err(|error| Alpha15AdapterError::PresentationDecode(error.to_string()))?;
    let notary_key_sha256 = sha256(&serialized_notary_key);
    if let Some(trusted_notary_key) = trusted_notary_key {
        if trusted_notary_key.is_empty() || serialized_notary_key != trusted_notary_key {
            return Err(Alpha15AdapterError::NotaryKeyNotAllowlisted);
        }
    }
    let output = presentation
        .verify(provider)
        .map_err(|error| Alpha15AdapterError::PresentationVerification(error.to_string()))?;
    let server_identity = output
        .server_name
        .ok_or(Alpha15AdapterError::MissingServerIdentity)?
        .to_string();
    let transcript = output
        .transcript
        .ok_or(Alpha15AdapterError::MissingTranscript)?;
    let attestation_id = output.attestation.header.id.0;
    AuthenticatedTranscript::from_verified_alpha15_partial_with_extensions(
        server_identity,
        attestation_id,
        notary_key_sha256,
        transcript,
        output.extensions,
    )
}

#[cfg(test)]
mod experimental_sortie_battleresult_tests {
    use super::*;

    const HOST: &str = "game.example.test";

    fn authenticated_transcript(sent_ranges: Vec<Range<usize>>) -> AuthenticatedTranscript {
        let request =
            b"POST /kcsapi/api_req_sortie/battleresult HTTP/1.1\r\nHost: game.example.test\r\nContent-Length: 0\r\n\r\n";
        let body = b"svdata={\"api_result\":1,\"api_data\":{\"api_win_rank\":\"S\"}}";
        let response = [
            format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len()).as_bytes(),
            body,
        ]
        .concat();
        AuthenticatedTranscript {
            server_identity: HOST.to_owned(),
            attestation_id: [1; MAX_ATTESTATION_ID_BYTES],
            notary_key_sha256: [2; 32],
            transcript: AuthenticatedTranscriptStorage::Owned {
                sent: request.to_vec(),
                received: response.clone(),
            },
            extensions: Vec::new(),
            sent_digest: Some(sha256(request)),
            sent_ranges,
            received_digest: Some(sha256(&response)),
            received_ranges: vec![0..response.len()],
        }
    }

    #[test]
    fn experimental_profile_extracts_only_from_complete_authenticated_transcripts() {
        let request =
            b"POST /kcsapi/api_req_sortie/battleresult HTTP/1.1\r\nHost: game.example.test\r\nContent-Length: 0\r\n\r\n";
        let transcript = authenticated_transcript(vec![0..request.len()]);
        let profile = ExperimentalSortieBattleResultProfile::from_server_identity(HOST).unwrap();
        let result = transcript
            .verify_experimental_sortie_battleresult_complete(&profile, &ParserLimits::default())
            .unwrap();
        assert_eq!(
            result.profile_id(),
            ExperimentalSortieBattleResultProfile::ID
        );
        assert_eq!(result.api_win_rank(), "S");

        let partial = authenticated_transcript(vec![0..request.len() - 1]);
        assert!(matches!(
            partial.verify_experimental_sortie_battleresult_complete(
                &profile,
                &ParserLimits::default()
            ),
            Err(Alpha15AdapterError::DisclosureProfileViolation(_))
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use tlsn_core::{
        rangeset::set::RangeSet,
        transcript::{Direction, Transcript},
    };
    use uuid::Uuid;

    fn mock_binding() -> String {
        let session = Uuid::parse_str("123e4567-e89b-42d3-a456-426614174000").unwrap();
        let nonce = [0x42_u8; 32];
        let mut bytes = Vec::new();
        bytes.extend_from_slice(crate::BINDING_PREFIX);
        bytes.extend_from_slice(&16_u16.to_be_bytes());
        bytes.extend_from_slice(session.as_bytes());
        bytes.extend_from_slice(&32_u16.to_be_bytes());
        bytes.extend_from_slice(&nonce);
        URL_SAFE_NO_PAD.encode(bytes)
    }

    fn mock_output() -> Alpha15VerifiedOutput {
        let binding = mock_binding();
        let request = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding: {binding}\r\nContent-Length: 0\r\n\r\n"
        )
        .into_bytes();
        let response_body =
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let mut response = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
            response_body.len()
        )
        .into_bytes();
        response.extend_from_slice(response_body);
        Alpha15VerifiedOutput {
            server_identity: "game.example.test".to_owned(),
            attestation_id: [0x11_u8; MAX_ATTESTATION_ID_BYTES],
            notary_key_sha256: [0x12_u8; 32],
            sent_digest: sha256(&request),
            sent_ranges: vec![RevealedRange {
                start: 0,
                length: request.len() as u64,
                bytes: request.clone(),
            }],
            sent_transcript: request,
            received_digest: sha256(&response),
            received_ranges: vec![RevealedRange {
                start: 0,
                length: response.len() as u64,
                bytes: response.clone(),
            }],
            received_transcript: response,
        }
    }

    #[test]
    fn real_alpha15_fixture_verifies_with_pinned_backend() {
        let fixture = include_bytes!("../fixtures/tlsn-alpha15-upstream-presentation.bin");
        let vector: serde_json::Value = serde_json::from_str(include_str!(
            "../fixtures/tlsn-alpha15-attestation-id-vector.json"
        ))
        .unwrap();
        let presentation: Presentation = bincode::deserialize(fixture).unwrap();
        let serialized_notary_key =
            URL_SAFE_NO_PAD.encode(bincode::serialize(presentation.verifying_key()).unwrap());
        assert_eq!(
            vector["source"]["serialized_notary_verifying_key_base64url"].as_str(),
            Some(serialized_notary_key.as_str())
        );
        let expected_id = vector["expected"]["attestation_id_base64url"]
            .as_str()
            .unwrap();
        let expected_id_bytes = URL_SAFE_NO_PAD.decode(expected_id).unwrap();
        let transcript = verify_alpha15_presentation(fixture).unwrap();

        assert_eq!(
            fixture.len(),
            vector["source"]["presentation_bytes"].as_u64().unwrap() as usize
        );
        assert_eq!(
            URL_SAFE_NO_PAD.encode(sha256(fixture)),
            vector["source"]["presentation_sha256_base64url"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            expected_id_bytes.len(),
            vector["contract"]["uid_bytes"].as_u64().unwrap() as usize
        );
        assert_eq!(
            transcript.attestation_id().as_slice(),
            expected_id_bytes.as_slice()
        );
        assert_eq!(
            URL_SAFE_NO_PAD.encode(transcript.attestation_id()),
            expected_id
        );
        assert_eq!(
            transcript
                .attestation_id()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
            vector["expected"]["attestation_id_hex"].as_str().unwrap()
        );
        assert_eq!(
            transcript.server_identity(),
            vector["expected"]["server_identity"].as_str().unwrap()
        );
        assert_eq!(
            transcript.request_transcript_sha256(),
            Some(&[
                0xc3, 0x63, 0xbe, 0x30, 0x7b, 0x84, 0xf4, 0x38, 0x9c, 0xf1, 0x23, 0xe9, 0x7d, 0x68,
                0xf0, 0x66, 0x60, 0x0c, 0x09, 0x64, 0xd3, 0xae, 0x4d, 0x1d, 0x9b, 0x2b, 0x67, 0xe2,
                0xe6, 0x92, 0x38, 0xf8
            ])
        );
        assert_eq!(
            transcript.response_transcript_sha256(),
            Some(&[
                0xb4, 0xbb, 0x12, 0x6c, 0x97, 0x9e, 0xee, 0xb4, 0xd6, 0x83, 0x2d, 0x3b, 0xb9, 0x78,
                0x49, 0xb9, 0xe9, 0x98, 0x47, 0x49, 0x08, 0xe6, 0x50, 0x0b, 0x2a, 0x2c, 0xcb, 0xef,
                0xf2, 0x5b, 0x26, 0x2f
            ])
        );
        assert_eq!(
            transcript.revealed_request_ranges(),
            &[RevealedRange {
                start: 0,
                length: 35,
                bytes: b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n".to_vec(),
            }]
        );
        assert_eq!(
            transcript.revealed_response_ranges(),
            &[RevealedRange {
                start: 0,
                length: 145,
                bytes: b"HTTP/1.1 200 OK\r\nCookie: very-secret-cookie\r\nContent-Length: 44\r\nContent-Type: application/json\r\n\r\n{\"foo\": \"bar\", \"bazz\": 123, \"buzz\": [1,\"5\"]}\r\n".to_vec(),
            }]
        );
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("tlsnotary.org").unwrap();
        assert!(matches!(
            transcript.verify_require_info(&profile, &ParserLimits::default()),
            Err(Alpha15AdapterError::Parser(VerifierError::InvalidHttp(
                "unexpected start line"
            )))
        ));
    }

    #[test]
    fn clean_upstream_sparse_fixture_verifies_with_patched_backend() {
        let fixture =
            include_bytes!("../fixtures/tlsn-alpha15-clean-upstream-sparse-presentation.bin");
        let expected_packed_transcript =
            include_bytes!("../fixtures/tlsn-alpha15-clean-upstream-sparse-packed-transcript.bin");
        let trusted_notary_key = include_bytes!(
            "../fixtures/tlsn-alpha15-clean-upstream-sparse-notary-verifying-key.bin"
        );
        let generator_source =
            include_bytes!("../fixtures/alpha15-clean-upstream-sparse-generator/src/main.rs");
        let generator_manifest =
            include_bytes!("../fixtures/alpha15-clean-upstream-sparse-generator/Cargo.toml");
        let generator_lock =
            include_bytes!("../fixtures/alpha15-clean-upstream-sparse-generator/Cargo.lock");
        let vector: serde_json::Value = serde_json::from_str(include_str!(
            "../fixtures/tlsn-alpha15-clean-upstream-sparse-vector.json"
        ))
        .unwrap();

        let hash_hex = |bytes: &[u8]| {
            sha256(bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        };
        let assert_ranges_match = |actual: &[RevealedRange], expected: &serde_json::Value| {
            let expected_ranges = expected.as_array().unwrap();
            assert_eq!(actual.len(), expected_ranges.len());
            for (actual, expected) in actual.iter().zip(expected_ranges) {
                let start = expected["start"].as_u64().unwrap();
                let end = expected["end_exclusive"].as_u64().unwrap();
                assert_eq!(actual.start, start);
                assert_eq!(actual.length, end.checked_sub(start).unwrap());
                assert_eq!(
                    actual.bytes.as_slice(),
                    expected["disclosed_bytes_ascii"]
                        .as_str()
                        .unwrap()
                        .as_bytes()
                );
            }
        };
        assert_eq!(
            vector["classification"].as_str(),
            Some("separate_checkout_revision_implementation_derived")
        );
        assert_eq!(vector["normative_contract"].as_bool(), Some(false));
        assert_eq!(vector["source"]["revision"].as_str(), Some(SELECTED_COMMIT));
        assert_eq!(
            hash_hex(generator_source),
            vector["source"]["generator_source_sha256"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            hash_hex(generator_manifest),
            vector["source"]["generator_manifest_sha256"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            hash_hex(generator_lock),
            vector["source"]["generator_lock_sha256"].as_str().unwrap()
        );
        assert_eq!(
            vector["source"]["presentation_bytes"].as_u64(),
            Some(fixture.len() as u64)
        );
        assert_eq!(
            hash_hex(fixture),
            vector["source"]["presentation_sha256"].as_str().unwrap()
        );
        assert_eq!(
            vector["source"]["packed_transcript_bytes"].as_u64(),
            Some(expected_packed_transcript.len() as u64)
        );
        assert_eq!(
            hash_hex(expected_packed_transcript),
            vector["source"]["packed_transcript_sha256"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            hash_hex(trusted_notary_key),
            vector["source"]["notary_verifying_key_sha256"]
                .as_str()
                .unwrap()
        );
        assert_eq!(
            vector["source"]["notary_verifying_key_bytes"].as_u64(),
            Some(trusted_notary_key.len() as u64)
        );

        let authenticated =
            verify_alpha15_presentation_with_trusted_notary_key(fixture, trusted_notary_key)
                .unwrap();
        assert_eq!(
            authenticated.request_transcript_size() as u64,
            vector["transcript_inputs"]["request_bytes"]
                .as_u64()
                .unwrap()
        );
        assert_eq!(
            authenticated.response_transcript_size() as u64,
            vector["transcript_inputs"]["response_bytes"]
                .as_u64()
                .unwrap()
        );
        assert_eq!(authenticated.request_transcript_sha256(), None);
        assert_eq!(authenticated.response_transcript_sha256(), None);
        let sent_ranges = authenticated.revealed_request_ranges();
        let received_ranges = authenticated.revealed_response_ranges();
        assert_ranges_match(&sent_ranges, &vector["openings"]["sent"]);
        assert_ranges_match(&received_ranges, &vector["openings"]["received"]);

        let AuthenticatedTranscriptStorage::Sparse { transcript, .. } = &authenticated.transcript
        else {
            panic!("clean upstream sparse fixture must retain sparse storage");
        };
        assert_eq!(
            transcript
                .iter(tlsn_core::transcript::Direction::Sent)
                .collect::<Vec<_>>(),
            vector["openings"]["packed_sent_ascii"]
                .as_str()
                .unwrap()
                .as_bytes()
        );
        assert_eq!(
            transcript
                .iter(tlsn_core::transcript::Direction::Received)
                .collect::<Vec<_>>(),
            vector["openings"]["packed_received_ascii"]
                .as_str()
                .unwrap()
                .as_bytes()
        );
        assert_eq!(
            bincode::serialize(transcript).unwrap(),
            expected_packed_transcript
        );

        assert!(matches!(
            verify_alpha15_presentation_with_trusted_notary_key(
                &fixture[..fixture.len() - 1],
                trusted_notary_key
            ),
            Err(Alpha15AdapterError::PresentationDecode(_))
        ));
        let mut trailing_byte = fixture.to_vec();
        trailing_byte.push(0);
        assert!(matches!(
            verify_alpha15_presentation_with_trusted_notary_key(
                &trailing_byte,
                trusted_notary_key
            ),
            Err(Alpha15AdapterError::PresentationDecode(message))
                if message == "trailing Presentation bytes"
        ));

        let mut modified_opening = fixture.to_vec();
        *modified_opening.last_mut().unwrap() ^= 1;
        assert!(matches!(
            verify_alpha15_presentation_with_trusted_notary_key(
                &modified_opening,
                trusted_notary_key
            ),
            Err(Alpha15AdapterError::PresentationVerification(_))
        ));
    }

    #[test]
    fn rejects_modified_truncated_and_trailing_alpha15_presentations() {
        let fixture = include_bytes!("../fixtures/tlsn-alpha15-upstream-presentation.bin");

        let mut modified = fixture.to_vec();
        let modified_index = modified.len() / 2;
        modified[modified_index] ^= 1;
        assert!(verify_alpha15_presentation(&modified).is_err());

        assert!(verify_alpha15_presentation(&fixture[..fixture.len() - 1]).is_err());

        let mut trailing = fixture.to_vec();
        trailing.push(0);
        assert!(verify_alpha15_presentation(&trailing).is_err());
    }

    #[test]
    fn rejects_invalid_alpha15_encoding() {
        assert!(verify_alpha15_presentation(b"not-a-presentation").is_err());
    }

    #[test]
    fn mock_tlsn_verification_plumbing_reaches_strict_parser() {
        let transcript = AuthenticatedTranscript::from_verified_alpha15(mock_output()).unwrap();
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("game.example.test").unwrap();
        let result = transcript
            .verify_require_info(&profile, &ParserLimits::default())
            .unwrap();
        assert_eq!(result.verified_member_id, "16189463");
        assert_eq!(result.attestation_id, [0x11_u8; MAX_ATTESTATION_ID_BYTES]);
    }

    #[test]
    fn rejects_wrong_allowlisted_server_identity() {
        let transcript = AuthenticatedTranscript::from_verified_alpha15(mock_output()).unwrap();
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("other.example.test").unwrap();
        assert_eq!(
            transcript.verify_require_info(&profile, &ParserLimits::default()),
            Err(Alpha15AdapterError::ServerIdentityNotAllowlisted)
        );
    }

    #[test]
    fn rejects_modified_authenticated_bytes_and_wrong_ranges() {
        let mut output = mock_output();
        let last_index = output.received_transcript.len() - 1;
        output.received_transcript[last_index] ^= 1;
        assert!(AuthenticatedTranscript::from_verified_alpha15(output).is_err());

        let mut output = mock_output();
        output.sent_ranges[0].bytes[0] = b'G';
        assert!(AuthenticatedTranscript::from_verified_alpha15(output).is_err());

        let mut output = mock_output();
        output.received_ranges[0].start = 1;
        assert!(AuthenticatedTranscript::from_verified_alpha15(output).is_err());
    }

    #[test]
    fn rejects_modified_digest_and_partial_authenticated_coverage() {
        let mut output = mock_output();
        output.sent_digest[0] ^= 1;
        assert!(AuthenticatedTranscript::from_verified_alpha15(output).is_err());

        let mut output = mock_output();
        let request = output.sent_transcript.clone();
        output.sent_ranges = vec![RevealedRange {
            start: 0,
            length: request.len() as u64 - 1,
            bytes: request[..request.len() - 1].to_vec(),
        }];
        assert!(matches!(
            AuthenticatedTranscript::from_verified_alpha15(output),
            Err(Alpha15AdapterError::DisclosureProfileViolation(_))
        ));
    }

    #[test]
    fn sparse_alpha15_transcript_is_retained_without_zero_fill() {
        let transcript = tlsn_core::transcript::PartialTranscript::new(128, 256);
        let authenticated = AuthenticatedTranscript::from_verified_alpha15_partial(
            "game.example.test".to_owned(),
            [0x11_u8; MAX_ATTESTATION_ID_BYTES],
            [0x12_u8; 32],
            transcript,
        )
        .unwrap();
        assert_eq!(authenticated.request_transcript_size(), 128);
        assert_eq!(authenticated.response_transcript_size(), 256);
        assert_eq!(authenticated.request_transcript_sha256(), None);
        assert_eq!(authenticated.response_transcript_sha256(), None);
    }

    #[test]
    fn sparse_alpha15_reader_reaches_strict_parser_and_rejects_gaps() {
        let output = mock_output();
        let request_len = output.sent_transcript.len();
        let response_len = output.received_transcript.len();
        let transcript = Transcript::new(output.sent_transcript, output.received_transcript)
            .to_partial(
                RangeSet::from(0..request_len - 1),
                RangeSet::from(0..response_len),
            );
        let authenticated = AuthenticatedTranscript::from_verified_alpha15_partial(
            "game.example.test".to_owned(),
            [0x11_u8; MAX_ATTESTATION_ID_BYTES],
            [0x12_u8; 32],
            transcript,
        )
        .unwrap();
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("game.example.test").unwrap();
        assert_eq!(
            authenticated.verify_require_info(&profile, &ParserLimits::default()),
            Err(Alpha15AdapterError::Parser(VerifierError::InvalidRange(
                "authenticated read crosses an undisclosed range"
            )))
        );
    }

    #[test]
    fn complete_sparse_alpha15_reader_reaches_strict_parser() {
        let output = mock_output();
        let request_len = output.sent_transcript.len();
        let response_len = output.received_transcript.len();
        let transcript = Transcript::new(output.sent_transcript, output.received_transcript)
            .to_partial(
                RangeSet::from(0..request_len),
                RangeSet::from(0..response_len),
            );
        let authenticated = AuthenticatedTranscript::from_verified_alpha15_partial(
            "game.example.test".to_owned(),
            [0x11_u8; MAX_ATTESTATION_ID_BYTES],
            [0x12_u8; 32],
            transcript,
        )
        .unwrap();
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("game.example.test").unwrap();
        let result = authenticated
            .verify_require_info(&profile, &ParserLimits::default())
            .unwrap();
        assert_eq!(result.verified_member_id, "16189463");
        assert!(result.request_transcript_sha256.is_some());
        assert!(result.response_transcript_sha256.is_some());
    }

    #[test]
    fn sparse_alpha15_reader_accepts_only_authenticated_ranges() {
        let transcript = Transcript::new(vec![0x11; 512], vec![0x22; 512]);
        let partial = transcript.to_partial(
            RangeSet::from([100..150, 200..250]),
            RangeSet::from([100..150, 200..250]),
        );

        let source = AuthenticatedByteSource::from_partial(&partial, Direction::Sent).unwrap();
        assert_eq!(source.read(100..150).unwrap(), vec![0x11; 50]);
        assert!(source.read(150..200).is_err());
        assert_eq!(source.read(200..250).unwrap(), vec![0x11; 50]);

        for range in [50..150, 150..250, 100..201, usize::MAX - 1..usize::MAX] {
            assert!(source.read(range).is_err());
        }
    }

    #[test]
    fn rejects_authenticated_request_without_binding() {
        let mut output = mock_output();
        let binding_start = output
            .sent_transcript
            .windows(crate::BINDING_HEADER.len())
            .position(|window| window == crate::BINDING_HEADER.as_bytes())
            .unwrap();
        let line_end = output.sent_transcript[binding_start..]
            .windows(2)
            .position(|window| window == b"\r\n")
            .map(|offset| binding_start + offset)
            .unwrap();
        output.sent_transcript.drain(binding_start..line_end + 2);
        output.sent_digest = sha256(&output.sent_transcript);
        output.sent_ranges = vec![RevealedRange {
            start: 0,
            length: output.sent_transcript.len() as u64,
            bytes: output.sent_transcript.clone(),
        }];
        let transcript = AuthenticatedTranscript::from_verified_alpha15(output).unwrap();
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("game.example.test").unwrap();
        assert!(matches!(
            transcript.verify_require_info(&profile, &ParserLimits::default()),
            Err(Alpha15AdapterError::Parser(VerifierError::InvalidHttp(
                "binding header cardinality is invalid"
            )))
        ));
    }

    #[test]
    fn derives_member_id_from_authenticated_response_bytes() {
        let mut output = mock_output();
        let original = b"16189463";
        let replacement = b"26189463";
        let member_start = output
            .received_transcript
            .windows(original.len())
            .position(|window| window == original)
            .unwrap();
        output.received_transcript[member_start..member_start + original.len()]
            .copy_from_slice(replacement);
        output.received_digest = sha256(&output.received_transcript);
        output.received_ranges = vec![RevealedRange {
            start: 0,
            length: output.received_transcript.len() as u64,
            bytes: output.received_transcript.clone(),
        }];
        let transcript = AuthenticatedTranscript::from_verified_alpha15(output).unwrap();
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("game.example.test").unwrap();
        let authenticated = transcript
            .verify_require_info(&profile, &ParserLimits::default())
            .unwrap();
        assert_eq!(authenticated.verified_member_id, "26189463");
    }

    #[test]
    fn keeps_request_and_response_in_one_authenticated_object() {
        let transcript = AuthenticatedTranscript::from_verified_alpha15(mock_output()).unwrap();
        let request_source = transcript.source(true).unwrap();
        let response_source = transcript.source(false).unwrap();
        let request_digest = sha256(&request_source.read(0..request_source.len()).unwrap());
        let response_digest = sha256(&response_source.read(0..response_source.len()).unwrap());
        assert_eq!(
            transcript.request_transcript_sha256(),
            Some(&request_digest)
        );
        assert_eq!(
            transcript.response_transcript_sha256(),
            Some(&response_digest)
        );
    }

    #[test]
    fn production_allowlist_fails_closed_until_registry_is_linked() {
        assert_eq!(
            RequireInfoDisclosureProfile::from_configured_allowlist("game.example.test"),
            Err(Alpha15AdapterError::ServerIdentityNotAllowlisted)
        );
    }

    #[test]
    fn builds_result_from_authenticated_digests_and_binding() {
        let transcript = AuthenticatedTranscript::from_verified_alpha15(mock_output()).unwrap();
        let profile =
            RequireInfoDisclosureProfile::for_mock_tlsn_verification("game.example.test").unwrap();
        let authenticated = transcript
            .verify_require_info(&profile, &ParserLimits::default())
            .unwrap();
        let result = authenticated
            .into_verifier_result(
                [0x22_u8; 32],
                "verifier-alpha15-test".to_owned(),
                "notary-alpha15-test".to_owned(),
                "11111111-1111-4111-8111-111111111111".to_owned(),
                "22222222-2222-4222-8222-222222222222".to_owned(),
                [0_u8; 32],
                [0_u8; 32],
                None,
                None,
                [0x33_u8; 64],
            )
            .unwrap();
        assert_eq!(
            result.request_transcript_size,
            mock_output().sent_transcript.len() as u64
        );
        assert_eq!(
            result.tlsn_attestation_id,
            vec![0x11_u8; MAX_ATTESTATION_ID_BYTES]
        );
        assert_eq!(result.binding_nonce, [0x42_u8; 32]);
        assert!(result.canonical_json().is_ok());
    }
}

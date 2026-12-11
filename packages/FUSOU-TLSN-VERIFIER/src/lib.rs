#![forbid(unsafe_code)]

pub mod evidence_bundle;
pub mod offline_fd;
pub mod strict_json;
pub mod experimental;
pub mod experimental_correlation;
pub mod prover_transport;
pub mod sparse_result;
pub mod session_context;
pub mod tlsn_alpha15;
#[cfg(any(target_arch = "wasm32", test))]
pub mod wasm;

use authenticity_core::ServerIdentity;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{borrow::Cow, fmt::Write as _, io::Read, ops::Range};
use thiserror::Error;
use uuid::Uuid;

pub const PROFILE_ID: &str = "fusou-require-info-v1";
pub const SESSION_EXTENSION_PROFILE_ID: &str =
    "fusou-require-info-v3-notary-session-binding";
pub const SPARSE_SESSION_EXTENSION_PROFILE_ID: &str =
    "fusou-require-info-v3-sparse-notary-session-binding";
pub const ISSUER: &str = "fusou-tlsn-verifier";
pub const PROOF_PURPOSE: &str = "GAME_ACCOUNT_IDENTITY_V1";
pub const BINDING_HEADER: &str = "X-Attestation-Binding";
pub const REQUIRE_INFO_TARGET: &str = "/kcsapi/api_get_member/require_info";
pub const SORTIE_BATTLERESULT_TARGET: &str = "/kcsapi/api_req_sortie/battleresult";
pub const BINDING_PREFIX: &[u8] = b"FUSOU-ATTESTATION-BINDING-V1\0";
pub const SIGNING_DOMAIN: &[u8] = b"FUSOU-VERIFIER-RESULT-V2\0";

pub const MAX_VERIFIER_RESULT_JSON_BYTES: usize = 25_165_824;
pub const MAX_REQUEST_TRANSCRIPT_BYTES: usize = 512_000;
pub const MAX_RESPONSE_TRANSCRIPT_BYTES: usize = 16_777_216;
pub const MAX_HTTP_HEADER_BYTES: usize = 65_536;
pub const MAX_HTTP_HEADER_COUNT: usize = 128;
pub const MAX_DECOMPRESSED_BODY_BYTES: usize = 16_777_216;
pub const MAX_JSON_DEPTH: usize = 64;
pub const MAX_GAME_JSON_STRING_BYTES: usize = 1_048_576;
pub const MAX_ATTESTATION_ID_BYTES: usize = 16;
pub const MAX_AUTHENTICATED_RANGE_COUNT: usize = 4096;
pub const MAX_HTTP_CHUNK_COUNT: usize = 4096;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum VerifierError {
    #[error("invalid strict base64url")]
    InvalidBase64,
    #[error("invalid canonical UInt64 decimal")]
    InvalidUInt64,
    #[error("invalid HTTP Content-Length")]
    InvalidContentLength,
    #[error("resource limit exceeded: {0}")]
    LimitExceeded(&'static str),
    #[error("invalid range: {0}")]
    InvalidRange(&'static str),
    #[error("invalid HTTP transcript: {0}")]
    InvalidHttp(&'static str),
    #[error("invalid JSON transcript: {0}")]
    InvalidJson(&'static str),
    #[error("sparse require_info profile is unsupported: {0}")]
    SparseProfileUnsupported(&'static str),
    #[error("invalid binding value: {0}")]
    InvalidBinding(&'static str),
    #[error("invalid Verifier Result: {0}")]
    InvalidResult(&'static str),
    #[error("Verifier Result is not canonical JSON")]
    NonCanonicalResult,
}

pub type Result<T> = std::result::Result<T, VerifierError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParserLimits {
    pub request_transcript_bytes: usize,
    pub response_transcript_bytes: usize,
    pub verifier_result_json_bytes: usize,
    pub http_header_bytes: usize,
    pub http_header_count: usize,
    pub decompressed_body_bytes: usize,
    pub json_depth: usize,
    pub game_json_string_bytes: usize,
}

impl Default for ParserLimits {
    fn default() -> Self {
        Self {
            request_transcript_bytes: MAX_REQUEST_TRANSCRIPT_BYTES,
            response_transcript_bytes: MAX_RESPONSE_TRANSCRIPT_BYTES,
            verifier_result_json_bytes: MAX_VERIFIER_RESULT_JSON_BYTES,
            http_header_bytes: MAX_HTTP_HEADER_BYTES,
            http_header_count: MAX_HTTP_HEADER_COUNT,
            decompressed_body_bytes: MAX_DECOMPRESSED_BODY_BYTES,
            json_depth: MAX_JSON_DEPTH,
            game_json_string_bytes: MAX_GAME_JSON_STRING_BYTES,
        }
    }
}

pub fn decode_strict_base64url(value: &str) -> Result<Vec<u8>> {
    if !value.is_ascii() || value.contains('=') {
        return Err(VerifierError::InvalidBase64);
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(value.as_bytes())
        .map_err(|_| VerifierError::InvalidBase64)?;
    if URL_SAFE_NO_PAD.encode(&decoded) != value {
        return Err(VerifierError::InvalidBase64);
    }
    Ok(decoded)
}

pub fn parse_uint64_decimal(value: &str) -> Result<u64> {
    if value.is_empty() || !value.is_ascii() || value.len() > 20 {
        return Err(VerifierError::InvalidUInt64);
    }
    if value == "0" {
        return Ok(0);
    }
    if value.starts_with('0') || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(VerifierError::InvalidUInt64);
    }
    value.parse().map_err(|_| VerifierError::InvalidUInt64)
}

pub fn parse_http_content_length(value: &[u8]) -> Result<u64> {
    authenticity_core::http_framing::parse_http_content_length(value)
        .map_err(|_| VerifierError::InvalidContentLength)
}

pub(crate) fn parse_http_chunk_size(line: &[u8]) -> Result<usize> {
    if line.is_empty() || line.len() > 16 || !line.iter().all(u8::is_ascii_hexdigit) {
        return Err(VerifierError::InvalidHttp("invalid chunk size"));
    }
    let size = u64::from_str_radix(
        std::str::from_utf8(line).map_err(|_| VerifierError::InvalidHttp("invalid chunk size"))?,
        16,
    )
    .map_err(|_| VerifierError::InvalidHttp("invalid chunk size"))?;
    usize::try_from(size).map_err(|_| VerifierError::InvalidHttp("chunk size does not fit usize"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RevealedRange {
    pub start: u64,
    pub length: u64,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SparseResponseRangeKind {
    HttpHeaders,
    HttpChunkFraming,
    SvdataPrefix,
    JsonStructure,
    RootKey,
    ApiResultValue,
    ApiDataKey,
    ApiBasicKey,
    ApiMemberIdValue,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SparseResponseRangeReport {
    pub start: usize,
    pub length: usize,
    pub kind: SparseResponseRangeKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct HttpBodySegment {
    logical: Range<usize>,
    wire: Range<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct HttpBodyMap {
    logical_len: usize,
    segments: Vec<HttpBodySegment>,
    framing_ranges: Vec<Range<usize>>,
}

impl HttpBodyMap {
    fn map_range(&self, logical: Range<usize>) -> Result<Vec<Range<usize>>> {
        if logical.start > logical.end || logical.end > self.logical_len {
            return Err(VerifierError::InvalidRange(
                "logical HTTP body range is invalid",
            ));
        }
        if logical.is_empty() {
            return Ok(Vec::new());
        }

        let mut mapped = Vec::new();
        let mut covered_until = logical.start;
        for segment in &self.segments {
            if segment.logical.end <= covered_until {
                continue;
            }
            if segment.logical.start > covered_until {
                return Err(VerifierError::InvalidHttp(
                    "HTTP body map contains a logical gap",
                ));
            }
            let end = segment.logical.end.min(logical.end);
            let wire_start = segment
                .wire
                .start
                .checked_add(covered_until - segment.logical.start)
                .ok_or(VerifierError::InvalidHttp("HTTP body offset overflows"))?;
            let wire_end = segment
                .wire
                .start
                .checked_add(end - segment.logical.start)
                .ok_or(VerifierError::InvalidHttp("HTTP body offset overflows"))?;
            mapped.push(wire_start..wire_end);
            covered_until = end;
            if covered_until == logical.end {
                return Ok(mapped);
            }
        }
        Err(VerifierError::InvalidHttp(
            "HTTP body map does not cover the logical range",
        ))
    }
}

/// A range-checked byte view used by the transcript parsers.
///
/// This type records only a byte layout and disclosure ranges. It does not
/// establish TLSN verification or cryptographic authenticity. In particular,
/// [`AuthenticatedByteSource::new`] accepts caller-supplied bytes and ranges.
///
/// ```compile_fail
/// use fusou_tlsn_verifier::AuthenticatedByteSource;
///
/// let _source = AuthenticatedByteSource {
///     source: todo!(),
///     transcript_len: 0,
///     disclosed_len: 0,
/// };
/// ```
#[derive(Debug, Clone, Copy)]
pub struct AuthenticatedByteSource<'a> {
    source: AuthenticatedByteSourceKind<'a>,
    transcript_len: usize,
    disclosed_len: usize,
}

#[derive(Debug, Clone, Copy)]
enum AuthenticatedByteSourceKind<'a> {
    Contiguous {
        bytes: &'a [u8],
        ranges: &'a [Range<usize>],
    },
    Sparse {
        transcript: &'a tlsn_core::transcript::PartialTranscript,
        direction: tlsn_core::transcript::Direction,
    },
    Packed {
        bytes: &'a [u8],
        ranges: &'a [Range<usize>],
    },
}

impl<'a> AuthenticatedByteSource<'a> {
    /// Creates a structurally checked byte view; this does not authenticate it.
    pub fn new(bytes: &'a [u8], ranges: &'a [Range<usize>]) -> Result<Self> {
        let disclosed_len = validate_authenticated_ranges(bytes.len(), ranges)?;
        Ok(Self {
            source: AuthenticatedByteSourceKind::Contiguous { bytes, ranges },
            transcript_len: bytes.len(),
            disclosed_len,
        })
    }

    /// Maps a TLSN partial-transcript layout without verifying its Presentation.
    pub fn from_partial(
        transcript: &'a tlsn_core::transcript::PartialTranscript,
        direction: tlsn_core::transcript::Direction,
    ) -> Result<Self> {
        let (transcript_len, authenticated_ranges) = match direction {
            tlsn_core::transcript::Direction::Sent => {
                (transcript.len_sent(), transcript.sent_authed())
            }
            tlsn_core::transcript::Direction::Received => {
                (transcript.len_received(), transcript.received_authed())
            }
        };
        if authenticated_ranges.iter().count() > MAX_AUTHENTICATED_RANGE_COUNT {
            return Err(VerifierError::LimitExceeded(
                "too many authenticated ranges",
            ));
        }
        let ranges: Vec<_> = authenticated_ranges.iter().collect();
        let disclosed_len = validate_authenticated_ranges(transcript_len, &ranges)?;
        Ok(Self {
            source: AuthenticatedByteSourceKind::Sparse {
                transcript,
                direction,
            },
            transcript_len,
            disclosed_len,
        })
    }

    /// Validates packed-byte layout only; the caller must establish provenance.
    pub(crate) fn from_packed(
        bytes: &'a [u8],
        transcript_len: usize,
        ranges: &'a [Range<usize>],
    ) -> Result<Self> {
        let disclosed_len = validate_authenticated_ranges(transcript_len, ranges)?;
        if disclosed_len != bytes.len() {
            return Err(VerifierError::InvalidRange(
                "packed bytes do not match authenticated ranges",
            ));
        }
        Ok(Self {
            source: AuthenticatedByteSourceKind::Packed { bytes, ranges },
            transcript_len,
            disclosed_len,
        })
    }

    /// Returns the original transcript coordinate length, not packed length.
    pub fn len(&self) -> usize {
        self.transcript_len
    }

    /// Returns the checked sum of disclosed range lengths (packed byte length).
    pub fn disclosed_len(&self) -> usize {
        self.disclosed_len
    }

    pub fn is_complete(&self) -> bool {
        self.disclosed_len() == self.len()
            && self.ranges().first().is_some_and(|range| range.start == 0)
            && self
                .ranges()
                .last()
                .is_some_and(|range| range.end == self.len())
    }

    pub fn ranges(&self) -> Vec<Range<usize>> {
        match self.source {
            AuthenticatedByteSourceKind::Contiguous { ranges, .. } => ranges.to_vec(),
            AuthenticatedByteSourceKind::Sparse {
                transcript,
                direction,
            } => match direction {
                tlsn_core::transcript::Direction::Sent => transcript.sent_authed().iter().collect(),
                tlsn_core::transcript::Direction::Received => {
                    transcript.received_authed().iter().collect()
                }
            },
            AuthenticatedByteSourceKind::Packed { ranges, .. } => ranges.to_vec(),
        }
    }

    pub fn read(&self, range: Range<usize>) -> Result<Vec<u8>> {
        if range.start > range.end || range.end > self.len() {
            return Err(VerifierError::InvalidRange(
                "read is outside the transcript",
            ));
        }
        if range.start == range.end {
            return Ok(Vec::new());
        }
        match self.source {
            AuthenticatedByteSourceKind::Contiguous { bytes, ranges } => {
                if !range_is_covered(ranges, &range) {
                    return Err(VerifierError::InvalidRange(
                        "read crosses an undisclosed range",
                    ));
                }
                Ok(bytes[range].to_vec())
            }
            AuthenticatedByteSourceKind::Sparse {
                transcript,
                direction,
            } => {
                let ranges = self.ranges();
                let packed: Vec<u8> = transcript.iter(direction).collect();
                read_packed_range(&packed, &ranges, range)
            }
            AuthenticatedByteSourceKind::Packed { bytes, ranges, .. } => {
                read_packed_range(bytes, ranges, range)
            }
        }
    }
}

fn range_is_covered(ranges: &[Range<usize>], requested: &Range<usize>) -> bool {
    let mut covered_until = requested.start;
    for authenticated in ranges {
        if authenticated.end <= covered_until {
            continue;
        }
        if authenticated.start > covered_until {
            return false;
        }
        covered_until = authenticated.end.min(requested.end);
        if covered_until == requested.end {
            return true;
        }
    }
    false
}

fn read_packed_range(
    packed: &[u8],
    ranges: &[Range<usize>],
    requested: Range<usize>,
) -> Result<Vec<u8>> {
    let mut packed_offset = 0_usize;
    let mut covered_until = requested.start;
    let mut output = Vec::with_capacity(requested.len());

    for authenticated in ranges {
        let next_offset = packed_offset
            .checked_add(authenticated.len())
            .ok_or(VerifierError::InvalidRange("packed range offset overflow"))?;
        if authenticated.end > covered_until && authenticated.start <= covered_until {
            let segment_end = authenticated.end.min(requested.end);
            let segment_start_in_range = covered_until
                .checked_sub(authenticated.start)
                .ok_or(VerifierError::InvalidRange("packed range offset underflow"))?;
            let segment_start = packed_offset
                .checked_add(segment_start_in_range)
                .ok_or(VerifierError::InvalidRange("packed range offset overflow"))?;
            let segment_end_in_range = segment_end
                .checked_sub(authenticated.start)
                .ok_or(VerifierError::InvalidRange("packed range offset underflow"))?;
            let segment_end_offset = packed_offset
                .checked_add(segment_end_in_range)
                .ok_or(VerifierError::InvalidRange("packed range offset overflow"))?;
            let segment = packed.get(segment_start..segment_end_offset).ok_or(
                VerifierError::InvalidRange("packed bytes do not match authenticated ranges"),
            )?;
            output.extend_from_slice(segment);
            covered_until = segment_end;
            if covered_until == requested.end {
                return Ok(output);
            }
        }
        packed_offset = next_offset;
    }

    Err(VerifierError::InvalidRange(
        "authenticated read crosses an undisclosed range",
    ))
}

fn validate_authenticated_ranges(transcript_len: usize, ranges: &[Range<usize>]) -> Result<usize> {
    if ranges.len() > MAX_AUTHENTICATED_RANGE_COUNT {
        return Err(VerifierError::LimitExceeded(
            "too many authenticated ranges",
        ));
    }
    let mut previous_end = 0;
    let mut disclosed_bytes = 0_usize;
    for range in ranges {
        if range.start >= range.end || range.end > transcript_len || range.start < previous_end {
            return Err(VerifierError::InvalidRange(
                "authenticated ranges are invalid",
            ));
        }
        disclosed_bytes =
            disclosed_bytes
                .checked_add(range.len())
                .ok_or(VerifierError::InvalidRange(
                    "authenticated range bytes overflow",
                ))?;
        if disclosed_bytes > MAX_RESPONSE_TRANSCRIPT_BYTES {
            return Err(VerifierError::LimitExceeded("authenticated range bytes"));
        }
        previous_end = range.end;
    }
    Ok(disclosed_bytes)
}

pub fn validate_ranges(ranges: &[RevealedRange], transcript_size: u64) -> Result<()> {
    if ranges.len() > u32::MAX as usize {
        return Err(VerifierError::InvalidRange("too many ranges"));
    }
    let mut previous_start = None;
    let mut previous_end = None;
    for range in ranges {
        if range.length == 0 {
            return Err(VerifierError::InvalidRange("range length must be positive"));
        }
        let end = range
            .start
            .checked_add(range.length)
            .ok_or(VerifierError::InvalidRange("range end overflows UInt64"))?;
        if end > transcript_size {
            return Err(VerifierError::InvalidRange("range exceeds transcript size"));
        }
        if u64::try_from(range.bytes.len()).unwrap_or(u64::MAX) != range.length {
            return Err(VerifierError::InvalidRange(
                "decoded range length does not match length field",
            ));
        }
        if let Some(start) = previous_start {
            if range.start <= start {
                return Err(VerifierError::InvalidRange(
                    "range starts are not strictly ascending",
                ));
            }
        }
        if let Some(end_before) = previous_end {
            if end_before > range.start {
                return Err(VerifierError::InvalidRange("ranges overlap"));
            }
        }
        previous_start = Some(range.start);
        previous_end = Some(end);
    }
    Ok(())
}

pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(bytes);
    let mut output = [0_u8; 32];
    output.copy_from_slice(&digest);
    output
}

pub fn verify_transcript_digest(
    transcript: &[u8],
    expected_size: u64,
    expected_sha256: &[u8; 32],
    ranges: &[RevealedRange],
) -> Result<()> {
    if u64::try_from(transcript.len()).unwrap_or(u64::MAX) != expected_size {
        return Err(VerifierError::InvalidRange(
            "transcript size does not match",
        ));
    }
    if sha256(transcript) != *expected_sha256 {
        return Err(VerifierError::InvalidRange(
            "transcript digest does not match",
        ));
    }
    validate_ranges(ranges, expected_size)?;
    for range in ranges {
        let start = usize::try_from(range.start)
            .map_err(|_| VerifierError::InvalidRange("range start does not fit usize"))?;
        let end = start
            .checked_add(range.bytes.len())
            .ok_or(VerifierError::InvalidRange("range end does not fit usize"))?;
        if transcript.get(start..end) != Some(range.bytes.as_slice()) {
            return Err(VerifierError::InvalidRange(
                "revealed bytes do not match transcript",
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRequireInfo {
    pub verified_member_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSortieBattleResult {
    pub api_win_rank: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedBinding {
    pub session_id: Uuid,
    pub binding_nonce: [u8; 32],
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRequireInfoRequest {
    pub binding: ParsedBinding,
}

pub fn parse_binding_value(value: &str) -> Result<ParsedBinding> {
    let bytes = decode_strict_base64url(value)
        .map_err(|_| VerifierError::InvalidBinding("binding is not strict base64url"))?;
    let expected_len = BINDING_PREFIX.len() + 2 + 16 + 2 + 32;
    if bytes.len() != expected_len || !bytes.starts_with(BINDING_PREFIX) {
        return Err(VerifierError::InvalidBinding("binding has invalid framing"));
    }
    let mut cursor = BINDING_PREFIX.len();
    let session_len = u16::from_be_bytes([bytes[cursor], bytes[cursor + 1]]);
    cursor += 2;
    if session_len != 16 {
        return Err(VerifierError::InvalidBinding("session ID length is not 16"));
    }
    let session_id = Uuid::from_slice(&bytes[cursor..cursor + 16])
        .map_err(|_| VerifierError::InvalidBinding("session ID is invalid"))?;
    if session_id.get_version_num() != 4 {
        return Err(VerifierError::InvalidBinding("session ID is not UUIDv4"));
    }
    cursor += 16;
    let nonce_len = u16::from_be_bytes([bytes[cursor], bytes[cursor + 1]]);
    cursor += 2;
    if nonce_len != 32 {
        return Err(VerifierError::InvalidBinding("nonce length is not 32"));
    }
    let mut binding_nonce = [0_u8; 32];
    binding_nonce.copy_from_slice(&bytes[cursor..cursor + 32]);
    Ok(ParsedBinding {
        session_id,
        binding_nonce,
        value: value.to_owned(),
    })
}

#[derive(Debug, Clone)]
struct Header {
    name: Vec<u8>,
    value: Vec<u8>,
    raw_value: Vec<u8>,
}

fn is_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
        || matches!(
            byte,
            b'!' | b'#'
                | b'$'
                | b'%'
                | b'&'
                | b'\''
                | b'*'
                | b'+'
                | b'-'
                | b'.'
                | b'^'
                | b'_'
                | b'`'
                | b'|'
                | b'~'
        )
}

fn find_crlf(bytes: &[u8], start: usize) -> Option<usize> {
    bytes[start..]
        .windows(2)
        .position(|window| window == b"\r\n")
        .map(|offset| start + offset)
}

fn trim_ows(bytes: &[u8]) -> &[u8] {
    let mut start = 0;
    let mut end = bytes.len();
    while start < end && matches!(bytes[start], b' ' | b'\t') {
        start += 1;
    }
    while end > start && matches!(bytes[end - 1], b' ' | b'\t') {
        end -= 1;
    }
    &bytes[start..end]
}

fn parse_message_head(
    raw: &[u8],
    expected_start_line: &[u8],
    limits: &ParserLimits,
) -> Result<(Vec<Header>, usize)> {
    if raw.len()
        > limits
            .response_transcript_bytes
            .max(limits.request_transcript_bytes)
    {
        return Err(VerifierError::LimitExceeded("transcript bytes"));
    }
    let first_end = find_crlf(raw, 0).ok_or(VerifierError::InvalidHttp("missing start line"))?;
    if &raw[..first_end] != expected_start_line {
        return Err(VerifierError::InvalidHttp("unexpected start line"));
    }
    let mut cursor = first_end + 2;
    let mut headers = Vec::new();
    loop {
        let line_end = find_crlf(raw, cursor).ok_or(VerifierError::InvalidHttp(
            "header line is not CRLF terminated",
        ))?;
        if line_end == cursor {
            let header_end = cursor + 2;
            if header_end > limits.http_header_bytes {
                return Err(VerifierError::LimitExceeded("HTTP header bytes"));
            }
            return Ok((headers, header_end));
        }
        if headers.len() == limits.http_header_count {
            return Err(VerifierError::LimitExceeded("HTTP header count"));
        }
        let line = &raw[cursor..line_end];
        let colon = line
            .iter()
            .position(|byte| *byte == b':')
            .ok_or(VerifierError::InvalidHttp("header has no colon"))?;
        if colon == 0
            || line[..colon].iter().any(|byte| !is_token_byte(*byte))
            || line[colon - 1].is_ascii_whitespace()
        {
            return Err(VerifierError::InvalidHttp("invalid header name"));
        }
        let raw_value = line[colon + 1..].to_vec();
        if raw_value
            .iter()
            .any(|byte| (*byte < 0x20 && !matches!(byte, b' ' | b'\t')) || *byte == 0x7f)
        {
            return Err(VerifierError::InvalidHttp("invalid header value"));
        }
        headers.push(Header {
            name: line[..colon].to_ascii_lowercase(),
            value: trim_ows(&raw_value).to_vec(),
            raw_value,
        });
        cursor = line_end + 2;
        if cursor > limits.http_header_bytes {
            return Err(VerifierError::LimitExceeded("HTTP header bytes"));
        }
    }
}

fn header_values<'a>(headers: &'a [Header], name: &[u8]) -> Vec<&'a Header> {
    headers
        .iter()
        .filter(|header| header.name == name)
        .collect()
}

fn ascii_case_insensitive_eq(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .all(|(left, right)| left.eq_ignore_ascii_case(right))
}

fn parse_framed_body(headers: &[Header], body: &[u8], max_body: usize) -> Result<Vec<u8>> {
    let content_lengths = header_values(headers, b"content-length");
    let transfer_encodings = header_values(headers, b"transfer-encoding");
    if content_lengths.len() > 1 || transfer_encodings.len() > 1 {
        return Err(VerifierError::InvalidHttp("duplicate framing header"));
    }
    if !content_lengths.is_empty() && !transfer_encodings.is_empty() {
        return Err(VerifierError::InvalidHttp(
            "Content-Length and Transfer-Encoding are both present",
        ));
    }
    if content_lengths.len() == 1 {
        let length = parse_http_content_length(&content_lengths[0].value)
            .map_err(|_| VerifierError::InvalidHttp("invalid Content-Length"))?;
        let length = usize::try_from(length)
            .map_err(|_| VerifierError::InvalidHttp("Content-Length does not fit usize"))?;
        if length > max_body || body.len() != length {
            return Err(VerifierError::InvalidHttp(
                "Content-Length does not match body",
            ));
        }
        return Ok(body.to_vec());
    }
    if transfer_encodings.len() == 1 {
        if !ascii_case_insensitive_eq(&transfer_encodings[0].value, b"chunked") {
            return Err(VerifierError::InvalidHttp("unsupported transfer coding"));
        }
        return decode_chunked(body, max_body);
    }
    Err(VerifierError::InvalidHttp("missing body framing"))
}

fn decode_chunked(body: &[u8], max_body: usize) -> Result<Vec<u8>> {
    let full_range = 0..body.len();
    let full_ranges = [full_range];
    let source = AuthenticatedByteSource::new(body, &full_ranges)?;
    let map = parse_chunked_body_map(&source, 0, max_body)?;
    let (decoded, disclosed_ranges) = pack_http_body(&source, &map)?;
    let disclosed_len: usize = disclosed_ranges.iter().map(Range::len).sum();
    if disclosed_len != map.logical_len || decoded.len() != map.logical_len {
        return Err(VerifierError::InvalidRange(
            "complete chunked body did not map to every logical byte",
        ));
    }
    Ok(decoded)
}

pub fn decode_chunked_http_body(body: &[u8], max_body: usize) -> Result<Vec<u8>> {
    decode_chunked(body, max_body)
}

struct OneByteReader<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl Read for OneByteReader<'_> {
    fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
        if self.position == self.bytes.len() || output.is_empty() {
            return Ok(0);
        }
        output[0] = self.bytes[self.position];
        self.position += 1;
        Ok(1)
    }
}

fn read_limited<R: Read>(reader: &mut R, max_bytes: usize) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut buffer = [0_u8; 8192];
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|_| VerifierError::InvalidHttp("gzip decoding failed"))?;
        if count == 0 {
            return Ok(output);
        }
        if output.len().saturating_add(count) > max_bytes {
            return Err(VerifierError::LimitExceeded("decompressed body bytes"));
        }
        output.extend_from_slice(&buffer[..count]);
    }
}

fn decode_content_encoding(headers: &[Header], body: &[u8], max_body: usize) -> Result<Vec<u8>> {
    let encodings = header_values(headers, b"content-encoding");
    if encodings.len() > 1 {
        return Err(VerifierError::InvalidHttp("duplicate Content-Encoding"));
    }
    if encodings.is_empty() || ascii_case_insensitive_eq(&encodings[0].value, b"identity") {
        if body.len() > max_body {
            return Err(VerifierError::LimitExceeded("decompressed body bytes"));
        }
        return Ok(body.to_vec());
    }
    if !ascii_case_insensitive_eq(&encodings[0].value, b"gzip") {
        return Err(VerifierError::InvalidHttp("unsupported Content-Encoding"));
    }
    let reader = OneByteReader {
        bytes: body,
        position: 0,
    };
    let mut decoder = GzDecoder::new(reader);
    let decoded = read_limited(&mut decoder, max_body)?;
    let reader = decoder.into_inner();
    if reader.position != reader.bytes.len() {
        return Err(VerifierError::InvalidHttp("gzip has trailing bytes"));
    }
    Ok(decoded)
}

pub fn parse_require_info_request(
    raw: &[u8],
    expected_server_identity: &str,
    limits: &ParserLimits,
) -> Result<ParsedRequireInfoRequest> {
    validate_server_identity(expected_server_identity)?;
    if raw.len() > limits.request_transcript_bytes {
        return Err(VerifierError::LimitExceeded("request transcript bytes"));
    }
    let start_line = format!("POST {REQUIRE_INFO_TARGET} HTTP/1.1");
    let (headers, body_start) = parse_message_head(raw, start_line.as_bytes(), limits)?;
    let hosts = header_values(&headers, b"host");
    if hosts.len() != 1 || hosts[0].value != expected_server_identity.as_bytes() {
        return Err(VerifierError::InvalidHttp("Host does not match allowlist"));
    }
    let bindings: Vec<&Header> = headers
        .iter()
        .filter(|header| header.name == BINDING_HEADER.to_ascii_lowercase().as_bytes())
        .collect();
    if bindings.len() != 1 || bindings[0].name != BINDING_HEADER.as_bytes().to_ascii_lowercase() {
        return Err(VerifierError::InvalidHttp(
            "binding header cardinality is invalid",
        ));
    }
    let binding_header = bindings[0];
    let mut expected_raw = vec![b' '];
    expected_raw.extend_from_slice(&binding_header.value);
    if binding_header.raw_value != expected_raw {
        return Err(VerifierError::InvalidBinding(
            "binding header must use one leading ASCII space and no trailing OWS",
        ));
    }
    let binding_value = std::str::from_utf8(&binding_header.value)
        .map_err(|_| VerifierError::InvalidBinding("binding is not ASCII"))?;
    let binding = parse_binding_value(binding_value)?;
    let _body = parse_framed_body(
        &headers,
        &raw[body_start..],
        limits.request_transcript_bytes,
    )?;
    Ok(ParsedRequireInfoRequest { binding })
}

pub fn validate_require_info_request_headerless(
    raw: &[u8],
    expected_server_identity: &str,
    limits: &ParserLimits,
) -> Result<()> {
    validate_server_identity(expected_server_identity)?;
    if raw.len() > limits.request_transcript_bytes {
        return Err(VerifierError::LimitExceeded("request transcript bytes"));
    }
    let start_line = format!("POST {REQUIRE_INFO_TARGET} HTTP/1.1");
    let (headers, body_start) = parse_message_head(raw, start_line.as_bytes(), limits)?;
    let hosts = header_values(&headers, b"host");
    if hosts.len() != 1 || hosts[0].value != expected_server_identity.as_bytes() {
        return Err(VerifierError::InvalidHttp("Host does not match allowlist"));
    }
    if headers.iter().any(|header| {
        header.name == BINDING_HEADER.to_ascii_lowercase().as_bytes()
    }) {
        return Err(VerifierError::InvalidHttp(
            "reserved FUSOU session-control header is forbidden",
        ));
    }
    parse_framed_body(
        &headers,
        &raw[body_start..],
        limits.request_transcript_bytes,
    )?;
    Ok(())
}

pub fn parse_require_info_response(raw: &[u8], limits: &ParserLimits) -> Result<ParsedRequireInfo> {
    if raw.len() > limits.response_transcript_bytes {
        return Err(VerifierError::LimitExceeded("response transcript bytes"));
    }
    let (headers, body_start) = parse_message_head(raw, b"HTTP/1.1 200 OK", limits)?;
    let framed = parse_framed_body(
        &headers,
        &raw[body_start..],
        limits.response_transcript_bytes,
    )?;
    let body = decode_content_encoding(&headers, &framed, limits.decompressed_body_bytes)?;
    if !body.starts_with(b"svdata=") {
        return Err(VerifierError::InvalidHttp(
            "body lacks exact svdata= prefix",
        ));
    }
    extract_member_id(&body[7..], limits)
}

pub fn validate_sortie_battleresult_request(
    raw: &[u8],
    expected_server_identity: &str,
    limits: &ParserLimits,
) -> Result<()> {
    validate_server_identity(expected_server_identity)?;
    if raw.len() > limits.request_transcript_bytes {
        return Err(VerifierError::LimitExceeded("request transcript bytes"));
    }
    let start_line = format!("POST {SORTIE_BATTLERESULT_TARGET} HTTP/1.1");
    let (headers, body_start) = parse_message_head(raw, start_line.as_bytes(), limits)?;
    let hosts = header_values(&headers, b"host");
    if hosts.len() != 1 || hosts[0].value != expected_server_identity.as_bytes() {
        return Err(VerifierError::InvalidHttp("Host does not match allowlist"));
    }
    if headers
        .iter()
        .any(|header| header.name == BINDING_HEADER.to_ascii_lowercase().as_bytes())
    {
        return Err(VerifierError::InvalidHttp(
            "reserved FUSOU session-control header is forbidden",
        ));
    }
    parse_framed_body(
        &headers,
        &raw[body_start..],
        limits.request_transcript_bytes,
    )?;
    Ok(())
}

pub fn parse_sortie_battleresult_response(
    raw: &[u8],
    limits: &ParserLimits,
) -> Result<ParsedSortieBattleResult> {
    if raw.len() > limits.response_transcript_bytes {
        return Err(VerifierError::LimitExceeded("response transcript bytes"));
    }
    let status_end =
        find_crlf(raw, 0).ok_or(VerifierError::InvalidHttp("missing response status line"))?;
    let status_line = &raw[..status_end];
    if !status_line.starts_with(b"HTTP/1.1 200 ") {
        return Err(VerifierError::InvalidHttp(
            "response status is not successful",
        ));
    }
    let (headers, body_start) = parse_message_head(raw, status_line, limits)?;
    let framed = parse_framed_body(
        &headers,
        &raw[body_start..],
        limits.response_transcript_bytes,
    )?;
    let body = decode_content_encoding(&headers, &framed, limits.decompressed_body_bytes)?;
    if !body.starts_with(b"svdata=") {
        return Err(VerifierError::InvalidHttp(
            "body lacks exact svdata= prefix",
        ));
    }
    extract_sortie_battleresult_rank(&body[7..], limits)
}

#[cfg(test)]
mod sortie_battleresult_parser_tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Write;

    const HOST: &str = "game.example.test";

    fn response(body: &[u8], extra_headers: &[u8]) -> Vec<u8> {
        let mut raw = format!(
            "HTTP/1.1 200 synthetic\r\n{}Content-Length: {}\r\n\r\n",
            String::from_utf8_lossy(extra_headers),
            body.len()
        )
        .into_bytes();
        raw.extend_from_slice(body);
        raw
    }

    fn json_response(json: &str) -> Vec<u8> {
        response(
            format!("svdata={json}").as_bytes(),
            b"Content-Type: application/json\r\n",
        )
    }

    fn request(path: &str, host: &str, extra_headers: &str) -> Vec<u8> {
        format!("POST {path} HTTP/1.1\r\nHost: {host}\r\n{extra_headers}Content-Length: 0\r\n\r\n")
            .into_bytes()
    }

    #[test]
    fn extracts_rank_from_success_response_and_accepts_gzip_content_coding() {
        let limits = ParserLimits::default();
        let parsed = parse_sortie_battleresult_response(
            &json_response(
                r#"{"api_data":{"opaque":{"flag":true},"api_win_rank":"S"},"api_result":1}"#,
            ),
            &limits,
        )
        .unwrap();
        assert_eq!(parsed.api_win_rank, "S");

        let body = b"svdata={\"api_result\":1,\"api_data\":{\"api_win_rank\":\"A\"}}";
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(body).unwrap();
        let compressed = encoder.finish().unwrap();
        let mut raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\n\r\n",
            compressed.len()
        )
        .into_bytes();
        raw.extend_from_slice(&compressed);
        assert_eq!(
            parse_sortie_battleresult_response(&raw, &limits)
                .unwrap()
                .api_win_rank,
            "A"
        );
    }

    #[test]
    fn rejects_wrong_rank_location_type_duplicate_or_escaped_target_keys() {
        let limits = ParserLimits::default();
        for json in [
            r#"{"api_result":1,"api_data":{"api_basic":{"api_win_rank":"S"}}}"#,
            r#"{"api_result":1,"api_data":{"api_win_rank":1}}"#,
            r#"{"api_result":1,"api_data":{"api_win_rank":"S","api_win_rank":"A"}}"#,
            r#"{"api_result":1,"api_data":{"api_win_rank":"S","api_win_\u0072ank":"A"}}"#,
            r#"{"api_result":1,"api_data":{"api_win_\u0072ank":"S"}}"#,
            r#"{"api_result":1,"api_data":{"api_win_rank":"S"},"api_result":1}"#,
            r#"{"api_result":"1","api_data":{"api_win_rank":"S"}}"#,
            r#"{"api_data":{"api_win_rank":"S"}}"#,
            r#"{"api_result":1,"api_data":{"api_win_rank":"S"}} trailing"#,
            r#"{"api_result":1,"api_data":{"opaque":{"x":1,"x":2},"api_win_rank":"S"}}"#,
        ] {
            assert!(
                parse_sortie_battleresult_response(&json_response(json), &limits).is_err(),
                "accepted invalid JSON: {json}"
            );
        }
    }

    #[test]
    fn rejects_bad_http_status_framing_and_session_control_headers() {
        let limits = ParserLimits::default();
        let mut truncated = json_response(r#"{"api_result":1,"api_data":{"api_win_rank":"S"}}"#);
        truncated.pop();
        assert!(parse_sortie_battleresult_response(&truncated, &limits).is_err());

        let mut ambiguous = response(
            b"svdata={\"api_result\":1,\"api_data\":{\"api_win_rank\":\"S\"}}",
            b"Transfer-Encoding: chunked\r\n",
        );
        assert!(parse_sortie_battleresult_response(&ambiguous, &limits).is_err());
        ambiguous.clear();
        ambiguous.extend_from_slice(
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nfoo\r\n0\r\n",
        );
        assert!(parse_sortie_battleresult_response(&ambiguous, &limits).is_err());

        assert!(
            parse_sortie_battleresult_response(
                &b"HTTP/1.1 500 Error\r\nContent-Length: 0\r\n\r\n"[..],
                &limits
            )
            .is_err()
        );
        assert!(
            validate_sortie_battleresult_request(
                &request(SORTIE_BATTLERESULT_TARGET, HOST, ""),
                HOST,
                &limits
            )
            .is_ok()
        );
        assert!(
            validate_sortie_battleresult_request(
                &request("/kcsapi/api_get_member/require_info", HOST, ""),
                HOST,
                &limits
            )
            .is_err()
        );
        assert!(
            validate_sortie_battleresult_request(
                &request(
                    SORTIE_BATTLERESULT_TARGET,
                    HOST,
                    "X-Attestation-Binding: value\r\n"
                ),
                HOST,
                &limits
            )
            .is_err()
        );
        assert!(
            validate_sortie_battleresult_request(
                &request(SORTIE_BATTLERESULT_TARGET, "other.example.test", ""),
                HOST,
                &limits
            )
            .is_err()
        );
    }
}

pub fn parse_require_info_request_source(
    source: &AuthenticatedByteSource<'_>,
    expected_server_identity: &str,
    limits: &ParserLimits,
) -> Result<ParsedRequireInfoRequest> {
    if source.len() > limits.request_transcript_bytes {
        return Err(VerifierError::LimitExceeded("request transcript bytes"));
    }
    let raw = source.read(0..source.len())?;
    parse_require_info_request(&raw, expected_server_identity, limits)
}

pub fn validate_require_info_request_headerless_source(
    source: &AuthenticatedByteSource<'_>,
    expected_server_identity: &str,
    limits: &ParserLimits,
) -> Result<()> {
    if source.len() > limits.request_transcript_bytes {
        return Err(VerifierError::LimitExceeded("request transcript bytes"));
    }
    let raw = source.read(0..source.len())?;
    validate_require_info_request_headerless(&raw, expected_server_identity, limits)
}

pub fn parse_require_info_response_source(
    source: &AuthenticatedByteSource<'_>,
    limits: &ParserLimits,
) -> Result<ParsedRequireInfo> {
    if source.len() > limits.response_transcript_bytes {
        return Err(VerifierError::LimitExceeded("response transcript bytes"));
    }
    let raw = source.read(0..source.len())?;
    parse_require_info_response(&raw, limits)
}

fn authenticated_prefix(source: &AuthenticatedByteSource<'_>, max_bytes: usize) -> Result<Vec<u8>> {
    let ranges = source.ranges();
    let Some(first) = ranges.first() else {
        return Err(VerifierError::InvalidRange(
            "sparse transcript does not disclose an authenticated prefix",
        ));
    };
    if first.start != 0 {
        return Err(VerifierError::InvalidRange(
            "sparse transcript does not disclose an authenticated prefix",
        ));
    }
    let mut end = first.end;
    for range in ranges.iter().skip(1) {
        if range.start != end {
            break;
        }
        end = range.end;
    }
    let end = end.min(max_bytes);
    source.read(0..end)
}

fn parse_sparse_message_head(
    source: &AuthenticatedByteSource<'_>,
    expected_start_line: &[u8],
    limits: &ParserLimits,
) -> Result<(Vec<Header>, usize)> {
    let prefix = authenticated_prefix(source, limits.http_header_bytes)?;
    parse_message_head(&prefix, expected_start_line, limits)
}

fn sparse_body_range(
    headers: &[Header],
    body_start: usize,
    transcript_len: usize,
    max_body: usize,
) -> Result<Range<usize>> {
    let content_lengths = header_values(headers, b"content-length");
    let transfer_encodings = header_values(headers, b"transfer-encoding");
    if content_lengths.len() > 1 || transfer_encodings.len() > 1 {
        return Err(VerifierError::InvalidHttp("duplicate framing header"));
    }
    if !transfer_encodings.is_empty() {
        return Err(VerifierError::SparseProfileUnsupported(
            "chunked transfer encoding requires an authenticated framing scan",
        ));
    }
    let Some(content_length) = content_lengths.first() else {
        return Err(VerifierError::InvalidHttp("missing body framing"));
    };
    let length = parse_http_content_length(&content_length.value)
        .map_err(|_| VerifierError::InvalidHttp("invalid Content-Length"))?;
    let length = usize::try_from(length)
        .map_err(|_| VerifierError::InvalidHttp("Content-Length does not fit usize"))?;
    if length > max_body {
        return Err(VerifierError::LimitExceeded("decompressed body bytes"));
    }
    let body_end = body_start
        .checked_add(length)
        .ok_or(VerifierError::InvalidHttp(
            "Content-Length overflows transcript",
        ))?;
    if body_end != transcript_len {
        return Err(VerifierError::InvalidHttp(
            "Content-Length does not match transcript length",
        ));
    }
    Ok(body_start..body_end)
}

fn sparse_response_body_map(
    headers: &[Header],
    source: &AuthenticatedByteSource<'_>,
    body_start: usize,
    max_body: usize,
) -> Result<HttpBodyMap> {
    let content_lengths = header_values(headers, b"content-length");
    let transfer_encodings = header_values(headers, b"transfer-encoding");
    if content_lengths.len() > 1 || transfer_encodings.len() > 1 {
        return Err(VerifierError::InvalidHttp("duplicate framing header"));
    }
    if !content_lengths.is_empty() && !transfer_encodings.is_empty() {
        return Err(VerifierError::InvalidHttp(
            "Content-Length and Transfer-Encoding are both present",
        ));
    }
    if let Some(content_length) = content_lengths.first() {
        let length = parse_http_content_length(&content_length.value)
            .map_err(|_| VerifierError::InvalidHttp("invalid Content-Length"))?;
        let length = usize::try_from(length)
            .map_err(|_| VerifierError::InvalidHttp("Content-Length does not fit usize"))?;
        if length > max_body {
            return Err(VerifierError::LimitExceeded("decompressed body bytes"));
        }
        let body_end = body_start
            .checked_add(length)
            .ok_or(VerifierError::InvalidHttp(
                "Content-Length overflows transcript",
            ))?;
        if body_end != source.len() {
            return Err(VerifierError::InvalidHttp(
                "Content-Length does not match transcript length",
            ));
        }
        return Ok(HttpBodyMap {
            logical_len: length,
            segments: if length == 0 {
                Vec::new()
            } else {
                vec![HttpBodySegment {
                    logical: 0..length,
                    wire: body_start..body_end,
                }]
            },
            framing_ranges: Vec::new(),
        });
    }
    let Some(transfer_encoding) = transfer_encodings.first() else {
        return Err(VerifierError::InvalidHttp("missing body framing"));
    };
    if !ascii_case_insensitive_eq(&transfer_encoding.value, b"chunked") {
        return Err(VerifierError::InvalidHttp("unsupported transfer coding"));
    }
    parse_chunked_body_map(source, body_start, max_body)
}

fn read_chunk_framing_byte(source: &AuthenticatedByteSource<'_>, position: usize) -> Result<u8> {
    let end = position
        .checked_add(1)
        .ok_or(VerifierError::InvalidHttp("chunk framing offset overflows"))?;
    if end > source.len() {
        return Err(VerifierError::InvalidHttp("chunked body is truncated"));
    }
    source
        .read(position..end)?
        .first()
        .copied()
        .ok_or(VerifierError::InvalidHttp("chunked body is truncated"))
}

fn read_chunk_size_line(
    source: &AuthenticatedByteSource<'_>,
    cursor: &mut usize,
) -> Result<(Vec<u8>, Range<usize>)> {
    let start = *cursor;
    let mut line = Vec::new();
    loop {
        let byte = read_chunk_framing_byte(source, *cursor)?;
        *cursor = cursor
            .checked_add(1)
            .ok_or(VerifierError::InvalidHttp("chunk framing offset overflows"))?;
        match byte {
            b'\r' => {
                let line_feed = read_chunk_framing_byte(source, *cursor)?;
                *cursor = cursor
                    .checked_add(1)
                    .ok_or(VerifierError::InvalidHttp("chunk framing offset overflows"))?;
                if line_feed != b'\n' {
                    return Err(VerifierError::InvalidHttp(
                        "chunk size line is not CRLF terminated",
                    ));
                }
                return Ok((line, start..*cursor));
            }
            b'\n' => {
                return Err(VerifierError::InvalidHttp(
                    "chunk size line is not CRLF terminated",
                ))
            }
            byte => {
                line.push(byte);
                if line.len() > 16 {
                    return Err(VerifierError::InvalidHttp("invalid chunk size"));
                }
            }
        }
    }
}

fn parse_chunked_body_map(
    source: &AuthenticatedByteSource<'_>,
    body_start: usize,
    max_body: usize,
) -> Result<HttpBodyMap> {
    if body_start > source.len() {
        return Err(VerifierError::InvalidHttp(
            "chunked body starts outside the transcript",
        ));
    }
    let mut cursor = body_start;
    let mut logical_len = 0_usize;
    let mut segments = Vec::new();
    let mut framing_ranges = Vec::new();

    loop {
        let (size_line, size_line_range) = read_chunk_size_line(source, &mut cursor)?;
        framing_ranges.push(size_line_range);
        let size = parse_http_chunk_size(&size_line)?;
        if size == 0 {
            let terminator_end = cursor
                .checked_add(2)
                .ok_or(VerifierError::InvalidHttp("chunk framing offset overflows"))?;
            if terminator_end > source.len() {
                return Err(VerifierError::InvalidHttp("chunked body is truncated"));
            }
            if source.read(cursor..terminator_end)? != b"\r\n" {
                return Err(VerifierError::InvalidHttp("chunk trailers are not allowed"));
            }
            framing_ranges.push(cursor..terminator_end);
            cursor = terminator_end;
            if cursor != source.len() {
                return Err(VerifierError::InvalidHttp(
                    "trailing bytes after chunked body",
                ));
            }
            break;
        }

        if segments.len() >= MAX_HTTP_CHUNK_COUNT {
            return Err(VerifierError::LimitExceeded("HTTP chunk count"));
        }
        let next_logical_len = logical_len
            .checked_add(size)
            .ok_or(VerifierError::InvalidHttp("chunked body length overflows"))?;
        if next_logical_len > max_body {
            return Err(VerifierError::LimitExceeded("decompressed body bytes"));
        }
        let data_start = cursor;
        let data_end = data_start
            .checked_add(size)
            .ok_or(VerifierError::InvalidHttp("chunk body overflows"))?;
        let chunk_end = data_end
            .checked_add(2)
            .ok_or(VerifierError::InvalidHttp("chunk body overflows"))?;
        if chunk_end > source.len() {
            return Err(VerifierError::InvalidHttp("chunked body is truncated"));
        }
        if source.read(data_end..chunk_end)? != b"\r\n" {
            return Err(VerifierError::InvalidHttp(
                "chunk body is not CRLF terminated",
            ));
        }
        segments.push(HttpBodySegment {
            logical: logical_len..next_logical_len,
            wire: data_start..data_end,
        });
        framing_ranges.push(data_end..chunk_end);
        logical_len = next_logical_len;
        cursor = chunk_end;
    }

    Ok(HttpBodyMap {
        logical_len,
        segments,
        framing_ranges,
    })
}

fn pack_http_body(
    source: &AuthenticatedByteSource<'_>,
    map: &HttpBodyMap,
) -> Result<(Vec<u8>, Vec<Range<usize>>)> {
    let authenticated_ranges = source.ranges();
    let mut authenticated_index = 0;
    let mut packed = Vec::new();
    let mut logical_ranges = Vec::new();

    for segment in &map.segments {
        while authenticated_index < authenticated_ranges.len()
            && authenticated_ranges[authenticated_index].end <= segment.wire.start
        {
            authenticated_index += 1;
        }
        let mut index = authenticated_index;
        while index < authenticated_ranges.len()
            && authenticated_ranges[index].start < segment.wire.end
        {
            let authenticated = &authenticated_ranges[index];
            let start = authenticated.start.max(segment.wire.start);
            let end = authenticated.end.min(segment.wire.end);
            if start < end {
                let logical_start = segment
                    .logical
                    .start
                    .checked_add(start - segment.wire.start)
                    .ok_or(VerifierError::InvalidRange(
                        "logical HTTP body offset overflows",
                    ))?;
                let logical_end =
                    logical_start
                        .checked_add(end - start)
                        .ok_or(VerifierError::InvalidRange(
                            "logical HTTP body offset overflows",
                        ))?;
                packed.extend_from_slice(&source.read(start..end)?);
                logical_ranges.push(logical_start..logical_end);
                if logical_ranges.len() > MAX_AUTHENTICATED_RANGE_COUNT {
                    return Err(VerifierError::LimitExceeded(
                        "too many authenticated body ranges",
                    ));
                }
            }
            index += 1;
        }
        while authenticated_index < authenticated_ranges.len()
            && authenticated_ranges[authenticated_index].end <= segment.wire.end
        {
            authenticated_index += 1;
        }
    }
    validate_authenticated_ranges(map.logical_len, &logical_ranges)?;
    Ok((packed, logical_ranges))
}

fn read_complete_http_body(
    source: &AuthenticatedByteSource<'_>,
    map: &HttpBodyMap,
) -> Result<Vec<u8>> {
    let (body, ranges) = pack_http_body(source, map)?;
    let disclosed_len: usize = ranges.iter().map(Range::len).sum();
    if disclosed_len != map.logical_len || body.len() != map.logical_len {
        return Err(VerifierError::InvalidRange(
            "HTTP body is not fully authenticated",
        ));
    }
    Ok(body)
}

fn append_mapped_range_report(
    report: &mut Vec<SparseResponseRangeReport>,
    map: &HttpBodyMap,
    logical: Range<usize>,
    kind: SparseResponseRangeKind,
) -> Result<()> {
    for wire in map.map_range(logical)? {
        report.push(SparseResponseRangeReport {
            start: wire.start,
            length: wire.len(),
            kind,
        });
    }
    Ok(())
}

pub fn parse_require_info_request_sparse_source(
    source: &AuthenticatedByteSource<'_>,
    expected_server_identity: &str,
    limits: &ParserLimits,
) -> Result<ParsedRequireInfoRequest> {
    if source.len() > limits.request_transcript_bytes {
        return Err(VerifierError::LimitExceeded("request transcript bytes"));
    }
    let start_line = format!("POST {REQUIRE_INFO_TARGET} HTTP/1.1");
    let (headers, body_start) = parse_sparse_message_head(source, start_line.as_bytes(), limits)?;
    let hosts = header_values(&headers, b"host");
    if hosts.len() != 1 || hosts[0].value != expected_server_identity.as_bytes() {
        return Err(VerifierError::InvalidHttp("Host does not match allowlist"));
    }
    let bindings = header_values(&headers, BINDING_HEADER.to_ascii_lowercase().as_bytes());
    if bindings.len() != 1 {
        return Err(VerifierError::InvalidHttp(
            "binding header cardinality is invalid",
        ));
    }
    let binding_header = bindings[0];
    let mut expected_raw = vec![b' '];
    expected_raw.extend_from_slice(&binding_header.value);
    if binding_header.raw_value != expected_raw {
        return Err(VerifierError::InvalidBinding(
            "binding header must use one leading ASCII space and no trailing OWS",
        ));
    }
    let binding_value = std::str::from_utf8(&binding_header.value)
        .map_err(|_| VerifierError::InvalidBinding("binding is not ASCII"))?;
    let binding = parse_binding_value(binding_value)?;
    let body = sparse_body_range(
        &headers,
        body_start,
        source.len(),
        limits.request_transcript_bytes,
    )?;
    if !body.is_empty() {
        return Err(VerifierError::SparseProfileUnsupported(
            "require_info request bodies are not part of the sparse semantic contract",
        ));
    }
    Ok(ParsedRequireInfoRequest { binding })
}

pub fn validate_require_info_request_headerless_sparse_source(
    source: &AuthenticatedByteSource<'_>,
    expected_server_identity: &str,
    limits: &ParserLimits,
) -> Result<()> {
    if source.len() > limits.request_transcript_bytes {
        return Err(VerifierError::LimitExceeded("request transcript bytes"));
    }
    let start_line = format!("POST {REQUIRE_INFO_TARGET} HTTP/1.1");
    let (headers, body_start) =
        parse_sparse_message_head(source, start_line.as_bytes(), limits)?;
    let hosts = header_values(&headers, b"host");
    if hosts.len() != 1 || hosts[0].value != expected_server_identity.as_bytes() {
        return Err(VerifierError::InvalidHttp("Host does not match allowlist"));
    }
    if headers.iter().any(|header| {
        header.name == BINDING_HEADER.to_ascii_lowercase().as_bytes()
    }) {
        return Err(VerifierError::InvalidHttp(
            "reserved FUSOU session-control header is forbidden",
        ));
    }
    let body = sparse_body_range(
        &headers,
        body_start,
        source.len(),
        limits.request_transcript_bytes,
    )?;
    if !body.is_empty() {
        return Err(VerifierError::SparseProfileUnsupported(
            "require_info request bodies are not part of the sparse semantic contract",
        ));
    }
    Ok(())
}

pub fn parse_require_info_response_sparse_source(
    source: &AuthenticatedByteSource<'_>,
    limits: &ParserLimits,
) -> Result<ParsedRequireInfo> {
    if source.len() > limits.response_transcript_bytes {
        return Err(VerifierError::LimitExceeded("response transcript bytes"));
    }
    let (headers, body_start) = parse_sparse_message_head(source, b"HTTP/1.1 200 OK", limits)?;
    let body_map = sparse_response_body_map(
        &headers,
        source,
        body_start,
        limits.response_transcript_bytes,
    )?;
    let encodings = header_values(&headers, b"content-encoding");
    if encodings.len() > 1 {
        return Err(VerifierError::InvalidHttp("duplicate Content-Encoding"));
    }
    if encodings
        .first()
        .is_some_and(|header| !ascii_case_insensitive_eq(&header.value, b"identity"))
    {
        return Err(VerifierError::SparseProfileUnsupported(
            "compressed response bodies do not have independently authenticated JSON token ranges",
        ));
    }
    let (body_bytes, body_ranges) = pack_http_body(source, &body_map)?;
    let body_source =
        AuthenticatedByteSource::from_packed(&body_bytes, body_map.logical_len, &body_ranges)?;
    if body_map.logical_len < 7 || body_source.read(0..7)? != b"svdata=" {
        return Err(VerifierError::InvalidHttp(
            "body lacks exact svdata= prefix",
        ));
    }
    extract_member_id_sparse(&body_source, 7..body_map.logical_len, limits)
}

pub fn plan_require_info_response_sparse_ranges(
    raw: &[u8],
    limits: &ParserLimits,
) -> Result<Vec<Range<usize>>> {
    let (ranges, _) = plan_require_info_response_sparse_range_report(raw, limits)?;
    Ok(ranges)
}

/// Plans candidate byte ranges in the original HTTP wire transcript.
///
/// The returned ranges are not evidence that omitted JSON bytes form one
/// value. Always run the independent sparse parser on the authenticated source.
pub fn plan_require_info_response_sparse_range_report(
    raw: &[u8],
    limits: &ParserLimits,
) -> Result<(Vec<Range<usize>>, Vec<SparseResponseRangeReport>)> {
    if raw.len() > limits.response_transcript_bytes {
        return Err(VerifierError::LimitExceeded("response transcript bytes"));
    }
    let (headers, body_start) = parse_message_head(raw, b"HTTP/1.1 200 OK", limits)?;
    let full_range = 0..raw.len();
    let full_ranges = [full_range];
    let source = AuthenticatedByteSource::new(raw, &full_ranges)?;
    let body_map = sparse_response_body_map(
        &headers,
        &source,
        body_start,
        limits.response_transcript_bytes,
    )?;
    let encodings = header_values(&headers, b"content-encoding");
    if encodings.len() > 1 {
        return Err(VerifierError::InvalidHttp("duplicate Content-Encoding"));
    }
    if encodings
        .first()
        .is_some_and(|header| !ascii_case_insensitive_eq(&header.value, b"identity"))
    {
        return Err(VerifierError::SparseProfileUnsupported(
            "compressed response bodies do not have independently authenticated JSON token ranges",
        ));
    }
    let body = read_complete_http_body(&source, &body_map)?;
    if body_map.logical_len < 7 || &body[..7] != b"svdata=" {
        return Err(VerifierError::InvalidHttp(
            "body lacks exact svdata= prefix",
        ));
    }

    let mut report = vec![SparseResponseRangeReport {
        start: 0,
        length: body_start,
        kind: SparseResponseRangeKind::HttpHeaders,
    }];
    for framing_range in &body_map.framing_ranges {
        report.push(SparseResponseRangeReport {
            start: framing_range.start,
            length: framing_range.len(),
            kind: SparseResponseRangeKind::HttpChunkFraming,
        });
    }
    append_mapped_range_report(
        &mut report,
        &body_map,
        0..7,
        SparseResponseRangeKind::SvdataPrefix,
    )?;
    let mut collector = SemanticJsonRangeCollector::new(&body, 7..body_map.logical_len, limits);
    collector.collect()?;
    for entry in collector.report {
        append_mapped_range_report(
            &mut report,
            &body_map,
            entry.start..entry.start + entry.length,
            entry.kind,
        )?;
    }
    report.sort_by_key(|entry| entry.start);
    let ranges = merge_sparse_response_range_report(&report);
    validate_authenticated_ranges(raw.len(), &ranges)?;
    Ok((ranges, report))
}

fn merge_sparse_response_range_report(report: &[SparseResponseRangeReport]) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    for entry in report {
        append_merged_range(&mut ranges, entry.start..entry.start + entry.length);
    }
    ranges
}

fn append_merged_range(ranges: &mut Vec<Range<usize>>, range: Range<usize>) {
    if range.start == range.end {
        return;
    }
    if let Some(previous) = ranges.last_mut() {
        if previous.end >= range.start {
            previous.end = previous.end.max(range.end);
            return;
        }
    }
    ranges.push(range);
}

#[derive(Debug, Clone)]
struct ParsedJsonString<'a> {
    value: Cow<'a, str>,
    had_escape: bool,
}

struct JsonCursor<'a> {
    bytes: &'a [u8],
    position: usize,
    limits: &'a ParserLimits,
}

struct SemanticJsonRangeCollector<'a> {
    cursor: JsonCursor<'a>,
    base: usize,
    report: Vec<SparseResponseRangeReport>,
}

impl<'a> SemanticJsonRangeCollector<'a> {
    fn new(bytes: &'a [u8], range: Range<usize>, limits: &'a ParserLimits) -> Self {
        Self {
            cursor: JsonCursor::new(&bytes[range.clone()], limits),
            base: range.start,
            report: Vec::new(),
        }
    }

    fn claim(&mut self, range: Range<usize>, kind: SparseResponseRangeKind) {
        if range.start == range.end {
            return;
        }
        let range = (self.base + range.start)..(self.base + range.end);
        self.report.push(SparseResponseRangeReport {
            start: range.start,
            length: range.len(),
            kind,
        });
    }

    fn skip_whitespace(&mut self) {
        let start = self.cursor.position;
        self.cursor.skip_whitespace();
        self.claim(
            start..self.cursor.position,
            SparseResponseRangeKind::JsonStructure,
        );
    }

    fn expect_byte(&mut self, expected: u8) -> Result<()> {
        let start = self.cursor.position;
        let result = self.cursor.expect_byte(expected);
        if result.is_ok() {
            self.claim(
                start..self.cursor.position,
                SparseResponseRangeKind::JsonStructure,
            );
        }
        result
    }

    fn parse_key(&mut self, kind: SparseResponseRangeKind) -> Result<ParsedJsonString<'a>> {
        let start = self.cursor.position;
        let parsed = self.cursor.parse_string()?;
        self.claim(start..self.cursor.position, kind);
        Ok(parsed)
    }

    fn parse_number(&mut self, kind: SparseResponseRangeKind) -> Result<&'a [u8]> {
        let start = self.cursor.position;
        let token = self.cursor.parse_number()?;
        self.claim(start..self.cursor.position, kind);
        Ok(token)
    }

    fn skip_opaque_value(&mut self, depth: usize) -> Result<()> {
        let start = self.cursor.position;
        let mut opaque = JsonCursor::new(&self.cursor.bytes[start..], self.cursor.limits);
        opaque.skip_value(depth)?;
        self.cursor.position = start + opaque.position;
        Ok(())
    }

    fn collect(&mut self) -> Result<()> {
        if self.cursor.bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            return Err(VerifierError::InvalidJson("JSON BOM is not allowed"));
        }
        self.collect_root()?;
        if self.cursor.position != self.cursor.bytes.len() {
            return Err(VerifierError::InvalidJson(
                "trailing JSON bytes are not allowed",
            ));
        }
        Ok(())
    }

    fn collect_root(&mut self) -> Result<()> {
        self.expect_byte(b'{')?;
        let mut keys: Vec<Cow<'a, str>> = Vec::new();
        let mut result_seen = false;
        let mut data_seen = false;
        self.skip_whitespace();
        if self.cursor.peek() == Some(b'}') {
            return Err(VerifierError::InvalidJson(
                "required JSON members are missing",
            ));
        }
        loop {
            let key = self.parse_key(SparseResponseRangeKind::RootKey)?;
            if keys
                .iter()
                .any(|known| known.as_ref() == key.value.as_ref())
            {
                return Err(VerifierError::InvalidJson("duplicate JSON object key"));
            }
            keys.push(key.value.clone());
            self.skip_whitespace();
            self.expect_byte(b':')?;
            self.skip_whitespace();
            if target_key(&key, "api_result")? {
                if self.parse_number(SparseResponseRangeKind::ApiResultValue)? != b"1" {
                    return Err(VerifierError::InvalidJson("api_result is not number 1"));
                }
                result_seen = true;
            } else if target_key(&key, "api_data")? {
                self.collect_api_data()?;
                data_seen = true;
            } else {
                self.skip_opaque_value(1)?;
            }
            self.skip_whitespace();
            match self.cursor.peek() {
                Some(b',') => self.expect_byte(b',')?,
                Some(b'}') => {
                    self.expect_byte(b'}')?;
                    break;
                }
                _ => return Err(VerifierError::InvalidJson("invalid root object separator")),
            }
            self.skip_whitespace();
        }
        if !result_seen || !data_seen {
            return Err(VerifierError::InvalidJson(
                "required JSON members are missing",
            ));
        }
        Ok(())
    }

    fn collect_api_data(&mut self) -> Result<()> {
        self.expect_byte(b'{')?;
        let mut keys: Vec<Cow<'a, str>> = Vec::new();
        let mut basic_seen = false;
        self.skip_whitespace();
        if self.cursor.peek() == Some(b'}') {
            return Err(VerifierError::InvalidJson("api_basic is missing"));
        }
        loop {
            let key = self.parse_key(SparseResponseRangeKind::ApiDataKey)?;
            if keys
                .iter()
                .any(|known| known.as_ref() == key.value.as_ref())
            {
                return Err(VerifierError::InvalidJson("duplicate JSON object key"));
            }
            keys.push(key.value.clone());
            self.skip_whitespace();
            self.expect_byte(b':')?;
            self.skip_whitespace();
            if target_key(&key, "api_basic")? {
                self.collect_api_basic()?;
                basic_seen = true;
            } else {
                self.skip_opaque_value(2)?;
            }
            self.skip_whitespace();
            match self.cursor.peek() {
                Some(b',') => self.expect_byte(b',')?,
                Some(b'}') => {
                    self.expect_byte(b'}')?;
                    break;
                }
                _ => return Err(VerifierError::InvalidJson("invalid api_data separator")),
            }
            self.skip_whitespace();
        }
        if !basic_seen {
            return Err(VerifierError::InvalidJson("api_basic is missing"));
        }
        Ok(())
    }

    fn collect_api_basic(&mut self) -> Result<()> {
        self.expect_byte(b'{')?;
        let mut keys: Vec<Cow<'a, str>> = Vec::new();
        let mut member_seen = false;
        self.skip_whitespace();
        if self.cursor.peek() == Some(b'}') {
            return Err(VerifierError::InvalidJson("api_member_id is missing"));
        }
        loop {
            let key = self.parse_key(SparseResponseRangeKind::ApiBasicKey)?;
            if keys
                .iter()
                .any(|known| known.as_ref() == key.value.as_ref())
            {
                return Err(VerifierError::InvalidJson("duplicate JSON object key"));
            }
            keys.push(key.value.clone());
            self.skip_whitespace();
            self.expect_byte(b':')?;
            self.skip_whitespace();
            if target_key(&key, "api_member_id")? {
                let token = self.parse_number(SparseResponseRangeKind::ApiMemberIdValue)?;
                if token.is_empty()
                    || token[0] == b'0'
                    || token.len() > 16
                    || !token.iter().all(|byte| byte.is_ascii_digit())
                {
                    return Err(VerifierError::InvalidJson(
                        "api_member_id is not a canonical decimal number",
                    ));
                }
                member_seen = true;
            } else {
                self.skip_opaque_value(3)?;
            }
            self.skip_whitespace();
            match self.cursor.peek() {
                Some(b',') => self.expect_byte(b',')?,
                Some(b'}') => {
                    self.expect_byte(b'}')?;
                    break;
                }
                _ => return Err(VerifierError::InvalidJson("invalid api_basic separator")),
            }
            self.skip_whitespace();
        }
        if !member_seen {
            return Err(VerifierError::InvalidJson("api_member_id is missing"));
        }
        Ok(())
    }
}

impl<'a> JsonCursor<'a> {
    fn new(bytes: &'a [u8], limits: &'a ParserLimits) -> Self {
        Self {
            bytes,
            position: 0,
            limits,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.position).copied()
    }

    fn skip_whitespace(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.position += 1;
        }
    }

    fn expect_byte(&mut self, expected: u8) -> Result<()> {
        if self.peek() == Some(expected) {
            self.position += 1;
            Ok(())
        } else {
            Err(VerifierError::InvalidJson("unexpected JSON byte"))
        }
    }

    fn parse_string(&mut self) -> Result<ParsedJsonString<'a>> {
        self.expect_byte(b'"')?;
        let source_start = self.position;
        let mut decoded: Option<String> = None;
        let mut decoded_len = 0;
        let mut had_escape = false;
        loop {
            let segment_start = self.position;
            while let Some(byte) = self.peek() {
                match byte {
                    b'"' | b'\\' => break,
                    byte if byte < 0x20 => {
                        return Err(VerifierError::InvalidJson("control byte in JSON string"));
                    }
                    _ => {
                        self.position += 1;
                        if self.position - source_start > self.limits.game_json_string_bytes {
                            return Err(VerifierError::LimitExceeded("JSON string bytes"));
                        }
                    }
                }
            }
            let segment = std::str::from_utf8(&self.bytes[segment_start..self.position])
                .map_err(|_| VerifierError::InvalidJson("invalid UTF-8 string"))?;
            if let Some(value) = decoded.as_mut() {
                value.push_str(segment);
                decoded_len = value.len();
            } else {
                decoded_len += segment.len();
            }
            match self.peek() {
                Some(b'"') => {
                    let source_len = self.position - source_start;
                    if source_len > self.limits.game_json_string_bytes
                        || decoded_len > self.limits.game_json_string_bytes
                    {
                        return Err(VerifierError::LimitExceeded("JSON string bytes"));
                    }
                    self.position += 1;
                    let value = match decoded {
                        Some(value) => Cow::Owned(value),
                        None => Cow::Borrowed(segment),
                    };
                    return Ok(ParsedJsonString { value, had_escape });
                }
                Some(b'\\') => {
                    if decoded.is_none() {
                        let prefix = std::str::from_utf8(&self.bytes[source_start..self.position])
                            .map_err(|_| VerifierError::InvalidJson("invalid UTF-8 string"))?;
                        let mut value = String::with_capacity(prefix.len());
                        value.push_str(prefix);
                        decoded = Some(value);
                    }
                    self.position += 1;
                    let character = self.parse_escape_character()?;
                    decoded
                        .as_mut()
                        .expect("escaped strings have a decoded buffer")
                        .push(character);
                    decoded_len = decoded
                        .as_ref()
                        .expect("escaped strings have a decoded buffer")
                        .len();
                    had_escape = true;
                    if self.position - source_start > self.limits.game_json_string_bytes
                        || decoded_len > self.limits.game_json_string_bytes
                    {
                        return Err(VerifierError::LimitExceeded("JSON string bytes"));
                    }
                }
                None => {
                    return Err(VerifierError::InvalidJson("unterminated JSON string"));
                }
                _ => unreachable!("string scanner stops only at a quote or escape"),
            }
        }
    }

    fn skip_string(&mut self) -> Result<()> {
        self.expect_byte(b'"')?;
        let source_start = self.position;
        let mut decoded_len = 0;
        loop {
            let segment_start = self.position;
            while let Some(byte) = self.peek() {
                match byte {
                    b'"' | b'\\' => break,
                    byte if byte < 0x20 => {
                        return Err(VerifierError::InvalidJson("control byte in JSON string"));
                    }
                    _ => {
                        self.position += 1;
                        if self.position - source_start > self.limits.game_json_string_bytes {
                            return Err(VerifierError::LimitExceeded("JSON string bytes"));
                        }
                    }
                }
            }
            let segment = std::str::from_utf8(&self.bytes[segment_start..self.position])
                .map_err(|_| VerifierError::InvalidJson("invalid UTF-8 string"))?;
            decoded_len += segment.len();
            match self.peek() {
                Some(b'"') => {
                    if self.position - source_start > self.limits.game_json_string_bytes
                        || decoded_len > self.limits.game_json_string_bytes
                    {
                        return Err(VerifierError::LimitExceeded("JSON string bytes"));
                    }
                    self.position += 1;
                    return Ok(());
                }
                Some(b'\\') => {
                    self.position += 1;
                    decoded_len += self.parse_escape_character()?.len_utf8();
                    if self.position - source_start > self.limits.game_json_string_bytes
                        || decoded_len > self.limits.game_json_string_bytes
                    {
                        return Err(VerifierError::LimitExceeded("JSON string bytes"));
                    }
                }
                None => return Err(VerifierError::InvalidJson("unterminated JSON string")),
                _ => unreachable!("string scanner stops only at a quote or escape"),
            }
        }
    }

    fn parse_escape_character(&mut self) -> Result<char> {
        let escape = self
            .peek()
            .ok_or(VerifierError::InvalidJson("truncated JSON escape"))?;
        self.position += 1;
        match escape {
            b'"' => Ok('"'),
            b'\\' => Ok('\\'),
            b'/' => Ok('/'),
            b'b' => Ok('\u{0008}'),
            b'f' => Ok('\u{000c}'),
            b'n' => Ok('\n'),
            b'r' => Ok('\r'),
            b't' => Ok('\t'),
            b'u' => {
                let high = self.parse_hex_quad()?;
                if (0xD800..=0xDBFF).contains(&high) {
                    if self.bytes.get(self.position..self.position + 2) != Some(b"\\u") {
                        return Err(VerifierError::InvalidJson(
                            "unpaired high surrogate in JSON string",
                        ));
                    }
                    self.position += 2;
                    let low = self.parse_hex_quad()?;
                    if !(0xDC00..=0xDFFF).contains(&low) {
                        return Err(VerifierError::InvalidJson(
                            "invalid surrogate pair in JSON string",
                        ));
                    }
                    let scalar =
                        0x1_0000_u32 + (u32::from(high - 0xD800) << 10) + u32::from(low - 0xDC00);
                    char::from_u32(scalar)
                        .ok_or(VerifierError::InvalidJson("invalid Unicode scalar"))
                } else if (0xDC00..=0xDFFF).contains(&high) {
                    Err(VerifierError::InvalidJson(
                        "unpaired low surrogate in JSON string",
                    ))
                } else {
                    char::from_u32(high as u32)
                        .ok_or(VerifierError::InvalidJson("invalid Unicode scalar"))
                }
            }
            _ => Err(VerifierError::InvalidJson("invalid JSON escape")),
        }
    }

    fn parse_hex_quad(&mut self) -> Result<u16> {
        let bytes = self
            .bytes
            .get(self.position..self.position + 4)
            .ok_or(VerifierError::InvalidJson("truncated Unicode escape"))?;
        if !bytes.iter().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(VerifierError::InvalidJson("invalid Unicode escape"));
        }
        self.position += 4;
        u16::from_str_radix(
            std::str::from_utf8(bytes)
                .map_err(|_| VerifierError::InvalidJson("invalid Unicode escape"))?,
            16,
        )
        .map_err(|_| VerifierError::InvalidJson("invalid Unicode escape"))
    }

    fn parse_number(&mut self) -> Result<&'a [u8]> {
        let start = self.position;
        if self.peek() == Some(b'-') {
            self.position += 1;
        }
        match self.peek() {
            Some(b'0') => self.position += 1,
            Some(byte @ b'1'..=b'9') => {
                let _ = byte;
                self.position += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.position += 1;
                }
            }
            _ => return Err(VerifierError::InvalidJson("invalid JSON number")),
        }
        if self.peek() == Some(b'.') {
            self.position += 1;
            let fraction_start = self.position;
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.position += 1;
            }
            if self.position == fraction_start {
                return Err(VerifierError::InvalidJson("invalid JSON number fraction"));
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.position += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.position += 1;
            }
            let exponent_start = self.position;
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.position += 1;
            }
            if self.position == exponent_start {
                return Err(VerifierError::InvalidJson("invalid JSON number exponent"));
            }
        }
        Ok(&self.bytes[start..self.position])
    }

    fn parse_literal(&mut self, literal: &[u8]) -> Result<()> {
        if self.bytes.get(self.position..self.position + literal.len()) == Some(literal) {
            self.position += literal.len();
            Ok(())
        } else {
            Err(VerifierError::InvalidJson("invalid JSON literal"))
        }
    }

    fn skip_value(&mut self, depth: usize) -> Result<()> {
        if depth > self.limits.json_depth {
            return Err(VerifierError::LimitExceeded("JSON depth"));
        }
        self.skip_whitespace();
        match self.peek() {
            Some(b'"') => self.skip_string(),
            Some(b'{') => self.skip_object(depth + 1),
            Some(b'[') => self.skip_array(depth + 1),
            Some(b't') => self.parse_literal(b"true"),
            Some(b'f') => self.parse_literal(b"false"),
            Some(b'n') => self.parse_literal(b"null"),
            Some(b'-' | b'0'..=b'9') => {
                self.parse_number()?;
                Ok(())
            }
            _ => Err(VerifierError::InvalidJson("invalid JSON value")),
        }
    }

    fn skip_object(&mut self, depth: usize) -> Result<()> {
        self.expect_byte(b'{')?;
        let mut keys: Vec<Cow<'a, str>> = Vec::new();
        self.skip_whitespace();
        if self.peek() == Some(b'}') {
            self.position += 1;
            return Ok(());
        }
        loop {
            let key = self.parse_string()?;
            if keys
                .iter()
                .any(|known| known.as_ref() == key.value.as_ref())
            {
                return Err(VerifierError::InvalidJson("duplicate JSON object key"));
            }
            keys.push(key.value);
            self.skip_whitespace();
            self.expect_byte(b':')?;
            self.skip_value(depth)?;
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.position += 1;
                    self.skip_whitespace();
                }
                Some(b'}') => {
                    self.position += 1;
                    return Ok(());
                }
                _ => return Err(VerifierError::InvalidJson("invalid JSON object separator")),
            }
        }
    }

    fn skip_array(&mut self, depth: usize) -> Result<()> {
        self.expect_byte(b'[')?;
        self.skip_whitespace();
        if self.peek() == Some(b']') {
            self.position += 1;
            return Ok(());
        }
        loop {
            self.skip_value(depth)?;
            self.skip_whitespace();
            match self.peek() {
                Some(b',') => {
                    self.position += 1;
                    self.skip_whitespace();
                }
                Some(b']') => {
                    self.position += 1;
                    return Ok(());
                }
                _ => return Err(VerifierError::InvalidJson("invalid JSON array separator")),
            }
        }
    }
}

fn target_key(key: &ParsedJsonString<'_>, expected: &str) -> Result<bool> {
    if key.value.as_ref() == expected && key.had_escape {
        return Err(VerifierError::InvalidJson(
            "target JSON key must not use an escape",
        ));
    }
    Ok(key.value.as_ref() == expected)
}

fn extract_member_id(json: &[u8], limits: &ParserLimits) -> Result<ParsedRequireInfo> {
    if json.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(VerifierError::InvalidJson("JSON BOM is not allowed"));
    }
    let mut cursor = JsonCursor::new(json, limits);
    cursor.expect_byte(b'{')?;
    let mut keys: Vec<Cow<'_, str>> = Vec::new();
    let mut result_seen = false;
    let mut member_id = None;
    let mut data_seen = false;
    cursor.skip_whitespace();
    if cursor.peek() == Some(b'}') {
        return Err(VerifierError::InvalidJson(
            "required JSON members are missing",
        ));
    }
    loop {
        let key = cursor.parse_string()?;
        if keys
            .iter()
            .any(|known| known.as_ref() == key.value.as_ref())
        {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        keys.push(key.value.clone());
        cursor.skip_whitespace();
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace();
        if target_key(&key, "api_result")? {
            let token = cursor.parse_number()?;
            if token != b"1" {
                return Err(VerifierError::InvalidJson("api_result is not number 1"));
            }
            result_seen = true;
        } else if target_key(&key, "api_data")? {
            parse_api_data(&mut cursor, &mut member_id, limits)?;
            data_seen = true;
        } else {
            cursor.skip_value(1)?;
        }
        cursor.skip_whitespace();
        match cursor.peek() {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace();
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid root object separator")),
        }
    }
    if cursor.position != json.len() {
        return Err(VerifierError::InvalidJson(
            "trailing JSON bytes are not allowed",
        ));
    }
    if !result_seen || !data_seen {
        return Err(VerifierError::InvalidJson(
            "required JSON members are missing",
        ));
    }
    let verified_member_id =
        member_id.ok_or(VerifierError::InvalidJson("api_member_id is missing"))?;
    Ok(ParsedRequireInfo { verified_member_id })
}

struct SparseJsonCursor<'source, 'transcript> {
    source: &'source AuthenticatedByteSource<'transcript>,
    end: usize,
    position: usize,
    buffer_start: usize,
    buffer: Vec<u8>,
    limits: &'source ParserLimits,
}

impl<'source, 'transcript> SparseJsonCursor<'source, 'transcript> {
    fn new(
        source: &'source AuthenticatedByteSource<'transcript>,
        range: Range<usize>,
        limits: &'source ParserLimits,
    ) -> Self {
        Self {
            source,
            end: range.end,
            position: range.start,
            buffer_start: range.end,
            buffer: Vec::new(),
            limits,
        }
    }

    fn fill_buffer(&mut self) -> Result<()> {
        if self.position >= self.end
            || (self.buffer_start..self.buffer_start + self.buffer.len()).contains(&self.position)
        {
            return Ok(());
        }
        let range = self
            .source
            .ranges()
            .into_iter()
            .find(|range| range.start <= self.position && self.position < range.end)
            .ok_or(VerifierError::InvalidRange(
                "sparse JSON read crosses an undisclosed range",
            ))?;
        let chunk_end = range
            .end
            .min(self.end)
            .min(self.position.saturating_add(8192));
        self.buffer = self.source.read(self.position..chunk_end)?;
        self.buffer_start = self.position;
        Ok(())
    }

    fn peek(&mut self) -> Result<Option<u8>> {
        self.fill_buffer()?;
        Ok(self
            .buffer
            .get(self.position.saturating_sub(self.buffer_start))
            .copied())
    }

    fn position_is_disclosed(&self) -> bool {
        self.source
            .ranges()
            .iter()
            .any(|range| range.start <= self.position && self.position < range.end)
    }

    fn next(&mut self) -> Result<u8> {
        let byte = self
            .peek()?
            .ok_or(VerifierError::InvalidJson("unexpected end of JSON"))?;
        self.position += 1;
        Ok(byte)
    }

    fn expect_byte(&mut self, expected: u8) -> Result<()> {
        if self.next()? == expected {
            Ok(())
        } else {
            Err(VerifierError::InvalidJson("unexpected JSON byte"))
        }
    }

    fn skip_whitespace(&mut self) -> Result<()> {
        while self
            .source
            .ranges()
            .into_iter()
            .any(|range| range.start <= self.position && self.position < range.end)
            && matches!(self.peek()?, Some(b' ' | b'\t' | b'\r' | b'\n'))
        {
            self.position += 1;
        }
        Ok(())
    }

    fn parse_string(&mut self) -> Result<ParsedJsonString<'static>> {
        self.expect_byte(b'"')?;
        let source_start = self.position;
        let mut value = String::new();
        let mut had_escape = false;
        loop {
            let byte = self.next()?;
            match byte {
                b'"' => {
                    return Ok(ParsedJsonString {
                        value: Cow::Owned(value),
                        had_escape,
                    })
                }
                b'\\' => {
                    had_escape = true;
                    self.parse_escape(&mut value)?;
                }
                byte if byte < 0x20 => {
                    return Err(VerifierError::InvalidJson("control byte in JSON string"));
                }
                byte if byte < 0x80 => value.push(byte as char),
                first => {
                    let width = if first & 0xe0 == 0xc0 {
                        2
                    } else if first & 0xf0 == 0xe0 {
                        3
                    } else if first & 0xf8 == 0xf0 {
                        4
                    } else {
                        return Err(VerifierError::InvalidJson("invalid UTF-8 string"));
                    };
                    let mut bytes = vec![first];
                    for _ in 1..width {
                        bytes.push(self.next()?);
                    }
                    let character = std::str::from_utf8(&bytes)
                        .map_err(|_| VerifierError::InvalidJson("invalid UTF-8 string"))?;
                    value.push_str(character);
                }
            }
            if self.position - source_start > self.limits.game_json_string_bytes
                || value.len() > self.limits.game_json_string_bytes
            {
                return Err(VerifierError::LimitExceeded("JSON string bytes"));
            }
        }
    }

    fn parse_escape(&mut self, value: &mut String) -> Result<()> {
        match self.next()? {
            b'"' => value.push('"'),
            b'\\' => value.push('\\'),
            b'/' => value.push('/'),
            b'b' => value.push('\u{0008}'),
            b'f' => value.push('\u{000c}'),
            b'n' => value.push('\n'),
            b'r' => value.push('\r'),
            b't' => value.push('\t'),
            b'u' => {
                let high = self.parse_hex_quad()?;
                let character = if (0xD800..=0xDBFF).contains(&high) {
                    self.expect_byte(b'\\')?;
                    self.expect_byte(b'u')?;
                    let low = self.parse_hex_quad()?;
                    if !(0xDC00..=0xDFFF).contains(&low) {
                        return Err(VerifierError::InvalidJson(
                            "invalid surrogate pair in JSON string",
                        ));
                    }
                    let scalar =
                        0x1_0000_u32 + (u32::from(high - 0xD800) << 10) + u32::from(low - 0xDC00);
                    char::from_u32(scalar)
                        .ok_or(VerifierError::InvalidJson("invalid Unicode scalar"))?
                } else if (0xDC00..=0xDFFF).contains(&high) {
                    return Err(VerifierError::InvalidJson(
                        "unpaired low surrogate in JSON string",
                    ));
                } else {
                    char::from_u32(high as u32)
                        .ok_or(VerifierError::InvalidJson("invalid Unicode scalar"))?
                };
                value.push(character);
            }
            _ => return Err(VerifierError::InvalidJson("invalid JSON escape")),
        }
        Ok(())
    }

    fn parse_hex_quad(&mut self) -> Result<u16> {
        let mut bytes = [0_u8; 4];
        for byte in &mut bytes {
            *byte = self.next()?;
            if !byte.is_ascii_hexdigit() {
                return Err(VerifierError::InvalidJson("invalid Unicode escape"));
            }
        }
        u16::from_str_radix(
            std::str::from_utf8(&bytes)
                .map_err(|_| VerifierError::InvalidJson("invalid Unicode escape"))?,
            16,
        )
        .map_err(|_| VerifierError::InvalidJson("invalid Unicode escape"))
    }

    fn parse_number(&mut self) -> Result<Vec<u8>> {
        let mut value = Vec::new();
        if self.peek()? == Some(b'-') {
            value.push(self.next()?);
        }
        match self.peek()? {
            Some(b'0') => value.push(self.next()?),
            Some(b'1'..=b'9') => {
                value.push(self.next()?);
                while matches!(self.peek()?, Some(b'0'..=b'9')) {
                    value.push(self.next()?);
                }
            }
            _ => return Err(VerifierError::InvalidJson("invalid JSON number")),
        }
        if self.peek()? == Some(b'.') {
            value.push(self.next()?);
            let fraction_start = value.len();
            while matches!(self.peek()?, Some(b'0'..=b'9')) {
                value.push(self.next()?);
            }
            if value.len() == fraction_start {
                return Err(VerifierError::InvalidJson("invalid JSON number fraction"));
            }
        }
        if matches!(self.peek()?, Some(b'e' | b'E')) {
            value.push(self.next()?);
            if matches!(self.peek()?, Some(b'+' | b'-')) {
                value.push(self.next()?);
            }
            let exponent_start = value.len();
            while matches!(self.peek()?, Some(b'0'..=b'9')) {
                value.push(self.next()?);
            }
            if value.len() == exponent_start {
                return Err(VerifierError::InvalidJson("invalid JSON number exponent"));
            }
        }
        Ok(value)
    }

    fn parse_literal(&mut self, literal: &[u8]) -> Result<()> {
        for expected in literal {
            if self.next()? != *expected {
                return Err(VerifierError::InvalidJson("invalid JSON literal"));
            }
        }
        Ok(())
    }

    fn skip_value(&mut self, depth: usize) -> Result<()> {
        if depth > self.limits.json_depth {
            return Err(VerifierError::LimitExceeded("JSON depth"));
        }
        self.skip_whitespace()?;
        if !self.position_is_disclosed() {
            return Err(VerifierError::SparseProfileUnsupported(
                "TLSN range disclosures cannot prove an undisclosed JSON value",
            ));
        }
        match self.peek()? {
            Some(b'"') => {
                self.skip_opaque_string()?;
                Ok(())
            }
            Some(b'{') => self.skip_object(depth + 1),
            Some(b'[') => self.skip_array(depth + 1),
            Some(b't') => self.parse_literal(b"true"),
            Some(b'f') => self.parse_literal(b"false"),
            Some(b'n') => self.parse_literal(b"null"),
            Some(b'-' | b'0'..=b'9') => {
                self.parse_number()?;
                Ok(())
            }
            _ => Err(VerifierError::InvalidJson("invalid JSON value")),
        }
    }

    fn skip_opaque_string(&mut self) -> Result<()> {
        self.expect_byte(b'"')?;
        loop {
            if !self.position_is_disclosed() {
                return Err(VerifierError::SparseProfileUnsupported(
                    "TLSN range disclosures cannot prove an undisclosed JSON string",
                ));
            }
            match self.next()? {
                b'"' => return Ok(()),
                b'\\' => self.parse_escape(&mut String::new())?,
                byte if byte < 0x20 => {
                    return Err(VerifierError::InvalidJson("control byte in JSON string"));
                }
                byte if byte < 0x80 => {}
                first => {
                    let width = if first & 0xe0 == 0xc0 {
                        2
                    } else if first & 0xf0 == 0xe0 {
                        3
                    } else if first & 0xf8 == 0xf0 {
                        4
                    } else {
                        return Err(VerifierError::InvalidJson("invalid UTF-8 string"));
                    };
                    let mut bytes = vec![first];
                    for _ in 1..width {
                        bytes.push(self.next()?);
                    }
                    std::str::from_utf8(&bytes)
                        .map_err(|_| VerifierError::InvalidJson("invalid UTF-8 string"))?;
                }
            }
        }
    }

    fn skip_object(&mut self, depth: usize) -> Result<()> {
        self.expect_byte(b'{')?;
        let mut keys: Vec<Cow<'static, str>> = Vec::new();
        self.skip_whitespace()?;
        if self.peek()? == Some(b'}') {
            self.position += 1;
            return Ok(());
        }
        loop {
            let key = self.parse_string()?;
            if keys
                .iter()
                .any(|known| known.as_ref() == key.value.as_ref())
            {
                return Err(VerifierError::InvalidJson("duplicate JSON object key"));
            }
            keys.push(key.value);
            self.skip_whitespace()?;
            self.expect_byte(b':')?;
            self.skip_value(depth)?;
            self.skip_whitespace()?;
            match self.peek()? {
                Some(b',') => {
                    self.position += 1;
                    self.skip_whitespace()?;
                }
                Some(b'}') => {
                    self.position += 1;
                    return Ok(());
                }
                _ => return Err(VerifierError::InvalidJson("invalid JSON object separator")),
            }
        }
    }

    fn skip_array(&mut self, depth: usize) -> Result<()> {
        self.expect_byte(b'[')?;
        self.skip_whitespace()?;
        if self.peek()? == Some(b']') {
            self.position += 1;
            return Ok(());
        }
        loop {
            self.skip_value(depth)?;
            self.skip_whitespace()?;
            match self.peek()? {
                Some(b',') => {
                    self.position += 1;
                    self.skip_whitespace()?;
                }
                Some(b']') => {
                    self.position += 1;
                    return Ok(());
                }
                _ => return Err(VerifierError::InvalidJson("invalid JSON array separator")),
            }
        }
    }
}

fn extract_member_id_sparse(
    source: &AuthenticatedByteSource<'_>,
    json_range: Range<usize>,
    limits: &ParserLimits,
) -> Result<ParsedRequireInfo> {
    let mut cursor = SparseJsonCursor::new(source, json_range, limits);
    let mut keys: Vec<Cow<'static, str>> = Vec::new();
    let mut result_seen = false;
    let mut member_id = None;
    let mut data_seen = false;
    cursor.expect_byte(b'{')?;
    cursor.skip_whitespace()?;
    if cursor.peek()? == Some(b'}') {
        return Err(VerifierError::InvalidJson(
            "required JSON members are missing",
        ));
    }
    loop {
        let key = cursor.parse_string()?;
        if keys
            .iter()
            .any(|known| known.as_ref() == key.value.as_ref())
        {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        keys.push(key.value.clone());
        cursor.skip_whitespace()?;
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace()?;
        if target_key(&key, "api_result")? {
            if cursor.parse_number()? != b"1" {
                return Err(VerifierError::InvalidJson("api_result is not number 1"));
            }
            result_seen = true;
        } else if target_key(&key, "api_data")? {
            parse_api_data_sparse(&mut cursor, &mut member_id, limits)?;
            data_seen = true;
        } else {
            cursor.skip_value(1)?;
        }
        cursor.skip_whitespace()?;
        match cursor.peek()? {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace()?;
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid root object separator")),
        }
    }
    if cursor.position != cursor.end {
        return Err(VerifierError::InvalidJson(
            "trailing JSON bytes are not allowed",
        ));
    }
    if !result_seen || !data_seen {
        return Err(VerifierError::InvalidJson(
            "required JSON members are missing",
        ));
    }
    Ok(ParsedRequireInfo {
        verified_member_id: member_id
            .ok_or(VerifierError::InvalidJson("api_member_id is missing"))?,
    })
}

fn parse_api_data_sparse(
    cursor: &mut SparseJsonCursor<'_, '_>,
    member_id: &mut Option<String>,
    limits: &ParserLimits,
) -> Result<()> {
    cursor.expect_byte(b'{')?;
    let mut keys: Vec<Cow<'static, str>> = Vec::new();
    let mut basic_seen = false;
    cursor.skip_whitespace()?;
    if cursor.peek()? == Some(b'}') {
        return Err(VerifierError::InvalidJson("api_basic is missing"));
    }
    loop {
        let key = cursor.parse_string()?;
        if keys
            .iter()
            .any(|known| known.as_ref() == key.value.as_ref())
        {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        keys.push(key.value.clone());
        cursor.skip_whitespace()?;
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace()?;
        if target_key(&key, "api_basic")? {
            parse_api_basic_sparse(cursor, member_id, limits)?;
            basic_seen = true;
        } else {
            cursor.skip_value(2)?;
        }
        cursor.skip_whitespace()?;
        match cursor.peek()? {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace()?;
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid api_data separator")),
        }
    }
    if !basic_seen {
        return Err(VerifierError::InvalidJson("api_basic is missing"));
    }
    Ok(())
}

fn parse_api_basic_sparse(
    cursor: &mut SparseJsonCursor<'_, '_>,
    member_id: &mut Option<String>,
    _limits: &ParserLimits,
) -> Result<()> {
    cursor.expect_byte(b'{')?;
    let mut keys: Vec<Cow<'_, str>> = Vec::new();
    let mut member_seen = false;
    cursor.skip_whitespace()?;
    if cursor.peek()? == Some(b'}') {
        return Err(VerifierError::InvalidJson("api_member_id is missing"));
    }
    loop {
        let key = cursor.parse_string()?;
        if keys
            .iter()
            .any(|known| known.as_ref() == key.value.as_ref())
        {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        keys.push(key.value.clone());
        cursor.skip_whitespace()?;
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace()?;
        if target_key(&key, "api_member_id")? {
            let token = cursor.parse_number()?;
            if token.is_empty()
                || token[0] == b'0'
                || token.len() > 16
                || !token.iter().all(|byte| byte.is_ascii_digit())
            {
                return Err(VerifierError::InvalidJson(
                    "api_member_id is not a canonical decimal number",
                ));
            }
            *member_id = Some(
                std::str::from_utf8(&token)
                    .map_err(|_| VerifierError::InvalidJson("api_member_id is not ASCII"))?
                    .to_owned(),
            );
            member_seen = true;
        } else {
            cursor.skip_value(3)?;
        }
        cursor.skip_whitespace()?;
        match cursor.peek()? {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace()?;
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid api_basic separator")),
        }
    }
    if !member_seen {
        return Err(VerifierError::InvalidJson("api_member_id is missing"));
    }
    Ok(())
}

fn parse_api_data(
    cursor: &mut JsonCursor<'_>,
    member_id: &mut Option<String>,
    limits: &ParserLimits,
) -> Result<()> {
    cursor.expect_byte(b'{')?;
    let mut keys: Vec<Cow<'_, str>> = Vec::new();
    let mut basic_seen = false;
    cursor.skip_whitespace();
    if cursor.peek() == Some(b'}') {
        return Err(VerifierError::InvalidJson("api_basic is missing"));
    }
    loop {
        let key = cursor.parse_string()?;
        if keys
            .iter()
            .any(|known| known.as_ref() == key.value.as_ref())
        {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        keys.push(key.value.clone());
        cursor.skip_whitespace();
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace();
        if target_key(&key, "api_basic")? {
            parse_api_basic(cursor, member_id, limits)?;
            basic_seen = true;
        } else {
            cursor.skip_value(2)?;
        }
        cursor.skip_whitespace();
        match cursor.peek() {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace();
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid api_data separator")),
        }
    }
    if !basic_seen {
        return Err(VerifierError::InvalidJson("api_basic is missing"));
    }
    Ok(())
}

fn parse_api_basic(
    cursor: &mut JsonCursor<'_>,
    member_id: &mut Option<String>,
    _limits: &ParserLimits,
) -> Result<()> {
    cursor.expect_byte(b'{')?;
    let mut keys: Vec<Cow<'_, str>> = Vec::new();
    let mut member_seen = false;
    cursor.skip_whitespace();
    if cursor.peek() == Some(b'}') {
        return Err(VerifierError::InvalidJson("api_member_id is missing"));
    }
    loop {
        let key = cursor.parse_string()?;
        if keys.iter().any(|known| known.as_ref() == key.value.as_ref()) {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        keys.push(key.value.clone());
        cursor.skip_whitespace();
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace();
        if target_key(&key, "api_member_id")? {
            let token = cursor.parse_number()?;
            if token.is_empty()
                || token[0] == b'0'
                || token.len() > 16
                || !token.iter().all(|byte| byte.is_ascii_digit())
            {
                return Err(VerifierError::InvalidJson(
                    "api_member_id is not a canonical decimal number",
                ));
            }
            *member_id = Some(
                std::str::from_utf8(token)
                    .map_err(|_| VerifierError::InvalidJson("api_member_id is not ASCII"))?
                    .to_owned(),
            );
            member_seen = true;
        } else {
            cursor.skip_value(3)?;
        }
        cursor.skip_whitespace();
        match cursor.peek() {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace();
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid api_basic separator")),
        }
    }
    if !member_seen {
        return Err(VerifierError::InvalidJson("api_member_id is missing"));
    }
    Ok(())
}

fn extract_sortie_battleresult_rank(
    json: &[u8],
    limits: &ParserLimits,
) -> Result<ParsedSortieBattleResult> {
    if json.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(VerifierError::InvalidJson("JSON BOM is not allowed"));
    }
    let mut cursor = JsonCursor::new(json, limits);
    cursor.expect_byte(b'{')?;
    let mut keys = std::collections::BTreeSet::new();
    let mut result_seen = false;
    let mut data_seen = false;
    let mut api_win_rank = None;
    cursor.skip_whitespace();
    if cursor.peek() == Some(b'}') {
        return Err(VerifierError::InvalidJson(
            "required JSON members are missing",
        ));
    }
    loop {
        let key = cursor.parse_string()?;
        if !keys.insert(key.value.clone()) {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        cursor.skip_whitespace();
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace();
        if target_key(&key, "api_result")? {
            if cursor.parse_number()? != b"1" {
                return Err(VerifierError::InvalidJson("api_result is not number 1"));
            }
            result_seen = true;
        } else if target_key(&key, "api_data")? {
            parse_sortie_battleresult_api_data(&mut cursor, &mut api_win_rank)?;
            data_seen = true;
        } else {
            cursor.skip_value(1)?;
        }
        cursor.skip_whitespace();
        match cursor.peek() {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace();
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid root object separator")),
        }
    }
    if cursor.position != json.len() {
        return Err(VerifierError::InvalidJson(
            "trailing JSON bytes are not allowed",
        ));
    }
    if !result_seen || !data_seen {
        return Err(VerifierError::InvalidJson(
            "required JSON members are missing",
        ));
    }
    Ok(ParsedSortieBattleResult {
        api_win_rank: api_win_rank.ok_or(VerifierError::InvalidJson("api_win_rank is missing"))?,
    })
}

fn parse_sortie_battleresult_api_data(
    cursor: &mut JsonCursor<'_>,
    api_win_rank: &mut Option<String>,
) -> Result<()> {
    cursor.expect_byte(b'{')?;
    let mut keys = std::collections::BTreeSet::new();
    cursor.skip_whitespace();
    if cursor.peek() == Some(b'}') {
        return Err(VerifierError::InvalidJson("api_win_rank is missing"));
    }
    loop {
        let key = cursor.parse_string()?;
        if !keys.insert(key.value.clone()) {
            return Err(VerifierError::InvalidJson("duplicate JSON object key"));
        }
        cursor.skip_whitespace();
        cursor.expect_byte(b':')?;
        cursor.skip_whitespace();
        if target_key(&key, "api_win_rank")? {
            *api_win_rank = Some(cursor.parse_string()?.value.into_owned());
        } else {
            cursor.skip_value(2)?;
        }
        cursor.skip_whitespace();
        match cursor.peek() {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace();
            }
            Some(b'}') => {
                cursor.position += 1;
                break;
            }
            _ => return Err(VerifierError::InvalidJson("invalid api_data separator")),
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifierResult {
    pub version: u16,
    pub profile_id: String,
    pub profile_sha256: [u8; 32],
    pub issuer: String,
    pub proof_purpose: String,
    pub canonical_user_id: String,
    pub canonical_device_id: String,
    pub device_challenge: [u8; 32],
    pub verified_member_id: String,
    pub attestation_session_id: Uuid,
    pub binding_nonce: [u8; 32],
    pub binding_value: String,
    pub verifier_key_id: String,
    pub notary_key_id: String,
    pub tlsn_attestation_id: Vec<u8>,
    pub presentation_sha256: [u8; 32],
    pub server_identity: String,
    pub origin_inventory_sha256: Option<[u8; 32]>,
    pub target_approval_artifact_sha256: Option<[u8; 32]>,
    pub request_transcript_size: u64,
    pub request_transcript_sha256: [u8; 32],
    pub response_transcript_size: u64,
    pub response_transcript_sha256: [u8; 32],
    pub revealed_request_ranges: Vec<RevealedRange>,
    pub revealed_response_ranges: Vec<RevealedRange>,
    pub signature: [u8; 64],
}

fn validate_ascii_string(value: &str, max_bytes: usize) -> Result<()> {
    if value.is_empty()
        || value.len() > max_bytes
        || !value.is_ascii()
        || value.bytes().any(|byte| byte < 0x20 || byte == 0x7f)
    {
        return Err(VerifierError::InvalidResult("invalid ASCII string"));
    }
    Ok(())
}

fn validate_key_id(value: &str) -> Result<()> {
    if !(1..=64).contains(&value.len())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    {
        return Err(VerifierError::InvalidResult("invalid key ID"));
    }
    Ok(())
}

fn is_canonical_member_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 16
        && value.as_bytes()[0] != b'0'
        && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_canonical_user_id(value: &str) -> bool {
    Uuid::parse_str(value)
        .map(|uuid| uuid.to_string() == value)
        .unwrap_or(false)
}

fn is_canonical_device_id(value: &str) -> bool {
    is_canonical_user_id(value)
}

pub fn validate_server_identity(value: &str) -> Result<()> {
    ServerIdentity::new(value)
        .map(|_| ())
        .map_err(|_| VerifierError::InvalidResult("invalid server identity"))
}

impl VerifierResult {
    pub fn validate(&self) -> Result<()> {
        if self.version != 2 {
            return Err(VerifierError::InvalidResult("unsupported version"));
        }
        if self.profile_id != PROFILE_ID
            && self.profile_id != SESSION_EXTENSION_PROFILE_ID
        {
            return Err(VerifierError::InvalidResult("unexpected profile ID"));
        }
        if self.issuer != ISSUER {
            return Err(VerifierError::InvalidResult("unexpected issuer"));
        }
        if self.proof_purpose != PROOF_PURPOSE {
            return Err(VerifierError::InvalidResult("unexpected proof purpose"));
        }
        if !is_canonical_user_id(&self.canonical_user_id) {
            return Err(VerifierError::InvalidResult("invalid canonical user ID"));
        }
        if !is_canonical_device_id(&self.canonical_device_id) {
            return Err(VerifierError::InvalidResult("invalid canonical device ID"));
        }
        if !is_canonical_member_id(&self.verified_member_id) {
            return Err(VerifierError::InvalidResult("invalid verified member ID"));
        }
        if self.attestation_session_id.get_version_num() != 4 {
            return Err(VerifierError::InvalidResult("session ID is not UUIDv4"));
        }
        validate_ascii_string(&self.binding_value, 65_535)?;
        let binding = parse_binding_value(&self.binding_value)?;
        if binding.session_id != self.attestation_session_id
            || binding.binding_nonce != self.binding_nonce
        {
            return Err(VerifierError::InvalidResult(
                "binding fields do not match binding value",
            ));
        }
        validate_key_id(&self.verifier_key_id)?;
        validate_key_id(&self.notary_key_id)?;
        if self.tlsn_attestation_id.len() != MAX_ATTESTATION_ID_BYTES {
            return Err(VerifierError::InvalidResult(
                "attestation ID is not 16 bytes",
            ));
        }
        validate_server_identity(&self.server_identity)?;
        if self.origin_inventory_sha256.is_some() != self.target_approval_artifact_sha256.is_some()
        {
            return Err(VerifierError::InvalidResult(
                "Production inventory and Target Approval digests must be present together",
            ));
        }
        validate_ranges(&self.revealed_request_ranges, self.request_transcript_size)?;
        validate_ranges(
            &self.revealed_response_ranges,
            self.response_transcript_size,
        )?;
        Ok(())
    }

    pub fn canonical_json(&self) -> Result<String> {
        self.validate()?;
        let mut output = String::new();
        output.push('{');
        append_json_field(&mut output, "version", &self.version.to_string(), false);
        append_json_string_field(&mut output, "profile_id", &self.profile_id);
        append_json_string_field(
            &mut output,
            "profile_sha256",
            &URL_SAFE_NO_PAD.encode(self.profile_sha256),
        );
        append_json_string_field(&mut output, "issuer", &self.issuer);
        append_json_string_field(&mut output, "proof_purpose", &self.proof_purpose);
        append_json_string_field(&mut output, "canonical_user_id", &self.canonical_user_id);
        append_json_string_field(&mut output, "device_id", &self.canonical_device_id);
        append_json_string_field(
            &mut output,
            "device_challenge",
            &URL_SAFE_NO_PAD.encode(self.device_challenge),
        );
        append_json_string_field(&mut output, "verified_member_id", &self.verified_member_id);
        append_json_string_field(
            &mut output,
            "attestation_session_id",
            &self.attestation_session_id.to_string(),
        );
        append_json_string_field(
            &mut output,
            "binding_nonce",
            &URL_SAFE_NO_PAD.encode(self.binding_nonce),
        );
        append_json_string_field(&mut output, "binding_value", &self.binding_value);
        append_json_string_field(&mut output, "verifier_key_id", &self.verifier_key_id);
        append_json_string_field(&mut output, "notary_key_id", &self.notary_key_id);
        append_json_string_field(
            &mut output,
            "tlsn_attestation_id",
            &URL_SAFE_NO_PAD.encode(&self.tlsn_attestation_id),
        );
        append_json_string_field(
            &mut output,
            "presentation_sha256",
            &URL_SAFE_NO_PAD.encode(self.presentation_sha256),
        );
        append_json_string_field(&mut output, "server_identity", &self.server_identity);
        append_json_optional_digest_field(
            &mut output,
            "origin_inventory_sha256",
            self.origin_inventory_sha256,
        );
        append_json_optional_digest_field(
            &mut output,
            "target_approval_artifact_sha256",
            self.target_approval_artifact_sha256,
        );
        append_json_string_field(
            &mut output,
            "request_transcript_size",
            &self.request_transcript_size.to_string(),
        );
        append_json_string_field(
            &mut output,
            "request_transcript_sha256",
            &URL_SAFE_NO_PAD.encode(self.request_transcript_sha256),
        );
        append_json_string_field(
            &mut output,
            "response_transcript_size",
            &self.response_transcript_size.to_string(),
        );
        append_json_string_field(
            &mut output,
            "response_transcript_sha256",
            &URL_SAFE_NO_PAD.encode(self.response_transcript_sha256),
        );
        append_range_field(
            &mut output,
            "revealed_request_ranges",
            &self.revealed_request_ranges,
        );
        append_range_field(
            &mut output,
            "revealed_response_ranges",
            &self.revealed_response_ranges,
        );
        append_json_string_field(
            &mut output,
            "signature",
            &URL_SAFE_NO_PAD.encode(self.signature),
        );
        output.push('}');
        Ok(output)
    }

    pub fn signing_bytes(&self) -> Result<Vec<u8>> {
        self.validate()?;
        let mut output = Vec::new();
        output.extend_from_slice(SIGNING_DOMAIN);
        push_u16(&mut output, self.version);
        push_len_prefixed(&mut output, self.profile_id.as_bytes())?;
        push_len_prefixed(&mut output, &self.profile_sha256)?;
        push_len_prefixed(&mut output, self.issuer.as_bytes())?;
        push_len_prefixed(&mut output, self.proof_purpose.as_bytes())?;
        push_len_prefixed(&mut output, self.canonical_user_id.as_bytes())?;
        push_len_prefixed(&mut output, self.canonical_device_id.as_bytes())?;
        push_len_prefixed(&mut output, &self.device_challenge)?;
        push_len_prefixed(&mut output, self.verified_member_id.as_bytes())?;
        push_len_prefixed(&mut output, self.attestation_session_id.as_bytes())?;
        push_len_prefixed(&mut output, &self.binding_nonce)?;
        push_len_prefixed(&mut output, self.binding_value.as_bytes())?;
        push_len_prefixed(&mut output, self.verifier_key_id.as_bytes())?;
        push_len_prefixed(&mut output, self.notary_key_id.as_bytes())?;
        push_len_prefixed(&mut output, &self.tlsn_attestation_id)?;
        push_len_prefixed(&mut output, &self.presentation_sha256)?;
        push_len_prefixed(&mut output, self.server_identity.as_bytes())?;
        push_optional_digest(&mut output, self.origin_inventory_sha256)?;
        push_optional_digest(&mut output, self.target_approval_artifact_sha256)?;
        push_u64(&mut output, self.request_transcript_size);
        push_len_prefixed(&mut output, &self.request_transcript_sha256)?;
        push_ranges(&mut output, &self.revealed_request_ranges)?;
        push_u64(&mut output, self.response_transcript_size);
        push_len_prefixed(&mut output, &self.response_transcript_sha256)?;
        push_ranges(&mut output, &self.revealed_response_ranges)?;
        Ok(output)
    }
}

fn push_u16(output: &mut Vec<u8>, value: u16) {
    output.extend_from_slice(&value.to_be_bytes());
}

fn push_u32(output: &mut Vec<u8>, value: u32) {
    output.extend_from_slice(&value.to_be_bytes());
}

fn push_u64(output: &mut Vec<u8>, value: u64) {
    output.extend_from_slice(&value.to_be_bytes());
}

fn push_len_prefixed(output: &mut Vec<u8>, bytes: &[u8]) -> Result<()> {
    let length = u16::try_from(bytes.len())
        .map_err(|_| VerifierError::InvalidResult("signing field exceeds UInt16"))?;
    push_u16(output, length);
    output.extend_from_slice(bytes);
    Ok(())
}

fn push_ranges(output: &mut Vec<u8>, ranges: &[RevealedRange]) -> Result<()> {
    let count = u32::try_from(ranges.len())
        .map_err(|_| VerifierError::InvalidResult("too many signing ranges"))?;
    push_u32(output, count);
    for range in ranges {
        push_u64(output, range.start);
        push_u64(output, range.length);
        push_u64(
            output,
            u64::try_from(range.bytes.len())
                .map_err(|_| VerifierError::InvalidResult("range length exceeds UInt64"))?,
        );
        output.extend_from_slice(&range.bytes);
    }
    Ok(())
}

fn append_json_field(output: &mut String, key: &str, value: &str, comma: bool) {
    if comma {
        output.push(',');
    }
    let _ = write!(output, "\"{key}\":{value}");
}

fn append_json_string_field(output: &mut String, key: &str, value: &str) {
    output.push(',');
    let _ = write!(output, "\"{key}\":\"{value}\"");
}

pub(crate) fn append_json_optional_digest_field(
    output: &mut String,
    key: &str,
    value: Option<[u8; 32]>,
) {
    output.push(',');
    match value {
        Some(digest) => {
            let _ = write!(output, "\"{key}\":\"{}\"", URL_SAFE_NO_PAD.encode(digest));
        }
        None => {
            let _ = write!(output, "\"{key}\":null");
        }
    }
}

pub(crate) fn push_optional_digest(output: &mut Vec<u8>, value: Option<[u8; 32]>) -> Result<()> {
    push_len_prefixed(
        output,
        value.as_ref().map_or(&[], |digest| digest.as_slice()),
    )
}

fn append_range_field(output: &mut String, key: &str, ranges: &[RevealedRange]) {
    output.push(',');
    let _ = write!(output, "\"{key}\":[");
    for (index, range) in ranges.iter().enumerate() {
        if index != 0 {
            output.push(',');
        }
        let _ = write!(
            output,
            "{{\"start\":\"{}\",\"length\":\"{}\",\"bytes\":\"{}\"}}",
            range.start,
            range.length,
            URL_SAFE_NO_PAD.encode(&range.bytes)
        );
    }
    output.push(']');
}

pub fn parse_verifier_result(input: &[u8], limits: &ParserLimits) -> Result<VerifierResult> {
    if input.len() > limits.verifier_result_json_bytes {
        return Err(VerifierError::LimitExceeded("Verifier Result JSON bytes"));
    }
    let mut cursor = JsonCursor::new(input, limits);
    cursor.skip_whitespace();
    cursor.expect_byte(b'{')?;

    expect_result_field(&mut cursor, "version", false)?;
    let version = parse_exact_number(&mut cursor, b"2")? as u16;
    expect_result_field(&mut cursor, "profile_id", true)?;
    let profile_id = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "profile_sha256", true)?;
    let profile_sha256 = parse_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "issuer", true)?;
    let issuer = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "proof_purpose", true)?;
    let proof_purpose = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "canonical_user_id", true)?;
    let canonical_user_id = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "device_id", true)?;
    let canonical_device_id = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "device_challenge", true)?;
    let device_challenge = parse_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "verified_member_id", true)?;
    let verified_member_id = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "attestation_session_id", true)?;
    let attestation_session_id = parse_result_uuid(&mut cursor)?;
    expect_result_field(&mut cursor, "binding_nonce", true)?;
    let binding_nonce = parse_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "binding_value", true)?;
    let binding_value = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "verifier_key_id", true)?;
    let verifier_key_id = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "notary_key_id", true)?;
    let notary_key_id = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "tlsn_attestation_id", true)?;
    let tlsn_attestation_id = parse_result_base64(&mut cursor)?;
    expect_result_field(&mut cursor, "presentation_sha256", true)?;
    let presentation_sha256 = parse_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "server_identity", true)?;
    let server_identity = parse_result_string(&mut cursor)?;
    expect_result_field(&mut cursor, "origin_inventory_sha256", true)?;
    let origin_inventory_sha256 = parse_optional_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "target_approval_artifact_sha256", true)?;
    let target_approval_artifact_sha256 = parse_optional_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "request_transcript_size", true)?;
    let request_transcript_size = parse_result_uint64(&mut cursor)?;
    expect_result_field(&mut cursor, "request_transcript_sha256", true)?;
    let request_transcript_sha256 = parse_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "response_transcript_size", true)?;
    let response_transcript_size = parse_result_uint64(&mut cursor)?;
    expect_result_field(&mut cursor, "response_transcript_sha256", true)?;
    let response_transcript_sha256 = parse_fixed_base64::<32>(&mut cursor)?;
    expect_result_field(&mut cursor, "revealed_request_ranges", true)?;
    let revealed_request_ranges = parse_range_array(&mut cursor)?;
    expect_result_field(&mut cursor, "revealed_response_ranges", true)?;
    let revealed_response_ranges = parse_range_array(&mut cursor)?;
    expect_result_field(&mut cursor, "signature", true)?;
    let signature = parse_fixed_base64::<64>(&mut cursor)?;
    cursor.skip_whitespace();
    cursor.expect_byte(b'}')?;
    if cursor.position != input.len() {
        return Err(VerifierError::InvalidResult("trailing Result bytes"));
    }

    let result = VerifierResult {
        version,
        profile_id,
        profile_sha256,
        issuer,
        proof_purpose,
        canonical_user_id,
        canonical_device_id,
        device_challenge,
        verified_member_id,
        attestation_session_id,
        binding_nonce,
        binding_value,
        verifier_key_id,
        notary_key_id,
        tlsn_attestation_id,
        presentation_sha256,
        server_identity,
        origin_inventory_sha256,
        target_approval_artifact_sha256,
        request_transcript_size,
        request_transcript_sha256,
        response_transcript_size,
        response_transcript_sha256,
        revealed_request_ranges,
        revealed_response_ranges,
        signature,
    };
    result.validate()?;
    let canonical = result.canonical_json()?;
    if canonical.as_bytes() != input {
        return Err(VerifierError::NonCanonicalResult);
    }
    Ok(result)
}

fn expect_result_field(cursor: &mut JsonCursor<'_>, key: &str, comma: bool) -> Result<()> {
    cursor.skip_whitespace();
    if comma {
        cursor.expect_byte(b',')?;
        cursor.skip_whitespace();
    }
    let parsed = cursor.parse_string()?;
    if parsed.had_escape || parsed.value != key {
        return Err(VerifierError::InvalidResult(
            "unexpected or escaped field name",
        ));
    }
    cursor.skip_whitespace();
    cursor.expect_byte(b':')?;
    cursor.skip_whitespace();
    Ok(())
}

fn parse_exact_number(cursor: &mut JsonCursor<'_>, expected: &[u8]) -> Result<u64> {
    let token = cursor.parse_number()?;
    if token != expected {
        return Err(VerifierError::InvalidResult("unexpected Result number"));
    }
    std::str::from_utf8(token)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or(VerifierError::InvalidResult("unexpected Result number"))
}

fn parse_result_string(cursor: &mut JsonCursor<'_>) -> Result<String> {
    let parsed = cursor.parse_string()?;
    if parsed.had_escape {
        return Err(VerifierError::InvalidResult(
            "Result strings must not use escapes",
        ));
    }
    Ok(parsed.value.into_owned())
}

fn parse_result_base64(cursor: &mut JsonCursor<'_>) -> Result<Vec<u8>> {
    let value = parse_result_string(cursor)?;
    decode_strict_base64url(&value)
}

pub(crate) fn parse_fixed_base64<const N: usize>(cursor: &mut JsonCursor<'_>) -> Result<[u8; N]> {
    let value = parse_result_base64(cursor)?;
    if value.len() != N {
        return Err(VerifierError::InvalidResult(
            "invalid fixed-size base64 field",
        ));
    }
    let mut output = [0_u8; N];
    output.copy_from_slice(&value);
    Ok(output)
}

pub(crate) fn parse_optional_fixed_base64<const N: usize>(
    cursor: &mut JsonCursor<'_>,
) -> Result<Option<[u8; N]>> {
    if cursor
        .bytes
        .get(cursor.position..)
        .is_some_and(|bytes| bytes.starts_with(b"null"))
    {
        cursor.position += 4;
        Ok(None)
    } else {
        parse_fixed_base64::<N>(cursor).map(Some)
    }
}

fn parse_result_uuid(cursor: &mut JsonCursor<'_>) -> Result<Uuid> {
    let value = parse_result_string(cursor)?;
    let uuid = Uuid::parse_str(&value)
        .map_err(|_| VerifierError::InvalidResult("invalid session UUID"))?;
    if uuid.to_string() != value {
        return Err(VerifierError::InvalidResult(
            "session UUID is not lowercase canonical",
        ));
    }
    Ok(uuid)
}

fn parse_result_uint64(cursor: &mut JsonCursor<'_>) -> Result<u64> {
    let value = parse_result_string(cursor)?;
    parse_uint64_decimal(&value).map_err(|_| VerifierError::InvalidResult("invalid UInt64 field"))
}

fn parse_range_array(cursor: &mut JsonCursor<'_>) -> Result<Vec<RevealedRange>> {
    cursor.expect_byte(b'[')?;
    cursor.skip_whitespace();
    let mut ranges = Vec::new();
    if cursor.peek() == Some(b']') {
        cursor.position += 1;
        return Ok(ranges);
    }
    loop {
        cursor.expect_byte(b'{')?;
        expect_result_field(cursor, "start", false)?;
        let start = parse_result_uint64(cursor)?;
        expect_result_field(cursor, "length", true)?;
        let length = parse_result_uint64(cursor)?;
        expect_result_field(cursor, "bytes", true)?;
        let bytes = parse_result_base64(cursor)?;
        cursor.skip_whitespace();
        cursor.expect_byte(b'}')?;
        ranges.push(RevealedRange {
            start,
            length,
            bytes,
        });
        cursor.skip_whitespace();
        match cursor.peek() {
            Some(b',') => {
                cursor.position += 1;
                cursor.skip_whitespace();
            }
            Some(b']') => {
                cursor.position += 1;
                return Ok(ranges);
            }
            _ => {
                return Err(VerifierError::InvalidResult(
                    "invalid range array separator",
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::{fs, io::Write};

    fn default_limits() -> ParserLimits {
        ParserLimits::default()
    }

    fn chunked_response_from_parts(chunks: &[&[u8]]) -> Vec<u8> {
        let mut response =
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Encoding: identity\r\n\r\n"
                .to_vec();
        for chunk in chunks {
            response.extend_from_slice(format!("{:x}\r\n", chunk.len()).as_bytes());
            response.extend_from_slice(chunk);
            response.extend_from_slice(b"\r\n");
        }
        response.extend_from_slice(b"0\r\n\r\n");
        response
    }

    fn chunked_response(body: &[u8]) -> Vec<u8> {
        chunked_response_from_parts(&[body])
    }

    fn synthetic_chunked_response_with_wire_len(
        target_wire_len: usize,
        chunk_count: usize,
    ) -> Vec<u8> {
        let header =
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Encoding: identity\r\n\r\n";
        let prefix = b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463},\"api_name\":\"";
        let suffix = b"\"}}";
        let mut padding_len = target_wire_len
            .checked_sub(header.len() + chunk_count * 8 + 5 + prefix.len() + suffix.len())
            .expect("target size must fit the synthetic response shape");

        for _ in 0..8 {
            let mut body = Vec::with_capacity(prefix.len() + padding_len + suffix.len());
            body.extend_from_slice(prefix);
            body.resize(body.len() + padding_len, b'x');
            body.extend_from_slice(suffix);
            let base_chunk_len = body.len() / chunk_count;
            let remainder = body.len() % chunk_count;
            let mut start = 0;
            let mut chunks = Vec::with_capacity(chunk_count);
            for index in 0..chunk_count {
                let end = start + base_chunk_len + usize::from(index < remainder);
                chunks.push(&body[start..end]);
                start = end;
            }
            let response = chunked_response_from_parts(&chunks);
            match response.len().cmp(&target_wire_len) {
                std::cmp::Ordering::Equal => return response,
                std::cmp::Ordering::Less => padding_len += target_wire_len - response.len(),
                std::cmp::Ordering::Greater => padding_len -= response.len() - target_wire_len,
            }
        }
        panic!("could not construct exact-size synthetic response");
    }

    fn content_length_response(body: &[u8]) -> Vec<u8> {
        let mut response =
            format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len()).into_bytes();
        response.extend_from_slice(body);
        response
    }

    #[test]
    fn json_cursor_borrows_unescaped_strings_and_decodes_escaped_strings() {
        let limits = default_limits();
        let mut plain = JsonCursor::new(br#""api_data""#, &limits);
        let parsed = plain.parse_string().unwrap();
        match parsed.value {
            Cow::Borrowed(value) => assert_eq!(value, "api_data"),
            Cow::Owned(_) => panic!("unescaped strings should borrow the input bytes"),
        }

        let mut escaped = JsonCursor::new(br#""\u0061pi_data""#, &limits);
        let parsed = escaped.parse_string().unwrap();
        match parsed.value {
            Cow::Owned(value) => assert_eq!(value, "api_data"),
            Cow::Borrowed(_) => panic!("escaped strings must be decoded"),
        }
    }

    #[test]
    fn http_content_length_uses_http_decimal_grammar_not_canonical_uint64() {
        for (value, expected) in [
            (b"0".as_slice(), 0_u64),
            (b"007".as_slice(), 7_u64),
            (b"7".as_slice(), 7_u64),
            (b" \t007\t ".as_slice(), 7_u64),
        ] {
            assert_eq!(parse_http_content_length(value), Ok(expected));
        }

        for value in [
            b"".as_slice(),
            b" \t ",
            b"18446744073709551616",
            b"+7",
            b"-7",
            b"7 0",
            b"\xd9\xa7",
        ] {
            assert_eq!(
                parse_http_content_length(value),
                Err(VerifierError::InvalidContentLength),
                "{value:?}"
            );
        }
        assert!(parse_uint64_decimal("007").is_err());
    }

    #[test]
    fn framed_body_shares_http_content_length_and_rejects_ambiguous_headers() {
        let content_length = |value: &[u8]| Header {
            name: b"content-length".to_vec(),
            value: trim_ows(value).to_vec(),
            raw_value: value.to_vec(),
        };
        let transfer_encoding = Header {
            name: b"transfer-encoding".to_vec(),
            value: b"chunked".to_vec(),
            raw_value: b" chunked".to_vec(),
        };

        for value in [b"0".as_slice(), b"007".as_slice(), b"7".as_slice()] {
            let length = usize::try_from(parse_http_content_length(value).unwrap()).unwrap();
            let body = vec![b'x'; length];
            assert_eq!(
                parse_framed_body(&[content_length(value)], &body, 16),
                Ok(body)
            );
        }

        assert!(
            parse_framed_body(&[content_length(b"1"), content_length(b"1")], b"x", 16).is_err()
        );
        assert!(parse_framed_body(&[content_length(b"0"), transfer_encoding], b"", 16).is_err());
    }

    #[test]
    fn complete_chunked_parser_accepts_multiple_chunks_and_empty_body() {
        let body = fs::read("fixtures/require-info-response.http").unwrap();
        let split = body.len() / 2;
        let mut response =
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Encoding: identity\r\n\r\n"
                .to_vec();
        response.extend_from_slice(format!("{:X}\r\n", split).as_bytes());
        response.extend_from_slice(&body[..split]);
        response.extend_from_slice(b"\r\n");
        response.extend_from_slice(format!("{:x}\r\n", body.len() - split).as_bytes());
        response.extend_from_slice(&body[split..]);
        response.extend_from_slice(b"\r\n0\r\n\r\n");
        assert_eq!(
            parse_require_info_response(&response, &default_limits())
                .unwrap()
                .verified_member_id,
            "16189463"
        );
        assert_eq!(
            decode_chunked_http_body(b"0\r\n\r\n", 0).unwrap(),
            Vec::<u8>::new()
        );
    }

    fn ranges_excluding_spans(bytes: &[u8], spans: &[Range<usize>]) -> Vec<Range<usize>> {
        let mut ranges = Vec::new();
        let mut cursor = 0;
        for span in spans {
            assert!(span.start >= cursor && span.end <= bytes.len());
            if cursor < span.start {
                ranges.push(cursor..span.start);
            }
            cursor = span.end;
        }
        if cursor < bytes.len() {
            ranges.push(cursor..bytes.len());
        }
        ranges
    }

    fn malicious_disclosure_schedule(
        bytes: &[u8],
        excluded_spans: &[Range<usize>],
    ) -> Vec<Range<usize>> {
        ranges_excluding_spans(bytes, excluded_spans)
    }

    fn gzip_response(body: &[u8]) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(body).unwrap();
        let encoded = encoder.finish().unwrap();
        let mut response = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Encoding: gzip\r\n\r\n",
            encoded.len()
        )
        .into_bytes();
        response.extend_from_slice(&encoded);
        response
    }

    fn binding() -> String {
        let session = Uuid::parse_str("123e4567-e89b-42d3-a456-426614174000").unwrap();
        let nonce = [0x42_u8; 32];
        let mut bytes = Vec::new();
        bytes.extend_from_slice(BINDING_PREFIX);
        bytes.extend_from_slice(&16_u16.to_be_bytes());
        bytes.extend_from_slice(session.as_bytes());
        bytes.extend_from_slice(&32_u16.to_be_bytes());
        bytes.extend_from_slice(&nonce);
        URL_SAFE_NO_PAD.encode(bytes)
    }

    fn sanitized_result() -> VerifierResult {
        let response =
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Encoding: identity\r\n\r\n";
        VerifierResult {
            version: 2,
            profile_id: PROFILE_ID.to_owned(),
            profile_sha256: [1_u8; 32],
            issuer: ISSUER.to_owned(),
            proof_purpose: PROOF_PURPOSE.to_owned(),
            canonical_user_id: "11111111-1111-4111-8111-111111111111".to_owned(),
            canonical_device_id: "22222222-2222-4222-8222-222222222222".to_owned(),
            device_challenge: [6_u8; 32],
            verified_member_id: "16189463".to_owned(),
            attestation_session_id: Uuid::parse_str("123e4567-e89b-42d3-a456-426614174000")
                .unwrap(),
            binding_nonce: [0x42_u8; 32],
            binding_value: binding(),
            verifier_key_id: "verifier-test".to_owned(),
            notary_key_id: "notary-test".to_owned(),
            tlsn_attestation_id: vec![2_u8; MAX_ATTESTATION_ID_BYTES],
            presentation_sha256: [7_u8; 32],
            server_identity: "game.example.test".to_owned(),
            origin_inventory_sha256: None,
            target_approval_artifact_sha256: None,
            request_transcript_size: 4,
            request_transcript_sha256: [3_u8; 32],
            response_transcript_size: response.len() as u64,
            response_transcript_sha256: [4_u8; 32],
            revealed_request_ranges: vec![RevealedRange {
                start: 0,
                length: 4,
                bytes: b"POST".to_vec(),
            }],
            revealed_response_ranges: vec![RevealedRange {
                start: 0,
                length: response.len() as u64,
                bytes: response.to_vec(),
            }],
            signature: [5_u8; 64],
        }
    }

    #[test]
    fn parses_sanitized_chunked_fixture_without_number_conversion() {
        let body = fs::read("fixtures/require-info-response.http").unwrap();
        let fixture = chunked_response(&body);
        let parsed = parse_require_info_response(&fixture, &default_limits()).unwrap();
        assert_eq!(parsed.verified_member_id, "16189463");
    }

    #[test]
    fn rejects_duplicate_json_keys() {
        let body = b"svdata={\"api_result\":1,\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1}}}";
        let raw = content_length_response(body);
        assert!(matches!(
            parse_require_info_response(&raw, &default_limits()),
            Err(VerifierError::InvalidJson(_))
        ));
    }

    #[test]
    fn rejects_duplicate_required_json_keys_at_each_path() {
        for body in [
            b"svdata={\"api_result\":1,\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1}}}".as_slice(),
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1}},\"api_data\":{\"api_basic\":{\"api_member_id\":1}}}".as_slice(),
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1},\"api_basic\":{\"api_member_id\":1}}}".as_slice(),
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1,\"api_member_id\":1}}}".as_slice(),
        ] {
            let response = content_length_response(body);
            assert!(matches!(
                parse_require_info_response(&response, &default_limits()),
                Err(VerifierError::InvalidJson(_))
            ));
            assert!(matches!(
                plan_require_info_response_sparse_ranges(&response, &default_limits()),
                Err(VerifierError::InvalidJson(_))
            ));
        }
    }

    #[test]
    fn rejects_member_id_string_and_noncanonical_numbers() {
        for body in [
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":\"16189463\"}}}".as_slice(),
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":016189463}}}".as_slice(),
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1e7}}}".as_slice(),
        ] {
            let raw = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                std::str::from_utf8(body).unwrap()
            );
            assert!(parse_require_info_response(raw.as_bytes(), &default_limits()).is_err());
        }
    }

    #[test]
    fn rejects_response_trailing_bytes_and_invalid_chunk_extensions() {
        let body = fs::read("fixtures/require-info-response.http").unwrap();
        let fixture = chunked_response(&body);
        let mut trailing = fixture.clone();
        trailing.extend_from_slice(b"x");
        assert!(parse_require_info_response(&trailing, &default_limits()).is_err());
        let invalid = fixture
            .windows(4)
            .position(|window| window == b"62\r\n")
            .map(|position| {
                let mut copy = fixture.clone();
                copy.splice(position..position + 2, b"62;x".iter().copied());
                copy
            })
            .unwrap();
        assert!(parse_require_info_response(&invalid, &default_limits()).is_err());
        let mut trailer = fixture;
        trailer.truncate(trailer.len() - b"0\r\n\r\n".len());
        trailer.extend_from_slice(b"0\r\nX-Trace: value\r\n\r\n");
        assert!(parse_require_info_response(&trailer, &default_limits()).is_err());
    }

    #[test]
    fn accepts_single_member_gzip_and_rejects_gzip_trailing_bytes() {
        let body = fs::read("fixtures/require-info-response.http").unwrap();
        let response = gzip_response(&body);
        let parsed = parse_require_info_response(&response, &default_limits()).unwrap();
        assert_eq!(parsed.verified_member_id, "16189463");
        let mut trailing = response;
        trailing.push(0);
        assert!(parse_require_info_response(&trailing, &default_limits()).is_err());
    }

    #[test]
    fn validates_request_binding_and_host() {
        let value = binding();
        let request = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding: {value}\r\nContent-Length: 0\r\n\r\n"
        );
        let parsed =
            parse_require_info_request(request.as_bytes(), "game.example.test", &default_limits())
                .unwrap();
        assert_eq!(parsed.binding.value, value);
        assert_eq!(parsed.binding.binding_nonce, [0x42_u8; 32]);
    }

    #[test]
    fn complete_request_accepts_synthetic_nonempty_body_at_game_sized_wire_length() {
        let value = binding();
        let mut body = b"api_verno=1&x=".to_vec();
        body.resize(62, b'x');
        let mut request = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding: {value}\r\nContent-Length: 62\r\nContent-Type: application/x-www-form-urlencoded\r\nX-Synthetic-Padding: "
        )
        .into_bytes();
        let padding_len = 939 - request.len() - b"\r\n\r\n".len() - body.len();
        request.resize(request.len() + padding_len, b'x');
        request.extend_from_slice(b"\r\n\r\n");
        request.extend_from_slice(&body);
        assert_eq!(request.len(), 939);

        let parsed =
            parse_require_info_request(&request, "game.example.test", &default_limits()).unwrap();
        assert_eq!(parsed.binding.value, value);
        assert!(request.ends_with(&body));

        let mut truncated = request;
        truncated.pop();
        assert!(parse_require_info_request(
            &truncated,
            "game.example.test",
            &default_limits()
        )
        .is_err());
    }

    #[test]
    fn rejects_request_binding_ows_and_duplicate_binding() {
        let value = binding();
        let request = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding:  {value}\r\nContent-Length: 0\r\n\r\n"
        );
        assert!(parse_require_info_request(
            request.as_bytes(),
            "game.example.test",
            &default_limits()
        )
        .is_err());
        let duplicate = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding: {value}\r\nX-Attestation-Binding: {value}\r\nContent-Length: 0\r\n\r\n"
        );
        assert!(parse_require_info_request(
            duplicate.as_bytes(),
            "game.example.test",
            &default_limits()
        )
        .is_err());

        let legacy = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-FUSOU-Attestation-Binding: {value}\r\nContent-Length: 0\r\n\r\n"
        );
        assert!(parse_require_info_request(
            legacy.as_bytes(),
            "game.example.test",
            &default_limits()
        )
        .is_err());
    }

    #[test]
    fn rejects_wrong_request_method_target_and_host() {
        let value = binding();
        for start_line in [
            format!("GET {REQUIRE_INFO_TARGET} HTTP/1.1"),
            "POST /kcsapi/api_get_member/other HTTP/1.1".to_owned(),
        ] {
            let request = format!(
                "{start_line}\r\nHost: game.example.test\r\nX-Attestation-Binding: {value}\r\nContent-Length: 0\r\n\r\n"
            );
            assert!(parse_require_info_request(
                request.as_bytes(),
                "game.example.test",
                &default_limits()
            )
            .is_err());
        }
        let wrong_host = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: other.example.test\r\nX-Attestation-Binding: {value}\r\nContent-Length: 0\r\n\r\n"
        );
        assert!(parse_require_info_request(
            wrong_host.as_bytes(),
            "game.example.test",
            &default_limits()
        )
        .is_err());
    }

    #[test]
    fn rejects_missing_request_or_response_framing() {
        let value = binding();
        let request = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding: {value}\r\n\r\n"
        );
        assert!(parse_require_info_request(
            request.as_bytes(),
            "game.example.test",
            &default_limits()
        )
        .is_err());
        let body = b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1}}}";
        let response = format!(
            "HTTP/1.1 200 OK\r\n\r\n{}",
            std::str::from_utf8(body).unwrap()
        );
        assert!(parse_require_info_response(response.as_bytes(), &default_limits()).is_err());
    }

    #[test]
    fn validates_ranges_and_rejects_overlap_or_mismatch() {
        let ranges = vec![RevealedRange {
            start: 0,
            length: 2,
            bytes: b"ab".to_vec(),
        }];
        validate_ranges(&ranges, 2).unwrap();
        let overlap = vec![
            RevealedRange {
                start: 0,
                length: 2,
                bytes: b"ab".to_vec(),
            },
            RevealedRange {
                start: 1,
                length: 1,
                bytes: b"b".to_vec(),
            },
        ];
        assert!(validate_ranges(&overlap, 2).is_err());
        let mismatch = vec![RevealedRange {
            start: 0,
            length: 3,
            bytes: b"ab".to_vec(),
        }];
        assert!(validate_ranges(&mismatch, 3).is_err());
    }

    #[test]
    fn authenticated_byte_source_rejects_reads_across_undisclosed_ranges() {
        let bytes = b"abcdefgh";
        let ranges = vec![0..2, 4..6];
        let source = AuthenticatedByteSource::new(bytes, &ranges).unwrap();
        assert_eq!(source.read(0..2).unwrap(), b"ab");
        assert_eq!(source.read(4..6).unwrap(), b"ef");
        assert!(source.read(2..3).is_err());
        assert_eq!(source.disclosed_len(), 4);
        assert!(!source.is_complete());
    }

    #[test]
    fn authenticated_byte_source_rejects_invalid_and_excessive_layouts() {
        let bytes = b"abcdefgh";
        assert!(AuthenticatedByteSource::new(bytes, &[0..3, 2..4]).is_err());
        assert!(AuthenticatedByteSource::new(bytes, &[7..9]).is_err());

        let too_many_ranges = vec![0..1; MAX_AUTHENTICATED_RANGE_COUNT + 1];
        assert!(matches!(
            AuthenticatedByteSource::new(bytes, &too_many_ranges),
            Err(VerifierError::LimitExceeded(
                "too many authenticated ranges"
            ))
        ));
        assert!(AuthenticatedByteSource::from_packed(b"abc", 8, &[0..2]).is_err());
    }

    #[test]
    fn sparse_request_reads_only_authenticated_headers_and_rejects_body_semantics() {
        let value = binding();
        let header = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding: {value}\r\nContent-Length: 3\r\n\r\n"
        );
        let mut transcript = header.as_bytes().to_vec();
        transcript.extend_from_slice(b"abc");
        let ranges = vec![0..header.len()];
        let source = AuthenticatedByteSource::new(&transcript, &ranges).unwrap();
        assert!(matches!(
            parse_require_info_request_sparse_source(
                &source,
                "game.example.test",
                &default_limits()
            ),
            Err(VerifierError::SparseProfileUnsupported(_))
        ));
    }

    #[test]
    fn sparse_request_rejects_hidden_binding_bytes() {
        let value = binding();
        let request = format!(
            "POST {REQUIRE_INFO_TARGET} HTTP/1.1\r\nHost: game.example.test\r\nX-Attestation-Binding: {value}\r\nContent-Length: 0\r\n\r\n"
        );
        let binding_start = request.find(&value).unwrap();
        let binding_end = binding_start + value.len();
        let ranges = vec![0..binding_start, binding_end..request.len()];
        let source = AuthenticatedByteSource::new(request.as_bytes(), &ranges).unwrap();
        assert!(parse_require_info_request_sparse_source(
            &source,
            "game.example.test",
            &default_limits()
        )
        .is_err());
    }

    #[test]
    fn sparse_response_rejects_hidden_duplicate_json_keys() {
        let body = b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":1}},\"api_result\":1}";
        let response = content_length_response(body);
        let body_start = response
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap()
            + 4;
        let ranges = vec![
            0..body_start,
            body_start..body_start + b"svdata={\"api_result\":1".len(),
        ];
        let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
        assert!(matches!(
            parse_require_info_response_sparse_source(&source, &default_limits()),
            Err(VerifierError::InvalidRange(_))
        ));
    }

    #[test]
    fn sparse_response_preserves_strict_json_policy_when_body_is_authenticated() {
        let body =
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let ranges = vec![0..response.len()];
        let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
        let parsed = parse_require_info_response_sparse_source(&source, &default_limits()).unwrap();
        assert_eq!(parsed.verified_member_id, "16189463");
    }

    #[test]
    fn complete_and_sparse_parsers_accept_leading_zero_content_length() {
        let body =
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {:04}\r\n\r\n{}",
            body.len(),
            std::str::from_utf8(body).unwrap()
        )
        .into_bytes();

        assert_eq!(
            parse_require_info_response(&response, &default_limits())
                .unwrap()
                .verified_member_id,
            "16189463"
        );
        let ranges = vec![0..response.len()];
        let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
        assert_eq!(
            parse_require_info_response_sparse_source(&source, &default_limits())
                .unwrap()
                .verified_member_id,
            "16189463"
        );
        assert!(
            !plan_require_info_response_sparse_ranges(&response, &default_limits())
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn sparse_response_maps_chunked_wire_and_authenticates_all_framing() {
        let body =
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = chunked_response(body);
        let ranges = vec![0..response.len()];
        let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
        assert_eq!(
            parse_require_info_response_sparse_source(&source, &default_limits())
                .unwrap()
                .verified_member_id,
            "16189463"
        );

        let (planned, report) =
            plan_require_info_response_sparse_range_report(&response, &default_limits()).unwrap();
        assert!(report
            .iter()
            .any(|entry| entry.kind == SparseResponseRangeKind::HttpChunkFraming));
        let planned_source = AuthenticatedByteSource::new(&response, &planned).unwrap();
        assert_eq!(
            parse_require_info_response_sparse_source(&planned_source, &default_limits())
                .unwrap()
                .verified_member_id,
            "16189463"
        );

        let body_start = response
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap()
            + 4;
        let omitted_size_byte = ranges_excluding_spans(&response, &[body_start..body_start + 1]);
        let incomplete = AuthenticatedByteSource::new(&response, &omitted_size_byte).unwrap();
        assert!(parse_require_info_response_sparse_source(&incomplete, &default_limits()).is_err());
    }

    #[test]
    fn chunked_sparse_mapping_handles_tokens_split_across_chunks() {
        let body = b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463},\"api_name\":\"synthetic\"}}";
        let key_start = body
            .windows(b"api_result".len())
            .position(|window| window == b"api_result")
            .unwrap();
        let member_start = body
            .windows(b"16189463".len())
            .position(|window| window == b"16189463")
            .unwrap();
        let mut boundaries = vec![
            key_start + 4,
            key_start + b"api_result".len() - 3,
            member_start + 3,
        ];
        boundaries.sort_unstable();
        boundaries.dedup();
        let mut starts = vec![0];
        starts.extend(boundaries);
        starts.push(body.len());
        let chunks: Vec<_> = starts
            .windows(2)
            .map(|pair| &body[pair[0]..pair[1]])
            .collect();
        let response = chunked_response_from_parts(&chunks);
        let (headers, body_start) =
            parse_message_head(&response, b"HTTP/1.1 200 OK", &default_limits()).unwrap();
        let full_range = 0..response.len();
        let full_ranges = [full_range];
        let source = AuthenticatedByteSource::new(&response, &full_ranges).unwrap();
        let body_map = sparse_response_body_map(
            &headers,
            &source,
            body_start,
            default_limits().response_transcript_bytes,
        )
        .unwrap();
        let key_logical = key_start..key_start + b"api_result".len();
        let member_logical = member_start..member_start + b"16189463".len();
        assert_eq!(body_map.map_range(key_logical).unwrap().len(), 3);
        assert_eq!(body_map.map_range(member_logical).unwrap().len(), 2);

        assert_eq!(
            parse_require_info_response_sparse_source(&source, &default_limits())
                .unwrap()
                .verified_member_id,
            "16189463"
        );
        let planned =
            plan_require_info_response_sparse_ranges(&response, &default_limits()).unwrap();
        let planned_source = AuthenticatedByteSource::new(&response, &planned).unwrap();
        assert!(matches!(
            parse_require_info_response_sparse_source(&planned_source, &default_limits()),
            Err(VerifierError::SparseProfileUnsupported(_))
        ));
    }

    #[test]
    fn sparse_chunked_framing_rejects_ambiguity_truncation_overflow_and_excess() {
        let body =
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let valid = chunked_response(body);
        let mut with_content_length = valid.clone();
        let header_end = with_content_length
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap();
        with_content_length.splice(
            header_end + 2..header_end + 2,
            format!("Content-Length: {}\r\n", body.len()).bytes(),
        );
        let mut missing_framing = b"HTTP/1.1 200 OK\r\n\r\n".to_vec();
        missing_framing.extend_from_slice(body);
        let mut truncated = valid.clone();
        truncated.truncate(truncated.len() - 2);
        let mut trailing = valid.clone();
        trailing.push(b'x');
        let mut trailer = valid.clone();
        trailer.truncate(trailer.len() - b"0\r\n\r\n".len());
        trailer.extend_from_slice(b"0\r\nX-Trace: value\r\n\r\n");
        let oversized = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1000001\r\n";

        for malformed in [
            with_content_length,
            missing_framing,
            truncated,
            trailing,
            trailer,
            oversized.to_vec(),
        ] {
            assert!(
                plan_require_info_response_sparse_ranges(&malformed, &default_limits()).is_err()
            );
        }

        let mut too_many_chunks = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
        for _ in 0..=MAX_HTTP_CHUNK_COUNT {
            too_many_chunks.extend_from_slice(b"1\r\nx\r\n");
        }
        too_many_chunks.extend_from_slice(b"0\r\n\r\n");
        assert!(matches!(
            plan_require_info_response_sparse_ranges(&too_many_chunks, &default_limits()),
            Err(VerifierError::LimitExceeded("HTTP chunk count"))
        ));
    }

    #[test]
    fn synthetic_game_sized_chunked_response_reports_candidate_disclosure_only() {
        let response = synthetic_chunked_response_with_wire_len(169_994, 18);
        assert_eq!(response.len(), 169_994);
        let complete_id = parse_require_info_response(&response, &default_limits())
            .unwrap()
            .verified_member_id;
        let (ranges, report) =
            plan_require_info_response_sparse_range_report(&response, &default_limits()).unwrap();
        let candidate_disclosed_bytes: usize = ranges.iter().map(Range::len).sum();
        let body_start = response
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap()
            + 4;
        let (headers, _) =
            parse_message_head(&response, b"HTTP/1.1 200 OK", &default_limits()).unwrap();
        let full_range = 0..response.len();
        let full_ranges = [full_range];
        let source = AuthenticatedByteSource::new(&response, &full_ranges).unwrap();
        let body_map = sparse_response_body_map(
            &headers,
            &source,
            body_start,
            default_limits().response_transcript_bytes,
        )
        .unwrap();
        assert_eq!(body_map.segments.len(), 18);
        assert_eq!(
            report
                .iter()
                .filter(|entry| entry.kind == SparseResponseRangeKind::HttpChunkFraming)
                .count(),
            38
        );
        let complete_ranges = [0..response.len()];
        let complete_source = AuthenticatedByteSource::new(&response, &complete_ranges).unwrap();
        let full_sparse_id =
            parse_require_info_response_sparse_source(&complete_source, &default_limits())
                .unwrap()
                .verified_member_id;
        assert_eq!(complete_id, "16189463");
        assert_eq!(full_sparse_id, complete_id);
        assert!(candidate_disclosed_bytes < response.len());
        let candidate_source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
        assert!(
            parse_require_info_response_sparse_source(&candidate_source, &default_limits())
                .is_err()
        );
        eprintln!(
            "synthetic-only parser comparison: complete_wire_bytes={}, chunks={}, full_disclosure_bytes={}, full_disclosure_ranges=1, complete_and_full_sparse_id_match=true, candidate_disclosure_bytes={}, candidate_ranges={}, candidate_semantic_verification=REJECTED",
            response.len(),
            body_map.segments.len(),
            response.len(),
            candidate_disclosed_bytes,
            ranges.len()
        );
    }

    #[test]
    fn candidate_sparse_ranges_reduce_disclosure_but_cannot_prove_hidden_values() {
        let padding = "x".repeat(16 * 1024);
        let body = format!(
            "svdata={{\"noise\":{{\"payload\":\"{padding}\"}},\"api_result\":1,\"api_data\":{{\"opaque\":[1,{{\"payload\":\"{padding}\"}}],\"api_basic\":{{\"other\":\"{padding}\",\"api_member_id\":16189463}}}},\"tail\":\"{padding}\"}}"
        );
        let response = content_length_response(body.as_bytes());
        let ranges =
            plan_require_info_response_sparse_ranges(&response, &default_limits()).unwrap();
        let disclosed_bytes: usize = ranges.iter().map(Range::len).sum();
        assert!(ranges.len() > 1);
        assert!(disclosed_bytes < response.len() / 4);

        let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
        assert!(matches!(
            parse_require_info_response_sparse_source(&source, &default_limits()),
            Err(VerifierError::SparseProfileUnsupported(_))
        ));
    }

    #[test]
    fn sparse_parser_rejects_undisclosed_opaque_value_interiors() {
        let body = b"svdata={\"string\":\"hidden\",\"number\":12345,\"object\":{\"value\":7},\"array\":[1,2,3],\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let ranges =
            plan_require_info_response_sparse_ranges(&response, &default_limits()).unwrap();
        let mut mutated = response.clone();
        for marker in [
            b"hidden".as_slice(),
            b"12345".as_slice(),
            b"\"value\":7".as_slice(),
            b"1,2,3".as_slice(),
        ] {
            let start = mutated
                .windows(marker.len())
                .position(|window| window == marker)
                .unwrap();
            mutated[start] = if mutated[start] == b'a' { b'b' } else { b'a' };
        }
        let source = AuthenticatedByteSource::new(&mutated, &ranges).unwrap();
        assert!(matches!(
            parse_require_info_response_sparse_source(&source, &default_limits()),
            Err(VerifierError::SparseProfileUnsupported(_))
        ));
    }

    #[test]
    fn sparse_parser_rejects_required_path_and_structure_mutations() {
        let body =
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let ranges =
            plan_require_info_response_sparse_ranges(&response, &default_limits()).unwrap();
        for (needle, replacement) in [
            (
                b"\"api_result\":1".as_slice(),
                b"\"api_result\":0".as_slice(),
            ),
            (b"\"api_data\"".as_slice(), b"\"api_datu\"".as_slice()),
            (b"\"api_basic\"".as_slice(), b"\"api_basiX\"".as_slice()),
            (
                b"\"api_member_id\"".as_slice(),
                b"\"api_member_iX\"".as_slice(),
            ),
            (b"\"api_data\":{".as_slice(), b"\"api_data\":[".as_slice()),
            (
                b"\"api_result\":1,".as_slice(),
                b"\"api_result\":1;".as_slice(),
            ),
        ] {
            let mut mutated = response.clone();
            let start = mutated
                .windows(needle.len())
                .position(|window| window == needle)
                .unwrap();
            mutated.splice(start..start + needle.len(), replacement.iter().copied());
            let source = AuthenticatedByteSource::new(&mutated, &ranges).unwrap();
            assert!(
                parse_require_info_response_sparse_source(&source, &default_limits()).is_err(),
                "mutation {:?} was accepted",
                std::str::from_utf8(needle).unwrap()
            );
        }
    }

    #[test]
    fn sparse_parser_rejects_duplicate_escaped_missing_and_mistyped_semantics() {
        for body in [
            b"svdata={\"api\\u005fresult\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}".as_slice(),
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member\\u005fid\":16189463}}}",
            b"svdata={\"api_result\":1,\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}",
            b"svdata={\"api_result\":1,\"api\\u005fresult\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}",
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463,\"api_member_id\":16189463}}}",
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":\"16189463\"}}}",
            b"svdata={\"api_result\":\"1\",\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}",
            b"svdata={\"api_result\":1,\"api_data\":[],\"api_basic\":{\"api_member_id\":16189463}}",
            b"svdata={\"api_result\":1,\"api_data\":{\"api_member_id\":16189463}}",
            b"svdata={\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_name\":\"x\"}}}",
        ] {
            let response = content_length_response(body);
            let full_range = 0..response.len();
            let full_ranges = [full_range];
            let source = AuthenticatedByteSource::new(&response, &full_ranges).unwrap();
            assert!(
                parse_require_info_response_sparse_source(&source, &default_limits()).is_err(),
                "invalid sparse semantics were accepted: {}",
                std::str::from_utf8(body).unwrap()
            );
        }
    }

    #[test]
    fn sparse_parser_enforces_opaque_value_boundaries() {
        let body = b"svdata={\"opaque\":\"hidden\",\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let value_start = response
            .windows(b"\"hidden\"".len())
            .position(|window| window == b"\"hidden\"")
            .unwrap();
        let value_end = value_start + b"\"hidden\"".len();
        let api_result_start = response
            .windows(b"\"api_result\"".len())
            .position(|window| window == b"\"api_result\"")
            .unwrap();
        let cases = [
            ("full opaque value", value_start..value_end, false),
            (
                "opaque string interior",
                value_start + 1..value_end - 1,
                false,
            ),
            (
                "opaque string closing quote",
                value_start + 1..value_end,
                false,
            ),
            (
                "opaque value plus separator",
                value_start..value_end + 1,
                false,
            ),
            (
                "opaque value plus required key boundary",
                value_start..api_result_start,
                false,
            ),
        ];
        for (label, excluded, expected_to_pass) in cases {
            let ranges = ranges_excluding_spans(&response, &[excluded]);
            let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
            let parsed = parse_require_info_response_sparse_source(&source, &default_limits());
            assert_eq!(parsed.is_ok(), expected_to_pass, "{label}");
            if expected_to_pass {
                assert_eq!(parsed.unwrap().verified_member_id, "16189463", "{label}");
            }
        }
    }

    #[test]
    fn sparse_parser_enforces_nested_opaque_value_boundaries() {
        for (label, value) in [
            ("opaque number", b"12345".as_slice()),
            ("opaque object", b"{\"nested\":[1]}".as_slice()),
            ("opaque array", b"[1,{\"nested\":2}]".as_slice()),
        ] {
            let body = [
                b"svdata={\"opaque\":".as_slice(),
                value,
                b",\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}"
                    .as_slice(),
            ]
            .concat();
            let response = content_length_response(&body);
            let value_start = response
                .windows(value.len())
                .position(|window| window == value)
                .unwrap();
            let value_end = value_start + value.len();

            let full_ranges = ranges_excluding_spans(&response, &[value_start..value_end]);
            let full_source = AuthenticatedByteSource::new(&response, &full_ranges).unwrap();
            assert!(
                matches!(
                    parse_require_info_response_sparse_source(&full_source, &default_limits()),
                    Err(VerifierError::SparseProfileUnsupported(_))
                ),
                "{label}: hidden value"
            );

            let crossing_ranges = ranges_excluding_spans(&response, &[value_start..value_end + 1]);
            let crossing_source =
                AuthenticatedByteSource::new(&response, &crossing_ranges).unwrap();
            assert!(
                parse_require_info_response_sparse_source(&crossing_source, &default_limits())
                    .is_err(),
                "{label}: delimiter crossing"
            );
        }
    }

    #[test]
    fn sparse_parser_rejects_hidden_required_tokens() {
        let body = b"svdata={\"opaque\":\"hidden\",\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        for marker in [b"\"api_result\"".as_slice(), b"16189463".as_slice()] {
            let marker_start = response
                .windows(marker.len())
                .position(|window| window == marker)
                .unwrap();
            let ranges =
                ranges_excluding_spans(&response, &[marker_start..marker_start + marker.len()]);
            let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
            assert!(
                parse_require_info_response_sparse_source(&source, &default_limits()).is_err(),
                "hidden required marker {:?} was accepted",
                std::str::from_utf8(marker).unwrap()
            );
        }
    }

    #[test]
    fn sparse_parser_rejects_malicious_disclosure_schedule_for_required_bytes() {
        let body = b"svdata={\"opaque\":[1],\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let body_start = response
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap()
            + 4;
        let mut omissions = Vec::new();

        for position in 0..body_start {
            omissions.push((
                format!("HTTP header byte {position}"),
                position..position + 1,
            ));
        }
        let prefix_start = response[body_start..]
            .windows(b"svdata=".len())
            .position(|window| window == b"svdata=")
            .map(|position| body_start + position)
            .unwrap();
        for offset in 0..b"svdata=".len() {
            omissions.push((
                format!("svdata prefix byte {offset}"),
                prefix_start + offset..prefix_start + offset + 1,
            ));
        }

        for marker in [
            b"api_result".as_slice(),
            b"api_data".as_slice(),
            b"api_basic".as_slice(),
            b"api_member_id".as_slice(),
        ] {
            let start = response
                .windows(marker.len())
                .position(|window| window == marker)
                .unwrap();
            for offset in 0..marker.len() {
                omissions.push((
                    format!(
                        "required key {} byte {offset}",
                        std::str::from_utf8(marker).unwrap()
                    ),
                    start + offset..start + offset + 1,
                ));
            }
        }

        let api_result_marker = b"\"api_result\":1";
        let api_result_start = response
            .windows(api_result_marker.len())
            .position(|window| window == api_result_marker)
            .unwrap();
        let api_result_digit = api_result_start + b"\"api_result\":".len();
        omissions.push((
            "api_result digit".to_owned(),
            api_result_digit..api_result_digit + 1,
        ));
        omissions.push((
            "api_result digit and separator".to_owned(),
            api_result_digit..api_result_digit + 2,
        ));

        let member_marker = b"16189463";
        let member_start = response
            .windows(member_marker.len())
            .position(|window| window == member_marker)
            .unwrap();
        for (label, span) in [
            ("member ID first digit", member_start..member_start + 1),
            ("member ID middle digit", member_start + 4..member_start + 5),
            ("member ID last digit", member_start + 7..member_start + 8),
            (
                "member ID multiple digits",
                member_start + 2..member_start + 6,
            ),
            (
                "member ID all digits",
                member_start..member_start + member_marker.len(),
            ),
        ] {
            omissions.push((label.to_owned(), span));
        }

        for (label, position) in [
            ("root opening brace", body_start + b"svdata=".len()),
            ("root closing brace", response.len() - 1),
            (
                "opaque array opening bracket",
                response
                    .windows(1)
                    .position(|window| window == b"[")
                    .unwrap(),
            ),
            (
                "opaque array closing bracket",
                response
                    .windows(1)
                    .position(|window| window == b"]")
                    .unwrap(),
            ),
            ("required colon", api_result_start + b"\"api_result\"".len()),
            ("required comma", api_result_digit + 1),
            ("required string quote", api_result_start),
        ] {
            omissions.push((label.to_owned(), position..position + 1));
        }

        for (label, excluded) in omissions {
            let ranges = malicious_disclosure_schedule(&response, &[excluded]);
            let source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
            assert!(
                parse_require_info_response_sparse_source(&source, &default_limits()).is_err(),
                "malicious disclosure schedule was accepted: {label}"
            );
        }
    }

    #[test]
    fn sparse_range_report_marks_only_required_semantic_tokens() {
        let body = b"svdata={\"opaque\":{\"nested\":[123,\"hidden\"]},\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let (ranges, report) =
            plan_require_info_response_sparse_range_report(&response, &default_limits()).unwrap();

        assert_eq!(report[0].kind, SparseResponseRangeKind::HttpHeaders);
        assert_eq!(report[1].kind, SparseResponseRangeKind::SvdataPrefix);
        assert!(report
            .iter()
            .any(|entry| entry.kind == SparseResponseRangeKind::ApiResultValue));
        assert!(report
            .iter()
            .any(|entry| entry.kind == SparseResponseRangeKind::JsonStructure));
        assert!(report
            .iter()
            .any(|entry| entry.kind == SparseResponseRangeKind::RootKey));
        assert!(report
            .iter()
            .any(|entry| entry.kind == SparseResponseRangeKind::ApiDataKey));
        assert!(report
            .iter()
            .any(|entry| entry.kind == SparseResponseRangeKind::ApiBasicKey));
        assert!(report
            .iter()
            .any(|entry| entry.kind == SparseResponseRangeKind::ApiMemberIdValue));

        let hidden_start = response
            .windows(b"{\"nested\"".len())
            .position(|window| window == b"{\"nested\"")
            .unwrap();
        let hidden_end = response[hidden_start..]
            .iter()
            .position(|byte| *byte == b'}')
            .map(|offset| hidden_start + offset + 1)
            .unwrap();
        assert!(!ranges
            .iter()
            .any(|range| range.start < hidden_end && hidden_start < range.end));
    }

    #[test]
    fn sparse_planner_report_is_candidate_only_and_all_parser_bytes_are_required() {
        let body = b"svdata={\"opaque\":{\"nested\":[123,\"hidden\"]},\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let (ranges, report) =
            plan_require_info_response_sparse_range_report(&response, &default_limits()).unwrap();

        let mut previous_end = 0;
        for entry in &report {
            assert!(entry.length > 0);
            assert!(entry.start >= previous_end);
            assert!(entry.start + entry.length <= response.len());
            previous_end = entry.start + entry.length;
        }

        let candidate_source = AuthenticatedByteSource::new(&response, &ranges).unwrap();
        assert!(matches!(
            parse_require_info_response_sparse_source(&candidate_source, &default_limits()),
            Err(VerifierError::SparseProfileUnsupported(_))
        ));

        let full_ranges = vec![0..response.len()];
        let source = AuthenticatedByteSource::new(&response, &full_ranges).unwrap();
        assert_eq!(
            parse_require_info_response_sparse_source(&source, &default_limits())
                .unwrap()
                .verified_member_id,
            "16189463"
        );

        for entry in report {
            let excluded = entry.start..entry.start + entry.length;
            let altered_ranges = ranges_excluding_spans(&response, &[excluded]);
            let altered_source = AuthenticatedByteSource::new(&response, &altered_ranges).unwrap();
            assert!(
                parse_require_info_response_sparse_source(&altered_source, &default_limits())
                    .is_err(),
                "report segment {:?} was not required",
                entry.kind
            );
        }
    }

    #[test]
    fn sparse_projection_excludes_opaque_value_interiors_but_covers_required_mutations() {
        let body = b"svdata={\"string\":\"hidden\",\"number\":12345,\"object\":{\"value\":7},\"array\":[1,2,3],\"api_result\":1,\"api_data\":{\"api_basic\":{\"api_member_id\":16189463}}}";
        let response = content_length_response(body);
        let ranges =
            plan_require_info_response_sparse_ranges(&response, &default_limits()).unwrap();

        for marker in [b"hidden".as_slice(), b"12345", b"\"value\":7", b"1,2,3"] {
            let start = response
                .windows(marker.len())
                .position(|window| window == marker)
                .unwrap();
            let end = start + marker.len();
            assert!(!ranges
                .iter()
                .any(|range| range.start < end && start < range.end));
        }

        for marker in [b"\"api_result\":1".as_slice(), b"16189463".as_slice()] {
            let start = response
                .windows(marker.len())
                .position(|window| window == marker)
                .unwrap();
            let end = start + marker.len();
            assert!(ranges
                .iter()
                .any(|range| range.start <= start && end <= range.end));
        }
    }

    #[test]
    fn validates_full_transcript_digest_and_revealed_bytes() {
        let transcript = b"0123456789";
        let ranges = vec![RevealedRange {
            start: 2,
            length: 3,
            bytes: b"234".to_vec(),
        }];
        verify_transcript_digest(transcript, 10, &sha256(transcript), &ranges).unwrap();
        let wrong_bytes = vec![RevealedRange {
            start: 2,
            length: 3,
            bytes: b"xyz".to_vec(),
        }];
        assert!(
            verify_transcript_digest(transcript, 10, &sha256(transcript), &wrong_bytes).is_err()
        );
    }

    #[test]
    fn canonical_result_round_trips_and_signing_bytes_are_stable() {
        let result = sanitized_result();
        let json = result.canonical_json().unwrap();
        let parsed = parse_verifier_result(json.as_bytes(), &default_limits()).unwrap();
        assert_eq!(parsed, result);
        assert_eq!(
            result.signing_bytes().unwrap(),
            parsed.signing_bytes().unwrap()
        );
    }

    #[test]
    fn changing_signed_result_fields_changes_signing_bytes() {
        let result = sanitized_result();
        let original = result.signing_bytes().unwrap();
        let mut changed = result.clone();
        changed.verified_member_id = "26189463".to_owned();
        assert_ne!(original, changed.signing_bytes().unwrap());

        let mut changed = result.clone();
        changed.response_transcript_sha256[0] ^= 1;
        assert_ne!(original, changed.signing_bytes().unwrap());

        let mut changed = result.clone();
        changed.presentation_sha256[0] ^= 1;
        assert_ne!(original, changed.signing_bytes().unwrap());

        let mut changed = result.clone();
        changed.server_identity = "other.example.test".to_owned();
        assert_ne!(original, changed.signing_bytes().unwrap());

        let mut production_result = result.clone();
        production_result.origin_inventory_sha256 = Some([0x31; 32]);
        production_result.target_approval_artifact_sha256 = Some([0x32; 32]);
        let production_original = production_result.signing_bytes().unwrap();
        production_result.origin_inventory_sha256.as_mut().unwrap()[0] ^= 1;
        assert_ne!(
            production_original,
            production_result.signing_bytes().unwrap()
        );
        production_result.origin_inventory_sha256 = Some([0x31; 32]);
        production_result
            .target_approval_artifact_sha256
            .as_mut()
            .unwrap()[0] ^= 1;
        assert_ne!(
            production_original,
            production_result.signing_bytes().unwrap()
        );
    }

    #[test]
    fn rejects_result_binding_substitution() {
        let mut result = sanitized_result();
        result.binding_nonce[0] ^= 1;
        assert!(result.validate().is_err());
    }

    #[test]
    fn rejects_noncanonical_verified_member_id() {
        let mut result = sanitized_result();
        result.verified_member_id = "016189463".to_owned();
        assert!(result.canonical_json().is_err());

        result.verified_member_id = "16189463".to_owned();
        assert!(result.canonical_json().is_ok());
    }

    #[test]
    fn rejects_result_unknown_ordered_or_padded_fields() {
        let result = sanitized_result();
        let json = result.canonical_json().unwrap();
        let old_version = json.replacen("\"version\":2", "\"version\":1", 1);
        assert!(parse_verifier_result(old_version.as_bytes(), &default_limits()).is_err());
        let unknown = json.replacen("\"version\":2", "\"unknown\":1,\"version\":2", 1);
        assert!(parse_verifier_result(unknown.as_bytes(), &default_limits()).is_err());
        let padded = json.replacen(
            &URL_SAFE_NO_PAD.encode(result.profile_sha256),
            &format!("{}=", URL_SAFE_NO_PAD.encode(result.profile_sha256)),
            1,
        );
        assert!(parse_verifier_result(padded.as_bytes(), &default_limits()).is_err());
        let spaced = json.replacen("{\"version\":2", "{ \"version\":2", 1);
        assert!(matches!(
            parse_verifier_result(spaced.as_bytes(), &default_limits()),
            Err(VerifierError::NonCanonicalResult)
        ));
    }

    #[test]
    fn production_result_requires_inventory_and_approval_digest_pair() {
        let mut result = sanitized_result();
        result.origin_inventory_sha256 = Some([0x31; 32]);
        assert!(result.validate().is_err());
        result.target_approval_artifact_sha256 = Some([0x32; 32]);
        assert!(result.validate().is_ok());
        result.origin_inventory_sha256 = None;
        assert!(result.validate().is_err());
    }

    #[test]
    fn rejects_noncanonical_uint64_and_dns_identity() {
        assert!(parse_uint64_decimal("01").is_err());
        assert!(parse_uint64_decimal("18446744073709551616").is_err());
        assert!(validate_server_identity("Game.example.test").is_err());
        assert!(validate_server_identity("game..example").is_err());
        assert!(validate_server_identity("game.example.test.").is_err());
        assert!(validate_server_identity("192.0.2.1").is_err());
        assert!(validate_server_identity("localhost").is_err());
        assert!(validate_server_identity("game.123").is_err());
        assert!(validate_server_identity("https://game.example.test").is_err());
        assert!(validate_server_identity("game.xn--p1ai").is_err());
        assert_eq!(validate_server_identity("game.example.test"), Ok(()));
    }
}

# FUSOU-managed Notary: release and ledger handover

The FUSOU developer operates one `fusou-notary` instance on one Linux host,
under a dedicated unprivileged user on a local persistent filesystem. This is
the selected model, not an approval to deploy. No automatic deployment or
active/active mode is provided. Do not run `fusou-local-test-notary` as a
service. Grant and TCP wire are both v1; the wire magic is `FUSOU-N1`.

## 1. Source release and separate artifact record

After review, use an **annotated, signed** tag `notary/vX.Y.Z`; never move,
delete/recreate or reuse a published release tag. Only an authorized operator
may run `git tag -s -u "$APPROVED_TAG_SIGNER" "$TAG" "$APPROVED_SHA"`
and publish it, outside this local exercise. In a clean, authorized release
builder, run `git verify-tag --raw "$TAG"` and compare the verified signer
fingerprint to the independently approved tag-signing policy (a valid
signature by itself is insufficient). Use `git rev-parse "$TAG^{commit}"`
and compare the full SHA to the approved source SHA and successful Hosted CI
for that same SHA. Build from that commit with the pinned lockfile:

```sh
manifest=packages/FUSOU-PROXY/proxy-https/Cargo.toml
cargo +1.98.1 build --release --locked --offline --manifest-path "$manifest" \
  --features operational-notary --bin fusou-notary
sha256sum "$CARGO_TARGET_DIR/release/fusou-notary"
```

Set `CARGO_TARGET_DIR` to an isolated build directory first. Provision the
locked dependency cache separately if necessary (`cargo +1.98.1 fetch
--locked --manifest-path "$manifest"`; no `--features` on `fetch`). Do not
enable either local-test feature. Approve the actual built digest; these
instructions do not claim independent bitwise reproducibility.

For an isolated checkout build, include the committed path dependencies and
compile-time contract inputs referenced by the selected commit. Keep Cargo's
Git checkout cache and the build's XDG directories writable inside the isolated
builder. Exclude APP roaming configuration and tracked Auth environment files.
Record same-SHA Hosted CI and the exact bytes of the local release artifact
separately. If a local rebuild differs, record it as a new candidate and review
its digest before changing a launch configuration.

Keep the following **separate records**, authenticated by the release or
placement approver as applicable. Values in angle brackets are placeholders.

| Record | Fields to retain |
|---|---|
| Source release | `tag: notary/vX.Y.Z`; annotated tag object ID; approved tag signer fingerprint and `verify-tag` result; full commit SHA; base SDK revision `47aee45b53e06648c1b2ad3689b367b8c923fdec` and FUSOU SDK tree ID (`git rev-parse "$TAG:packages/tlsn-alpha15-sparse"`); `git rev-parse "$TAG:packages/FUSOU-PROXY/proxy-https/Cargo.lock"` and lockfile SHA-256; Rust/toolchain versions, target, builder OS/architecture, linker/build flags, exact release command; full same-SHA Hosted CI run URL and conclusion. |
| Built artifact and approved configuration | Tag and commit SHA; artifact name, exact SHA-256 and length; review/approval reference; Notary ID, environment, advertised endpoint, wire version, Notary K256 key ID/public pin, dedicated Session Authority Ed25519 key ID/SPKI, independently approved registration SHA-256 (base64url), exact public export SHA-256, approved Web PKI anchor DER SHA-256, bind address/network policy, and key custody and scope exclusivity approvals. |
| Placement and handover | Release/artifact approval reference, **installed** binary digest and length verified immediately before starting, host/instance identifier, operator, UTC stop/start timestamps, checked configuration and offline preflight result, ledger path and handover/recovery record, tested existing-state compatibility and readback result, approval to resume ingress. Do not include grants, private keys, raw ledger contents or authentication tokens in placement records. |

Use distinct keys for tag signing, K256 Notary signing and Session Authority
Ed25519 grants. A new tag neither rotates a key nor grants permission to
reuse it across Notary/environment scopes. No rotation or ledger migration
tool is provided in this candidate.


### Dedicated testplay release signer managed by dotenvx

The canonical operator configuration is `.tlsn-testplay/launch.json` in the
main checkout. Keep the current signed signer policy alongside it as
`notary-release-signer.json`. Its Manifest approval authority signature binds
the new public fingerprint, key custody paths, public key digest and the
previous adopted release. Never select a signer via ambient Git configuration.

Keep the signing keyring in an owner-only directory outside the checkout.
Use a dedicated passphrase protected by dotenvx: an owner-only encrypted
`.env` with `FUSOU_NOTARY_TAG_PASSPHRASE=encrypted:…` and a separate
owner-only `.env.keys` custody file. Back up the private key and its
decryption material securely. Neither file belongs in Git, terminal logs or
the APP's environment. The tag signer captures the decrypted passphrase
in memory and sends it through GPG's dedicated passphrase file descriptor.

For a new signer, generate and protect a new dedicated GPG signing key,
verify its fingerprint and test a signature. The rotation request contains
the public fingerprint and custody paths, current composition/adoption
SHA-256 and previous signer fingerprint. Review the request with the
existing release authority and sign it in its approved offline environment:

```sh
corepack pnpm tlsn:notary:release --approve-signer \
  "$rotation_request" "$offline_approval_key" "$new_signed_policy" "$launch_config"
```

This checks the adopted composition and its Notary evidence before signing.
Preserve the previous signer policy and tags before installing the approved
new policy. A new release does not require another key rotation.

Obtain the unmodified Notary ZIP from the successful exact-source candidate
CI run, extract its inventory into a private candidate directory, and
use the approved existing scope configuration and public export. Invoke:

```sh
corepack pnpm tlsn:notary:release --sign-release \
  "$signer_policy" "$candidate_dir/build-record.json" \
  "$candidate_dir/ci-artifact.zip" "$new_tag" "$launch_config"
```

The command verifies the signed signer policy and its relationship to the
current adoption, independently reads GitHub CI run/attempt, required jobs,
producer step and artifact metadata, compares the ZIP and all three
extracted files, verifies the new binary's public export and existing ledger,
then signs the new annotated tag. It re-verifies the exact tag object,
source SHA and approved fingerprint and writes an append-only
`adoption-record.json`. A retry verifies that same record and tag. A tag
already present at a different object is an error; never force-update it.
Use the adoption record in the signed Composition and select both native
executables through the release selection command documented in
[testplay release verification](./testplay-release-verification.md).
The ordinary launcher then checks composition, executables and live Worker
before creating trial Auth. It needs no GPG passphrase.

## 2. Configure and compare before binding

The [operator configuration](../../FUSOU-PROXY/proxy-https/src/operational_notary.rs)
is explicit JSON with no overrides or defaults. Example shape (invalid
placeholders, not production settings):

```json
{
  "schema_version": 1,
  "listen": "127.0.0.1:9444",
  "ledger_directory": "/var/lib/fusou-notary/ledger",
  "notary_signing_key_file": "/etc/fusou-notary-private/signing-key",
  "origin_trust_anchor_der": "/etc/fusou-notary/origin-trust-anchor.der",
  "public": {
    "endpoint": "127.0.0.1:9444",
    "environment": "<signed Manifest environment>",
    "notary_id": "<approved Notary ID>",
    "notary_key_id": "<approved Notary signing key ID>",
    "notary_verifying_key": "<base64url of alpha.15 bincode K256 verifying key>",
    "session_authority_key_id": "<dedicated Session Authority key ID>",
    "session_authority_public_key_spki": "<base64url of Ed25519 SPKI DER>",
    "wire_version": 1
  }
}
```

Use a private `0600` config and a private `0600` key file containing exactly
32 raw K256 scalar bytes (not PEM or hex). Keep paths under trusted,
non-writable-by-others directories; keep the private key off the repo and
out of arguments and logs. Specify the approved Web PKI anchor as a single
DER certificate; do not treat it, its fingerprint or the Notary endpoint as
the Game Server identity. For the initial same-host Linux deployment, choose
an unused non-zero port in this operator configuration, set `listen` to
`127.0.0.1:<port>`, and set `public.endpoint` to that exact same value. The
normal binary rejects wildcard, non-loopback, hostname, IPv6, zero-port and
address/port-mismatched settings in `init`, `serve` and `export-public`.
`9444` in the illustrative JSON is not a production port; use the operator-
selected value consistently in the signed APP Runtime Config and approved
Notary registration.

Run as the service user before first start **and every replacement/restart**:

```sh
umask 077
"$NOTARY_BIN" export-public "$NOTARY_CONFIG" > "$SNAPSHOT_DIR/notary-operator-public-config.json"
node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/notary-operational-preflight.mjs \
  "$SNAPSHOT_DIR" "$APPROVAL_DIR" "$APPROVED_NOTARY_REGISTRATION_SHA256"
```

Follow the [Evidence runbook](./production-evidence-operator-runbook.md#headerless-notary-selection-and-offline-configuration-check)
for independently approved pins and exact signed snapshot inputs. Do not
compute the expected registration digest from the received registration.
`export-public` checks the actual private file derives the configured public
key, validates the configuration and trust anchor, and returns canonical
public bytes with no network or ledger I/O. Stop on any nonzero exit; check
the installed artifact, export, local configuration and trust-anchor bytes
against the approval record and keep those inputs unchanged until start.
The daemon itself checks local key/config and ledger continuity; it does not
verify the independent registration, Manifest or artifact approval. The manual
operator gate is mandatory, including after changing either the binary or
configuration. The public check does not attest a live process.

The normal `fusou-notary serve` command writes WARN/ERROR tracing events to
standard error. Configure the supervisor or service manager to retain and
monitor that stream; do not redirect it to `/dev/null`. `export-public` does
not initialize the tracing subscriber, and its standard output remains the
canonical public JSON bytes.

### Origin certificate-chain observation before anchor approval

Use the APP's configured Auto Listen target and the signed Origin Inventory
and Target Approval. Start with the offline check from the repository root.

```sh
pnpm tlsn:notary:observe-chain --check
```

This compares the configured host to the exact Inventory and Target Approval
from the recorded signed Manifest. It verifies the stored Manifest signature
and digest against the independent Bootstrap pin and the APP high-water
record at the recorded issuance time. This historical check does not establish
current Runtime Config Freshness or gameplay readiness.

Only after the operator has explicitly approved one DNS lookup and TLS
connection for public-certificate observation, run with a new record name.

```sh
pnpm tlsn:notary:observe-chain --once notary-chain-YYYYMMDD
```

The Linux command requests an IPv4 address and connects to one returned
address on port 443. It verifies the selected DNS identity with the system
CA bundle and supplies an empty stdin to OpenSSL. It sends no HTTP request
or game credentials and has no connection retry or address fallback. The
Git-ignored `.tlsn-testplay/<record>/` directory retains only the peer
certificate chain and observation metadata. It does not retain OpenSSL's
session output. An existing record name is rejected. If the lookup or
handshake fails, obtain a new authorization before another observation.

Review the saved chain offline. Obtain the self-signed root DER from the CA's
authenticated official repository, independently of the observed peer.
Compare its published SPKI fingerprint and its exact certificate bytes
against an existing trusted root source. Then verify the saved leaf and
intermediates with just that root at the observation time, with TLS-server
purpose and the approved hostname. For OpenSSL, use the DER converted to
PEM as the only `-trusted` input, the peer chain after the leaf as
`-untrusted`, and pass `-no-CAfile -no-CApath -no-CAstore -purpose sslserver
-verify_hostname … -attime …`. No additional connection to the origin
is needed for this check. Use the hash of the **DER certificate bytes** for
`anchorSha256`; the CA's published SPKI hash identifies the public key.

Keep the observed chain, official source URL, DER length and SHA-256, and
offline verification result together for review. After the operator separately
approves the anchor for this scope, place that exact DER at
`origin_trust_anchor_der` and set `.tlsn-testplay/launch.json`'s
`anchorSha256`. Complete the registration, release, and ledger checks before
starting the Notary.

### Same-host loopback endpoint and bind check

For the local interop profile only, use a synthetic signed Runtime Config,
synthetic approval keys and a loopback origin. Set the signed
`FUSOU_TLSN_NOTARY_ENDPOINT`, exported `public.endpoint`, and actual
`listen` address to the same `127.0.0.1:<port>`. Before `init`, run the
offline checker against the normal binary's `export-public` output. It must
match the signed Runtime Config and the independently approved registration
for endpoint, Notary ID, environment, K256 pin, Session Authority key ID and
SPKI, and wire version. Separately compare the actual `listen` value with
that endpoint; `export-public` reports configured public identity and does
not prove where a process is bound.

The existing loopback regression exercises this ordering: it checks the
signed synthetic endpoint and actual normal-binary export, initializes a
dedicated temporary ledger, starts the ordinary `operational-notary`
binary on loopback, completes one Complete capture, and verifies the
Presentation/transcript and single origin request before restarting against
the same ledger. A second loopback case uses an unavailable Notary endpoint
and requires the TLSN transport to fail before any origin HTTP request.
These fixtures establish only local source/transport behavior; they do not
select a Production endpoint or prove a remote bind.

For an actual same-host placement, the approved signed endpoint, public
export, bind address and ingress rule must likewise agree before the
operator initializes the ledger. The ledger is bound to the exact canonical
public settings and trust-anchor digest; changing them after initialization
is not a reason to clear or recreate the ledger. Finalize and independently
approve those values first, then initialize the dedicated ledger once.

### Separate-host placement is blocked without pre-grant transport security

The current Proxy connects with raw TCP and sends the grant in the admission
request before it reads and verifies the signed ACK
([`notary_wire.rs`](../../FUSOU-PROXY/proxy-https/src/notary_wire.rs)).
That ACK cannot authenticate the peer or protect the already-sent grant.
Therefore do not expose this listener as public/plain TCP or treat the
signed endpoint or ACK as transport authentication. A separate-host
deployment requires an independently approved channel that authenticates
the intended Notary and encrypts traffic **before the first grant byte**,
plus an exact approved mapping between the signed endpoint and the actual
bind/tunnel destination. The current raw-TCP Proxy path has not implemented
or tested that remote-host contract; keep such placement BLOCKED until its
transport is implemented or a separately reviewed authenticated encrypted
tunnel is deployed and validated end to end. Do not change the endpoint,
retry the same capture, or fall back to a public listener to work around a
failed connection.

### Platform follow-up

This release contract and regression coverage are limited to the normal
Linux `fusou-notary` binary on the same host as the APP, using IPv4 loopback.
They do not define or certify APP support for Windows, macOS or mobile, nor do
they change the generic Runtime Config endpoint contract. Platform-specific
Notary packaging, service management, filesystem protections and local
transport behavior need separate implementation and validation. A separate-
host Notary likewise remains blocked until its authenticated encrypted path
is implemented and verified before grant disclosure.

### TLSN MPC configuration admission

Before calling the pinned TLSN SDK's `accept()`, the Notary checks the
proposed MPC-TLS configuration. `max_sent_data` must be at most 128 KiB and
`max_recv_data` at most 4 MiB; both limits are inclusive. Smaller byte limits
are accepted.

The normal Proxy sets those byte limits and leaves the other fields at the
alpha.15 builder defaults: online receive decryption is 32 bytes, deferred
decryption starts enabled, the network setting is `Latency`, and both record
limits are omitted. The Notary permits online receive decryption up to 32
bytes, but rejects larger values. The SDK translates omitted
`max_sent_records` and `max_recv_records_online` by not setting the underlying
record-limit options; an explicit `Some` value sets a record cap, which is not
part of the supported FUSOU profile and is rejected. `defer_decryption_from_start`
must remain `true`; `network` must remain `Latency` (the pinned SDK maps this
to its low-bandwidth setup). These settings and their defaults are tied to the
vendored alpha.15 SDK; an SDK upgrade requires a separate review.

An unsupported proposal is rejected through the SDK's commitment-protocol
rejection path before MPC setup or Attestation signing. The connection closes,
and its already-admitted grant remains consumed as `Unknown`; it is not reset
or reusable. The rejection message is generic and excludes grant contents and
configuration values.

## 3. First start, updates, stop and recovery

1. **One-time genesis only:** independently confirm the scope/key has never
   admitted grants and no ledger exists. Prepare a dedicated empty `0700`
   ledger directory owned by the service user. With ingress closed and after
   the offline checks, run `"$NOTARY_BIN" init "$NOTARY_CONFIG"`. Never put
   `init` in a supervisor restart hook. A partial init leaves files and
   fails closed; investigate with ingress closed instead of retrying against
   a new directory.
2. **Existing state:** run `"$NOTARY_BIN" serve "$NOTARY_CONFIG"` in the
   foreground under the supervisor. It locks `instance.lock` for the process
   lifetime and opens the existing `ledger.lock` and `ledger.json` before
   binding. It rejects missing/corrupt state or incompatible settings/schema.
   The binding covers the exact canonical public settings and the SHA-256 of
   the DER anchor. Do not replace the live ledger directory or lock files.
   The service can remain running while a later ledger save fails; process
   liveness is not a ledger-health signal.
   Open ingress only after confirming the approved deployment mapping and
   supervisor state. Raw TCP admission success is not a trusted health check.
3. **Update:** close ingress, stop new captures and let authorized in-flight
   operations drain before signaling `SIGTERM`; wait for process exit. Do not
   restart interrupted captures. Record the handover and take an
   access-controlled consistent backup of the stopped ledger. Verify the
   next signed tag, binary digest and public configuration. Before allowing
   a new release to use the current ledger, validate both read and write
   compatibility on a protected copy with ingress closed, preserving
   `Finalized` exact bytes, all consumed grants and `Unknown`. Switch only the
   binary and reopen the same live ledger, never a copy used for testing.
4. **Binary rollback:** independently verify the old binary digest and show
   that it understands state written by the new version and the same
   approved configuration. Stop the new process before reopening the
   **latest** ledger with the old binary. If that compatibility is not
   established, stay down; do not restore an old ledger to make it boot.
5. **Ledger recovery:** keep ingress closed after missing, damaged or
   ambiguous storage. Recover only with independent evidence that no
   consumed or possibly consumed grant can be reused. A stale but valid
   snapshot is not detected by this standalone ledger; if the recovery
   would lose admissions, signing claims, finalized bytes or Unknown
   records, keep the service stopped and escalate to release/security and
   the Session Authority owner. No automatic recovery or key rotation is
   authorized by this runbook.

Same-binary restart with the same ledger and settings is a different test
from upgrading or rolling back between released versions. There is no
previous operational release artifact to certify for cross-version use.

### Durability uncertainty: stop and verify before resuming

Monitor standard error for
`target=fusou_notary::ledger` and
`event=notary_ledger_persistence_uncertain`. This stable event is emitted once
when the process first enters the durability-uncertain state; repeated query
failures do not repeat it. Ordinary connection failures use the separate
`Notary connection rejected or failed` warning. Treat the event as a ledger
stop even if the process is still accepting TCP connections or the renamed
file appears to contain a `Finalized` row.

On notification, close Notary network ingress and stop new captures at the
Proxy/APP boundary, then stop the Notary process. The process latches all
ledger reads and writes closed under the ledger lock: it must not send the
normal Attestation result or answer `QueryFinalized`, and lease cleanup cannot
turn the uncertain write into a published result. Do not retry the same grant
or capture, query repeatedly to infer success, resume an interrupted capture,
or send its game request to the origin again.

Preserve the ledger and logs. With ingress still closed, restart only against
the same ledger and approved configuration. Startup must exclusively open
the ledger, verify its schema and scope, and complete a fresh temporary-file
sync, rename, and parent-directory sync before binding. A successful startup
allows a `Finalized` row to return only its stored exact bytes; an interrupted
`Admitted` or `Signing` row becomes `Unknown` and remains ineligible for
admission or re-signing. If startup cannot confirm persistence, keep the
service stopped and escalate; do not initialize an empty ledger or restore an
older snapshot. Reopen ingress only after the operator verifies the same
ledger and approved configuration. File visibility, a timeout, or process
restart alone is not proof of durable completion.

## 4. Local reproduction and trust boundary

Use only a temporary isolated target directory and the synthetic fixtures in
[the operational interop test](../../FUSOU-PROXY/proxy-https/tests/local_notary_interop/operational.rs).
Build the normal artifact as above, record its digest, and then run:

```bash
set -euo pipefail
binary="$CARGO_TARGET_DIR/release/fusou-notary"
sha256sum "$binary" > "$CARGO_TARGET_DIR/fusou-notary.sha256"
export FUSOU_OPERATIONAL_NOTARY_BIN="$binary"
features=local-test-notary-fault-injection,operational-notary
test_names=(
  operational::normal_binary_complete_and_restarts_using_the_same_ledger
  operational::normal_binary_rejects_invalid_loopback_settings_before_side_effects
)
listing="$(cargo +1.98.1 test --locked --offline --manifest-path "$manifest" \
  --features "$features" --test local_notary_interop -- --list)"
for test_name in "${test_names[@]}"; do
  grep -Fxq "$test_name: test" <<< "$listing"
  cargo +1.98.1 test --locked --offline --manifest-path "$manifest" \
    --features "$features" --test local_notary_interop "$test_name" \
    -- --exact --test-threads=1
done
sha256sum --check "$CARGO_TARGET_DIR/fusou-notary.sha256"
fault_features=local-test-notary-fault-injection
fault_test=finalized_parent_directory_sync_failure_hides_result_until_same_ledger_reopens
fault_listing="$(cargo +1.98.1 test --locked --offline --manifest-path "$manifest" \
  --features "$fault_features" --test local_notary_interop -- --list)"
grep -Fxq "$fault_test: test" <<< "$fault_listing"
cargo +1.98.1 test --locked --offline --manifest-path "$manifest" \
  --features "$fault_features" --test local_notary_interop "$fault_test" \
  -- --exact --test-threads=1
node --test packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/notary-operational-preflight.test.mjs
```

The features on the test harness are not features of the supplied release
artifact. This invokes no APP Cargo, service, external Notary or Game Server.
The injected failure occurs after a successful temporary-file sync and ledger
rename but before successful parent-directory sync. The test verifies that
the normal result and separate query withhold the Attestation, preserves the
already received loopback origin response, and returns identical stored bytes
only after reopening the same ledger. It does not exercise Worker Result or
archive issuance.

Trust the developer-operated Notary to protect its signing key, execute the
approved binary/settings, and preserve the ledger. An independent verifier
uses the externally pinned Notary and Authority public keys, Web PKI trust
anchor and approved Inventory/Target Approval to validate the signatures,
observed DNS identity, grant/acceptance and authenticated transcript in the
Presentation. The wider Evidence verification independently checks the
signed Result and binding to exact archived bytes with the remaining required
inputs. Neither the tag nor those signatures prove operational key custody,
live process identity, intact ledger history or the absence of off-register
key reuse. Stage A/B/C and Production acceptance remain **BLOCKED**.

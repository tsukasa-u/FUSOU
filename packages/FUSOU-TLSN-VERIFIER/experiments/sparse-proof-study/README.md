# Sparse proof local experiments

These sources exercise the local proof design on synthetic traffic. They are
outside the FUSOU release, Worker deployment, and production verification
paths. Work from a disposable copy of this directory. Before building, copy
each crate's `Cargo.lock.pinned` to `Cargo.lock` in that copy. The guest deliberately accepts a narrower JSON/HTTP contract than the
production Parser. No provisioned Session grant or queue receipt is emitted.
The MPC fixture uses an in-process synthetic signing endpoint and certificate
authority. It runs the pinned MPC protocol over paired local streams. In this
fixture the expected member ID and Notary signing seed are test constants.

## 2026-12-12 Same-evidence Archive use cases and readback optimization — latest local result

The fixed Worker WASM is 805,384 B, built from clean code commit
`c705fd5af2a1cd89991c69779cc3059486e26a2f` with
`source_commit_binding=VERIFIED`. Its SHA-256/base64url is
`zA3fr5XiNQpTHHJzzGNiY4zm_X7t-8-6oly6eepA9WM`. The verified toolchain is
Rust 1.98.1, wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, and Clang
18.1.3. Worker startup and each of the three actual DO catalogs matched the
digest and source SHA. The latest JavaScript measurement-harness change is
uncommitted and does not change or rebind this WASM.

The actual Miniflare Worker HTTPS listener was exercised through the normal
Queue, DO catalog, RS256 OIDC, capture grant, and R2 path. Three synthetic
169,960–170,012 B chunked profiles each used one fixed Presentation, signed
Result, and catalog across canonical gzip and explicit Result-reference gzip.
Their wire/gzip lengths were repeated 169,966/1,246 B, structured
169,960/16,209 B, and lower-compressibility 170,012/24,732 B.
Three usage conditions were measured for each profile: fetch both objects,
fetch Result with a verified Presentation held, and fetch Result without a
held Presentation. Each of the nine JSON artifacts contains six alternating
trials per method (one initial, five warmed), with the starting method
alternating between paired rounds; all 108 method trials passed.
Each trial compared exact bytes, Result signature, consume receipt,
Session/device/challenge binding, and one independent CLI.

| Use case | Profile | HTTP body bytes, canonical → reference | R2 GETs / physical bytes, canonical → reference | First total ms, canonical / reference | Warm total median ms, canonical / reference | All-trial max ms, canonical / reference |
|---|---|---:|---:|---:|---:|---:|
| Both fetched | repeated | 17,292 → 11,851 | 3 → 2 / 13,007 → 7,209 | 209.35 / 231.78 | 191.75 / 221.45 | 209.35 / 231.78 |
| Both fetched | structured | 63,300–63,301 → 32,343 | 3 → 2 / 44,585 → 22,995 | 192.96 / 221.11 | 188.27 / 209.93 | 192.96 / 221.11 |
| Both fetched | lower-compressibility | 83,481 → 41,900 | 3 → 2 / 62,337 → 31,872 | 194.67 / 219.12 | 193.90 / 212.65 | 197.47 / 221.14 |
| Result only; Presentation held | repeated | 8,909 → 3,469 | 2 → 1 / 7,209 → 1,411 | 168.00 / 197.00 | 167.09 / 194.40 | 173.14 / 206.83 |
| Result only; Presentation held | structured | 34,419 → 3,461 | 2 → 1 / 22,995 → 1,405 | 158.75 / 187.11 | 159.84 / 183.42 | 160.36 / 187.11 |
| Result only; Presentation held | lower-compressibility | 45,048–45,049 → 3,468–3,469 | 2 → 1 / 31,872 → 1,407 | 157.46 / 186.17 | 160.74 / 183.95 | 162.46 / 186.51 |
| Result only; no Presentation held | repeated | 17,292 → 11,852 | 3 → 2 / 13,007 → 7,209 | 262.80 / 218.13 | 264.26 / 226.33 | 268.19 / 231.37 |
| Result only; no Presentation held | structured | 63,300–63,301 → 32,342–32,343 | 3 → 2 / 44,585 → 22,995 | 252.60 / 215.47 | 256.54 / 214.98 | 259.49 / 229.24 |
| Result only; no Presentation held | lower-compressibility | 83,481–83,482 → 41,901–41,903 | 3 → 2 / 62,337 → 31,872 | 256.24 / 216.53 | 252.75 / 214.93 | 270.50 / 216.88 |

For both-fetched and no-held conditions, HTTP body totals are Presentation +
Result. For the held-Presentation condition, the Presentation was preloaded,
checked against the same Session/catalog generation and digest, and excluded
from timed requests. The per-request sizes were:

| Use case | Profile | Presentation gzip body, canonical / reference | Result gzip body, canonical / reference |
|---|---|---:|---:|
| Both fetched | repeated | 8,383 / 8,382 B | 8,909 / 3,469 B |
| Both fetched | structured | 28,881–28,882 / 28,882 B | 34,419 / 3,461 B |
| Both fetched | lower-compressibility | 38,433 / 38,433 B | 45,048 / 3,467–3,468 B |
| Result only; Presentation held | repeated | not requested | 8,909 / 3,469 B |
| Result only; Presentation held | structured | not requested | 34,419 / 3,461 B |
| Result only; Presentation held | lower-compressibility | not requested | 45,048–45,049 / 3,468–3,469 B |
| Result only; no Presentation held | repeated | 8,383 / 8,383 B | 8,909 / 3,469 B |
| Result only; no Presentation held | structured | 28,881 / 28,881 B | 34,419 / 3,461 B |
| Result only; no Presentation held | lower-compressibility | 38,433 / 38,432–38,434 B | 45,048–45,049 / 3,468–3,469 B |

The held-Presentation setup was measured separately from Result-only trials.
It fetched and independently verified the same catalog-pinned Presentation;
the record confirms the Session/generation/digest binding and rejects
different-Session, different-generation, different-digest, and changed-byte
variants:

| Profile | Setup total ms | CLI ms | Presentation HTTP body | R2 GET / physical bytes | HTTP ms |
|---|---:|---:|---:|---:|---:|
| repeated | 186.50 | 156.81 | 8,382 B | 1 / 5,798 B | 10.12 |
| structured | 184.01 | 151.48 | 28,882 B | 1 / 21,590 B | 12.65 |
| lower-compressibility | 178.00 | 150.00 | 38,432 B | 1 / 30,465 B | 10.57 |

The Result-only/no-held total includes whichever Presentation retrieval is
required before independent verification; the CLI starts only after it has
the Presentation. The request-only Result timing and the per-trial
Presentation/Result HTTP times, gzip expansion, Result restoration,
signature/receipt checks, CLI, Worker R2 GET count/physical bytes/duration,
and full elapsed time are all recorded separately in JSON. All 180 raw HTTPS
responses used gzip and had no `Content-Length` header, so its comparison is
recorded as not applicable; wire size is the received body length, not an
auto-decompressed client value. The HTTPS agents persisted per method and the
methods were interleaved. The Worker was not restarted between trials; Worker
cold start was not measured.

The use-case decision is not one global winner. When fetching both objects,
Result reference reduces transferred bytes by 31.46–49.81% and saves one R2
GET, but canonical is 19–30 ms faster at the warmed median. With a held
Presentation, reference reduces Result bytes by 61.1–92.3% and saves one GET,
while canonical is 23–29 ms faster. With no Presentation held, reference
reduces total wire bytes by 31.45–49.81%, saves one GET, and is 38–42 ms
faster end-to-end. Prefer canonical for latency in the first two conditions,
reference when bandwidth/GETs dominate, and reference when the Presentation
is not already held. No storage format is selected automatically and no
product default changed.

The measured optimization changes the local harness to start its single
independent CLI asynchronously and overlap it with Result retrieval when the
Presentation is already available. The no-held path remains sequential. On
the same proof bytes, canonical warmed medians improved by 64.9–81.7 ms for
both-fetched and 64.9–73.4 ms for held-Presentation versus the earlier serial
batch. Result-reference changes were small and inconsistent; no no-held
improvement is claimed. This is harness orchestration, not a deployed Worker
optimization. The latest race-handling patch passed `node --check` and the
coordinator runtime suite (76/76).
The serial baseline is retained at
`/home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-0734`;
all three evidence digests match the final batch.

The nine privacy-scanned measurement artifacts remain at
`/home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-overlap-v2`.
Aggregate the full matrix, candidate/WASM identity, trial counts, and stable
per-profile evidence digests with:

```sh
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/aggregate-archive-readback-use-cases.mjs \
  /home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-overlap-v2
```

For a rerun against an existing consumed Session, preserve its saved job and
attempt IDs and restart `serve` after configuring each profile. Write new
measurement files outside the private run directory:

```sh
export FUSOU_LOCAL_TEST_RUN_DIR="$RUN"
export FUSOU_LOCAL_PRESENTATION_FILE="presentations/$PROFILE/presentation.bin"
mkdir -m 700 -p "$MEASUREMENTS"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  configure-archive-readback "$SESSION_ID" result-reference "$JOB_ID" "$ATTEMPT_ID"
# Restart `serve` after profile configuration.
for CONDITION in both result-with-held-presentation result-without-presentation; do
  node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
    archive-readback "$SESSION_ID" "$CONDITION" "$PROFILE" 6 "$MEASUREMENTS/$PROFILE-$CONDITION.json"
done
```

Missing-token, wrong-audience, and unsupported-representation requests
returned no evidence and caused zero R2 GETs; truncated/corrupt gzip and
decompression-limit cases were rejected. Queue redelivery of the
lower-compressibility synthetic job preserved consumed state, catalog/result
digests, object count (6 → 6), and empty backlog; signature, receipt, and
independent CLI passed again. These are local timings/operations, not hosted
latency or billed GETs.
Complete v2, Sparse v3, APP behavior, product defaults, Stage A/B/C, and
Production acceptance are unchanged.

## Historical 2026-12-12 Clean-commit WASM, R2 storage, and Archive HTTP (ccad15d)

Clean code commit `ccad15d70d10f004c90cc21b6b9c8bb231f698b9` built the Worker
WASM with `source_commit_binding=VERIFIED`. Toolchain: Rust 1.98.1,
wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, Clang 18.1.3. The
801,966 B artifact SHA-256/base64url was
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY`; Worker startup reported the
same digest.

A fresh 169,994 B, 18-chunk synthetic response passed `/verify/tlsn` (202
accepted, then terminal verified), the actual Queue consumer, the Production
DO's `commitVerifiedResult` catalog, pinned RS256 OIDC, normal Archive HTTP,
R2 readback, Result signature and consume-receipt checks, and a separate
`verify_tlsn_require_info` process. The canonical Presentation was 177,139 B
(`oE3kA8Yxt-5wv3dqx9ZJrYMSGbmeDecHSuqnllKplTw`) and the signed Result was
229,222 B (`WPifsnqPvUY-bM_uZ7JONNTfwaKHZeHcKpWNEaz80Q8`). Member ID was
compared internally and not logged.

| Same canonical bytes in R2 | Presentation | Result/reference | Objects | Actual total |
|---|---:|---:|---:|---:|
| Identity | 177,139 B | 229,222 B | 2 | 406,361 B |
| Full Result gzip | 4,986 B | 2,541 B | 2 | 7,527 B |
| Gzip Presentation + Result reference (Queue) | 4,986 B | 1,410 B | 2 | 6,396 B |
| Raw-deflate Presentation + Result reference (local candidate) | 4,968 B | 1,410 B | 2 | 6,378 B |

The Queue reader restored the exact signed Result only from the
catalog-pinned Presentation. It used two R2 GETs, one more than a full Result
object. The actual pair saves 1,131 B (15.02%) versus full-Result gzip. Raw
deflate saves just 18 B (0.28%) versus gzip-plus-reference, so it remains a
local comparison candidate and does not change product defaults.

| Archive HTTP body | Identity | Gzip wire body | Reduction | Readback identity / gzip |
|---|---:|---:|---:|---:|
| Presentation | 238,898 B | 6,947 B | 97.09% | 83.90 / 48.13 ms |
| Result | 308,342 B | 4,986 B | 98.38% | 317.21 / 218.35 ms |

Gzip entity sizes came from raw loopback HTTP and matched `Content-Length`;
decompression restored the canonical JSON byte-for-byte. Existing clients
that do not negotiate gzip still receive identity. Four OIDC negatives, three
Archive HTTP negatives, replacement bytes, changed Result signature,
truncated gzip, mismatched Session, and unacceptable encoding were rejected.
Queue redelivery was acknowledged without changing the catalog or the two R2
objects. Focused archive tests passed 9/9; Worker/coordinator typechecks and
the clean-commit provenance verifier passed.

The low-memory result is a separate prior measurement: one long-lived Notary,
10/10 sequential Sessions, one logical CPU, no swap, 4 KiB BLAKE3 / batch 1,
`MALLOC_TRIM_THRESHOLD_=4194304`, and 200,000,000 B caps for both roles.
Prover peak was 165,416,960 B, Notary peak 154,714,112 B, and exchange median
17.523 s. The fresh Queue fixture's 14.778 s exchange had an explicit Notary
cap but did not independently cap or measure the Prover. The initial closeout
had not rerun `verify-logs` with this artifact; the fixed-artifact rerun is
recorded in the three-profile follow-up below.

Re-run the clean-commit build/provenance commands from the repository root
with the candidate workflow's checksum-verified toolchain:

```sh
export FUSOU_RELEASE_SOURCE_SHA=ccad15d70d10f004c90cc21b6b9c8bb231f698b9
export FUSOU_RELEASE_ALLOW_WASM_BUILD=1
export RUSTUP_TOOLCHAIN=1.98.1
export CARGO_NET_OFFLINE=true
export RUSTUP_AUTO_INSTALL=0
export CC_wasm32_unknown_unknown=clang-18
export PATH="$HOME/.cache/fusou-wasm-toolchain-20261212/wasm-pack-0.15.1/bin:$HOME/.cache/fusou-wasm-toolchain-20261212/binaryen-133/bin:$PATH"
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run build:wasm
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run verify:wasm-provenance
```

For integration, prepare the local synthetic fixture and identity, start the
local WEB/Worker services, and issue one Session. Select the Result-reference
format before starting/restarting the Worker, with persistent Queue state and
the private Presentation output path:

```sh
export FUSOU_LOCAL_TEST_RUN_DIR="$RUN"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs configure-archive-readback "$SESSION_ID" result-reference
# Start/restart the Worker with FUSOU_LOCAL_PRESENTATION_FILE set to the private fixture path.
FUSOU_TEST_MALLOC_TRIM_THRESHOLD=4194304 node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs prepare-fixture "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs submit "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs status "$JOB_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs archive-readback "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs archive-storage-comparison "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs redeliver "$JOB_ID"
```

Obtain `$SESSION_ID` from Session issuance and `$JOB_ID` from the 202 submit
response. Keep the same Presentation between storage comparisons. The full
build, provenance, service setup, and replay sequence is also in
[FIRST-TESTPLAY-READINESS.md](../../FIRST-TESTPLAY-READINESS.md).

All evidence is synthetic/local. Product archive defaults, Sparse acceptance,
Stage A/B/C, and Production acceptance remain unchanged.

## Historical 2026-12-12 Three-profile Result-reference HTTP follow-up — handler-level

### Fixed-WASM `verify-logs`

The separate synthetic negative job used the 801,966 B WASM
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY`, generated from clean source
commit `ccad15d70d10f004c90cc21b6b9c8bb231f698b9`; the Queue Worker startup
reported the same digest. `verify-logs` accepted one actual Queue delivery,
13 controlled handler deliveries for that job, and a failure observed after
the WASM stage. It recorded `failure_stage=wasm_verification`,
`failure_code=verifier_failed`, `diagnostic_code=certificate_path_invalid`,
and `exception_kind=wasm_string`. The DO ended `not_verified`, with zero
successful archive objects, no committed Result, and no Queue backlog. The
WASM was unchanged by the following JavaScript Archive HTTP/test-harness
changes; the current uncommitted JS tree is not claimed to have a new
clean-commit provenance binding.

### Fixed canonical pairs and actual R2 sizes

Three deterministic synthetic `require_info` responses retained the same
HTTP/1.1 chunked framing, identity content coding, and 18 chunks. Each was
within 34 B of the 169,994 B target without filler. One Presentation and one
signed Result were generated per profile and held byte-identical across every
storage comparison. Hashes below are SHA-256/base64url; no raw member ID,
credentials, or response body is recorded.

| Profile | Wire / gzip wire | Fixed Presentation bytes / SHA-256 | Fixed signed Result bytes / SHA-256 |
|---|---:|---|---|
| repeated | 169,966 / 1,246 B | 177,111 / `n5GDAvRsowhyjV77q-6XfBeY4zNPs_EFUBx7TKL9TTA` | 229,178 / `6TX1YofH9Sn-2Lagpw9l9xb7eNDKSVLCcMAUHWYGrig` |
| structured | 169,960 / 16,209 B | 177,106 / `c1gT3qJiCZUw7Lq2-cbnO833ZbwLE7r0le-_0rI5skc` | 229,170 / `xF3mmiR3xsah60jNvTsl7sGepzGj6lgznc-H0dujqDQ` |
| lower-compressibility | 170,012 / 24,732 B | 177,157 / `keUXRJeckq5NLp6JLepzWnDzMAHCcLDpDrR2eEzSTsk` | 229,239 / `xHXpsPhDkHj5Wv4JJGJxFk07O2ttEttMFYjxo7a1Cr8` |

| Profile | Identity P + Result | Full gzip P + Result | Queue R2 gzip P + Result reference | R2 reduction vs gzip |
|---|---:|---:|---:|---:|
| repeated | 177,111 + 229,178 = 406,289 B | 5,791 + 3,975 = 9,766 B | 5,791 + 1,407 = 7,198 B | 2,568 B / 26.3% |
| structured | 177,106 + 229,170 = 406,276 B | 21,570 + 24,062 = 45,632 B | 21,570 + 1,402 = 22,972 B | 22,660 B / 49.7% |
| lower-compressibility | 177,157 + 229,239 = 406,396 B | 30,492 + 33,499 = 63,991 B | 30,492 + 1,404 = 31,896 B | 32,095 B / 50.2% |

Each format used two R2 objects and no auxiliary object. Identity and full-gzip
rows were written to isolated comparison buckets using the fixed bytes; the
Result-reference row is the physical object set written by the actual Queue
path. The reference is resolved only against the Presentation digest and
generation in the same DO catalog.

### Raw Archive HTTP transfer and GET cost

Transfer sizes are raw loopback HTTP entity bodies; every wire-body length
matched `Content-Length`. The default canonical JSON response is unchanged.
`result_representation: "range-reference"` is opt-in and returns the
catalog-bound reference response; its 6,475 B expanded JSON contains no full
Result. The client uses the already fetched catalog Presentation to restore
and verify the exact signed Result.

| Profile | Presentation identity / gzip | Canonical Result identity / gzip | Reference identity / gzip | Gzip pair canonical → reference | R2 pair canonical → reference |
|---|---:|---:|---:|---:|---:|
| repeated | 238,860 / 8,384 B | 308,283 / 8,916 B | 6,475 / 3,471 B | 17,300 → 11,855 B (31.47%) | 3 GET / 12,989 B → 2 GET / 7,198 B |
| structured | 238,854 / 28,877 B | 308,272 / 34,421 B | 6,475 / 3,466 B | 63,298 → 32,343 B (48.9%) | 3 GET / 44,542 B → 2 GET / 22,972 B |
| lower-compressibility | 238,922 / 38,432 B | 308,364 / 45,038–45,039 B | 6,475 / 3,470–3,471 B | 83,470–83,471 → 41,902–41,903 B (49.8%) | 3 GET / 62,388 B → 2 GET / 31,896 B |

The final strict negative regression measured a 3,472 B gzip reference body,
expanded to 6,475 B with matching `Content-Length`. The full-result route
needs two GETs to restore a Result-reference archive object; the explicit
reference route uses one GET when the same catalog Presentation is already
available. Thus the P+Result pair saves one GET and avoids rereading the
Presentation. No cross-session cache or omitted generation/digest check is
used.

Three same-evidence readbacks per profile separated the first observation
from the median of the two warmed observations. The full-result column is the
canonical Result gzip readback; the reference total includes the reference
response, independent CLI verification, and exact-byte Result restoration.
These are local loopback timings, not hosted/R2 service latency or billing.

| Profile | First canonical / reference total | Warm median canonical / reference total | Three-run canonical median / max | Three-run reference total median / max |
|---|---:|---:|---:|---:|
| repeated | 261.66 / 204.81 ms | 249.97 / 197.64 ms | 253.19 / 261.66 ms | 198.77 / 204.81 ms |
| structured | 244.41 / 196.29 ms | 238.98 / 202.53 ms | 242.37 / 244.41 ms | 199.31 / 205.75 ms |
| lower-compressibility | 245.40 / 209.16 ms | 239.85 / 196.97 ms | 244.81 / 245.40 ms | 198.57 / 209.16 ms |

### Adoption and negative cases

The explicit reference response reduced the gzip P+Result transfer by
31.47–49.8%, reduced actual Queue-R2 pair reads from three GETs to two, and
reduced R2 storage below the full-gzip baseline for all three profiles.
Storage selection remains explicit; no product default changed. Existing
canonical identity/gzip clients remain compatible.

All three profile readbacks passed the normal Worker Queue/DO-catalog/RS256
OIDC/Archive HTTP path. Restored Presentation and Result matched the fixed
canonical lengths and digests; Result signature, consume receipt,
Session/device/challenge binding, and separate `verify_tlsn_require_info`
CLI verification passed. Five OIDC and five Archive HTTP negative cases were
rejected. The added gzip-only Result-reference case returned 406 and a body
containing only its error field. Queue redelivery was acked; DO/catalog state
was unchanged, R2 object count remained 9→9, and backlog remained zero.

Focused validation: `node --test scripts/archive-storage.test.mjs` (8/8),
Worker `npm run typecheck`, and `node --check` on the updated local Queue
harness passed. Synthetic Auth, local Supabase, Worker, and comparison state
were removed/stopped after recording these aggregate results.

### Reproduction

Use a new private `$RUN`, isolated local Supabase/Worker state, and fresh
synthetic Auth/Session identities. The generator writes all three fixtures
and a manifest to a new directory:

```sh
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/synthetic-require-info-response.mjs "$RUN/responses"
export FUSOU_LOCAL_TEST_RUN_DIR="$RUN"
export FUSOU_LOCAL_DEVICE_IDENTITY="$RUN/identity-$PROFILE.json"
export FUSOU_LOCAL_PRESENTATION_FILE="profiles/$PROFILE/presentation.bin"
export FUSOU_TEST_ORIGIN_RESPONSE_INPUT="responses/response-$PROFILE.http"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs configure-archive-readback "$SESSION_ID" result-reference
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs prepare-fixture "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs submit "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs status "$JOB_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs archive-readback "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs archive-storage-comparison "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs redeliver "$JOB_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs verify-logs "$NEGATIVE_JOB_ID"
```

Repeat `archive-readback` on each Session for three measurements without
reissuing it or regenerating its Presentation. Use a distinct Session/job
for the negative `verify-logs` case. `$RUN`, IDs, credentials, JWTs, and
presentations are private test values; never copy them into logs or commit
them. The full comparison record and Japanese implementation note are in
[the implementation plan](../../../../docs/implementation-plans/tlsn-sparse-first-testplay-follow-up.md).

## 2026-12-12 Actual Worker HTTPS listener comparison and fixed-WASM `verify-logs`

### Provenance and Queue negative

The clean candidate code commit is
`c705fd5af2a1cd89991c69779cc3059486e26a2f`. Provenance recorded
`source_commit_binding=VERIFIED`, clean source tree, and a 805,384 B WASM
artifact with SHA-256/base64url
`zA3fr5XiNQpTHHJzzGNiY4zm_X7t-8-6oly6eepA9WM`. The verified toolchain is
Rust 1.98.1, wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, and
Clang 18.1.3. Worker startup and all three actual DO catalogs matched.
The old 801,966 B artifact for `ccad15d70d10f004c90cc21b6b9c8bb231f698b9`
is a different historical build.

A separate synthetic Session/job used the production-default trust path so
the local-CA certificate was rejected at the WASM stage. `verify-logs`
accepted one actual Queue delivery and 13 controlled handler deliveries;
it reported `failure_stage=wasm_verification`,
`failure_code=verifier_failed`,
`wasm_call=inspect_alpha15_server_identity`,
`exception_kind=wasm_string`, and
`diagnostic_code=certificate_path_invalid`. The DO ended `not_verified`,
with no Result commit, zero successful archive objects, and zero Queue
backlog.

### Same-evidence actual-listener comparison

Each deterministic synthetic input used HTTP/1.1 chunked framing, identity
content coding, 18 chunks, and no filler. The Queue generated one
Presentation/Result pair per profile; canonical gzip and explicit
`result_representation: "range-reference"` gzip readback used the same
catalog and exact evidence. These requests went through the actual Worker
HTTPS listener, not a direct `handleArchiveHttp` adapter. TLS certificate,
SNI, and Host were checked. Raw gzip entity sizes matched `Content-Length`,
and R2 bytes/GET counts came from instrumented R2 operations on the actual
Worker route.

| Profile | Input wire / gzip | Canonical → reference HTTP pair | Reduction | R2 GETs / bytes, canonical → reference | Three-trial total median, canonical → reference |
|---|---:|---:|---:|---:|---:|
| repeated | 169,966 / 1,246 B | 17,281 → 11,835 B | 31.50% | 3 → 2 / 12,994 → 7,199 B | 255.086 → 205.542 ms |
| structured | 169,960 / 16,209 B | 63,215 → 32,254 B | 48.98% | 3 → 2 / 44,547 → 22,976 B | 260.581 → 214.639 ms |
| lower-compressibility | 170,012 / 24,732 B | 83,438 → 41,863 B | 49.83% | 3 → 2 / 62,347 → 31,874 B | 257.420 → 219.664 ms |

Each sample included Presentation fetch, selected Result fetch, decode or
reference restoration, Result signature/consume-receipt/Session checks, and
one independent `verify_tlsn_require_info` process. All samples matched the
catalog-fixed Presentation and original signed Result byte-for-byte. The
three-sample aggregate medians are retained; the individual initial/warmed
samples and maxima are not in the saved closeout, so do not substitute the
older handler-level timing table or infer warm-only performance.

The actual listener rejected missing-token, wrong-audience, and unsupported
representation requests without returning evidence and with zero R2 GETs.
Truncated/corrupt gzip and decompression-limit inputs were rejected. A
repeated-profile Queue redelivery was acked without changing consumed state,
catalog/Result digests, or R2 object count (5 before and after).

### Optimization and validation

The candidate moves response-encoding negotiation in `archive-http.mjs`
before catalog/R2 access. Its focused regression verifies that unsupported
encoding returns 406 with zero R2 GETs (one GET before the change). The
Archive contract helper now returns the catalog it already validated, fixing
the actual-listener harness comparison without another parse or relaxed
catalog checks. Canonical identity/gzip defaults remain unchanged.

Worker and coordinator typechecks passed, as did:

```sh
node --test packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-archive-storage-comparison.test.mjs
```

### Reproduction

Build and verify the clean code commit with the pinned offline toolchain:

```sh
export FUSOU_RELEASE_SOURCE_SHA=c705fd5af2a1cd89991c69779cc3059486e26a2f
export FUSOU_RELEASE_ALLOW_WASM_BUILD=1
export RUSTUP_TOOLCHAIN=1.98.1 CARGO_NET_OFFLINE=true RUSTUP_AUTO_INSTALL=0
export CC_wasm32_unknown_unknown=clang-18
export PATH="$HOME/.cache/fusou-wasm-toolchain-20261212/wasm-pack-0.15.1/bin:$HOME/.cache/fusou-wasm-toolchain-20261212/binaryen-133/bin:$PATH"
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run build:wasm
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run verify:wasm-provenance
```

Use a private run directory, fresh synthetic identity/Session per profile,
and set `FUSOU_TEST_ORIGIN_RESPONSE_INPUT` to
`synthetic-inputs/response-$PROFILE.http`. Run
`configure-archive-readback "$SESSION_ID" result-reference`, restart the
Worker, then `prepare-fixture`, `submit`, `status`, and
`archive-readback "$SESSION_ID"`. Save the JSON output with
`tee "$RUN/archive-readback-$PROFILE.json"` to retain per-trial samples.
Never reuse a consumed Session or regenerate its Presentation between the two
readback methods.

For the separate WASM rejection, omit `configure-archive-readback`, start
`serve` with `FUSOU_LOCAL_PRODUCTION_QUEUE_LEASE_BARRIER=true`, and use a
separate synthetic Session/job. After submission, run
`mismatches "$JOB_ID" processing`, `mismatches "$JOB_ID" lease`,
`status "$JOB_ID"`, and `verify-logs "$JOB_ID"`. Keep Auth credentials,
JWTs, Presentations, logs, and local R2/DO state private and out of commits.

## Historical pre-clean-commit 2026-12-12 Archive storage and transfer — local-only

A 169,994 B synthetic, 18-chunk `require_info` response passed the actual
Worker `/verify/tlsn` Queue path and the Production Durable Object's
`commitVerifiedResult` catalog. The normal RS256 OIDC verifier authorized
Archive readback from local R2. The exact 177,139 B Presentation and 229,222 B
signed Result were restored; Result signature, consume receipt,
Session/device/challenge binding, and a separate `verify_tlsn_require_info`
CLI all passed. Their SHA-256/base64url digests were
`SZXeXfok8f83R6g15MMOS2w7LbSs6f_tG8IfIxJZOt8` and
`ULub2vzS0-KKlyyUONGdhn0NB6NWr-v9zNOLNKWb6_M`. The member ID was only
compared internally and was not logged.

The same canonical Presentation and Result bytes were used throughout:

| R2 format | Presentation object | Result / reference object | Objects | Actual R2 total |
|---|---:|---:|---:|---:|
| Identity | 177,139 B | 229,222 B | 2 | 406,361 B |
| Full Result gzip | 4,978 B | 2,541 B | 2 | 7,519 B |
| Gzip Presentation + Result reference | 4,978 B | 1,411 B | 2 | 6,389 B |
| Raw-deflate Presentation + Result reference | 4,960 B | 1,411 B | 2 | 6,371 B |

The local raw-deflate Presentation saved 18 B (0.28%) against gzip with the
same reference object. It adds no R2 object or GET and passed byte-exact
restoration; keep it a local candidate because the saving is marginal and do
not change the product default. The Result-reference reader performs two R2
GETs (one additional GET compared with a full Result object). Against full
Result gzip the selected pair saves 1,148 B (15.27%), primarily from replacing
disclosures with the reference.

Archive HTTP response-body measurements were:

| Role | Identity body | Raw gzip HTTP body | Reduction | Readback identity / gzip |
|---|---:|---:|---:|---:|
| Presentation | 238,898 B | 6,941 B | 97.09% | 60.98 / 34.85 ms |
| Result | 308,342 B | 4,981 B | 98.38% | 264.20 / 195.58 ms |

The gzip entity body was received over raw loopback HTTP; its `Content-Length`
matched the received body and decompression restored the exact canonical
response. The identity request exercised the Miniflare Worker route. Because
Miniflare's `dispatchFetch` transparently expands gzip, the encoded-body
measurement used a loopback adapter around the same Archive handler with the
actual local DO/R2 bindings and pinned OIDC verifier. These counts exclude
TLS and packet framing; isolate memory was not observed. The isolated R2
comparison's coordinator-process RSS samples were 402,321,408 B before and
390,721,536 B after; peak RSS was not measured. Presentation gzip/raw-deflate
encoding took 0.78/0.84 ms; Result-reference construction plus gzip took
23.36 ms. Candidate R2 PUT and GET+decode took
12.97/11.99 ms and 11.29/14.64 ms; independent CLI verification took about
124 ms and Result signature/receipt/Session restoration about 28–29 ms.

Four OIDC and three Archive HTTP negative cases passed; changed canonical
digests, signature tampering, truncated gzip, and unacceptable encoding were
rejected. Queue redelivery left the committed catalog and the two R2 objects
unchanged. Focused archive tests passed 9/9 and Worker/coordinator typechecks
passed.

The same 4 KiB BLAKE3, batch-1, `MALLOC_TRIM_THRESHOLD_=4194304` profile
completed ten Sessions on one long-lived Notary under one logical CPU, no
swap, and 200,000,000 B caps per role: 10/10 independent verifications,
Prover peak 165,416,960 B, Notary peak 154,714,112 B, exchange median
17.523 s. The separate `verify-logs` negative was rejected at WASM
verification with no success Result; safe diagnostic classification remains
`unknown`.

The queue run used WASM digest
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY` (801,966 B). A final clean
candidate commit build and source-commit binding are pending; the prior
dirty-tree consistency result is not claimed as clean binding. Candidate CI
pins wasm-opt 133; the older saved artifact's wasm-opt 117 is a separate
provenance.

### Rerun

Use the same private run directory, test identity, persistent Worker/DO
state, and synthetic 169,994 B response from Session issuance through submit.
After the Queue job is verified, run:

```sh
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  archive-readback "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  archive-storage-comparison "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  redeliver "$JOB_ID"
node --test \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/archive-storage.test.mjs \
  packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-archive-storage-comparison.test.mjs
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER typecheck
pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR typecheck
```

See the [current Readiness](../../FIRST-TESTPLAY-READINESS.md) and
[implementation plan](../../../../docs/implementation-plans/tlsn-sparse-first-testplay-follow-up.md)
for the acceptance boundary. All data here is synthetic and local; product
archive defaults, Sparse acceptance, and Stage A/B/C were not changed.

## 2026-12-10 Battle-result Complete intake — local-only

The separate `complete-battle-intake` profile verifies a complete TLSN
Presentation, extracts `api_win_rank` from the authenticated
`/kcsapi/api_req_sortie/battleresult` response, and accepts only a matching
submitted rank. Its synthetic HTTP/1.1 response is exactly 169,994 bytes,
chunked into 18 pieces; the request is 939 bytes. The local root and Notary
key are synthetic. This does not bind the battle to `require_info`, a game
account, or a game session.

Three one-CPU runs completed MPC, local Worker verification, Result signing,
R2 exact-byte readback, and separate-process verification. All runs rejected
the five modified/mismatched inputs before any archive write, verified the
Result signature, and confirmed that replay did not add R2 objects.

| Run | Full command wall | TLSN commitment | Worker verify/archive | POST body (gzip) | Minimal JSON Complete equivalent (gzip) | R2 total | cgroup peak |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 63.11 s | 60.287 s | 33.34 ms | 1,952 B | 2,708 B | 3,131 B | 10,489,229,312 B |
| 2 | 53.26 s | 50.742 s | 28.10 ms | 1,958 B | 2,714 B | 3,137 B | 10,449,297,408 B |
| 3 | 56.32 s | 53.784 s | 30.88 ms | 1,956 B | 2,646 B | 3,135 B | 10,488,905,728 B |

The full command wall includes the negative cases, archive readback, and
independent CLI, so it is a conservative upper bound for the MPC-to-Worker
acceptance path. Each run used `CPUQuota=100%`, `AllowedCPUs=0`, a 12 GiB
no-swap scope, and `taskset -c 0`; no OOM was recorded. The Worker-only
Miniflare run peaked at 220,889,088 B cgroup memory and 176,296 KiB process
RSS. Isolate memory is not observable in this local runtime.

The custom `FBR1` POST body contains the full Presentation plus the submitted
rank; gzip does not remove any disclosed transcript data. The JSON comparison
is only `{presentation_base64, submitted_api_win_rank}`, not the production
Complete request schema. The generated `opaque` padding repeats ASCII letters,
so its compression ratio is unusually high; the separate 38,514 B Complete
reference belongs to a different fixture and is not an apples-to-apples
baseline. The 1.95 KiB POST therefore does not establish a general Sparse
capacity win. Product intake remains unchanged and Complete-only.

The exact implementation and rerun commands are recorded in the
[local verification plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## Reproduce the MPC fixture

Use a private disposable working directory. Archive
`packages/FUSOU-TLSN-VERIFIER`, `packages/tlsn-alpha15-sparse` and
`packages/authenticity/authenticity-core` from the checkout, then apply any
working diffs to those paths. Copy `sparse_mpc_study.rs` into
`packages/FUSOU-TLSN-VERIFIER/examples/` in the copy, along with
`packages/FUSOU-TLSN-VERIFIER/examples/verify_experimental_sortie_battleresult.rs`
from the checkout; copy it explicitly because `git archive` omits untracked
files.
Enable the `fusou-large-mux` feature on the verifier copy's `tlsn` dependency. The
current vendored `PresentationOutput` has a documented read-only
`transcript_commitments` accessor; preserve the updated
`crates/attestation/src/presentation.rs` when copying the source instead of
adding another accessor.

Build `sparse_mpc_study` with Rust 1.98.1 and `--locked --offline`.
The executable accepts an output JSON filename, response length in bytes
(`1024` or `169994` were measured), and an optional JSON body path. With a body
path, it wraps those exact bytes in the 18-chunk response and pads the HTTP
header to the requested total length; `api_result` must be `1` and
`api_member_id` an unsigned integer. The POST remains the same 939-byte
non-empty synthetic request. The output contains a private synthetic witness
and the signed Presentation, so keep it in the private disposable directory.
For the `require-info` profile, the output also carries the synthetic Session
Authority public key and Notary acceptance context. To write a full-disclosure
Complete Presentation from that same MPC session, pass a fifth positional
argument after the identity directory:

```sh
FUSOU_MAX_RECV_DATA_BYTES=262144 taskset -c 0 \
  sparse_mpc_study require-info.synthetic.json 1024 - study-identity \
  require-info.complete.presentation
```

The optional output is needed by the Complete CLI; the default Presentation
contains the signed transcript commitments without disclosing the transcript.
`verify_tlsn_require_info` accepts `--session-authority-key-id` and
`--session-authority-public-key-spki-base64url` together to select the
Session-extension profile. Both values are synthetic and local to this study.
The separate `sortie-battleresult` profile emits a successful
`api_req_sortie/battleresult` response with a string `api_win_rank`; select it
with `FUSOU_SYNTHETIC_PROFILE=sortie-battleresult` and set
`BATTLE_RESULT_WIN_RANK`. Pass `-` for the optional JSON body, then the
synthetic identity directory. The Presentation bytes are stored in the
artifact JSON's `presentation` array; extract them to a private file for the
Worker and CLI:

```sh
FUSOU_SYNTHETIC_PROFILE=sortie-battleresult BATTLE_RESULT_WIN_RANK=S \
  sparse_mpc_study battle.synthetic.json 169994 - study-identity
node -e 'const fs=require("node:fs");const x=JSON.parse(fs.readFileSync(process.argv[1]));fs.writeFileSync(process.argv[2],Buffer.from(x.presentation),{mode:0o600})' \
  battle.synthetic.json battle.presentation
```

The `inspect` command accepts an optional member ID after the root path when
inspecting a fixture made from a supplied body. Apply
`mpc-blake3.patch` to a separate example copy for the alternate hash bench.
Field labels in that alternative are inherited from the SHA-256 study and its
outputs must never be fed to the SHA-256 guest.

For repeatable trust setup, provision a synthetic TLS identity once in a
private directory before timing. The server private key is written with mode
`0600`; the identity must remain local test data:

```sh
sparse_mpc_study provision study-identity
sparse_mpc_study large.synthetic.json 169994 body.json study-identity
```

Build the local auth adapter from `study-identity/root.der` before starting
the timed MPC run. Reusing the identity keeps trust-module compilation out of
per-proof latency while the Presentation still comes from a fresh MPC session.

Run the synthetic generator and split the byte array fields with Python. Work
inside the private directory and use the tool paths from your local builds.

```sh
sparse_mpc_study small.synthetic.json 1024
sparse_mpc_study large.synthetic.json 169994 body.json
python3 - <<'PY_SPLIT'
import json
from pathlib import Path

fixture = json.loads(Path("small.synthetic.json").read_text())
Path("small.presentation").write_bytes(bytes(fixture["presentation"]))
Path("small.root.der").write_bytes(bytes(fixture["root_der"]))
PY_SPLIT
sparse_mpc_study inspect small.presentation small.root.der > small.public.json
sparse_mpc_study inspect large.presentation large.root.der 12345678 > large.public.json
```

The public inspection validates the signed Presentation against the test root
and pinned test Notary key. This process never reads the private witness file.
The synthetic JSON carries both the witness and these two public fields.

## Reproduce the receipt measurement

Use `r0vm 3.1.0` and the RISC Zero Rust `r0.1.97.0` toolchain. Official
archives and SHA-256 are recorded in the associated design report. Build the
host in release mode with `--locked`. Build the guest in release mode for
`riscv32im-risc0-zkvm-elf` with that toolchain. The bench uses
`-C passes=lower-atomic -C link-arg=-Ttext=0x00200800 -C link-arg=--fatal-warnings -C panic=abort --cfg getrandom_backend="custom"`.

With the directory-local host executable as `host`, run:

```sh
host pack USER_ELF PROGRAM
host input PRIVATE_SYNTHETIC_JSON INPUT
env -u RISC0_DEV_MODE r0vm --elf PROGRAM --initial-input INPUT \
  --receipt-kind composite --receipt small.receipt
host verify PUBLIC_CONTEXT_JSON PROGRAM small.receipt
env -u RISC0_DEV_MODE r0vm --elf PROGRAM --initial-input INPUT \
  --receipt-kind succinct --receipt small-succinct.receipt
host verify PUBLIC_CONTEXT_JSON PROGRAM small-succinct.receipt succinct
```

`host verify` uses only the public context. The host uses the locally built
program to calculate a pinned Image ID. It performs a negative journal
signature check, a wrong Image ID check and individual public-context
comparison checks. Use a different valid Presentation's public context to
repeat the cross-Presentation negative check.

With `RISC0_EXECUTOR=ipc` and `RISC0_SERVER_PATH` set to the pinned r0vm,
`host execute PROGRAM INPUT` measures the guest's execution without generating
a receipt. For the raw-input variant, apply `guest-raw-input.patch` in a copy.
Encode two little-endian 32-bit wire lengths followed by both wire byte fields
(each zero-padded to four-byte alignment), the request blinder (16 bytes),
response blinder (16 bytes), Presentation digest (32 bytes), and Attestation
ID (16 bytes). The variants have different Image IDs. Witnesses, receipts,
toolchains, and generated program binaries belong in the disposable directory.

For the fixed-input WASM microbenchmark, place the two synthetic receipt files
next to the experimental `wasm` folder. Its source pins the baseline study's
Image ID. If the guest is rebuilt and its Image ID changes, replace that value
with the ID calculated from your reviewed program. Build the WASM library with
`--locked --release --target wasm32-unknown-unknown`. Instantiate the module
with no imports and call the `composite()` and `succinct()` exports. These
exports verify fixed synthetic receipts. They do not implement a Worker
endpoint or the surrounding TLS context checks.

## One-thread prover and variable-parser regressions

The fixed UltraHonk template was measured with Barretenberg
`5.0.0-nightly.20260324`, `NativeUnixSocket`, `THREADS=1`, CPU affinity pinned
to CPU 0, and a 16 GiB no-swap cgroup. Proof generation took 297.862 s and
produced 14,656 B, but Native, WASM, and Worker verification rejected it. Do
not count this as an accepted proof or POST size. The WASM prover also trapped
with `RuntimeError: unreachable` 23.72 s into proof generation. The
`jolt-profile-study.mjs prove` path now self-verifies before writing proof
artifacts and reports `selfVerifyMs`.

The one-CPU Worker/R2 component measurement is separate and uses a valid proof
from an earlier eight-thread run: POST 16,864 B, evidence R2 17,129 B, and
71,320,425 B across evidence plus shared CRS. It passed six pre-archive
rejections, Result signature and exact-byte readback, and separate-process
verification. This does not form an end-to-end one-thread proof run.

The dictionary parser regression suite now checks variable 1-, 9-, and 16-digit
IDs, changed key order, and a 4,096-byte unrelated string, plus invalid types,
wrong hierarchy, duplicate keys, and an escaped-equivalent duplicate. To run
the parser-only tests, generate the parser sources in a private temporary
directory as described in the measurement plan and compile
`dictionary/native_tests.rs` with Rust 1.98.1. Eight tests pass, including raw
UTF-8 validation; this is not a
TLSN proof or Worker test.

The fixed-fixture Jolt one-thread proof has now completed using a saved signed
Presentation: 35.313 s preparation, 359.082 s proof, 92,477 B, and 2,675,970,048 B
peak memory. Separate verification and Worker/R2 exact readback passed, but the
93,663 B POST and 93,897 B R2 evidence miss the 38,514 B size target. This is
not a fresh-MPC-to-Worker run.

A new signed variable fixture is also available for continuation: its JSON body
is 169,618 B, has 9,533 dictionary hints and a 9-digit member ID, while the
non-empty 939 B request and 169,994 B/18-chunk response keep the target wire
shape. One-CPU MPC wall was 78.61 s (response arrival 645 ms, TLSN
prove/commitment 77.240 s); cgroup peak was 10,556,633,088 B under a 16 GiB
cap, with no OOM. The signature, host and full wire commitments were
independently checked. The current parser accepted the exact large body and
the expanded regression suite passed 8/8. A Jolt proof for this variable
Presentation completed using the previously built guest: setup preparation
19.501 s, proof 356.512 s, trace 16,777,216, proof 92,477 B, peak RSS
2,487,472 KiB and cgroup peak 2,588,884,992 B. A separate witness-free
verifier accepted it in 135.211 ms and rejected changed ID and Presentation.
This misses the 120 s target by more than 3x.

The proof's verifier digest `b5db6a...` matched the independently generated
setup file created before proving. The existing Worker module is pinned to
`6f9d28...`, so this proof has not been submitted to that Worker. A fixed-setup
prover CLI and setup exporter are now available; an alternate-connection proof
is being generated with that private fixed prover preprocessing. A first
attempt passed packed `bound.input` instead of Jolt's flattened
`prover/witness.bin`, causing an early guest UTF-8 failure after 12.81 s; no
proof was written. The corrected input is now in progress.

An opaque-string parser optimization was added to the generated dictionary
guest: unrelated JSON string values are scanned and validated without
accumulating their complete decoded value, while key decoding and duplicate
detection remain unchanged. The expanded native suite passes 8/8, including
raw UTF-8 rejection and exact extraction from the 169,618 B variable body. This
does not yet have a Jolt proof-time measurement. The completed proof used the
previously built guest; rebuild from the updated parser and compare under the
same CPU/memory cap and bound input. A changed guest needs its own pinned
verifier setup and Worker module.

### 2026-12-08 Jolt trace allocation experiment

The chunked-response decoder was changed to reserve `body.len()` bytes before
copying decoded chunks. The trace harness now checks its serialized output
against the expected tuple. On the same synthetic 939 B non-empty request and
169,994 B/18-chunk response, output matched but the executed trace fell only
from 8,801,956 to 8,801,092 rows (864 rows, 0.00982%); both traces still pad to
16,777,216. The candidate is 412,484 rows above the 8,388,608 threshold.
Process peak RSS was 1,390,096 KiB baseline and 1,389,872 KiB candidate.
Per-run cgroup memory was unavailable in the shared, unbounded VS Code scope.

The parser suite passed 8/8, the Jolt wire-contract suite passed 3/3, both
valid traces matched the expected output, and a corrupted terminal chunk was
rejected. No fixed setup, proof, Worker POST, or R2 trial was justified or
performed; the earlier Jolt proof/POST numbers do not belong to this candidate.
Reject this as a proving optimization and do not repeat it alone. Full commands,
measurements, and next-step criteria are in the [Jolt workerd study](jolt-cpu/workerd/README.md#2026-12-08-decoded-response-preallocation-trace-check) and [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-jolt-decoded-buffer-preallocation-trace-trial).

### 2026-12-08 batched ASCII scanner trial — rejected

An optional scanner patch, [`dictionary/batched-ascii-scan.patch`](dictionary/batched-ascii-scan.patch),
batched ordinary ASCII characters between JSON string delimiters. It retained
the existing escape, UTF-8, length-limit and grammar checks and passed the
8-case native parser suite. On the same synthetic full-size Jolt input, the
trace output matched but executed rows increased to 10,550,192 (from 8,801,956)
and process peak RSS rose to 1,663,400 KiB. The trace still padded to
16,777,216 rows. No setup, proof, Worker POST or R2 measurement was made.
Keep this patch optional and do not apply it to the default parser generator;
the exact measurements and reproduction route are in the
[Jolt workerd study](jolt-cpu/workerd/README.md#2026-12-08-batched-ascii-json-scan--rejected) and [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-jolt-batched-ascii-scanner-trace-trial).

## 2026-12-08 Jolt BLAKE3 hash-only fixed-setup trial — rejected

A 1-CPU proof of the small synthetic BLAKE3-signed fixture verified in a
separate process and rejected changed member ID and Presentation digest. Its
guest proves only the direction-specific BLAKE3 commitments and returns a
constant member ID; it does not prove HTTP/JSON meaning. The 1,024 B response
trace executed 62,835 rows (65,536 padded), and proof generation took 21.620 s
for a 78,560 B proof. The proof alone is 40,046 B above the 38,514 B compressed
Complete comparison, so no Worker/R2 run was warranted.

The same small synthetic response was also run through the existing structured
HTTP/JSON guest with the BLAKE3 commitment replacement. The trace matched the
extracted member ID at 147,136 executed / 262,144 padded rows, 1.27 s wall
time, 200,824 KiB process peak RSS, and 150,802,432 B cgroup peak. This is
2.34x the hash-only trace rows on this small fixture; the structured guest has
no fixed setup or proof. Its first compile failed on a missing
`alloc::vec::Vec` import in the generated no-std parser; adding the import
allowed the trace to pass. See the [detailed measurement and rerun steps](jolt-cpu/blake3/README.md).

The separate 1-CPU full-size BLAKE3 MPC trial stopped during commitment
generation at 240.31 s without a Presentation (4,943,448 KiB process peak,
5,054,472,192 B cgroup peak, no OOM). This is not combined with the small
proof time. No semantic proof, full-size proof, Worker POST, R2 readback, or
integrated timing was produced. Keep this as a component experiment, not a
Sparse candidate; see the [detailed results and reproduction commands](jolt-cpu/blake3/README.md).

## 2026-12-08 UltraHonk synthetic semantic circuit — component only

The bounded `require_info` semantic circuit in
[`dictionary/noir/semantic-small-study.mjs`](dictionary/noir/semantic-small-study.mjs)
proved the target field against the SHA-256 direction commitments authenticated
by a signed synthetic Presentation. At 512-byte response size, three proofs
(two independent connections for the same ID and one for a different valid
ID) each measured 14,656 B and passed separate-process fixed-key verification.
All 11 malformed-input regressions passed. The 2,048-byte profile also passed
separate-process verification once, but its proof stage took 98.97 s and its
1-CPU no-swap cgroup peaked at 11,002,597,376 B. Up to 13 OS threads were
observed while CPU affinity and quota limited the run to one logical CPU.

The experimental length-prefixed Sparse packet was 17,085 B / 11,552 B gzip
for one 512-byte fixture and 17,086 B / 12,343 B gzip at 2,048 bytes. These
are not Worker POSTs: the packet uses a non-production format and a different
verification-key/public-input profile. The corresponding Complete bodies
were smaller for these small fixtures. No Worker acceptance, Result signing,
R2 write/readback, or 169,994-byte proof was tested, so this is not a
production candidate and does not meet the full-size comparison gate. Product
Sparse remains disabled and the APP remains Complete-only. See the [detailed
measurements, fixture digests, constraints, and rerun commands](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-08 UltraHonk parser optimization and local Worker/R2 — test-only

The parser now stores only 13 bytes of each key (the longest target-key
comparison) while retaining the 32-byte key limit and duplicate-target,
escaped-key, JSON hierarchy, and HTTP framing checks. Full-circuit gates fell
from 905,479 to 700,256 at 512 B and from 3,865,741 to 2,922,086 at 2,048 B;
both dyadic sizes were unchanged. At 2,048 B, two same-ID synthetic
connections with different opaque values/key order produced 14,656 B proofs
in 82.84 and 83.46 s (82.826 and 83.301 cgroup CPU seconds), both accepted by
separate fixed-key verifiers; swapping the proofs was rejected. Peak cgroup
memory was 8,954,929,152 B, down from 11,002,597,376 B in the prior 98.97 s
proof. The optimized 2 KiB positive witness and 11 rejection cases also
passed.

A dedicated local 512-byte Worker profile authenticated the synthetic
Presentation, reconstructed public inputs, accepted the proof, signed a
Result, performed exact R2 readback, and passed separate-process verification.
Ten malformed or cross-connection requests were rejected before archive
creation. The POST body was 17,089 B, diagnostic gzip 11,558 B, paired
Complete body 3,756 B / gzip 1,510 B, and per-item R2 input plus Result
17,431 B. Shared SRS was 71,303,296 B. The 4.50 s harness used 4.36 cgroup
CPU seconds and peaked at 2,294,034,432 B; no OOM occurred.

An additional signed 2,304-byte B fixture produced a 14,656 B proof in
88.76 s (88.75 cgroup CPU seconds), with 9,516,548,096 B cgroup peak memory.
The fixed-key separate verifier accepted it in 60.17 ms; its positive witness
and all 11 rejection cases passed. Its diagnostic compressed packet
(12,343 B) was still larger than the paired Complete body (1,589 B gzip).
A 4,096-byte circuit compile reached 5,884,526 gates / 8,388,608 padded rows
in 5:46.49 and peaked at 11,326,803,968 B cgroup memory. Key generation was
interrupted at the outer command limit and no proof was produced. Do not retry
that unchanged path under the current 12 GiB cap; reduce circuit cost first.

These are narrow synthetic profiles, not general `require_info` support.
The 512-byte packet is larger than its paired compressed Complete body; the
2 KiB format is not an existing Worker profile. Neither is a full-size
169,994-byte proof, a same-run MPC-to-Worker result, or a production
Queue/DO/R2 test. Product Sparse stays disabled and APP stays Complete-only.
See the [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
for exact metrics, limits, and rerun commands.

## 2026-12-08 Packed-key UltraHonk profile and compute-placement check

The separate `KEY_ENCODING=packed` circuit stores each bounded 13-byte ASCII
key in four `u32` words and retains the original length. Compared with the
previous `bytes` profile, parser gates fell by 18.8% / 18.9% and full-circuit
gates by 16.1% / 17.7% at 512 / 2,048 response bytes. Dyadic sizes did not
change. On 2,048 bytes, three signed synthetic proof runs generated 14,656 B
proofs in 61.805-66.678 s (62.254 s median); peak cgroup memory was
7,417,339,904 B. All three passed independent fixed-key verification, and
both directions of same-ID cross-connection proof exchange were rejected.
The positive witness, long-unrelated-key variant, and all 11 negative cases
passed. This remains a
restricted ASCII/18-chunk test profile; no 169,994-byte proof or packed-key
Worker/R2 run exists.

The 2 KiB packet-shaped body is 17,086 B / 12,345 B gzip, while its paired
Complete body is 5,805 B / 1,476 B gzip. This packet is not an actual Worker
POST. The measured Worker/R2 roundtrip used the earlier 512 B `key13-v1`
profile: one accepted, ten rejected before archive creation, 17,089 B POST,
17,431 B R2 input plus Result, exact-byte readback, and separate-process
verification. That full-SRS Worker profile grew WASM memory to 355,074,048 B;
the no-SRS run failed because Barretenberg requires `init_crs_factory`.
Since Cloudflare's documented isolate limit is 128 MB including WASM,
the measured backend does not fit Workers Free or Paid. Local process RSS is
not an isolate measurement.

NativeUnixSocket proof-verification-only trials fit locally under Trigger.dev
`micro`, `small-1x`, and `small-2x` quotas, with about 59 ms proof verification,
0.79 / 0.41 / 0.26 s whole-command wall, and 82-88 MB process max RSS. No
hosted Trigger job or complete authenticated/Queue flow was run. At the
published compute rates, these local times extrapolate to about $0.0134 /
$0.0139 / $0.0176 per 1,000 successful verifier-only runs, excluding cold
starts, retries, network/queue/authentication, and monthly plan fees. The
2 KiB proof generation peak of 7.42 GB does not fit any of those tested
machines; private wire/blinders remain local. The R2 input-plus-Result item
size estimates to about $0.00026/month per 1,000 items at current Standard
storage rates, before the free tier. Raspberry Pi hardware, tunnel, hosted
Worker, and hosted Trigger were not tested.

The packed-key profile is experimental only. The existing Worker profile,
APP Complete-only behavior, Complete v2, Sparse v3, and production readiness
remain unchanged. See the [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-ultrahonk-packed-key-v2-and-placement-feasibility)
for proof-by-proof resources, pricing assumptions, the Worker memory blocker,
and reproduction commands.

## Field-key/midstate follow-up and local Trigger-micro integration

The synthetic Field-key + request-midstate profile independently verified
4/4 proofs across 512, 2,048, and 2,304 response bytes. At 2,048 B it used
2,079,919 gates (2,097,152 dyadic), down 13.5% from packed-key v2; proof
generation was 39.67–39.68 s, with a 6,199,701,504 B maximum cgroup peak.
Both same-ID cross-connection proof swaps were rejected, and the 11-case
negative suite passed at 512, 2,048, and 2,304 B.

At 4,096 B the new circuit reached 4,221,623 gates, 27,319 above the
4,194,304 boundary. The dyadic size stayed 8,388,608; a response-byte-array
variant was slightly worse and neither candidate produced a proof. These
results are restricted to fixed-length, 18-chunk, printable-ASCII test
fixtures. They are not real-size proof evidence.

The local Worker/R2 integration uses the separate packed-key v2 profile:
2 accepted and 10 rejected cases, 17,090 B per POST, and 17,860 B R2 input
plus signed Result per accepted item. Signature verification, exact-byte
R2 readback, and separate-process proof verification passed. A local
0.25-vCPU / 256-MiB Native executor fit at 100,896,768 B process-tree peak
RSS, but this was not a hosted Trigger.dev run. Direct UltraHonk Worker
verification remains blocked by its 355,074,048 B WASM allocation, above the
128 MiB isolate limit.

At the time of this baseline, the Field-key proof profile had not yet been
connected to the packed-key Worker runner, and no same-run MPC-to-Worker
timing had been recorded. The follow-up below documents the later test-only
Field-key integration. No 169,994-byte / 38,514 B Complete comparison was
established here. Keep product Sparse disabled and APP Complete-only. See the
[full baseline measurements, placement/cost comparison, and rerun commands](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
for details.

## 2026-12-08 Fixed-header and dynamic-request follow-up — test-only

The generic 4,096-byte Field-key profile remains at 4,221,623 gates /
8,388,608 dyadic. Two separate fixed-response-header profiles now prove
synthetic 4 KiB signed responses:

| Fixed header | Private suffix | Gates / dyadic | Proof / packet-shaped bytes | Proof wall |
|---:|---:|---:|---:|---:|
| 2,048 B | 2,048 B | 2,067,076 / 2,097,152 | 14,656 / 17,086 B | 52.44 s |
| 3,840 B | 256 B | 271,933 / 524,288 | 14,656 / 17,085 B | 10.64 s |

Both proofs passed a separate fixed-key verifier and their 12-case semantic
and framing rejection suite. The 2,048-byte private suffix included a
1,928-byte JSON body. These are exact-header specializations with separate
pinned keys, not support for arbitrary response headers. The 3,840-byte
profile is particularly narrow; neither packet-shaped count is an actual
Worker POST.

The Field-key request experiment now has separate dynamic profiles. Only the
last 43 bytes of the synthetic 939-byte request may vary (lowercase ASCII);
the first 896 bytes remain fixed. Full request bytes and blinder remain
constrained by the authenticated commitment. With the first 14 SHA-256
blocks precomputed, the profile measured 474,175 gates / 524,288 dyadic and
proved two independently signed `a`/`b` suffix requests in 10.49 / 10.55 s.
Without that midstate it measured 529,423 / 1,048,576 and proved in 16.16 s.
Both produced 14,656-byte proofs; separate verification passed and
cross-connection proof exchange failed in both directions. The stale
commitment after changing an allowed suffix was rejected.

A fresh 2 KiB MPC → Field proof → local Worker/executor/R2 run completed in
68.653 s from before MPC through the first successful Worker response. The
executor was constrained to 0.25 vCPU and 250,000,000 B memory: cgroup peak
44,015,616 B, process-tree peak RSS 104,226,816 B, 12 observed threads, and
no OOM. Both same-ID proof swaps were rejected, the Result signature and
exact-byte R2 readback passed, and separate-process proof verification
passed. The actual Worker POST was 17,089 B (11,949 B gzip) versus a 5,804 B
Complete POST (1,519 B gzip); R2 input plus signed Result was 17,879 B for
the fresh job. Original wire, blinders, and Presentation bytes were not
sent to the executor. This small result is integration evidence, not a
compression win or a 169,994-byte timing result.

The measurements used one configured prover thread, CPU 0, and a 100% CPU
quota. `time -v` process RSS is recorded; per-proof cgroup memory peaks and
prover OS-thread samples were not captured in these new proof runs. Worker
host-process RSS is not isolate memory, and hosted Workers/Trigger.dev remain
unmeasured. Keep APP Complete-only and product Sparse disabled. The
[implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-fixed-header-4-kib-proofs-dynamic-request-ab-and-fresh-worker-run)
contains exact key hashes, saved artifact paths, complete measurements, and
rerun commands.

For dynamic-request fixture generation, use the local MPC example built from
this file and set `REQUEST_SUFFIX_CHAR=a` or `b`; for example:

```sh
REQUEST_SUFFIX_CHAR=a "$MPC_BIN" "$RUN/signed-a.json" 512 "$BODY_JSON" \
  "$IDENTITY_DIR" "$RUN/complete-a.bin"
REQUEST_SUFFIX_CHAR=b "$MPC_BIN" "$RUN/signed-b.json" 512 "$BODY_JSON" \
  "$IDENTITY_DIR" "$RUN/complete-b.bin"
```

The normal default remains `t`, preserving the existing fixed-request
synthetic fixture. Private `signed.json` outputs contain wire bytes and
blinders; keep them in a mode-0700 scratch directory and out of logs,
Worker requests, and source control.

## 2026-12-09 Generic-header 4 KiB and multi-position request — test-only

The separate `JSON_PROPERTY_MODE=compact-flags` Field-key profile reduced
the generic-header 4,096-byte full circuit from 4,221,623 to 4,107,352 gates,
crossing down to the 4,194,304 dyadic boundary without fixing the response
header. Fresh signed fixtures with a 3,926-byte header / 68-byte JSON body
and a 1,856-byte header / 2,120-byte JSON body both produced 14,656-byte
proofs and passed separate fixed-key verification. Proving took 79.28–80.62 s;
the cgroup peaks were 12.21–12.40 GB under a 12-GiB limit with no OOM. The
body-long semantic/framing suite and both directions of cross-connection
proof rejection passed.

A separate 512-byte Field-key profile allows request bytes `[800,816)` and
`[896,939)` to vary, with all other request bytes pinned to the synthetic
canonical request. The 12-block request midstate profile measured 482,268
gates / 524,288 dyadic, versus 529,623 / 1,048,576 without midstate.
Two fresh request variants were independently proved and verified under each
fixed key; stale-commitment changes in both ranges and cross-connection proof
swaps were rejected. Prove time was 10.76–10.89 s with midstate and
16.51–16.53 s without; proof size remained 14,656 B.

These are circuit/proof experiments, not Worker POST/R2 runs. The packet
shape is not a registered Worker profile. The 169,994-byte MPC-to-Worker
120-second and 38,514-byte Complete targets remain unmet/unverified. Product
Sparse remains disabled and APP remains Complete-only. See the [full
measurements, key digests, resource data, and reproduction commands](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and the [current readiness boundary](../../../../packages/FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md).

## 2026-12-09 Long-JSON 4 KiB profile and local Worker/R2 — test-only

The long-JSON Field-key profile accepts generic HTTP field-value bytes,
18 non-empty chunks of at most 256 B, and printable-ASCII JSON strings
bounded by the authenticated response length (rather than a 128-byte string
counter). It remains a separate fixed-key profile for exactly 4,096 response
bytes and the synthetic 939-byte request. It does not constrain unknown
values to a fixed template: unrelated values can change but are limited to
printable-ASCII strings and unsigned integers of at most eight digits;
arrays, booleans, null, and unrecognized nested objects remain unsupported.
It still rejects unsupported escapes and non-ASCII, checks the unique
`api_result=1` and
`api_data.api_basic.api_member_id` shape, and binds parsing to the full
authenticated response commitment. Gzip/content coding and larger responses
remain unsupported.

| Fixture | JSON / header | Gates / dyadic | Witness / prove | Proof |
|---|---:|---:|---:|---:|
| Body-long | 3,600 / 376 B | 3,990,082 / 4,194,304 | 29.538 / 77.859 s | 14,656 B |
| Header-long | 68 / 3,926 B | same pinned key | 28.536 / 75.979 s | 14,656 B |

The profile saves 117,270 gates (2.85%) against the previous 4-KiB
compact-flags profile (4,107,352 gates). Native Nargo 1.0.0-beta.20
compiled a parse-only diagnostic to 3,725,597 gates / 4,194,304 dyadic;
it represents 93.37% of the full circuit, including shared constraints, and
is not an additive parser-only cost. The parse-only compile took 3:49.73 on
one CPU and peaked at 6,303,936 KiB process RSS; Barretenberg initialization
and sizing took 6.154 / 5.411 s. Both different-header/body fixtures
were independently proven and verified under the key pinned by
`semantic-small-profile-codec.mjs`; swapping their proofs was rejected.
The same-key positive suite accepted changed header values, shorter valid
JSON, a long unrelated key/value, and a nine-property root object. The
negative suite rejected duplicate and escaped-equivalent target keys, wrong
hierarchy/types, changed member value, 257-byte or malformed/truncated
chunks, Content-Length/Transfer-Encoding mixing, a nineteenth chunk, changed
public member ID, and a changed fixed request.

A fresh 4-KiB MPC → proof → Worker trial reached its first successful Worker
response in 111,202 ms, including the R2 put but excluding R2 readback. MPC
took 2.38 s wall / 2.41 s user+system; proof-process wall was 108.06 s
(28.793 s witness, 77.128 s prover), with 4,712,708 KiB maximum RSS under a
12-GiB, no-swap scope. The completed scope did not retain a cgroup memory
peak, and native-prover total CPU / OS-thread peak were not sampled. This is
only an intermediate 4-KiB result, not a 169,994-byte performance result.

| Local Worker/executor/R2 result | Value |
|---|---:|
| Valid / rejected Worker submissions | 2 / 13 |
| Sparse POST body / gzip, A and B | 17,089 / 17,090 B; 12,358 / 12,360 B |
| Paired Complete body / gzip | 8,534 / 8,536 B; 1,548 / 1,443 B |
| R2 input + signed Result per job | 17,982 / 17,983 B |
| Executor task request body / HTTP wire | 21,902 / 22,323 B |
| Executor memory cap / cgroup peak / process-tree RSS peak | 250,000,000 / 46,940,160 / 106,430,464 B |
| Workerd/Node host process-tree peak RSS | 342,847,488 B; isolate memory not observed |

The executor received no original wire, blinder, or sparse Presentation.
Result signature, exact-byte R2 readback, duplicate-submission idempotency,
job/profile/digest/HMAC failures, modified proofs, and both directions of
same-ID cross-connection proof substitution were checked. Sparse POST is
larger than the paired Complete body at 4 KiB, compressed and uncompressed.
Hosted Workers, hosted Trigger.dev, and the 169,994-byte end-to-end target
remain unmeasured. APP remains Complete-only and product Sparse remains
disabled.

The current host's synthetic proof/key artifacts are in
`/tmp/fusou-sparse-worker-4k-task-1/long-json-256-open`; fresh signed fixture
JSON is private test data and must not be logged, sent to the executor, or
committed. To rerun local Worker integration, start
`dictionary/noir/semantic-small-profile-trigger-executor.mjs serve` with
`STUDY_PROFILE=field-long-json-4096`, its pinned artifact directory and a
fresh local secret, then invoke
`dictionary/noir/run-semantic-small-packed-trigger-workerd.mjs` with
`STUDY_PROFILE=field-long-json-4096`,
`STUDY_PROOF_NAME_A=body-long-3600-same-trial`,
`STUDY_PROOF_NAME_B=header-long-68`, `AUTH_MODULE_DIR`,
`TRIGGER_SECRET_PATH`, and `CRS_PATH`. For a timed fresh proof, capture
`MPC_START_EPOCH_MS` immediately before generating the signed fixture and
pass it through the runner; the full command, fixed-key digest, resource
measurements, and detailed rerun instructions are in the
[implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 Packed-prefix and 8 KiB parser scaling — test-only

Packing the `svdata=` payload prefix reduced the 4 KiB parse-only circuit
from 3,725,597 to 3,219,178 gates (13.60%) and the full circuit from
3,990,082 to 3,483,663 gates (12.69%). The full packed-prefix profile
generated and independently verified 14,656-byte proofs for two signed
synthetic connections; cross-connection proof swaps were rejected. One
long-body proof took 22.261 s for witness generation and 72.700 s for
proving, with a 96.83 s proof-command wall and 10,136,166,400 B cgroup peak.
The pinned verification-key digest and test conditions are in the
[detailed report](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

The separate 9,216-byte / 18-chunk profile permits up to 512 B per chunk.
At equal total response length, parser witness generation accepted an
8,192-byte body with a short header, an 8,192-byte body with reordered keys
and a split `svdata=` prefix, and a 68-byte body with a 9,046-byte header.
It rejected duplicate target keys, a changed prefix, and a malformed chunk
terminator (3/3 accepts and 3/3 rejects) using native Nargo. The Noir WASM
diagnostic trapped with `RuntimeError: unreachable`; native witness checks
are only parser diagnostics and do not bind these synthetic values to a
signed TLS Presentation.

The 9,216-byte parse-only circuit measured 7,315,818 gates /
8,388,608 dyadic and a 971,633,827-byte program. Compilation took 7:56.42,
peaked at 12,383,027,200 B cgroup memory under a 12 GiB no-swap limit, and
recorded no OOM. SHA-only was 591,951 gates / 1,048,576 dyadic. This parser
still scales roughly linearly with input size and leaves too little memory
headroom for a full circuit under the same cap; no full 9,216-byte proof,
Worker POST, or R2 result exists. The 169,994-byte timing and transfer
targets remain unmet. APP remains Complete-only and product Sparse remains
disabled. The rerun command now includes
`semantic-small-study.mjs write-synthetic-provers` to emit private,
synthetic-only `Prover.toml` cases for native Nargo execution.

## 2026-12-09 Normalized parser scaling and word-unpacked access

A 4,096-byte parser-only profile with 18 chunks and a 512-byte chunk ceiling
now matches the 9,216-byte profile's framing/parser limits. It is explicitly
diagnostic-only and has no proof-key pin. Under otherwise matching options,
the 4 KiB parse-only circuit measured 3,219,178 gates / 4,194,304 dyadic,
426,669,093 program bytes, and 5,888,114,688 B cgroup peak. The 9 KiB
profile measured 7,315,818 / 8,388,608 gates, 971,633,827 program bytes,
and 12,383,027,200 B peak. Both use 18 chunks, 512-byte max chunks, Field
keys, packed payload prefix, compact flags, and native one-CPU Nargo. The
input increase is still about 2.27x parser gates and 2.10x compile memory.

`RESPONSE_BYTE_ACCESS=word-unpacked` was added as a distinct diagnostic
mode: it reads each packed word and extracts lanes, but leaves the JSON and
framing state machine byte-oriented. It did not lower gates (still 3,219,178)
and raised cgroup peak 3.21% versus the normalized per-byte profile, so it
is not used for proofs or scaled up. Native diagnostics accepted 3/3 and
rejected 3/3 cases. See the [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
for exact compile timing, memory, fixture shapes, and rerun commands.

The packed-prefix 4 KiB full proof remains the best completed result, but
there is no new 9 KiB full proof or Worker/R2 measurement. The existing
169,994-byte semantic Jolt proof was already measured at 349.526 s and
92,477 B and independently verified; it does not meet the time or size
target, so that costly run was not repeated. Keep APP Complete-only and
product Sparse disabled.

## 2026-12-09 String-first JSON state dispatch — rejected

After byte-access variants failed to improve the normalized 4 KiB parser,
`JSON_STATE_LAYOUT=string-first` was added as a distinct parse-only profile.
It dispatches the long-string state before other JSON token states but keeps
all existing per-byte string, escape, framing, and semantic constraints. It
does not skip undisclosed bytes, bind them to a template, or have a proof-key
pin.

On the same 4,096-byte response / 3,600-byte JSON body, 18 chunks, 512-byte
chunk ceiling, and parser options as the baseline, the candidate measured
3,315,428 gates / 4,194,304 dyadic versus 3,219,178 / 4,194,304. Its program
was 434,962,713 B versus 426,669,093 B. One-CPU compile wall was 191.38 s
and process RSS 5,984,224 KiB; the cgroup peak was 6,120,091,648 B under a
12 GiB no-swap cap with no OOM. The baseline was 187.25 s, 5,758,120 KiB
process RSS, and 5,888,114,688 B cgroup peak. Thus the change increased gates
2.99% and cgroup peak 3.94% without crossing a smaller proof-size boundary.

Native Nargo solved 3/3 positive synthetic fixtures (two long bodies with
different header/key ordering and one short body under a long header) and
rejected 3/3 negatives (duplicate target member key, invalid payload prefix,
malformed chunk terminator). These parse-only witness checks do not prove
Presentation signature or TLS commitment binding. Do not scale this
candidate to 9 KiB or generate a fixed key/proof.

The requested alternative-backend small semantic proof was already completed
in the RISC Zero study and was not re-run: its 1,024-byte synthetic response
yielded a 1,915-byte Groth16 receipt that passed separate-process verification
and rejected changed public context. This is not a full-size result; the
existing full-size semantic RISC Zero path remains far over the 120-second
target. The 169,994-byte goal remains unmet, and APP remains Complete-only
with product Sparse disabled. See the [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
for exact metrics and reproduction details.

## 2026-12-09 short-member parser proof-time follow-up

The current parser's short-integer fast path reduced guest cycles on the
169,994-byte signed synthetic response from 4,721,424 to 3,107,008 and
segments from six to four. It did not improve the 1,024-byte Composite
proof: baseline 254.516 s / 2,465,325,056 B peak and patched 256.404 s /
2,457,812,992 B peak, with identical 257,400-byte proofs. Both small proofs
passed separate-process verification, including altered-context rejection.

The optimized full-size Composite run remained CPU-bound and was stopped
after 1,078.769 s on one CPU. The cgroup peak was 9,841,274,880 B under a
12 GiB no-swap cap, with no OOM; no receipt was produced. Consequently the
new Image ID has no full-size proof verification, Worker POST, R2 write, or
same-trial end-to-end timing. Historic full-size Groth16 payload and R2
measurements refer to the earlier program and are not attributed to this
change.

Direct Composite-to-Groth16 mode builds but is unmeasured. The pinned local
prover image was absent, and no pull or external execution was attempted.
The direct API call still invokes the SDK's recursive conversion work.
Keep APP Complete-only, product Sparse disabled, and the Complete v2 /
Sparse v3 contracts unchanged. See [structured measurements](structured/README.md),
the [wrapping study](groth16-wrap/README.md), and the [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 Direct UltraHonk follow-up

Two new 2 KiB signed synthetic semantic proofs and one new 4 KiB proof were
generated and separately verified using the existing fixed keys. Their
proofs were all 14,656 B; proof-stage wall times were 74.665/74.027 s at
2 KiB and 105.614 s at 4 KiB. The corresponding cgroup peaks were
7.52/7.36 GB and 12.29 GB. A/B proofs for the same member ID were not
exchangeable across different unrelated values, key order, and chunk
boundaries. The 4 KiB semantic regression accepted four positive variants
and rejected 13 negatives.

This direct proof route avoids RISC Zero recursion but does not scale
safely yet. The same-condition parser-only 9,216 B result remains
7,315,818 gates and 12,383,027,200 B compile peak; it is not a full proof.
At 4 KiB, the experimental packet gzip (12,353 B) exceeded same-fixture
Complete gzip (1,494 B). No new Worker/R2 run or 169,994 B end-to-end test
was made. Therefore the 120 s MPC-to-Worker and transfer-reduction goals
remain unmet; do not treat packet-shaped sizes as actual Worker POST sizes.
APP remains Complete-only and product Sparse disabled. Detailed metrics,
limitations, and saved-artifact verification steps are in the
[implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and the [Noir study notes](dictionary/README.md).

## 2026-12-09 Framing-split parser follow-up

A framing-only pass now validates the original response wire and derives an
in-circuit payload mask for a separate JSON pass; no host offsets or
reconstructed plaintext are trusted. Same-condition 2/4 KiB parser-only
checks reduced gates by about 4.3% and compile peak by 0.4%/3.0%, with the
same dyadic boundaries and all four positive/13 negative cases passing.
Fixed-key 2 KiB A/B proofs and a 4 KiB signed proof independently verified;
cross-connection swaps were rejected at 2 KiB. The 4 KiB proof was 14,656 B,
103.79 s proof-process wall, and 10.96 GB cgroup peak. Its experimental
packet (17,086 B) exceeded the same fixture's Complete-shaped POST (8,536 B).

The 9,216 B split parse-only compile was OOM-killed under the 12 GiB no-swap
cap after 293.043 cgroup CPU seconds, with no retained peak or gate count.
The new layout is not advanced to Worker/R2, and it has no 169,994 B proof,
same-trial MPC-to-Worker timing, actual Worker POST, or R2 result. The full
120 s and 38,514 B targets remain unmet. APP stays Complete-only; product
Sparse remains disabled and the Complete v2 / Sparse v3 contracts and release
acceptance boundaries are unchanged. See the
[detailed measurements and reproduction commands](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 Packed framing-split proof and string-span trial

The test-only packed framing-split profile validates HTTP chunk framing over
the original signed response, derives an in-circuit payload mask, and parses
the same wire bytes. It retains the packed `svdata=` prefix check and has a
separate fixed-key profile. With the same 18-chunk / 256-byte profile, its
parse-only circuit used 1,488,247 gates at 2 KiB and 3,030,647 at 4 KiB,
5.84–5.85% below interleaved+packed. The 2-to-4 KiB gate increase improved
only modestly (1,542,400 versus 1,638,656 gates); growth remains roughly
linear.

The 4 KiB full circuit used 3,295,132 gates / 4,194,304 dyadic, 5.41% below
the existing packed-prefix full circuit. Two 4 KiB signed connections with
the same member ID generated 14,656-byte proofs and passed separate-process
verification; cross-connection proof swaps were rejected in both directions.
The one-CPU proof commands took 93.44 / 91.96 s and peaked at
9,701,384,192 / 9,764,040,704 B cgroup memory. Proof size did not change.
The experimental packet was about 17.1 KiB (12.3 KiB gzip), while these
small-fixture Complete-shaped gzip bodies were 1.4–1.5 KiB. It is not a
Worker POST format, and no Worker/executor or R2 test was performed.

A separate `JSON_STRING_SPAN_MODE=skip4` parser-only experiment verifies
four consecutive masked payload bytes are plain string contents before
skipping their JSON state dispatch. It was rejected: the 2 KiB circuit grew
to 1,564,335 gates (+5.11%) and `prepare` used 129.21 s / 7,168,974,848 B;
the 4 KiB `noir_wasm` compile trapped with `RuntimeError: unreachable` after
91.77 s without OOM or a gate count. The 2 KiB fixture still passed five
positive and 15 negative parser cases, but no proof key was registered and
no proof was attempted for this mode.

Artifacts are under `/tmp/fusou-packed-split-20261209/`. The 169,994-byte
proof target, same-trial MPC-to-Worker timing, actual Worker POST, and R2
capacity remain unmeasured. Keep APP Complete-only and product Sparse
disabled; Complete v2, Sparse v3, Stage A/B/C, and Production acceptance
remain unchanged. See the [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
for exact metrics, caveats, artifact paths, and saved-proof verification commands.

## 2026-12-09 Hinted JSON string-span parser — rejected

The test-only `JSON_STRING_SPAN_MODE=hinted` mode maps a candidate value-string
range back to raw bytes in the original chunked response. The circuit checks
the range against its framing-derived payload mask and JSON value-string
state, including the first content byte, plain-byte restrictions, closing
quote, and exact length. An absent hint falls back to the full parser. The
profile name is distinct and its verification-key hash remains unpinned.

It did not improve the existing `split + packed` parser:

| Response | Split+packed gates | Hinted gates | Change | Dyadic | Hinted compile cgroup peak |
|---|---:|---:|---:|---:|---:|
| 2 KiB | 1,488,247 | 1,630,741 | +9.57% | 2,097,152 | 3,117,576,192 B |
| 4 KiB | 3,030,647 | 3,321,621 | +9.60% | 4,194,304 | 6,083,596,288 B |

Gate growth from 2 to 4 KiB was 1,690,880 hinted versus 1,542,400 baseline;
compile peaks were also higher. The 4 KiB parser-only signed-fixture
diagnostic matched its context member ID, and its regression suite accepted
the long string crossing a chunk boundary and no-hint fallback while rejecting
misaligned hints, duplicate/equivalent target keys, wrong hierarchies/types,
changed values, and malformed framing. These were parser diagnostics only:
there is no pinned key, full proof, independent proof verification, Worker
POST, Result, R2 test, or full-size measurement. Do not treat them as new
Sparse readiness.

The maximum independently verified size remains the existing 4 KiB
`split + packed` proof. No 169,994-byte proof or 120 s / 38,514 B measurement
exists for this profile, and the product remains Complete-only with Sparse
disabled. SP1 Core/Compressed privacy and OpenVM's missing final Halo2 proof
remain blockers for those alternate backends. The next local candidate is a
token-span circuit that amortizes state transitions without per-byte range
flags; first require a 2 KiB gate and memory improvement. Detailed results and
reproduction commands are in the
[local verification plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-10 Fixed-width raw-wire micro-spans — bounded local proof

The token-span witness now splits at authenticated chunk boundaries and a
profiled maximum span width. The circuit still binds span positions and
coverage to the framing-derived payload mask and checks token contents,
JSON state transitions, and target-key uniqueness. Profile identity and
verification-key lookup include both span capacity and maximum width.

With nine-byte spans, parser-only gates/compile peak were 1,470,919 /
2,644,275,200 B at 2 KiB and 2,954,247 / 5,103,661,056 B at 4 KiB. Compared
with `split + packed`, this is a 1.16% / 2.52% gate reduction and a 5.40% /
7.49% lower Nargo compile peak. Gate growth from 2 to 4 KiB was 3.83% lower
than baseline. Each size accepted three synthetic body/order/chunk variants
and rejected duplicate target, bad prefix, and bad chunk termination.

The full 512 B fixed-key proof profile (96 spans, width nine) accepted eight
positive and rejected 18 negative cases. Two signed synthetic connections
with member ID `16189463` each produced 14,656 B proofs; separate-process
verification accepted matching proofs and rejected cross-connection swaps
both ways. The 4 KiB full circuit used 3,218,732 gates; a signed proof was
14,656 B, took 92.67 s end-to-end from the saved Presentation, peaked at
9,634,406,400 B cgroup memory, and passed separate-process verification.
These are proof-only timings, not MPC-start-to-Worker results.

This profile remains bounded by 512 spans at 4 KiB and cannot represent a
169,994 B response. The 17,086 B packet-shaped output (12,356 B gzip) is not
a Worker POST. No Worker/executor request, signed Result, R2 write/readback,
or full-size proof was run. Therefore neither the 120 s nor the 38,514 B
target is met. Keep APP Complete-only and product Sparse disabled; Complete
v2, Sparse v3, Stage A/B/C, and Production acceptance remain unchanged.
Artifacts and precise rerun commands are recorded in the
[local verification plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-10 Two-block RISC Zero state handoff — partial local result

The test-only [`two-block/`](two-block/) prototype binds two raw-wire ranges
with incremental SHA-256 state and HTTP chunk-parser state. Block 0 verifies
the request commitment; block 1 resumes both states, completes chunked
framing, parses the reconstructed body, and checks the unique target ID and
response commitment. The aggregate guest verifies both child receipts,
context equality, ordered full coverage, non-empty ranges, state continuity,
and commitment placement. JSON parsing is not incremental: the decoded body
prefix is carried privately into block 1. A monolithic control guest was
compiled but not proved.

The corrected local IPC path generated only A's first child receipt:
271,110 B. A separate process verified it in 13 ms and rejected it under
connection B's public context. The initial malformed-ELF attempt was fixed by
wrapping the guest ELF in the RISC Zero `ProgramBinary` format. A resumed
one-CPU attempt was still proving block 1 after at least 1,045.9 CPU seconds,
with 9,633,746,944 B cgroup peak under a 10 GiB/no-swap cap; it produced no
block-1 receipt. The earlier interrupted run had reached 1,329.8 CPU seconds
and 9,104,416,768 B observed peak. These are separate incomplete attempts,
not additive proof timings.

Five host tests passed and the host, block, aggregate, and monolithic guests
compiled. No block-1/final proof, aggregation, Succinct compression, second
connection proof, Worker POST, signed Result, or R2 operation was completed.
The 169,994 B / 120 s / 38,514 B goals remain unmet; do not scale this
RISC Zero candidate or enable product Sparse. APP stays Complete-only and
Complete v2 / Sparse v3 remain unchanged. The partial result and resume
command are in the [local verification plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-10 `require_info` Complete parser / Session-context follow-up

The Complete `require_info` JSON parser now borrows unescaped UTF-8 strings,
decodes escaped keys for duplicate detection, and validates opaque strings
without retaining their contents. It still checks the full body through EOF.
On the identical 169,994 B synthetic response (169,500 B JSON, 18 chunks),
three 100-iteration runs improved median parse time from 5.58 ms to 2.70 ms
(51.6% lower); process max RSS fell from a 3,168 KiB median to 3,112 KiB
(1.8% lower). The focused Complete/Sparse parser regressions passed 7/7.

The existing 4 MiB Prover receive cap remains unchanged. Prior runs recorded
10,420,380 KiB process max RSS at a 169,994 B cap and 10,380,116 KiB at
256 KiB (0.39% lower); the 256 KiB run was repeated at 20.31 s. This does
not support receive-cap tuning as a memory fix, and does not assign that
combined runner RSS to Notary alone.

A separate 1,024 B synthetic Session-bound Complete Presentation was
independently accepted by `verify_tlsn_require_info`; a different Session
Authority key ID, canonical device ID, or device challenge was rejected. The
CLI checks the signed grant's device commitment and challenge against those
caller-supplied values, matching the existing WASM verification path. Its
full-disclosure Presentation was
3,948 B and the single-run command took 1.59 s / 386,204 KiB max RSS. On that
same small artifact, gzip restored exact JSON/binary bytes and rejected a
truncated stream. These are component checks, not full-size timing or
compression measurements.

No new 169,994 B Complete Worker/R2 run was performed. Worker isolate memory,
same-run MPC-to-Worker wall, POST size, and per-item R2 size remain unmeasured
for this path; the 200 MB per-process and 100 MB Worker targets remain unmet
or unverified. Local `wasm-bindgen` CLI and `wasm-opt` were unavailable, so
no Worker success is inferred. APP remains Complete-only; product Sparse,
Complete v2, Sparse v3, Stage A/B/C, and Production acceptance are unchanged.
See the [implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
for exact measurements and rerun commands.

## 2026-12-10: separated Prover/Notary `require_info` memory run

The local synthetic runner now places the HTTPS origin, Prover, and Notary in
separate processes/cgroups, drains independent-CLI stdout concurrently, and
supports an opt-in Linux/glibc allocator-trim profile. This result is for the
169,994 B HTTP/1.1 chunked `require_info` response (169,500 B JSON, 18 chunks),
one TLS session per trial, 4 KiB BLAKE3 commitment ranges, sequential batch
size 1, CPU affinity 0 with `CPUQuota=100%`, and zero swap in each role
cgroup. The system had global swap active; the Prover and Notary scopes had
`memory.swap.max=0` and did not use swap. Each role sampled four OS threads.

| Variant | Run | Prover cgroup peak | Notary cgroup peak | Prover MPC-to-Presentation | Full-run upper bound |
|---|---:|---:|---:|---:|---:|
| no trim, 300 MB caps | 1 | 233,373,696 B | 212,922,368 B | 16.817 s | 26.965 s |
| no trim, 300 MB caps | 2 | 228,990,976 B | 225,345,536 B | 17.073 s | 27.233 s |
| no trim, 300 MB caps | 3 | 239,296,512 B | 205,123,584 B | 16.458 s | 26.693 s |
| `MALLOC_TRIM_THRESHOLD_=0`, 200 MB caps | 1 | 153,862,144 B | 150,376,448 B | 21.569 s | 31.959 s |
| `MALLOC_TRIM_THRESHOLD_=0`, 200 MB caps | 2 | 158,650,368 B | 149,778,432 B | 21.886 s | 32.348 s |
| `MALLOC_TRIM_THRESHOLD_=0`, 200 MB caps | 3 | 153,915,392 B | 148,430,848 B | 21.722 s | 32.227 s |

The requested caps were 300,000,000 B and 200,000,000 B; effective cgroup
limits were 299,999,232 B and 199,999,488 B. Mean role peaks fell by 33.53%
for Prover (233,887,061 B to 155,475,968 B) and 30.28% for Notary
(214,463,829 B to 149,528,576 B). The mean full-run bound rose from 26.964 s
to 32.178 s (19.34%). It includes successful independent CLI verification,
four CLI negative cases, and three parser/framing negatives, so it
conservatively bounds the positive path. All six full-size trials independently
verified the synthetic member ID and Session and rejected Presentation
tampering, wrong Session/device/challenge values, duplicate target keys,
truncation, and malformed chunk framing.

The highest peaks were sampled during sequential `hash-batch-*` processing.
Trimming reduced the Prover and Notary sampled batch-phase maxima from
239,296,512 B / 225,345,536 B to 157,601,792 B / 149,516,288 B. This is
consistent with glibc retaining freed allocations between batches; there was
no allocator profiler, so this is not an object-level allocation diagnosis.
The 8 KiB profile failed at the 200 MB cap in `hash-batch-0` and produced no
Presentation, so it is rejected.

The runner's concurrent stdout drain fixes a false 600 s CLI timeout: a
separate replay showed the CLI was blocked writing about 459 KB of JSON to an
undrained pipe, not spending time on proof verification. The runner captures
stdout concurrently with a 4 MiB limit. Full per-role peaks, process RSS,
sampled concurrent totals, failure details, and the limitations are in the
[implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

Rebuild the study binaries from the pinned lockfiles in a disposable copy
(copy each crate's `Cargo.lock.pinned` to `Cargo.lock` there), then run the
script from this checkout with `--example-bin`, `--notary-bin`, and
`--verifier-bin` pointing to those release binaries:

```sh
python3 packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/run-separated-mpc-study.py \
  --example-bin /path/to/disposable-copy/packages/FUSOU-PROXY/proxy-https/target/release/examples/separated_mpc_study \
  --notary-bin /path/to/disposable-copy/packages/FUSOU-PROXY/proxy-https/target/release/fusou-local-test-notary \
  --verifier-bin /path/to/disposable-copy/packages/FUSOU-TLSN-VERIFIER/target/release/verify_tlsn_require_info \
  --hash-commit-chunk-bytes 4096 \
  --hash-commit-batch-size 1 \
  --glibc-malloc-trim \
  --prover-memory-cap-bytes 200000000 \
  --notary-memory-cap-bytes 200000000 \
  --timeout-seconds 120
```

For baseline, omit `--glibc-malloc-trim` and set both caps to
`300000000`. The trim setting is study-only; TLSN defaults, APP configuration,
Complete-only behavior, product Sparse disablement, and Complete v2 / Sparse
v3 contracts are unchanged. Worker/R2, APP integration, deployment, and real
game-server behavior remain untested.

## 2026-12-10: local Worker/R2 comparison and persistent Notary queue

The same 177,130 B Presentation (SHA-256
`50_q1KbjmYyXD2WcqSuJB3DIb7oUVidx1A6cjqyp_Kg`) passed both the existing
normal `/verify/tlsn` JSON/base64url route and the test-only gzip route.
Both reached terminal verified status, passed Result signature and consume
receipt checks, read back the exact Presentation bytes from R2, and passed
separate-process CLI verification against the expected Session and member.

| Intake | POST body | R2 object count / total |
|---|---:|---:|
| Normal JSON + base64url | 236,594 B | 2 / 406,262 B |
| Gzip JSON (test-only) | 42,672 B | 2 / 406,262 B |

The actual POST was 81.96% smaller with gzip, but R2 remained uncompressed
and unchanged in size. Corrupt/truncated gzip returned 400 and an expansion
over 12 MiB returned 413; none enqueued a job. A corrupted Presentation
ended in `failed` without a successful Result/archive (the failed input
remained available for diagnosis). Worker-isolate memory was not measured.

One long-lived Notary completed ten sequential full-size Sessions, 10/10
independently verified. Total elapsed time was 184,781.8 ms; individual
exchange times were 18,047–18,675 ms. Under 200,000,000 B per-role caps,
one CPU (`CPUQuota=100%`, affinity CPU 0), no swap in the role scopes,
4 KiB BLAKE3 ranges, batch size 1, and study-only
`MALLOC_TRIM_THRESHOLD_=0`, Prover peak was 156,917,760 B and Notary peak
150,237,184 B. Notary current memory was 1,302,528 B at startup and
15,130,624 B before stop; sampled post-session idle memory was about
12.6–16.8 MB. Maximum observed concurrent MPC was 1.

An unbounded pair had previously failed with `TLSN prove failed`; its
224,825,344 B Prover peak was under a 400,000,000 B diagnostic cap, and no
reliable Notary peak was captured on that failure. To avoid interpreting it
as a confirmed Notary OOM, the server now gates MPC with one permit before
admission acknowledgment. In the follow-up concurrent-pair run, two fresh
Session grants both independently verified through one persistent Notary.
Maximum concurrent MPC was 1; one queued request waited 17,793 ms, and the
two exchange times were 17,810 ms and 36,955 ms. Notary peak was
148,357,120 B, with 12,562,432 B current immediately before stop. A primary
integration Session also ran in this harness, so the metadata reports three
completed Sessions. This pair used a 400,000,000 B Prover diagnostic cap and
does not prove a 200,000,000 B concurrent Prover aggregate limit.

Re-run the queue test with three fresh local Worker-issued grants, one as
`primary-session.json` and two in `notary-load-sessions/`, then use:

```sh
FUSOU_LOCAL_TEST_RUN_DIR=/path/to/private-run \
FUSOU_LOCAL_SESSION_FILE=/path/to/private-run/primary-session.json \
FUSOU_TEST_ORIGIN_RESPONSE_INPUT=/path/to/synthetic-response.bin \
FUSOU_OPERATIONAL_TEST_BINARY=/path/to/local_notary_interop \
FUSOU_OPERATIONAL_NOTARY_BIN=/path/to/fusou-notary \
FUSOU_TEST_PROVER_MEMORY_CAP_BYTES=400000000 \
FUSOU_TEST_NOTARY_LOAD_MODE=concurrent-pair \
FUSOU_TEST_NOTARY_LOAD_SESSIONS=2 \
node --experimental-strip-types \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/run-local-worker-presentation.mjs
```

For the sequential test, provide one primary grant and nine fresh pool
grants (ten Sessions total), set the Prover cap to `200000000`, mode to
`sequential`, and requested Sessions to `10`.
Use fresh isolated Worker state for each normal/gzip comparison, and run
`local-queue-test-client.mjs` once normally and once with `--gzip`; the two
POSTs must use the same Presentation bytes. Full numbers, setup notes, and
limitations are in the [local implementation plan](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).
The change is test-only: product Sparse stays disabled, APP remains
Complete-only, and Complete v2 / Sparse v3 contracts are unchanged.

## 2026-12-10: canonical R2 archive gzip — local-only

The archive storage codec now supports explicit `identity` or `gzip`
physical objects. Production/default storage remains identity. Archive
catalogs and signed Results retain the canonical uncompressed byte length and
SHA-256; R2 metadata tracks the physical encoding separately. The readback
layer validates the physical object, expands at most 8 MiB, checks the
canonical digest/length, and returns canonical bytes through the later
Archive HTTP path. Legacy unmarked identity objects remain readable.

For one new synthetic `require_info` Presentation and its signed Result,
Miniflare R2 measured:

| Same canonical pair | Presentation | Result | Objects | Total |
|---|---:|---:|---:|---:|
| Identity | 177,131 B | 229,132 B | 2 | 406,263 B |
| Gzip | 29,354 B | 41,915 B | 2 | 71,269 B |

This saves 334,994 B (82.46%) with no extra object. The canonical SHA-256
values were `33807ecef1f207ff7657283b32c6554542bb00b44fe3b87cec92eda632534fcf`
for the Presentation and
`893589b9628038f7728786a6d389c598e2a437b5f6dcdd8409414d3239c5691b` for the
Result. The same bytes were read back through Archive HTTP in both variants;
Result signature, consume receipt, Session binding, and independent
`verify_tlsn_require_info` CLI checks passed. A second valid Session's
Presentation and Result were individually substituted into the first
Session's archive; both were rejected after decompression by the canonical
catalog check. A validly decoded noncanonical replacement and mismatched
Session lookup were also rejected. Same-job redelivery remained idempotent.

`archive-storage.test.mjs` passed 5/5, and the Miniflare Archive HTTP
comparison passed with both cross-Session negatives. Encoding/decoding remains
bounded and fails closed on corruption, truncation, unknown format, and
expansion overflow. These numbers are local Miniflare/Node measurements, not
hosted R2 or Worker-isolate metrics. The prior 177,130 B / 406,262 B
identity-only pair was a different proof and is not part of this comparison.

For the full measurement table and rerun sequence, see the
[R2 archive compression record](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).
The local test path uses `local-queue-test-client.mjs valid` for a first
Session, then `valid-archive` for a second Session with
`FUSOU_LOCAL_ALTERNATE_JOB_ID` set to the first job ID. Product Sparse,
Complete v2 / Sparse v3, APP settings, and production acceptance are
unchanged.

## 2026-12-10 Production Archive readback and Result-reference follow-up — partial

The local normal OIDC/Archive HTTP path passed for a recent small synthetic
Presentation (3,483 B): the actual local DO's `commitVerifiedResult` catalog,
RS256 verification against the pinned synthetic JWKS, R2 restoration, Result
signature and consume-receipt validation, and separate-process CLI
verification all succeeded. Queue redelivery remained idempotent. A new
169,994 B proof attempt with a 120 s deadline ended with
`TLSN proof deadline exceeded`; it did not create a fresh full-size capture
for this DO/OIDC readback. Do not equate the small integration with the
full-size gate.

The preserved full-size pair (177,139 B Presentation; 229,215 B signed
Result) has a prior isolated R2 measurement of 406,354 B identity and
71,364 B gzip (29,346 B + 42,018 B). It is a different pair from the
177,131/229,132 B pair above. Its Result contains one 121 B request range
and one 169,994 B response range. Removing those arrays leaves a 2,254 B
compact JSON payload; `encodeArchiveStorage(..., "gzip")` yields 1,206 B.
With the already measured gzip Presentation, this would be 30,552 B total,
or 40,812 B below the existing gzip pair (57.17%). **This is only an
encoded-size estimate, not a physical R2 write or a verified storage format.**

Exact signed-Result reconstruction from Presentation-derived ranges passed
for the earlier small pair. It has not passed for the full-size pair: its
saved Session was expired, and an independent CLI replay returned
`Notary session context does not match the authorized device challenge`.
The compact payload was not written to R2, and no new result-reference format
was adopted. Keep existing `identity`/`gzip` behavior until a fresh full-size
Session passes DO/OIDC readback, exact Result restoration, signature/receipt
checks, and independent CLI verification through the new format.

The last verified 200 MB study remains the 4 KiB BLAKE3, batch-1,
`MALLOC_TRIM_THRESHOLD_=0` profile: Prover peaks 153,862,144–158,650,368 B,
Notary peaks 148,430,848–150,376,448 B, mean Prover MPC-to-Presentation
21.726 s. The no-trim mean was 16.783 s, so the memory-saving setting did
not improve latency. The persistent Notary's previous sequential
per-exchange range was 18,047–18,675 ms.

The current checkout's release runner build was blocked before any timing
candidate could run. From `packages/FUSOU-PROXY/proxy-https`, this command
failed:

```sh
CARGO_TARGET_DIR=/tmp/fusou-worker-integration/worker-run-v21/proxy-cargo-target \
cargo build --release --locked --features local-test-notary \
  --example separated_mpc_study --bin fusou-local-test-notary
```

The compiler reported inconsistent TLSN `TlsConnection` and attestation
`Extension` types plus a `uuid::Uuid` mismatch in `proxy-https`. The same
errors occurred with `operational-notary,local-test-notary-fault-injection`.
No batch-size-2 result exists; the rejected 8 KiB chunk candidate was not
repeated. After repairing the disposable pinned-lock build, compare batch 1
with batch 2 while keeping 4 KiB ranges, trim enabled, one CPU/no-swap, and
both requested role caps at 200,000,000 B. Preserve the independent CLI
negative checks and report each role's actual cgroup peak.

Current gates: small actual-DO/OIDC integration **passed**; fresh full-size
actual-DO/OIDC integration **not met**; full-size reference-Result R2
write/readback **not met**; per-role 200 MB baseline **previously met**;
latency reduction **not measured**. These local results do not change
product Sparse enablement, APP Complete-only mode, or release acceptance.

## 2026-12-11: updated full-size DO/OIDC and capped Notary results

This update supersedes the current-gate paragraph above; the original timeout,
expired-Session replay, and runner-build failure remain historical.

The fresh 169,994 B synthetic response produced a 177,139 B Presentation and
229,215 B signed Result. The existing `/verify/tlsn` Queue path and actual
local DO `commitVerifiedResult` produced the catalog. Normal Archive HTTP
verified RS256 OIDC against the pinned synthetic JWKS, read both gzip objects
from R2, and returned canonical bytes. The R2-read Presentation passed the
separate `verify_tlsn_require_info` CLI; Result signature, consume receipt,
Session binding, and canonical bytes all matched. Four OIDC negatives and
three Archive negatives were rejected. Queue redelivery returned `ack`, with
zero backlog and no change to the seven R2 objects or catalog.

Same-evidence physical R2 results, sourced from the consumed capture and
measured in isolated local buckets:

| Format | Presentation | Result | Objects / total |
|---|---:|---:|---:|
| Identity | 177,139 B | 229,215 B | 2 / 406,354 B |
| Gzip | 29,345 B | 42,018 B | 2 / 71,363 B |
| Gzip Presentation + Result range reference | 29,345 B | 1,345 B | 2 / 30,690 B |

Gzip saved 334,991 B (82.44%) against identity. A local-only Result reference
restored the exact 229,215 B signed Result from the same Presentation, passed
signature/receipt/Session checks, and passed independent CLI verification.
It saved 40,673 B (56.99%) against gzip and used two PUTs, two GETs, two
HEADs, and one LIST. Restoration/signature checks took 9.46 ms; independent
CLI verification took 151.92 ms. This candidate is **not adopted**: normal
Archive HTTP does not yet support the Presentation-dependent format and
canonical digest restoration. The effective archive formats remain identity
and gzip.

The 4 KiB BLAKE3, batch-1, 4,194,304 B glibc trim candidate completed three
full-size separated trials with both roles capped at 200,000,000 B, one CPU,
and no role swap. Prover phase times were 20.460, 20.271, and 21.563 s;
MPC-start-to-independent-CLI times were 30.765, 30.593, and 31.913 s.
Prover peaks were 160,845,824, 160,956,416, and 159,866,880 B; Notary peaks
were 154,341,376, 155,561,984, and 151,441,408 B. All three Presentations
independently verified. The 20.460 s median is 5.81% faster than the
cap-matched trim-0 median of 21.722 s. A batch-2 trial OOM-killed the Prover
at the 199,999,488 B effective cap during `hash-batch-2` after 4.823 s; it
produced no Presentation and is rejected.

The same candidate then passed through one persistent Notary, with both
Prover and Notary capped at 200,000,000 B:

| Mode | Completed | Elapsed | Maximum MPC overlap | Queue wait | Prover peak | Notary peak |
|---|---:|---:|---:|---:|---:|---:|
| Sequential | 3/3 | 52.736 s | 1 | 0/0/0 ms | 164,638,720 B | 152,539,136 B |
| Concurrent pair queued at MPC limit 1 | 3/3 including primary | 51.885 s | 1 | 0/0/17,292 ms | 163,610,624 B | 153,231,360 B |

All six run-level Presentations passed independent CLI verification. The
queued-pair measurement includes the primary Session plus two simultaneous
load Sessions; the second load exchange waited for the permit. This validates
three candidate-profile Sessions, not a ten-session candidate-profile run.
The earlier 10/10 result used the trim-0 profile and is not relabeled.

The full-size positive path passed, but two separate checks remain unresolved:
the `verify-logs` predicate expects a safely classified WASM failure and
controlled-dispatch observations absent from the positive job, and
reproducible WASM provenance is blocked by unavailable `wasm-opt` 117. The
Worker reported runtime hash
`VsMxOdcJpOq63NrQspG5-x_MFYizcUzFEuDugfnkN44`; this does not establish
reproducible source provenance.

### Rerun

Run the separated candidate with:

```sh
python3 packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/run-separated-mpc-study.py \
  --hash-commit-chunk-bytes 4096 \
  --hash-commit-batch-size 1 \
  --glibc-malloc-trim-threshold 4194304 \
  --prover-memory-cap-bytes 200000000 \
  --notary-memory-cap-bytes 200000000 \
  --timeout-seconds 120
```

For the persistent run, use one primary and two fresh local Worker-issued
Session grants in the private load-pool directory, then run
`run-local-worker-presentation.mjs` with
`FUSOU_LOCAL_MALLOC_TRIM_THRESHOLD=4194304`,
`FUSOU_TEST_PROVER_MEMORY_CAP_BYTES=200000000`, the Notary load mode
(`sequential` or `concurrent-pair`), and the corresponding requested-session
count (`3` or `2`). Both role caps, one-CPU placement, no-swap scopes, and
independent verification are recorded by the runner.

For the real local Worker/DO/OIDC path, use
`local-production-queue-test.mjs archive-readback SESSION_ID`,
`archive-storage-comparison SESSION_ID`, and
`redeliver JOB_ID` after the full-size Queue verification. See the detailed
[implementation record](../../../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
for the role-specific measurements, negative cases, and setup boundaries.

Current gates: fresh full-size actual DO/OIDC/R2/CLI **passed**; same-evidence
gzip R2 comparison **passed**; compact Result reference **exactly restored
locally but not adopted**; 200 MB role caps **passed** for three separated
trials plus sequential and queued three-Session runs; cap-matched MPC median
improved **5.81%**. The 4 MiB candidate was not run for ten sequential
Sessions. Product Sparse remains disabled and APP remains Complete-only.

## 2026-12-11 Result-reference reader and persistent-load update

The Result-reference format now passed through the normal local Worker route,
not only the handler-level comparison: a fresh 169,994 B synthetic chunked
response produced a 177,139 B Complete Presentation, which was accepted by
`/verify/tlsn` (202, then terminal 200/verified). The actual Queue completion
path committed the Result and catalog through the Production Durable Object.
The Archive endpoint used the normal RS256 verifier with a pinned synthetic
JWKS and the actual local DO/R2 bindings. It restored the Result from the
catalog-pinned Presentation and returned the Presentation used by a separate
`verify_tlsn_require_info` CLI.

The canonical Presentation was 177,139 B and the exact signed Result was
229,215 B. Both the Result signature and consume receipt, Session binding,
and independent CLI passed. The result Archive HTTP response was 308,332 B;
observed request times were 83.46 ms and 61.20 ms in two successful reads.
Result-reference readback needed two R2 GETs.

| Same canonical pair | Presentation | Result | Objects | Total |
|---|---:|---:|---:|---:|
| Identity | 177,139 B | 229,215 B | 2 | 406,354 B |
| Gzip | 29,345 B | 42,003 B | 2 | 71,348 B |
| Actual Queue Result-reference | 29,345 B | 1,400 B | 2 | 30,745 B |

The identity and gzip variants were written to isolated comparison buckets
from the consumed capture; the Result-reference measurement is the physical
pair in the actual Queue R2. The reference saves 40,603 B (56.91%) against
the same-evidence gzip baseline. The compressed reference replaces 170,115
decoded disclosure bytes (226,906 JSON bytes) while preserving exact Result
bytes. The local comparison candidate took 278.19 ms total, including 2.85 ms
Presentation gzip, 31.27 ms reference construction+gzip, 16.93 ms R2 PUT,
11.64 ms R2 GET+decode, 137.53 ms independent CLI, and 35.48 ms signature,
receipt, and Session restoration. These are local harness timings, not
Cloudflare isolate timings. Admin-process RSS samples were 371,970,048 B
before and 377,430,016 B after; they are not a Worker-isolate peak.

Four OIDC and three Archive HTTP negative cases passed; a different-Session
Presentation, changed Result signature, and truncated gzip were also rejected.
Redelivery was acknowledged with consumed status and catalog unchanged; R2
object count remained 2, with Result signature, receipt, and independent CLI
still verified. The focused archive/reference tests passed 8/8 and Worker and
coordinator type checks passed.

### Persistent Notary and adjacent gates

The same one-CPU/no-swap, 4 KiB BLAKE3, batch-1,
`MALLOC_TRIM_THRESHOLD_=4194304`, 200,000,000 B/role profile completed ten
full-size Sessions on one long-lived Notary: 10/10 independently verified,
no restart/timeout/OOM, total 176.454 s, exchange median 17.523 s and range
17.209–17.901 s. Prover peak was 165,416,960 B; Notary peak was 154,714,112 B;
Notary idle memory after the final exchange was 20,631,552 B.

The Worker integration used current-source WASM SHA-256 base64url
`qPLUILBzXKcV9BWPXIvWtDpgxdCawGRrC7f-uGCmzC0`, built with wasm-pack 0.15.1,
wasm-bindgen 0.2.128, wasm-opt 133, Rust 1.98.1, and Clang 18.1.3. Local
source/artifact consistency passed with a dirty tree; clean-commit binding is
not established. The saved 806,556 B artifact matched its saved digest but
strict source verification found stale fingerprints for
`verify_tlsn_require_info.rs` and `prover_transport.rs`; its recorded
wasm-opt 117 differs from candidate CI's 133. The original WASM directory was
restored after the integration.

The separate synthetic Queue negative passed `verify-logs` with one actual
delivery, 13 controlled dispatches, terminal `not_verified` at
`wasm_verification`, and no successful Result/archive. Only the submitted
Presentation remained. The safe diagnostic was `unknown`; no specific
subcode is claimed. Three task-created synthetic Auth users and their
device/mapping/nonce/proof/pending rows were deleted and read back absent.

### Reproduction

Reuse a private synthetic 169,994 B HTTP response and keep one
`FUSOU_LOCAL_TEST_QUEUE_STATE_DIRECTORY` from Session issuance through submit.
Issue the Session while that Worker/DO state is running; configure
`result-reference`, restart the Worker with the same persistence directory,
identity file, and `FUSOU_LOCAL_PRESENTATION_FILE`, then run:

```sh
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" \
FUSOU_LOCAL_DEVICE_IDENTITY="$RUN/device-identity.json" \
FUSOU_LOCAL_PRESENTATION_FILE=presentation.bin \
FUSOU_TEST_ORIGIN_RESPONSE_INPUT="$RUN/synthetic-response.http" \
FUSOU_TEST_MALLOC_TRIM_THRESHOLD=4194304 \
node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  prepare-fixture "$SESSION_ID"

# After running submit "$SESSION_ID" and status "$JOB_ID":
node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  archive-readback "$SESSION_ID"
node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  archive-storage-comparison "$SESSION_ID"
node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  redeliver "$JOB_ID"
```

Run the focused checks from the repository root with
`node --experimental-strip-types --test packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/archive-storage.test.mjs packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-archive-storage-comparison.test.mjs`,
then run `corepack pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run typecheck`
and the coordinator's corresponding `typecheck`.

These are local synthetic results. Product storage defaults, existing
archives, APP Complete-only behavior, product Sparse enablement, Stage A/B/C,
and Production acceptance remain unchanged.

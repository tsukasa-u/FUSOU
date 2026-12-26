# First real APP TLSN testplay: current readiness boundary

## 2026-12-26 JST Dedicated raw recorder and MPC follow-up

Real run `1651ced7-04ab-44c8-be1d-1de18a16e616` reached epoch 64 and
returned one verified `require_info` candidate. Before exchange the
capture recorder held 41,672,576 B of Vec capacity. The old recorder's
connection hook retains both directions until the connection ends.
No directional breakdown was recorded for that run. Recorder capacity
and resident memory are distinct measurements.

The raw capture root and the TLSN candidate root have separate writer
paths. Disable the raw client-facing recorder in generated dedicated
testplay profiles. Keep signed TLSN candidate capture required. The
profile validator now rejects a configuration with raw recording on.
The signed transcript, Result and END independent readback use the
TLSN proof and its canonical artifacts. Other profiles continue to use
their configured recorder setting.

For a memory/byte-equality comparison, the release Proxy test
`capture_io::tests::isolated_raw_recorder_memory_fixture_preserves_forwarded_bytes`
forwards 40 MiB across twenty open in-memory duplex connections with raw
recording enabled or disabled. Run each side in a fresh process with
`--exact --nocapture --test-threads=1`, with and without
`FUSOU_TEST_RAW_MEMORY_FIXTURE=record`. Three paired runs had median
maximum RSS of 53,708 KiB with recording and 12,572 KiB without. Vector
capacity was 41,943,040 B with recording and 0 B without. Forwarded bytes
matched in all trials. This comparison isolates the recorder and is not
a measurement of the entire APP.

After initial MPC allocation the real run gained 59,412,480 B of
anonymous RSS through preprocessing. Recorder capacity was unchanged
across this interval. The leader joins key exchange setup, two GHASH
preparations within the record layer, and DEAP VM preprocessing/flush.
These jobs overlap. The new completion checkpoints measure whole-process
RSS and do not divide concurrent memory by owner. Deferred receive
processing allocates for the online receive limit during setup, so
lowering the total permitted response would not directly reduce that
allocation.

The synthetic allocator probe called glibc trim immediately after MPC
setup in three paired trials. It reduced post-setup RSS by 1,110,016 to
1,429,504 B and did not reduce the median proof peak. Keep it test-only.
The 3,072 B commitment comparison reduced median test time from 31.14 s
to 28.03 s, but increased median Prover proof peak from 130,404,352 B to
162,086,912 B. Do not adopt that trade-off in the dedicated profile.

With the new checkpoints in the 2,048 B synthetic baseline, median
anonymous RSS was 9,375,744 B after allocation, 15,753,216 B at the VM
preprocessing completion and 46,256,128 B at VM flush completion.
This localizes the large observed increase to the interval containing
VM flush. Its two VM branches flush OT and commitment state, including
the garbler store and ZK MAC state. Other setup work can overlap in
this interval. The 2,032 B candidate used 127,582,208 B peak versus
130,220,032 B, with median time 31.36 s versus 31.23 s. Keep the 2,048 B
production testplay partition while retaining the test-only comparisons.
The clean build, isolated Auth rules, signed release selection, and
END validation continue to use the normal launch path.

## 2026-12-26 JST APP residency and MPC allocation

The real 26 December run ended normally and read back one candidate, the
authenticated user and registered device, and the persisted HTTP 409 replay
observation. Re-running the independent readback against that run returned
`TESTPLAY_INDEPENDENT_EVIDENCE_READBACK_VERIFIED`.

| Existing real-run snapshot | Total RSS | Anonymous | File-backed | Shared |
| --- | ---: | ---: | ---: | ---: |
| Browser ready | 193,511,424 B | 37,244,928 B | 149,340,160 B | 6,926,336 B |
| Before exchange | 237,899,776 B | 76,390,400 B | 154,583,040 B | 6,926,336 B |
| MPC setup start | 238,960,640 B | 76,664,832 B | 155,369,472 B | 6,926,336 B |
| MPC setup end | 314,494,976 B | 145,842,176 B | 161,726,464 B | 6,926,336 B |

The pre-exchange anonymous increase from browser ready was 39,145,472 B.
No MPC setup had run in that interval. Raw exact-wire recorders retain
request/response buffers through connection close; this is a concrete source
of potentially large APP allocations. The log has no buffer counters or
heap attribution for that interval, so it cannot assign the 39,145,472 B to
the recorder, the ordinary proxy, a particular APP task, or free allocator
pages. The improvement releases unrelated captures at finalization before
cloning any wire data. For relevant captures, it seals and transfers the two
existing buffers to the writer instead of cloning them for a snapshot and
again for the transcript. The manifest, offsets, hashes and exact-wire files
keep the same representation. A one-MiB synthetic recorder case checks buffer
identity, bytes and late-write handling.

MPC setup added 69,177,344 B of anonymous RSS. Its resources include
the DEAP VM, key-exchange/PRF/AES/record allocations, and subsequent
OT and VM preprocessing. These are observations about the code path,
rather than object-by-object heap attribution for the real run. In particular,
the two TLS duplex channels are created in `Prover::connect`, after
that 69,177,344 B was observed. The new `mpc_allocated` and
`prover_stream_allocated` snapshots bracket these steps. APP-side RSS
samples now include the sum of live recorder vector capacities. Capacity
can exceed resident bytes and excludes moved or copied writer buffers.
The diagnostic contains counts and byte sizes, without packet contents or
user/device identifiers.

Process separation would put Notary admission, origin I/O and the
proof continuation in a dedicated Prover in the same isolated network
namespace. The APP still owns PAC and browser response delivery. The
worker would need a release-bound executable, private bounded IPC for the
request/grant, browser response and signed Presentation, and cancellation
that preserves the pre-send/ambiguous-send distinction. The APP would still
check the Presentation/Result and finish the current END evidence checks.
Per-process RSS and aggregate cgroup peak or PSS must be measured
separately. The real APP already used 193.5 MB at READY and 237.9 MB before
exchange, so merely moving the Prover cannot establish an APP or combined
200 MB limit. The synthetic loopback Prover serves as the APP-free
measurement. This change keeps the live process topology in place.

### Same-input proof comparison

Release-profile local loopback test, one logical CPU, separate Notary, same
174,230-byte HTTP response and batch size 1. Run order was 4/2/2/4/4/2 KiB.
The test checks the exact Origin request once, then independently verifies
the signed Complete Presentation, its response digest and all revealed
response bytes. All six runs passed.

| Median across three trials | 4 KiB | 2 KiB |
| --- | ---: | ---: |
| MPC setup end RSS | 61,521,920 B | 61,263,872 B |
| Proof peak RSS | 167,960,576 B | 130,789,376 B |
| Test execution wall time | 25.22 s | 30.92 s |

In the 4 KiB trials, the median anonymous growth from setup start to
the allocation checkpoint was 8,011,776 B. The next step to completed
setup added 36,941,824 B. These process-level deltas show where to
investigate in the isolated Prover. They cannot be applied directly to
the real APP's 69,177,344 B or assigned to individual allocations within
the concurrent preprocessing operations.

The dedicated desktop launcher now selects 2 KiB while retaining the
existing 4 KiB profile outside that launcher. Only the commitment
partition changes. All original wire bytes remain committed and revealed
for verification. The test benefit is 37,171,200 B of peak RSS (22.13%)
with a 5.70 s time increase for this fixture. Smaller chunks add more
commitments. This is a memory/latency trade-off and still requires real
APP measurement. The local synthetic Prover RSS is under 200,000,000 B,
with no claim of a cgroup limit or an APP peak at that threshold.

Reproduce from the candidate root with the locked dependencies installed:

```sh
taskset -c 0 node --experimental-strip-types \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-synthetic-rss.mjs \
  --release --compare-commit-chunk
```

The runner emits per-trial JSON and records test time separately from
compilation. Earlier allocator screening with the previous artifact tried
one arena and fixed mmap thresholds of 16, 32 and 64 KiB. None provided
a material reduction over the existing two-arena profile.

## 2026-12-16 JST リリース切替と検証の再現経路

- 初回・旧承認で使うsource pinと、新しい次epoch承認を分離しました。次epoch承認は現行Manifestと構成、新しいWorkerと構成を署名で結びます。Worker単独の候補証跡を使用する場合は、配備記録とAPP／Notaryの現物・証跡を束ねた別の署名済み構成を検証します。適用前は稼働WorkerとNotary事前検査を再確認します。
- 公開しない `--preview`、候補別の承認保存先、既存Notary登録のまま別候補設定を選べる `--runtime-config` を追加しました。稼働中のc25設定では、epoch 46に対する `CANDIDATE_PREVIEW_NO_PUBLICATION` と `CHECKED_NO_PUBLICATION` が成功しました。
- [リリース切替と再現手順](../FUSOU-TLSN-VERIFICATION-WORKER/docs/testplay-release-verification.md)を追加しました。共通のNode回帰229/229、Coordinatorローカルランタイム76/76、追跡したrelayの半閉じ回帰、Linux名前空間でのダミー4経路と対象外拒否が通過しました。デスクトップランチャーの `--check-host` も通過しました。
- 固定a109の実配備、組み合わせ承認の実署名、次epochの公開、実APP／実ゲームは未実施です。再ビルドしたrelayはテスト専用出力で、実機の承認済みhelperと入れ替えていません。

## 2026-12-14 Fixed a109 cross-revision validation — local status

The selected product remains `a109fd4c26ee83b2d4d9a231c4ccbbb867f859f6`;
the fixed Worker WASM is 805,136 B with SHA-256/base64url
`jIgJtJbtIKg6ib5Ma9KII6XNQj350D589HNiG0lIrNs`. The validation changes are
based on `e5e6d1caa6903c28ac273026fdec886d0c06cde2`; neither the product source
nor the fixed artifact was rewritten.

The generic same-source preflight was run against a separate clean detached
`a109` checkout. It confirmed the product checkout stayed clean, Verifier
`cargo fetch --locked` and the Worker import closure passed, while Proxy Cargo
failed because `examples/separated_mpc_study.rs` is absent. The source Node
suite was 33/36: it detected the missing `archive-result-reference.mjs`
import, the Archive test's unresolved relative import, and the R2 readback
fixture's invalid physical-size value. No GitHub Actions read credential was
available to this command, so same-SHA Hosted CI and actual artifact-byte
readback remain unverified; this preflight is `BLOCKED`, not ready.

The cross-revision inspection independently verified the fixed WASM bytes and
source binding. Product checkout start/end, Verifier Cargo, Worker import
closure, and validation-source Node regressions passed. Worker predeployment
remains `BLOCKED`: the selected product revision has no production Wrangler
config with the required account/domain/bindings, no explicit deployment
target pins were supplied, and the local validation checkout is not a Hosted
workflow checkout. The sample Wrangler config was not used. A separate local
process verified the 7-file blocked evidence transport and returned
`VERIFIED_BLOCKED_REPORT_READBACK`; that is transport integrity only, not
deployable evidence acceptance. The full product release remains blocked by
Proxy Cargo, APP artifact, and Notary evidence.

Local regression results: candidate/preflight, cross-revision attestation,
and Runtime Config tests passed 39/39; Worker source/import-closure CI tests
passed 77/77; APP handoff and Worker-reference compatibility tests passed
57/57. The workflow YAML and dispatch-input validation passed local parsing
and shell checks.

Hosted run [#162](https://github.com/tsukasa-u/FUSOU/actions/runs/49178935637)
for validation source `ba47c62bdbf1429299a1ccdd8ac567a5956a4584` completed
with failure. `node-contract-tests` and `rust-tlsn-preflight` passed; the
Proxy job failed in `Build and verify the normal Notary release candidate`.
Its Notary interop test launched
`notary-operational-preflight.test.mjs`, whose import chain eagerly loaded
`candidate-validation.mjs` and failed with
`ERR_MODULE_NOT_FOUND: Cannot find package 'smol-toml'`. The Proxy job does not
install the root JavaScript dependencies. The attestation module now defers
that validator import until cross-revision config verification actually runs;
the affected Notary and cross-revision Node tests pass 17/17 locally. The
scoped review hook also passed from the linked worktree. The rerun is pending.
The cross-revision job and APP-artifact job were skipped in #162 because this
was a push run, not the manual cross-revision dispatch. The browser workflow
page did not expose a `Run workflow` control after sign-in, so no dispatch or
cross-revision Hosted artifact readback has occurred. The separate Worker WASM
artifact from #162 is built from the validation revision and is not evidence
for the fixed a109 product artifact. No Worker deployment, Runtime Config
publication, Stage update, or Production acceptance update was performed.

## 2026-12-12 Same-evidence Archive use cases and readback optimization — current status

The fixed Worker WASM remains the 805,384 B artifact built from clean commit
`c705fd5af2a1cd89991c69779cc3059486e26a2f`, with
`source_commit_binding=VERIFIED` and SHA-256/base64url
`zA3fr5XiNQpTHHJzzGNiY4zm_X7t-8-6oly6eepA9WM`. The verified toolchain is
Rust 1.98.1, wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, and Clang
18.1.3. The actual Worker startup and all three DO catalogs matched this
digest and source SHA. The latest JavaScript measurement-harness change is
uncommitted and does not change or rebind the WASM artifact.

The real Worker HTTPS listener was measured for three synthetic, chunked
`require_info` profiles, using one fixed Presentation, signed Result, and DO
catalog per profile. Input wire/gzip sizes were repeated 169,966/1,246 B,
structured 169,960/16,209 B, and lower-compressibility 170,012/24,732 B.
All nine profile/use-case JSON artifacts contain six
trials per method (one initial plus five warmed), with the starting method
alternating between paired rounds, for 108/108
successful method trials. Each trial checked raw HTTP bodies, exact canonical
bytes, Result signature, consume receipt, Session/device/challenge binding,
and one independent CLI. The comparison used persistent HTTPS agents per
method; the Worker was not restarted between trials. Worker cold start was
not measured.

| Use case | Profile | HTTP body bytes, canonical → reference | Worker R2 GETs / physical bytes, canonical → reference | First total ms, canonical / reference | Warm median ms, canonical / reference | All-trial max ms, canonical / reference |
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

For both-fetched and no-held cases, each table body total is Presentation plus
Result; the per-request Presentation and Result sizes, expansion sizes,
HTTP/R2 timings, restoration, signature/receipt checks, and CLI durations are
preserved in the trial JSON. The held-Presentation case transfers only Result;
the Presentation was preloaded and verified outside the measured window. All
180 HTTPS responses used gzip and had no `Content-Length` header, so the JSON
records the header comparison as not applicable; wire sizes are measured from
the raw received body, not inferred from a decompressed client value.
The held-Presentation preload duration/HTTP/GET/CLI costs are recorded
separately; its Session/generation/digest binding passed, and four
different-session/generation/digest/bytes variants were rejected.

Method selection is conditional. When both objects are fetched, Result
reference saves 31.46–49.81% of wire bytes and one R2 GET, but canonical gzip
is 19–30 ms faster at the warmed median. With a held Presentation, reference
saves 61.1–92.3% of Result wire bytes and one GET, while canonical is 23–29 ms
faster. Without a held Presentation, reference saves 31.45–49.81%, uses one
fewer GET, and is 38–42 ms faster end-to-end. Use canonical when latency is
the priority for the first two conditions; use explicit Result reference
when transfer/GET cost is more important. Result reference is the measured
winner when the Presentation is not already held. No storage format or product
default is selected automatically.

The implemented local latency optimization starts the single independent CLI
asynchronously and overlaps it with Result retrieval for both-fetched and
held-Presentation trials; the no-held path remains sequential because the CLI
needs the Presentation. Against earlier serial measurements of the same proof
bytes, canonical warmed medians improved by 64.9–81.7 ms in both-fetched and
64.9–73.4 ms in held-Presentation trials. Result-reference changes were small
and inconsistent, and no comparable improvement is claimed for the no-held
path. This is harness-side orchestration, not a deployed product
optimization. The serial baseline is retained at
`/home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-0734`;
Presentation, Result, and catalog digests match the final batch.
`node --check` and the coordinator runtime suite passed 76/76.

The persistent JSONs are in
`/home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-overlap-v2`
(nine artifacts, three profiles × three use cases). Aggregate them with:

```sh
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/aggregate-archive-readback-use-cases.mjs \
  /home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-overlap-v2
```

For the same saved evidence, configure with its existing job/attempt binding,
restart the Worker for the profile, then write each condition to a new JSON
path outside the private run directory:

```sh
export FUSOU_LOCAL_TEST_RUN_DIR="$RUN"
export FUSOU_LOCAL_PRESENTATION_FILE="presentations/$PROFILE/presentation.bin"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  configure-archive-readback "$SESSION_ID" result-reference "$JOB_ID" "$ATTEMPT_ID"
# Restart `serve` after profile configuration.
for CONDITION in both result-with-held-presentation result-without-presentation; do
  node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
    archive-readback "$SESSION_ID" "$CONDITION" "$PROFILE" 6 "$MEASUREMENTS/$PROFILE-$CONDITION.json"
done
```

The aggregator verifies the complete matrix, six trials per method,
candidate/WASM identity, and stable Presentation/Result/catalog digests across
each profile's three use cases. The artifacts passed a privacy scan.
Missing-token, wrong-audience, and unsupported-representation requests
returned no evidence and caused zero R2 GETs; truncated/corrupt gzip and
decompression-limit cases were rejected. Queue redelivery of the
lower-compressibility synthetic job left consumed state, catalog/result
digests, and R2 object count unchanged (6 → 6), with empty backlog and
signature/receipt/CLI rechecked.

These are local measurements, not hosted latency or billing estimates. Product
defaults, Sparse acceptance, Complete v2 / Sparse v3, APP behavior, Stage
A/B/C, and Production acceptance remain unchanged. The earlier three-trial
actual-listener and handler-level records below are historical.

## Historical 2026-12-12 Clean-commit WASM and Archive closeout (ccad15d)

A fresh 169,994 B synthetic, 18-chunk `require_info` response passed the
clean-commit Worker Queue path, the Production Durable Object's
`commitVerifiedResult` catalog, normal RS256 OIDC Archive HTTP, R2 restoration,
Result signature and consume-receipt checks, and a separate
`verify_tlsn_require_info` CLI. The `/verify/tlsn` request returned 202 for
acceptance and later reached terminal `verified`. No raw member ID, token,
private key, or response body was logged.

The Worker WASM was built from clean source commit
`ccad15d70d10f004c90cc21b6b9c8bb231f698b9`; `source_commit_binding=VERIFIED`.
The 801,966 B artifact has SHA-256/base64url
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY`. The build used Rust 1.98.1,
wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, and Clang 18.1.3. Worker
startup reported the same WASM digest, and the actual DO catalog source SHA
matched the clean commit.

The fixed canonical pair was a 177,139 B Presentation
(`oE3kA8Yxt-5wv3dqx9ZJrYMSGbmeDecHSuqnllKplTw`) and a 229,222 B signed Result
(`WPifsnqPvUY-bM_uZ7JONNTfwaKHZeHcKpWNEaz80Q8`). All storage formats below
used those exact bytes:

| Same-evidence R2 format | Presentation object | Result/reference object | Objects | Actual R2 total |
|---|---:|---:|---:|---:|
| Identity | 177,139 B | 229,222 B | 2 | 406,361 B |
| Full Result gzip | 4,986 B | 2,541 B | 2 | 7,527 B |
| Gzip Presentation + Result reference (Queue path) | 4,986 B | 1,410 B | 2 | 6,396 B |
| Raw-deflate Presentation + Result reference (local comparison only) | 4,968 B | 1,410 B | 2 | 6,378 B |

The Queue's gzip-plus-reference objects were read by the normal Archive reader.
The Result was reconstructed only from the catalog-pinned Presentation; the
original Result bytes, signature, receipt, Session/device/challenge binding,
and independent CLI verification all matched. This uses two R2 GETs, one more
than storing the full Result. Raw deflate saves only 18 B (0.28%) relative to
gzip-plus-reference and remains a local comparison candidate, not a product
default.

Normal Archive HTTP measurements used the same evidence and authorization:

| Object | Identity response body | Gzip wire body | Reduction | Identity / gzip readback |
|---|---:|---:|---:|---:|
| Presentation | 238,898 B | 6,947 B | 97.09% | 83.90 / 48.13 ms |
| Result | 308,342 B | 4,986 B | 98.38% | 317.21 / 218.35 ms |

Gzip sizes were captured from raw loopback HTTP; each matched `Content-Length`
and expanded to the same canonical JSON response. Existing clients still get
identity unless they explicitly negotiate gzip. `no-store`, OIDC, grant,
catalog-generation, digest, and response-size checks remain in force. Four
OIDC negatives, three Archive HTTP negatives, corrupt/truncated storage
variants, and Queue redelivery were rejected or acknowledged without changing
the catalog or the two committed objects. Focused archive tests passed 9/9;
Worker and coordinator typechecks and clean-commit provenance verification
passed.

The earlier long-lived Notary result remains the dual-role memory evidence:
10/10 sequential Sessions at 200,000,000 B per role, Prover peak 165,416,960 B,
Notary peak 154,714,112 B, and 17.523 s exchange median. This fresh one-off
fixture used the same 4 KiB BLAKE3 / batch-1 / 4 MiB trim profile and an
explicit 200,000,000 B Notary cap; its 14.778 s exchange is not a new Prover
peak or a repeat of the 10-Session cap test. The earlier `verify-logs` caveat
was superseded by the fixed-artifact rerun in the three-profile follow-up below.

The detailed clean-commit record and rerun commands are at the end of this
file. The earlier pre-clean-commit record below is retained as history.

## Historical 2026-12-12 Three-profile Result-reference HTTP follow-up — handler-level

The fixed 801,966 B WASM
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY` was rerun on a separate
synthetic negative Queue job. Its source artifact was built from clean commit
`ccad15d70d10f004c90cc21b6b9c8bb231f698b9`, and the Queue Worker startup
reported the same digest. `verify-logs` accepted one actual Queue delivery,
13 controlled deliveries for the same job, and a WASM-stage failure:
`failure_stage=wasm_verification`, `failure_code=verifier_failed`,
`diagnostic_code=certificate_path_invalid`, `exception_kind=wasm_string`.
The final DO state was `not_verified`; successful archive object count was
zero, no Result was committed, and the queue backlog was zero. This confirms
the current failure predicate; it is not an APP/prod acceptance signal.

Three fixed-evidence synthetic profiles passed actual Worker Queue
verification, the Production DO catalog, RS256 OIDC Archive HTTP, R2
readback, Result signature/consume receipt/session-device-challenge checks,
and separate-process `verify_tlsn_require_info`. Their R2 and HTTP outcomes:

| Profile | Identity / gzip / Queue reference R2 total | gzip HTTP pair canonical → reference | R2 pair GETs canonical → reference | gzip transfer reduction |
|---|---:|---:|---:|---:|
| repeated | 406,289 / 9,766 / 7,198 B | 17,300 → 11,855 B | 3 → 2 | 31.47% |
| structured | 406,276 / 45,632 / 22,972 B | 63,298 → 32,343 B | 3 → 2 | 48.9% |
| lower-compressibility | 406,396 / 63,991 / 31,896 B | 83,470–83,471 → 41,902–41,903 B | 3 → 2 | 49.8% |

The R2 rows contain two objects with no extra metadata object; each reference
Result is restored from the catalog-pinned Presentation. Per-profile
canonical Result gzip readback median/max was 253.19/261.66 ms,
242.37/244.41 ms, and 244.81/245.40 ms. Explicit-reference response plus
client restore/independent CLI median/max was 198.77/204.81 ms,
199.31/205.75 ms, and 198.57/209.16 ms, respectively. Raw loopback bodies
matched `Content-Length`; the expanded reference JSON was 6,475 B. Timings
are local only.

The opt-in `result_representation: "range-reference"` path reduced the
presentation-plus-Result HTTP body for all three profiles, while preserving
the existing canonical identity/gzip default. Five OIDC and five Archive
HTTP negatives passed, including a gzip-only Result-reference request that
returns 406 with only an error body. Queue redelivery was acked without
changing the DO catalog or R2 object count (9→9); Result signature, receipt,
and independent CLI remained verified. `archive-storage.test.mjs` passed
8/8, Worker typecheck passed, and the updated harness passed `node --check`.

The WASM was not changed by the later uncommitted JavaScript Archive/test
changes; the verified source binding applies to the fixed WASM artifact, not
to the entire current uncommitted tree. The detailed canonical digests,
per-object transfer sizes, first/warm timings, negative cases, and rerun
commands are in the [sparse proof experiment README](./experiments/sparse-proof-study/README.md)
and [implementation plan](../../docs/implementation-plans/tlsn-sparse-first-testplay-follow-up.md).
Synthetic Auth and local test state were cleaned up after the recorded runs.

## 2026-12-12 Actual Worker HTTPS comparison and fixed-WASM `verify-logs`

### Clean-commit provenance

The local candidate code commit is
`c705fd5af2a1cd89991c69779cc3059486e26a2f`, with clean source-tree
provenance. Its Worker artifact is 805,384 B with SHA-256/base64url
`zA3fr5XiNQpTHHJzzGNiY4zm_X7t-8-6oly6eepA9WM`. The verified toolchain is
Rust 1.98.1, wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, and
Clang 18.1.3. The actual Worker startup and each actual Durable Object
catalog matched both this digest and source SHA. The old 801,966 B artifact
from commit `ccad15d70d10f004c90cc21b6b9c8bb231f698b9` is a distinct
historical artifact.

### Same-evidence measurements through the actual Worker listener

Each deterministic synthetic response used HTTP/1.1 chunked framing,
identity content coding, 18 chunks, and no filler. The fixed Presentation and
signed Result for a profile were reused byte-for-byte across the two
readback methods. Measurements used raw HTTPS requests to the actual
Miniflare Worker listener, verified TLS certificate/SNI/Host, the normal
RS256 OIDC verifier and capture grant, and actual Worker R2 operation
instrumentation. They did not call `handleArchiveHttp` directly.

| Profile | Input wire / gzip | Canonical → reference gzip HTTP pair | Reduction | R2 GETs / physical bytes, canonical → reference | Three-trial total median, canonical → reference |
|---|---:|---:|---:|---:|---:|
| repeated | 169,966 / 1,246 B | 17,281 → 11,835 B | 31.50% | 3 → 2 / 12,994 → 7,199 B | 255.086 → 205.542 ms |
| structured | 169,960 / 16,209 B | 63,215 → 32,254 B | 48.98% | 3 → 2 / 44,547 → 22,976 B | 260.581 → 214.639 ms |
| lower-compressibility | 170,012 / 24,732 B | 83,438 → 41,863 B | 49.83% | 3 → 2 / 62,347 → 31,874 B | 257.420 → 219.664 ms |

Each of the three alternating samples per method compared the same
catalog-pinned evidence. Every sample checked the Presentation and restored
Result against canonical length/digest/bytes, verified the Result signature,
consume receipt, Session/device/challenge binding, and ran one independent
`verify_tlsn_require_info` process. The measurement ended only after those
checks and CLI completion. The summary retained here has the three-trial
medians but not the raw initial/warmed values or per-method maximum; the
separate historical handler-level timing table is not a substitute.

The repeated-profile Queue redelivery was acknowledged without changing
consumed state, catalog or Result digests, or R2 object count (5 before and
after). On the actual listener, missing-token, wrong-audience, and unsupported
representation requests returned no evidence and caused zero R2 GETs.
Truncated/corrupt gzip and decompression-limit cases were rejected.

### Measured optimization and validation

`archive-http.mjs` now negotiates the response encoding before catalog/R2
reads. The focused GET-count regression verifies that unsupported encoding
returns 406 with zero R2 GETs (the previous ordering performed a GET before
rejecting it). `archive-http-contract.mjs` now returns the catalog already
validated by the HTTP contract, so the listener harness compares the
validated catalog instead of reparsing or treating an absent helper field as
a mismatch. This did not weaken catalog checks or change canonical defaults.

Worker and coordinator typechecks passed, as did
`node --test packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-archive-storage-comparison.test.mjs`.
The fixed-WASM negative used a separate synthetic Session/job and the
production-default trust path (no synthetic trust root): `verify-logs`
reported one actual Queue delivery, 13 controlled deliveries,
`failure_stage=wasm_verification`, `failure_code=verifier_failed`,
`wasm_call=inspect_alpha15_server_identity`,
`exception_kind=wasm_string`, and
`diagnostic_code=certificate_path_invalid`. The final DO status was
`not_verified`, Result SHA was absent, successful archive object count was
zero, and no success catalog was committed.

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

For each positive profile, use a fresh synthetic identity/Session and the
existing local Queue/DO/OIDC setup. Configure the explicit representation
before restarting the Worker; save the `archive-readback` JSON privately so
the individual trial samples are retained:

```sh
export FUSOU_LOCAL_TEST_RUN_DIR="$RUN"
export FUSOU_LOCAL_DEVICE_IDENTITY="$RUN/identity-$PROFILE.json"
export FUSOU_LOCAL_PRESENTATION_FILE="profiles/$PROFILE/presentation.bin"
export FUSOU_TEST_ORIGIN_RESPONSE_INPUT="synthetic-inputs/response-$PROFILE.http"
node --experimental-strip-types packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs prepare-user
node --experimental-strip-types packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs issue-session
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs configure-archive-readback "$SESSION_ID" result-reference
# Restart `serve` after per-Session configuration, then:
FUSOU_TEST_MALLOC_TRIM_THRESHOLD=4194304 node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs prepare-fixture "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs submit "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs status "$JOB_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs archive-readback "$SESSION_ID" | tee "$RUN/archive-readback-$PROFILE.json"
```

For the separate WASM-stage failure, omit `configure-archive-readback` so
the local-CA Presentation is rejected by the production-default trust path.
Start `serve` with
`FUSOU_LOCAL_PRODUCTION_QUEUE_LEASE_BARRIER=true`, submit the separate
synthetic job, then run `mismatches "$JOB_ID" processing`,
`mismatches "$JOB_ID" lease`, `status "$JOB_ID"`, and `verify-logs "$JOB_ID"`.
Never commit the private run directory, Auth credentials, JWTs, or
Presentations.

All evidence is synthetic/local. Complete v2, Sparse v3, APP behavior,
product archive defaults, Stage A/B/C, and Production acceptance remain
unchanged.

## Historical 2026-12-12 pre-clean-commit Archive measurements

A 169,994 B synthetic chunked response (18 chunks) passed the Worker
`/verify/tlsn` Queue path, the Production Durable Object
`commitVerifiedResult` catalog, RS256 OIDC authorization, Archive readback,
Result signature and consume-receipt checks, and separate-process
`verify_tlsn_require_info` verification. R2 returned the exact 177,139 B
Presentation (SHA-256/base64url
`SZXeXfok8f83R6g15MMOS2w7LbSs6f_tG8IfIxJZOt8`) and 229,222 B signed Result
(SHA-256/base64url `ULub2vzS0-KKlyyUONGdhn0NB6NWr-v9zNOLNKWb6_M`).
The member ID was compared internally and was not logged.

| Same canonical evidence / storage format | Presentation object | Result or reference object | Objects | Total R2 |
|---|---:|---:|---:|---:|
| Identity | 177,139 B | 229,222 B | 2 | 406,361 B |
| Gzip full Result | 4,978 B | 2,541 B | 2 | 7,519 B |
| Gzip Presentation + Result reference | 4,978 B | 1,411 B | 2 | 6,389 B |
| Raw-deflate Presentation + Result reference (local candidate) | 4,960 B | 1,411 B | 2 | 6,371 B |

The local candidate saves 18 B (0.28%) over gzip Presentation plus the same
Result reference, with no extra R2 object or readback GET. The selected
Result-reference pair is 1,148 B (15.27%) below the full-Result gzip pair;
that larger difference is primarily the reference format, not a Presentation
codec gain. Both the exact Result bytes and its signature, consume receipt,
Session/device/challenge binding, and independent CLI verification passed.
Reading the Result reference requires two R2 GETs (one additional GET versus
a full Result object).

The Archive response body was also measured without client auto-decompression:
the compressed entity traveled over a raw loopback HTTP socket and its
`Content-Length` equaled the received body length. Presentation was
238,898 B identity / 6,941 B gzip (97.09% smaller); Result was 308,342 B
identity / 4,981 B gzip (98.38% smaller). Expanded gzip bodies verified
against the same catalog and canonical objects. Identity requests used the
actual Miniflare Worker route; Miniflare transparently expands gzip, so the
encoded-body measurement uses the same Archive handler on the local loopback
adapter with the real local DO/R2 bindings and pinned OIDC verifier. These
are entity-body lengths, not TLS or packet overhead.

Archive readback times were 60.98 ms / 34.85 ms for Presentation identity /
gzip and 264.20 ms / 195.58 ms for Result identity / gzip. In the isolated
R2 comparison, gzip Presentation encode took 0.78 ms and raw-deflate encode
0.84 ms; Result-reference construction plus gzip took 23.36 ms. The candidate
used 12.97 ms / 11.99 ms for PUT and
11.29 ms / 14.64 ms for GET+decode (gzip / raw-deflate Presentation).
Separate CLI verification took about 124 ms and signature/receipt/Session
restoration about 28–29 ms. Coordinator-process RSS samples were
402,321,408 B before and 390,721,536 B after; peak RSS and Worker isolate
memory were not measured.

Four OIDC and three Archive HTTP negative cases passed; changed catalog
digests, signature tampering, truncated gzip, and unacceptable encodings were
rejected. Queue redelivery was acknowledged without changing the catalog or
R2 object count (2 before and after). Focused archive regressions passed 9/9,
and Worker/coordinator type checks passed.

The 4 KiB BLAKE3 / batch-1 /
`MALLOC_TRIM_THRESHOLD_=4194304` profile completed ten full-size synthetic
Sessions on one long-lived Notary under one logical CPU, no swap, and
200,000,000 B caps for both Prover and Notary: 10/10 independently verified.
Peak memory was 165,416,960 B for Prover and 154,714,112 B for Notary; the
exchange-time median was 17.523 s. `verify-logs` passed for a separate
negative Queue job with rejection during WASM verification and no successful
Result; failure classification remains `unknown`.

The Queue run used the local WASM digest
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY` (801,966 B). A final
clean-commit build and source binding for the candidate implementation are
**pending**; the earlier dirty-tree consistency check is not a substitute.
The older saved artifact's wasm-opt 117 and candidate CI's wasm-opt 133
remain distinct.

| Requirement | Current result |
|---|---|
| Queue/DO/OIDC Archive readback and independent CLI | **Met locally with synthetic data** |
| Same-evidence R2 comparison | **Met: 406,361 B identity; 7,519 B full gzip; 6,371 B Result-reference candidate** |
| Archive HTTP gzip entity size | **Met: 6,941 B Presentation; 4,981 B Result; raw loopback Content-Length matched** |
| Long-lived Notary under per-role 200,000,000 B caps | **Met: 10/10 Sessions** |
| Queue negative and `verify-logs` | **Met; WASM-stage rejection, safe diagnostic `unknown`** |
| Clean-commit WASM source binding | **Pending; final build remains to be run** |

These are local synthetic results. Product Sparse remains disabled, APP
remains Complete-only, and Complete v2 / Sparse v3, Stage A/B/C, Production
acceptance, and production archive settings remain unchanged. See the
[implementation plan](../../docs/implementation-plans/tlsn-sparse-first-testplay-follow-up.md),
[detailed local verification record](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md),
and [experiment rerun record](experiments/sparse-proof-study/README.md).

## Historical 2026-12-11 Result-reference reader and verification closeout

## Historical 2026-12-10 DO/OIDC readback, Result compaction, and MPC latency — partial

The actual local DO catalog plus normal RS256 OIDC Archive HTTP path passed
for a small 3,483 B synthetic Presentation, including R2 readback, Result
signature/consume-receipt checks, separate-process CLI verification, and
idempotent Queue redelivery. A fresh 169,994 B proof attempt timed out with
`TLSN proof deadline exceeded`; full-size DO/OIDC readback is therefore not
passed.

The existing full-size R2 pair measured 406,354 B identity and 71,364 B
gzip. Its signed Result contains 169,994 B of response disclosure ranges.
Removing the request/response range arrays leaves a 2,254 B compact JSON
payload that encodes to 1,206 B with the existing gzip codec. Combined with
the 29,346 B gzip Presentation, this estimates 30,552 B total (40,812 B,
57.17% below existing gzip), but no compact object was written to R2 and
full-size signature-preserving restoration was not verified. A full-size
CLI replay failed with `Notary session context does not match the authorized
device challenge`; its saved Session was expired. Keep the existing identity
and gzip formats; do not treat this estimate as a storage saving.

The previously verified 200 MB MPC profile remains 4 KiB BLAKE3 ranges,
batch size 1, and study-only `MALLOC_TRIM_THRESHOLD_=0`: Prover peak
153,862,144–158,650,368 B; Notary peak 148,430,848–150,376,448 B; mean
Prover MPC-to-Presentation 21.726 s. The no-trim baseline averaged 16.783 s,
so no speedup is established. The current separated-runner build failed on
TLSN `TlsConnection`/`Extension` and `uuid::Uuid` type mismatches before a
batch-size-2 candidate could be measured.

| Requirement | Readiness |
|---|---|
| Actual DO/OIDC + full-size fresh Presentation + R2 + independent CLI | **Not met** |
| Compact Result exact restoration and physical R2 comparison | **Not met; estimate only** |
| Prover and Notary <= 200,000,000 B | **Previously met for synthetic batch-1 profile** |
| MPC latency improvement under those caps | **Not measured** |

These are local synthetic results. Product Sparse remains disabled, APP
remains Complete-only, and Complete v2 / Sparse v3, Stage A/B/C, and
Production acceptance are unchanged. See the [implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment rerun record](experiments/sparse-proof-study/README.md).

## 2026-12-10 Canonical R2 archive compression — local-only

The local test-role R2 archive now stores Presentation and signed Result
objects as bounded gzip when the comparison harness explicitly requests it;
the Worker default remains identity. The canonical catalog digest/length,
Result signature, and consume receipt still cover the uncompressed bytes.
R2 physical metadata is separate, and later Archive HTTP reads restore and
return the canonical bytes. Legacy identity objects remain readable.

For one fixed synthetic Session pair, real Miniflare R2 object sizes were:

| Format | Presentation | Result | Objects / total |
|---|---:|---:|---:|
| Identity | 177,131 B | 229,132 B | 2 / 406,263 B |
| Gzip | 29,354 B | 41,915 B | 2 / 71,269 B |

The reduction was 334,994 B (82.46%). Both forms restored byte-for-byte to
Presentation SHA-256
`33807ecef1f207ff7657283b32c6554542bb00b44fe3b87cec92eda632534fcf` and
Result SHA-256
`893589b9628038f7728786a6d389c598e2a437b5f6dcdd8409414d3239c5691b`.
Archive HTTP returned the restored bytes; Result signature, consume receipt,
Session, and independent CLI verification passed for each format.
A separately verified valid Session's Presentation and Result each failed
when substituted into the current archive. Noncanonical decoded bytes and a
mismatched Session lookup were rejected, and duplicate Queue redelivery did
not add or change stored objects.

Codec tests passed 5/5; the local R2/Archive HTTP comparison and Worker and
coordinator typechecks passed. The measured R2 save plus immediate readback
was 83.339 ms identity / 75.231 ms gzip; later Archive HTTP readback of both
objects was 90.618 ms / 83.079 ms. These are local Miniflare/Node timings.
Worker-isolate memory and hosted R2 behavior remain unmeasured. This is
synthetic, test-only work: product Sparse remains disabled, APP remains
Complete-only, and Complete v2 / Sparse v3, Stage A/B/C, and Production
acceptance are unchanged. See the [implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment rerun record](experiments/sparse-proof-study/README.md).

## 2026-12-10 Local Worker/R2 and persistent Notary follow-up — test-only

The 169,994 B synthetic `require_info` flow now also passed the existing local
Verification Worker/Queue/R2 path. The same 177,130 B Presentation was
submitted as normal JSON/base64url and through a test-only gzip endpoint.
Both submissions reached terminal verified status, passed Result signature
and consume-receipt checks, and read back the exact Presentation bytes from
R2 for independent CLI verification against the expected Session/member.
Normal POST was 236,594 B; gzip POST was 42,672 B (81.96% smaller). R2 was
two objects totaling 406,262 B in both cases; only request transport was
compressed. Corrupt/truncated gzip returned 400, expansion over 12 MiB
returned 413, and neither created a job. A corrupted Presentation failed
without a successful Result/archive.

One persistent Notary completed 10/10 sequential Sessions with independent
verification in 184,781.8 ms total. With the Prover and Notary each capped at
200,000,000 B, their peaks were 156,917,760 B and 150,237,184 B,
respectively. Notary memory after each Session returned to sampled
12.6–16.8 MB idle. A two-grant queued test also completed both Presentations
through one Notary: the new single-permit MPC gate held observed concurrency
to 1, with a 17,793 ms wait for the second slot and a Notary peak of
148,357,120 B. The queued-pair run used a 400,000,000 B Prover diagnostic
cap, so it does not demonstrate a 200 MB Prover aggregate cap with
concurrent clients. An earlier ungated pair failed at `TLSN prove failed`;
no reliable Notary peak was captured, so this is not classified as a
confirmed Notary OOM.

The gzip reduction is POST-only: local R2 still stores the raw Presentation
and Result. Worker-isolate memory was not measured. These synthetic local
checks do not validate hosted deployment, real game-server traffic, or
production acceptance. Product Sparse remains disabled, APP remains
Complete-only, and Complete v2 / Sparse v3, Stage A/B/C, and Production
acceptance are unchanged. See the [implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment rerun record](experiments/sparse-proof-study/README.md) for
measurements, setup, and commands.

## 2026-12-10 Synthetic `require_info` Prover/Notary memory — local pass

The separated local runner completed three 169,994 B synthetic
`require_info` trials (169,500 B JSON, 18 HTTP chunks) with Prover and Notary
each capped at an effective 199,999,488 B, one CPU (`CPUQuota=100%`,
affinity CPU 0), and no swap in either role cgroup. With 4 KiB sequential
BLAKE3 hash-commit batches and study-only glibc `MALLOC_TRIM_THRESHOLD_=0`,
Prover cgroup peaks were 153,862,144–158,650,368 B and Notary peaks were
148,430,848–150,376,448 B. All three generated a Presentation and passed
separate-process CLI verification of the synthetic member ID and Session.

Against three matched no-trim runs at 300 MB caps, mean Prover peak decreased
33.53% (233,887,061 to 155,475,968 B) and mean Notary peak decreased 30.28%
(214,463,829 to 149,528,576 B). The mean full-run bound, which includes
positive independent verification and all negative cases, increased from
26.964 s to 32.178 s; both are below 120 s. Each tuned trial rejected
Presentation tampering, wrong Session/device/challenge values, duplicate
target keys, truncation, and malformed chunk framing. The 8 KiB profile
failed in hash batch 0 under the 200 MB caps and produced no Presentation.
The result supports only this synthetic local TLSN flow; Worker/R2, APP,
real game traffic, and production readiness remain untested. The trim setting
is test-only and does not alter product defaults.

Full per-run cgroup/RSS data, phase sampling, timeout diagnosis, failed
candidate details, and reproducible commands are recorded in the
[implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment README](experiments/sparse-proof-study/README.md).

## 2026-12-10 Authenticated battle-rank Complete intake — local-only

The test-only `fusou-sortie-battleresult-complete-local-v1` path independently
verifies a complete TLSN Presentation, validates the synthetic
`api_req_sortie/battleresult` request/response, extracts the unique string
`api_win_rank`, and accepts only a matching submitted value. Four targeted
Rust regressions passed. Three 169,994-byte synthetic-response runs passed
local Worker verification, Result-signature verification, exact-byte R2
readback, and separate-process re-verification. Five modified/mismatched
inputs were rejected before archive writes; replay did not add R2 records.

The full one-CPU command wall was 53.26–63.11 s (including negative cases and
readback), TLSN commitment generation was 50.742–60.287 s, and Worker
verify/archive was 28.10–33.34 ms. Worker POST bodies were 1,952–1,958 B;
evidence, record, and signed Result totaled 3,131–3,137 B in local R2.
Combined MPC cgroup peak was 10,449,297,408–10,489,229,312 B with no OOM.
An isolated local Miniflare run peaked at 220,889,088 B; isolate memory was
not measured.

This is a Complete-disclosure synthetic experiment, not Sparse evidence or
production acceptance. Its repeating ASCII padding makes gzip unusually
effective, and its minimal JSON-equivalent baseline is only 2,646–2,714 B;
the separate 38,514 B Complete reference is not the same fixture. No
`require_info` account binding, game-session binding, real game traffic, APP
or production Worker integration was tested. APP remains Complete-only;
product Sparse, Complete v2 / Sparse v3, Stage A/B/C, and Production
acceptance remain unchanged. Details and rerun commands are in the
[local implementation record](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment README](experiments/sparse-proof-study/README.md).

## 2026-12-10 Two-block RISC Zero state handoff — partial local experiment

A test-only two-block guest and receipt aggregator are implemented, with
incremental SHA-256 and HTTP framing state linked across raw-wire ranges.
The first child proof for synthetic connection A (1,024 B response) was
generated and separately verified; its 271,110 B receipt verified in 13 ms
and was rejected under connection B's public context. Host tests passed
5/5, and the block, aggregate, and monolithic control guests compiled.

The resumed one-CPU run was still proving block 1 after at least 1,045.9 CPU
seconds; observed cgroup peak was 9,633,746,944 B under a 10 GiB/no-swap cap.
No block-1 receipt, final aggregate/compressed proof, connection-B proof,
Worker POST, Result, or R2 write/readback exists. This does not establish
independent verification of the full response or extracted value. The
169,994 B / 120 s / 38,514 B objectives remain unmet. Do not scale this
RISC Zero candidate or enable Sparse. APP remains Complete-only; Complete
v2, Sparse v3, Stage A/B/C, and Production acceptance remain unchanged. See
the [local implementation record](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [prototype results](experiments/sparse-proof-study/README.md).

## 2026-12-10 Fixed-width raw-wire micro-spans — local experiment only

The bounded token-span candidate now uses a profiled maximum span width and
preserves circuit checks for authenticated framing, raw-wire positions,
payload coverage, JSON state transitions, and target-key uniqueness. At
2 / 4 KiB, parser-only gates were 1,470,919 / 2,954,247 and Nargo compile
peaks were 2,644,275,200 / 5,103,661,056 B: 1.16% / 2.52% fewer gates and
5.40% / 7.49% lower compile peaks than `split + packed`. Gate growth from
2 to 4 KiB improved by only 3.83%.

A signed 4 KiB proof was generated and separately verified (3,218,732 full
circuit gates, 14,656 B proof, 92.67 s proof-command wall, 9,634,406,400 B
cgroup peak). At 512 B, two signed connections with the same member ID were
independently verified and cross-swapped proofs rejected in both directions;
the profile passed eight positive and 18 negative cases. These are local
proof results, not an MPC-to-Worker trial. The 512-span/9-byte profile cannot
represent 169,994 B, and its packet-shaped bytes are not a Worker POST.
No Worker/executor, signed Result, R2 write/readback, or full-size proof was
performed.

The 169,994 B / 120 s / 38,514 B objectives remain unmet. APP remains
Complete-only, product Sparse remains disabled, and Complete v2 / Sparse v3,
Stage A/B/C, and Production acceptance remain unchanged. The next candidate
must eliminate the fixed span-capacity bottleneck before scaling. See the
[implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment results](experiments/sparse-proof-study/README.md).

## 2026-12-09 Hinted string-span parser — local experiment only

The test-only hinted string-span parser was rejected after same-profile
parser-only measurements: it added 9.57% gates at 2 KiB and 9.60% at 4 KiB
versus `split + packed`, with higher compile peaks at both sizes. Signed
synthetic 4 KiB parser diagnostics accepted a value string spanning chunk
boundaries and rejected misaligned hints and existing JSON/framing negatives.
No hinted full proof, independent verification, Worker/executor POST, Result,
or R2 operation was performed. The 169,994 B / 120 s / 38,514 B objectives
remain unmet.

This experiment does not change readiness: APP remains Complete-only, product
Sparse remains disabled, and Complete v2 / Sparse v3, Stage A/B/C, and
Production acceptance remain unchanged. The maximum newly independently
verified size is still the existing 4 KiB `split + packed` proof. See the
[implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment results](experiments/sparse-proof-study/README.md).

## 2026-12-09 Packed framing-split proof follow-up — local only

The new packed framing-split profile passed full 4 KiB signed semantic proofs
for two connections with the same member ID. Both fixed-key proofs were
14,656 B, verified separately against their matching Presentation/context,
and rejected cross-connection swaps in both directions. Proof-command wall
was 93.44 / 91.96 s and cgroup peak was 9,701,384,192 /
9,764,040,704 B. Full-circuit gates fell 5.41% from the packed-prefix
baseline, but proof size stayed the same and this is not an MPC-to-Worker
measurement.

The test-only four-byte string-span parser did not improve the profile:
2 KiB gates rose 5.11%, preparation peaked at 7,168,974,848 B, and the 4 KiB
WASM compiler trapped without producing gates or a key. No Worker/executor,
Result, R2, or 169,994-byte proof run was done. The experimental packet is
not a Worker request format and was larger than the same small fixtures'
Complete-shaped gzip bodies. The maximum newly independently verified size
remains 4 KiB; the 120 s and 38,514 B goals are unmet.

APP remains Complete-only, product Sparse remains disabled, and Complete v2
/ Sparse v3, Stage A/B/C, and Production acceptance remain unchanged. See
the [implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment results](experiments/sparse-proof-study/README.md).

## 2026-12-09 Framing-split parser follow-up — local only

The new in-circuit framing mask plus JSON pass reduced same-condition parser
gates by 4.3% at 2/4 KiB; the dyadic boundaries did not change. Fixed-key
2 KiB A/B proofs and one 4 KiB signed proof passed separate-process
verification. The 2 KiB same-member A/B proof swaps were rejected both ways.
The 4 KiB proof was 14,656 B and took 103.79 s wall with 10,963,734,528 B
cgroup peak; this is proof-only, not MPC-to-Worker time. Its experimental
packet was larger than the same fixture's Complete-shaped POST.

The 9,216 B split parser compile was OOM-killed under the 12 GiB no-swap cap
after 293.043 cgroup CPU seconds; no peak or gate measurement was retained.
No 169,994 B proof, Worker POST, executor result, R2 record, or same-trial
MPC-to-Worker measurement exists for this profile. It is not advanced to
integration; the final timing/transfer targets remain unmet. APP remains
Complete-only, product Sparse remains disabled, and Complete v2 / Sparse v3,
Stage A/B/C, and Production acceptance remain unchanged. See the
[implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
and [experiment results](experiments/sparse-proof-study/README.md).

## 2026-12-09 Direct UltraHonk semantic proof follow-up — local only

New fixed-key UltraHonk proofs from signed synthetic contexts passed separate
verification at 2 KiB (A/B: 74.665/74.027 s, 14,656 B each) and 4 KiB
(105.614 s, 14,656 B). The 4 KiB proof peaked at 12,288,221,184 B under a
12 GiB cap. A/B contexts had the same member ID but different opaque values,
key order, and chunk boundaries; cross-connection proof swaps were rejected.
Four 4 KiB positive parser variants passed and 13 negative cases were
rejected.

This does not meet the full-size goal. The 4 KiB experimental packet was
larger than same-fixture Complete gzip, the 9,216 B parser-only compile
already peaked at 12,383,027,200 B, and no 169,994 B proof, Worker POST,
R2 record, or same-trial MPC-to-Worker measurement was made. Do not equate
the experiment packet with a production Worker request. The candidate is
not advanced to Worker/R2 integration; a structural reduction is required
before scaling. APP remains Complete-only, product Sparse disabled, and
Complete v2 / Sparse v3, Stage A/B/C, and Production acceptance remain
unchanged. See the [Noir study](experiments/sparse-proof-study/dictionary/README.md),
[backend summary](experiments/sparse-proof-study/README.md), and
[detailed measurements and rerun instructions](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 short-member parser proof-time follow-up — test-only

On the same signed 169,994-byte synthetic response, the short-integer parser
fast path reduced guest execution from 4,721,424 to 3,107,008 cycles and
segments from six to four. This did not translate into a faster small
Composite proof: the 1,024-byte fixture took 254.516 s baseline and 256.404 s
patched, with equal 257,400-byte proofs. Both were independently verified
against the signed public context, and changed context/journal/Image ID were
rejected.

The optimized full-size Composite prover was still CPU-bound when stopped
after 1,078.769 s on one CPU. Its cgroup peak was 9,841,274,880 B (12 GiB
limit, no swap, no OOM); it produced no receipt. Therefore this Image ID has
no full-size independent proof verification, Worker POST, R2 result, or
same-trial end-to-end measurement. The previously measured 1,956-byte
Groth16 POST and 2,192-byte R2 record belong to a different Image ID.

Direct Composite-to-Groth16 mode builds but was not executed because the
exact pinned prover image was absent locally; no pull or external run was
made. The direct SDK call does not remove its recursive conversion stages.
No new Worker/R2 integration or product setting was attempted. APP remains
Complete-only, product Sparse stays disabled, and Complete v2, Sparse v3,
Stage A/B/C, and Production acceptance remain unchanged. See the
[structured study](experiments/sparse-proof-study/structured/README.md),
[Groth16 wrapping study](experiments/sparse-proof-study/groth16-wrap/README.md),
[full experiment summary](experiments/sparse-proof-study/README.md), and
[detailed measurements and rerun notes](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 String-first parser restructuring — rejected

The 4 KiB parse-only `JSON_STATE_LAYOUT=string-first` candidate increased
gates from 3,219,178 to 3,315,428 (+2.99%) and cgroup compile peak from
5,888,114,688 B to 6,120,091,648 B (+3.94%); both remain at the same
4,194,304 dyadic boundary. It compiled under a one-CPU, 12 GiB no-swap cap
without OOM. Native Nargo solved 3/3 positive parser fixtures and rejected
3/3 negatives, but this was not a TLS-bound proof. Do not scale it to 9 KiB
or generate a fixed key.

An existing separate RISC Zero small semantic proof used a 1,024-byte
synthetic response and produced a 1,915-byte Groth16 receipt, independently
verified in another process with changed public context rejected. This does
not meet the full-size timing/transfer goal; the previously measured full-size
semantic backend remains too slow. No new proof, Worker/R2 trial, or product
configuration change was made. APP remains Complete-only and product Sparse
remains disabled; Complete v2, Sparse v3, production settings, Stage A/B/C,
and Production acceptance remain unchanged. See the
[experiment README](experiments/sparse-proof-study/README.md) and
[detailed results and rerun steps](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 Normalized parser scaling check — no new proof profile

The 4 KiB parse-only circuit was remeasured with the 9 KiB profile's
512-byte chunk ceiling and otherwise matching parser options. It used
3,219,178 gates / 4,194,304 dyadic and 5,888,114,688 B cgroup peak;
the 9,216-byte / 8,192-byte-body circuit used 7,315,818 / 8,388,608 gates
and 12,383,027,200 B. Increasing response size 2.25x raised parser gates
2.27x and compile memory 2.10x. The 9 KiB compile nearly filled the 12 GiB
no-swap bound, so no 9 KiB full circuit/key/proof or Worker/R2 trial was
attempted.

The new word-unpacked byte-access diagnostic had the same 4 KiB gate count
and a 3.21% higher cgroup peak than per-byte access; it is not selected for
proof generation. Its native parser cases accepted 3/3 and rejected 3/3,
but do not establish TLS commitment binding. The previously completed
4 KiB packed-prefix proof remains a separate profile; no new
MPC-to-Worker measurement was made. Existing full-size semantic Jolt evidence
(349.526 s, 92,477 B, independent verification) remains above both final
targets and was not rerun. Keep APP Complete-only and product Sparse
disabled; Complete v2, Sparse v3, production settings, Stage A/B/C, and
Production acceptance remain unchanged. See the [experiment README](experiments/sparse-proof-study/README.md)
and [detailed measurements and rerun steps](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 8 KiB parser scale — local diagnostic only

Packing the `svdata=` prefix reduced the 4 KiB parse-only circuit by 13.60%
and the full circuit by 12.69%; the resulting 3,483,663-gate profile
generated 14,656-byte proofs that passed separate-process verification for
two synthetic TLS connections, with cross-connection swaps rejected.

For the distinct 9,216-byte / 18-chunk profile, native Nargo accepted three
parser-only synthetic fixtures (8,192-byte bodies with different key order
and chunking, plus a 68-byte body under a 9,046-byte header) and rejected
duplicate target keys, a changed `svdata=` prefix, and a malformed chunk
terminator. The 9,216-byte parse-only circuit is 7,315,818 gates /
8,388,608 dyadic; its compile peaked at 12,383,027,200 B under a 12 GiB
no-swap limit. Noir WASM diagnostics trap, and the native witnesses do not
check an authenticated TLS commitment or constitute proofs. No full 9 KiB
proof, Worker/R2 integration, or 169,994-byte measurement was produced.

The parser cost remains input-size dependent and nearly consumes the compile
memory bound; this is not evidence that the full circuit scales to game-sized
responses. The 169,994-byte 120-second and 38,514-byte POST targets remain
unmet. Keep APP Complete-only and product Sparse disabled; Complete v2,
Sparse v3, production settings, Stage A/B/C, and Production acceptance remain
unchanged. See the [experiment README](experiments/sparse-proof-study/README.md)
and [detailed results and rerun steps](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 Long-JSON 4 KiB proof and local Worker/R2 — test-only

A separate fixed-key 4,096-byte Field-key profile accepts an open HTTP
field-value header, 18 non-empty chunks of up to 256 B, and printable-ASCII
JSON strings bounded by the authenticated response length. It does not fix
undisclosed JSON values to a template; unrelated values can vary as printable
strings or unsigned integers of at most eight digits. A 3,600-byte JSON body
and contrasting 68-byte body both proved under the same key. The long-JSON
circuit has 3,990,082 gates / 4,194,304 dyadic, 117,270 fewer gates than the
previous 4-KiB profile. Native Nargo parse-only sizing was 3,725,597 gates,
showing that parsing/framing remains the dominant cost. Its one-CPU native
compile took 3:49.73 and peaked at 6,303,936 KiB process RSS (cgroup peak
unavailable).
The same-key positive cases accepted changed header values, shorter valid
JSON, a long unrelated key/value, and a nine-property root object; duplicate
target keys, wrong hierarchy/types, modified values, malformed chunk framing,
and stale request/member commitments were rejected.

A fresh synthetic 4-KiB MPC → proof → Worker trial reached first Worker
success in 111,202 ms (proof process 108.06 s, maximum RSS 4,712,708 KiB).
The completed proof scope did not retain a cgroup memory peak.
Local Worker/executor/R2 accepted 2 jobs and rejected 13 fault cases; Result
signatures, R2 exact-byte readback, separate-process verification,
idempotency, and both directions of same-ID cross-connection proof swapping
were checked. Executor cgroup peak was 46,940,160 B under the effective
249,999,360-B cap. The executor received no original wire, blinder, or
Presentation.

At 4 KiB the Sparse POST was 17,089 / 17,090 B (gzip 12,358 / 12,360 B),
while the paired Complete POST was 8,534 / 8,536 B (gzip 1,548 / 1,443 B).
R2 input plus signed Result was 17,982 / 17,983 B per job. Thus this remains
an integration proof, not a transfer-size saving. The 111,202-ms result is
for 4 KiB only; the 169,994-byte 120-second and 38,514-byte Complete targets
remain unmet/unverified. Hosted Workers, hosted Trigger.dev, and isolate
memory remain unmeasured. Keep APP Complete-only and product Sparse disabled;
Complete v2, Sparse v3, production settings, Stage A/B/C, and Production
acceptance remain unchanged. See the [experiment README](experiments/sparse-proof-study/README.md)
and [detailed results and rerun steps](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-09 Generic-header 4 KiB and multi-position request experiments — test-only

A distinct Field-key `compact-flags` profile reduced the generic-header
4,096-byte full circuit to 4,107,352 gates / 4,194,304 dyadic, below the
previous 4,221,623-gate boundary. Independently signed long-header and
long-JSON-body fixtures each produced a fixed-key 14,656-byte proof and
passed separate-process verification. Proving took 79.28–80.62 s; cgroup
peaks were 12.21–12.40 GB under a 12-GiB cap, with no OOM. The long-body
semantic/framing rejection suite passed, and proof exchange between the two
connections failed in both directions.

A separate 512-byte profile permits only request ranges `[800,816)` and
`[896,939)` to vary. Two fresh signed request variants proved and verified
under both the 12-block-midstate key and the no-midstate key. The midstate
profile measured 482,268 gates / 524,288 dyadic and 10.76–10.89 s prove time;
without it the result was 529,623 / 1,048,576 and 16.51–16.53 s. All proofs
were 14,656 B. Both range mutations with stale commitments, modified public
inputs/proofs, and cross-connection proof swaps were rejected.

These are local circuit and proof results only. The new 4-KiB and
multi-position profiles are not wired into the Worker/executor/R2 path; their
packet-shaped byte counts are not actual Worker POSTs. There is no same-run
MPC-to-Worker measurement for these profiles, and the 169,994-byte
120-second / 38,514-byte Complete targets remain unmet/unverified. Keep APP
Complete-only and product Sparse disabled; Complete v2, Sparse v3, production
settings, Stage A/B/C, and Production acceptance remain unchanged. See the
[experiment README](experiments/sparse-proof-study/README.md) and
[detailed measurements and rerun commands](../../docs/implementation-plans/tls-sparse-proof-local-verification.md).

## 2026-12-08 Fixed-header and dynamic-request proofs; fresh local Worker run — test-only

Two separate 4,096-byte Field-key profiles now produce independently verified
14,656-byte proofs by fixing the synthetic response header: a 2,048-byte
header profile uses 2,067,076 gates / 2,097,152 dyadic and proves in 39.84 s;
a 3,840-byte header profile uses 271,933 / 524,288 and proves in 8.60 s.
Both passed 12 semantic/framing rejection cases. These exact-header profiles
are narrower than the generic response profile and do not establish arbitrary
4 KiB or real-game support.

A separate bounded dynamic-request experiment allowed only the last 43 bytes
of a synthetic request to vary. Two independently signed suffix variants
proved and verified with the same midstate key; cross-connection proof
exchange was rejected in both directions. The no-midstate comparison used
529,423 gates versus 474,175 with the first 14 request SHA-256 blocks
precomputed, and took 16.16 s versus 10.49–10.55 s to prove. This is not
arbitrary request support.

A fresh 2 KiB MPC → proof → local Field Worker/executor/R2 trial reached the
first successful Worker response in 68.653 s from before MPC. Worker POST was
17,089 B (11,949 B gzip), larger than the paired 5,804 B Complete POST
(1,519 B gzip); R2 input plus signed Result was 17,879 B for the fresh job.
The executor fit a local 0.25-vCPU / 250,000,000-byte cap (44,015,616-byte
cgroup peak, 104,226,816-byte process-tree peak RSS, no OOM). Result
signature, exact-byte R2 readback, both directions of cross-connection
rejection, and separate-process verification passed. This is a small local
fixture, not the 169,994-byte target.

The 120-second / 38,514-byte same-run targets remain **unmet/unverified at
169,994 bytes**. Hosted Workers, hosted Trigger.dev, and isolate memory remain
unmeasured. Keep APP Complete-only and product Sparse disabled; Complete v2,
Sparse v3, production settings, Stage A/B/C, and Production acceptance are
unchanged. See the [experiment reproduction and measurements](experiments/sparse-proof-study/README.md)
and [detailed results](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-fixed-header-4-kib-proofs-dynamic-request-ab-and-fresh-worker-run).

## 2026-12-08 Field-key/midstate proofs and local Trigger-micro path — test-only

The new synthetic Field-key + request-midstate UltraHonk profile independently
verified 4/4 proofs at 512, 2,048, and 2,304 response bytes. At 2,048 B it
reduced full-circuit size from packed-key's 2,405,221 to 2,079,919 gates
(dyadic 2,097,152); two distinct connections passed fixed-key verification,
and cross-connection proof swaps were rejected. The 11-case negative suite
passed at each size. The profile remains restricted to HTTP/1.1 identity,
18 chunks, bounded printable-ASCII JSON without escapes or non-ASCII.

The changed 4,096 B profile compiled to 4,221,623 gates, just above the
4,194,304 boundary, so its dyadic size remains 8,388,608; no proof was
generated. A byte-array response variant was worse at 4,096 B (4,224,614
gates). Neither result establishes real-size feasibility.

A separate local Worker/R2 run still uses the packed-key v2 profile, not the
new Field-key profile. It accepted 2 candidates and rejected 10; each POST
was 17,090 B and each R2 input-plus-Result item was 17,860 B. Result signatures,
exact-byte readback, and separate-process verification passed. A local
0.25-vCPU / 256-MiB Native executor measured 6.9–7.4 ms proof verification,
100,896,768 B process-tree peak RSS, and zero OOMs. This is not a hosted
Trigger.dev run. Direct Worker proof verification remains blocked by the
measured 355,074,048 B UltraHonk WASM allocation versus the 128 MiB isolate
limit.

The 120-second same-run MPC-to-Worker target and 38,514 B full-size
Complete comparison remain unmeasured/not achieved. APP remains Complete-only;
product Sparse, Complete v2, Sparse v3, production settings, Stage A/B/C, and
Production acceptance are unchanged. See the [detailed results, cost estimates,
and reproduction commands](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-08 Optimized UltraHonk semantic profiles and local Worker/R2 — test-only

The bounded semantic circuit now retains only the first 13 bytes of each JSON
key, reducing full-circuit gates by 22.7% at 512 B and 24.4% at 2,048 B without
changing either dyadic size. At 2,048 B, two distinct synthetic connections
with the same member ID but different opaque values and key order produced
14,656 B proofs in 82.84-83.46 s. Both passed separate fixed-key verification;
proof exchange was rejected. Their cgroup CPU time was 82.826-83.301 s. The
maximum proof cgroup peak was 8,954,929,152 B, compared with 11,002,597,376 B
for the earlier 98.97 s run.
The optimized 2 KiB positive witness, long unrelated-key variant, and all 11
rejection cases passed.

A dedicated local 512-byte Worker profile authenticated the synthetic Notary
Presentation and rebuilt public inputs itself. It accepted the proof, signed
a local Result, read the R2 input and Result back exactly, and passed
separate-process verification. Ten malformed, modified, or cross-connection
requests were rejected before archive creation. The actual request body was
17,089 B; the per-candidate R2 packet plus Result was 17,431 B, excluding the
71,303,296 B shared SRS. The paired small Complete body was 3,756 B raw /
1,510 B gzip, so the Sparse body did not reduce bytes for this small fixture.
The 4.50 s local harness used 4.36 cgroup CPU seconds, peaked at
2,294,034,432 B, and had no OOM.

The signed 2,304-byte intermediate profile also generated a 14,656 B proof
in 88.76 s / 88.75 cgroup CPU seconds, independently verified in 60.17 ms,
and passed the positive plus all 11 rejection witnesses. Its cgroup peak was
9,516,548,096 B. A 4,096-byte compile reached 5,884,526 gates and peaked at
11,326,803,968 B; key generation was interrupted before completion by the
outer command limit. No 4 KiB proof exists, and the unchanged keygen/proof
path should not be retried under the current 12 GiB limit.

This is component evidence only: fixed response sizes and a restricted ASCII
JSON/chunked profile, not general `require_info`; no 169,994-byte proof or
same-run MPC-to-Worker timing; and no production Queue/DO/R2 acceptance.
The 2 KiB packet format is not an existing Worker profile. Product Sparse
remains disabled and APP remains Complete-only; Complete v2, Sparse v3,
production settings, Stage A/B/C, and Production acceptance are unchanged.
See the [detailed results and rerun commands](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-ultrahonk-key-buffer-optimization-and-local-workerr2-profile).

### Packed-key follow-up and placement decision

A distinct experimental packed-key profile reduced full-circuit gates by a
further 16.1% at 512 B and 17.7% at 2,048 B, with no change to dyadic size.
Three signed 2 KiB proof runs produced 14,656 B proofs in 61.805-66.678 s
(62.254 s median) and independently verified; both cross-connection proof
swaps were rejected. Peak cgroup memory was 7,417,339,904 B. All 11 negative cases
and the long-key positive variant passed. The 17,086 B packet-shaped output
is not a Worker POST and remains larger than the paired 5,805 B Complete
body; no packed-key Worker/R2 or real-size proof exists.

The existing local Worker proof profile measured 355,074,048 B of WASM memory
with full SRS, exceeding Cloudflare's 128 MB isolate limit; omitting SRS
failed initialization. Trigger.dev machine-equivalent local trials establish
only that standalone NativeUnixSocket proof verification fits the three
smallest presets. They do not establish hosted execution or external proof
generation. The 2 KiB proof's 7.42 GB peak exceeds those machine sizes, and
raw wire/blinders must remain local. Raspberry Pi and tunnel tests were not
run. The [placement and proof results](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-ultrahonk-packed-key-v2-and-placement-feasibility)
record the limits and cost estimates.

This is still restricted synthetic component evidence: no 169,994-byte
packed-key proof, same-run MPC-to-Worker result, POST below the comparable
full-size Complete, or production R2 item was measured. Product Sparse stays
disabled and APP remains Complete-only; Complete v2, Sparse v3, production
settings, Stage A/B/C, and Production acceptance remain unchanged.

## 2026-12-08 UltraHonk synthetic semantic circuit — small proofs verified, product not ready

A restricted Noir circuit now proves the `api_result=1` and
`api_data.api_basic.api_member_id` meaning against the same SHA-256
direction-specific commitments that the TLSN Presentation authenticates.
On the 512-byte synthetic response, three fixed-key proofs were independently
verified; two same-ID connections rejected exchanged proofs, and a third
valid eight-digit ID was accepted. The positive witness and all 11 rejection
cases passed. The 512-byte trials took 24.12–24.45 s (24.36 s median), with a
maximum 2,559,918,080 B cgroup peak. One 2,048-byte proof also passed a
separate fixed-key verifier, but that profile has only one proof trial.

The 512-byte custom Sparse packet measured 17,085 B raw / 11,552 B gzip versus
3,756 B / 1,510 B for its paired full-disclosure Complete body. At 2,048 bytes,
the custom packet was 17,086 B / 12,343 B versus 5,805 B / 1,476 B Complete.
The 2 KiB proof took 98.97 s including witness generation, with 11,002,597,376 B
cgroup peak; this is not an MPC-to-Worker result. These are experimental
length-prefixed bodies, not actual Worker POSTs. The 2 KiB profile is only
1.2% of the 169,994-byte target and no full-size result exists.

No Worker acceptance, Result signature, Queue/DO/R2 persistence, exact-byte
readback, or R2 item size was measured. The experimental packet is not
compatible with the existing Noir-profile Worker. Product Sparse remains
disabled and APP remains Complete-only; Complete v2, Sparse v3, production
settings, Stage A/B/C, and Production acceptance are unchanged. See the
[detailed results and reproduction commands](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md).

## 2026-12-08 Jolt BLAKE3 component trial — rejected

A 1-CPU fixed-setup proof was generated from a small synthetic BLAKE3-signed
Presentation. The hash-only guest executed 62,835 trace rows (65,536 padded);
proof generation took 21.620 s and produced a 78,560 B proof. A separate
fixed-verifier process accepted it and rejected changed member ID and
Presentation digest. This guest returns a constant member ID and does not
prove HTTP framing or JSON semantics, so it is not a valid Sparse candidate.
The proof alone exceeds the 38,514 B compressed-Complete comparison by
40,046 B. No Worker/R2 or integrated measurement was made.

The one-CPU full-size BLAKE3 MPC run stopped during commitment generation at
240.31 s, with no Presentation, 4,943,448 KiB process peak, 5,054,472,192 B
cgroup peak and no OOM. Do not retry it unchanged or sum it with the small
proof run. The [detailed trial and rerun commands](experiments/sparse-proof-study/jolt-cpu/blake3/README.md)
and [implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-jolt-blake3-small-fixed-setup-component-trial)
record the limits and fixture digests.

A separate trace-only check used the existing structured HTTP/JSON guest with
the BLAKE3 commitment replacement on the same small synthetic response. It
matched the extracted member ID at 147,136 executed / 262,144 padded rows,
1.27 s wall time, 200,824 KiB process peak RSS, and 150,802,432 B cgroup peak.
This is 2.34x the hash-only trace rows on this small fixture; the structured
guest has no fixed setup or proof, so it is not evidence of full-size proving,
POST size, or semantic proof acceptance. Its first compile failed because the
generated no-std parser omitted `alloc::vec::Vec`; the import was added for the
successful trace. See the [detailed measurement and rerun steps](experiments/sparse-proof-study/jolt-cpu/blake3/README.md).

Product Sparse remains disabled. The best completed variable-input semantic
candidate remains Jolt SHA-256, with 349.526 s proof generation, 92,477 B
proof, and a separate Worker measurement of 93,664 B POST / 93,898 B R2 input
plus signed Result. Those prior values are not measurements of the BLAKE3
component. No 1-CPU MPC-to-Worker run, POST below 38,514 B, or 120 s integrated
result has been demonstrated. APP remains Complete-only; Complete v2, Sparse
v3, production settings, Stage A/B/C, and Production acceptance are unchanged.

## 2026-12-08 Jolt batched JSON scan — rejected

An optional batched-ASCII scanner passed the 8-case native parser suite and
matched the expected output on the same synthetic 939 B POST /
169,994 B, 18-chunk response. It increased executed rows from 8,801,956 to
10,550,192 (+1,748,236, 19.86%); padded rows remained 16,777,216. Process
peak RSS was 1,663,400 KiB, 273,528 KiB above the preceding preallocation
trace. Per-run cgroup memory was unavailable. No proof, Worker POST or R2
measurement was made. The patch is kept optional and is not the default
parser; Sparse remains disabled.

The [implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-jolt-batched-ascii-scanner-trace-trial) and [dictionary study](experiments/sparse-proof-study/dictionary/README.md) record the patch, commands, setup issue and result. The preceding section records the separate decoded-buffer preallocation trial.

## 2026-12-08 Jolt trace preallocation trial — no boundary change

The structured Jolt guest now preallocates its decoded chunk buffer, and trace
mode verifies its serialized result against the expected tuple. On the same
synthetic 939 B non-empty POST and 169,994 B/18-chunk response, output matched;
executed rows changed from 8,801,956 to 8,801,092 (864 rows, 0.00982%), while
both traces still padded to 16,777,216. The candidate remains 412,484 rows
above the 8,388,608 target. Process peak RSS was 1,390,096 KiB baseline and
1,389,872 KiB candidate; no per-run cgroup peak was available in the shared,
unbounded VS Code scope.

The parser regression suite passed 8/8, Jolt wire-contract tests passed 3/3,
and a malformed terminal chunk was rejected. No new fixed setup, proof,
Worker POST or R2 measurement was made; previous proof and storage measurements
must not be attributed to this candidate. Do not enable Sparse or repeat this
allocation-only proof attempt. The [implementation plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-jolt-decoded-buffer-preallocation-trace-trial) and [Jolt workerd README](experiments/sparse-proof-study/jolt-cpu/workerd/README.md#2026-12-08-decoded-response-preallocation-trace-check) contain reproduction commands and detailed measurements.

## 2026-12-08 1-CPU backend follow-up — both targets still unmet

The fastest previously completed variable-fixture Jolt proof remains the
fixed-setup result at 349.526 s and 92,477 B. A phase-instrumented repeat took
354.205 s; building the prover with `target-cpu=native` and using the same
witness/setup took 355.869 s with the same proof size. The native proof passed
the separate fixed verifier in 149.854 ms, which rejected a changed ID and
Presentation. Native code generation therefore did not improve proving time
or proof capacity. This is a 1-logical-CPU cap, not a single-OS-thread result:
the native prover observed one thread at start and two at completion.

The existing Jolt Worker/R2 run for this fixture measured POST 93,664 B and
R2 input plus signed Result 93,898 B, 55,150 B above the 38,514 B compressed
Complete reference. The native-codegen proof itself was not sent through a new
Worker/R2 run. Neither a full MPC-to-Worker run nor the 120-second target was
achieved; do not sum separate MPC, proof and Worker trials as an integrated
result.

A one-CPU UltraHonk full-size SHA-only retry used the pinned 14,656-byte-proof
circuit's fixed verification key, but did not produce a proof before its
240-second timeout. Its cgroup peak was 16,504,963,072 B (about 15.37 GiB of
16 GiB), with no OOM; no proof size, verifier result or Worker/R2 result exists
for this retry. The circuit also lacks in-circuit canonical-padding and
HTTP/JSON/member-ID semantics, so it would not be an acceptable candidate even
if it completed. The native Unix-socket backend remained alive after Node's
timeout and was explicitly terminated; future bounded runs must clean up the
named systemd scope after timeout.

Trial count for this follow-up: native-codegen Jolt proof 1/1 completed and
passed its separate verifier; UltraHonk full-size proof 0/1 completed, with
one timeout. No repeat was scheduled because neither run improved a candidate
that meets both comparison targets.

Current decision: retain Jolt as the best completed independently verified
semantic path, but do not enable Sparse. It misses both the POST and time
targets, and the UltraHonk attempt supplies no valid competing result. Details,
commands and per-stage measurements are in the
[1-CPU backend comparison](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-1-cpu-backend-comparison).

## 最新の1-thread最適化結果 — 改善なし、目安未達

2026-12-08の同一合成fixture（939 B request、169,994 B／18-chunk response、
非空POST）で、Jolt guestの非対象JSON文字列scannerを変更し、変更guest用の固定setupを
事前生成してから、同じprimary witnessで証明しました。CPU 0 affinity／100% CPU quota、
`RAYON_NUM_THREADS=1`、16 GiB、swapなし、480秒timeoutです。これは厳密な単一OS threadではなく
1 logical CPU上限です。

| 測定 | 結果 |
|---|---:|
| setup生成 wall／CPU | 43.35秒／35.18秒 |
| proof生成（prover計測）／command wall | 353.973秒／377.09秒 |
| proof／trace | 92,477 B／16,777,216 steps |
| peak RSS／cgroup peak | 2,489,240 KiB／2,890,657,792 B |
| CPU user／system、OOM | 369.18秒／7.80秒、OOM 0 |
| 独立検証 | 137.090 ms、ID／Presentation変更を拒否 |

旧parser fixed-setupの349.526秒・同じ92,477 B・同じtraceより4.447秒（1.27%）遅く、
proof容量とtraceは変化しませんでした。RSSも実質同じで、cgroup peakは増加しました。
opaque-string scanはparser回帰用として残しますが、証明高速化案としては不採用です。
変更guestのverifier SHA-256は`90ab2ac593a91052434940bcfe46b1b6ba748b30073edccbda9e6e619f23f339`。
期待値SHA-256は`1b1090b9d37712d32fd97a381ecea9182647399664f1b4db9f64999cd17e3093`、
Presentation SHA-256は`c46e32185e8ac6592b08a17922b947633d07b39ffc9fda4b161ad222dae7043e`。

変更guest固定setupを使うMiniflare Worker／R2試験でも正例を受理し、6件の拒否を保存前に確認、
Result署名とR2 exact-byte readbackを独立再検証しました。Worker POSTは93,664 B、
R2 input＋Resultは93,898 Bで、同fixtureのgzip Complete POST 38,514 Bより55,150 B大きく、
目標未達です。Worker応答中央値613.175 ms、process wall 5.41秒、peak RSS 231,568 KiB、
cgroup peak 297,607,168 B、OOM 0でした。ここでは保存済みPresentationを使ったため、
別runの1 logical CPU MPCはresponse到着645 ms、TLSN prove/commitment 77.240秒、wall 78.61秒、
cgroup peak 10,556,633,088 Bでしたが、これらとproof／Workerの値は統合計測ではありません。
異なるsetupの旧parser proofを負例に使ったrunなので、
同一setup下の同ID・別接続拒否を証明したものではありません。

追加のJolt試行では`max_trace_length`を4,194,304に制限しました。setupは38.83秒で生成されましたが、
verifier SHA-256は16M版と同じでした。proofは240秒timeoutで未完了（proof fileなし、peak RSS
2,365,616 KiB、cgroup peak 2,763,841,536 B、OOM 0）となり、性能改善の候補には数えません。

したがって、最良の意味検証付きJolt候補は依然として容量・時間の両目安に未達です。
同じproofサイズとtraceが維持されたことから、次はparserではなくSHA-256 commitment計算と
Jolt traceの内訳を測り、hash pathの効率化または別backendの1-CPU proofを比較します。
今回の条件・コマンド・工程別計測は[実装計画](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-jolt-1-logical-cpu-opaque-string-scan-比較)を参照。

## 初回の1-thread最適化確認 — 未達

合成939 B request・169,994 B／18-chunk responseの固定UltraHonk templateを
`THREADS=1`／CPU 0で実行。proof生成297.862 s、14,656 BだったがNative、
WASM、Workerの独立検証に失敗したため、proof／POST容量の有効値に数えない。
WASM proverも23.72 sで`RuntimeError: unreachable`となった。固定templateをproof化する
この方式は1-thread要件を満たさない。失敗proofの書込みを防ぐため、proverに生成後の
固定VK self-verificationを追加した。

Worker/R2の1-thread verifier componentは**別の有効な8-thread proof**を使用した単独試験で成功:
POST 16,864 B、evidence R2 17,129 B、shared CRSを含む全R2 71,320,425 B、
6件の保存前拒否、Result exact readbackと別process再検証。wall 4.48 s、
cgroup peak 2,265,735,168 B、raw wire／blinder送信0 B。失敗した1-thread proofと
結合したend-to-end値ではない。

変数入力JSON parserは8/8 native regressionと実サイズ本文parseをpass。1桁・9桁・16桁ID、
キー順変更、無関係な値長変更を受理し、型・階層・重複キー・escaped-equivalent duplicate・
malformed raw UTF-8を拒否する。opaque string全体を蓄積しないparser候補も同じ8/8をpassした。
この初回記録時点ではJolt proof時間は未測定だったが、現在は上の最新結果のとおり同一trace・容量で
時間改善がなく、Worker／R2も変更guest setupで確認済み。

9桁ID、root key順変更、反転batch順、96 B未知文字列を持つ新しい合成本文
(169,618 B、9,533 B hints)から、非空POST 939 B・chunked応答169,994 B/18 chunksの
署名済みPresentationを1 CPUで生成した。応答到着645 ms、TLSN prove/commitment77.240秒、
command wall78.61秒、最大RSS10,300,576 KiB、cgroup peak10,556,633,088 B/16 GiB、
OOMなし。署名・host・方向別全wire commitmentと長さの独立確認、既存parser 7/7、
変形本文のexact parser harnessも成功。

変形Presentationからの旧parser Jolt proofとwitnessなし別process検証は成功した。
準備19.501秒＋proof 356.512秒、proof 92,477 B、trace 16,777,216、ピークRSS
2,487,472 KiB/cgroup 2,588,884,992 B。別process verifyは135.211 ms・RSS18,376 KiBで、
IDとPresentation改変を拒否した。120秒目安は大幅未達。候補Worker POSTは93,664 Bと算出できるが
まだ送信しておらず、容量の実測値として扱わない。

初回proof setupは`b5db6a...`で、その時点の既存Worker modulesの`6f9d28...`とは異なり、
Worker/R2正例は未確認だった。上の最新記録では変更guest用のsetupでWorker/R2 readbackを確認した。
1-thread MPC開始からWorker完了までの統合試験は引き続き未達／未測定。詳しくは
[1-thread計測と可変JSONパーサー回帰](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#2026-12-08-1-thread計測と可変jsonパーサー回帰)。
APPはComplete専用のまま、既存Complete v2／Sparse v3・Stage A/B/C・Production acceptanceは変更しない。

## 新規試作 — UltraHonk固定VKの合成require_info profile（未完了）

要求939 B・応答169,994 B／18 chunks・非空POSTの合成TLSN fixtureを使う固定テンプレート
回路はNargo compileを通過しました。source内に元wire templateを定数化し、private inputを
blinder 32 Bと8桁IDに絞った版は10,548,832 gatesです。11 GiB上限では固定VK生成がOOM-kill
されましたが、15 GiB／8 threadsでVK 3,680 B（35.006秒）を生成し、SHA-256を固定pinしました。
positive witnessと9種類の意味・framing改変拒否もpassしました。proof生成は8 threads／
16 GiBで複数回完了し、別process検証とWASM backend検証も成功、改変入力・異なる接続の有効proofは
拒否されました。さらに合成TLS identityとauth WASMをtiming外で固定し、fresh paired-stream MPCから
Worker/R2・別process検証までを同じ計測runに統合しました。12-thread runは93.33秒、8-thread runは
94.12秒。別の8-thread repeatはMPC `commit prep`待機から240秒timeoutとなり、同条件の完了率は未確定です。
8-threadのcgroup peakは16,183,328,768 B、12-thread runは17,173,114,880 Bで16 GiB capに近いため、
8 threadsを暫定候補とします。完了した2 runでPOST 16,864 B（圧縮Complete 38,514 B未満）、
evidence R2 17,129 B、shared CRSを含む全R2 object 71,320,425 B、Result exact-readback、
6件の保存前拒否、別process再検証を確認しました。完了runは120秒ローカル目安を満たしましたが、
profileは一般JSON parserではなく合成template専用です。Sparse動作・製品受入・本番有効化は未達です。
実測の詳細は[記録](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#ultrahonk固定vkの合成require_info-profile試作--2026-12-08)を参照してください。
詳細と再実行条件は[実測記録](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#ultrahonk固定vkの合成require_info-profile試作--2026-12-08)を参照してください。

## Sparseの追加調査 — 新規MPC・ローカルWorker・R2のJolt試験

実サイズ相当の合成wireで、未開示の署名済みTLSN Presentationから期待値を組み立て、
Jolt proofをローカルWorkerで検証しました。別接続の有効証明を含む6件を保存前に拒否し、
正例のR2入力・試験用署名Resultを読み戻して独立に再検証しました。受信上限を256 KiBに
固定したケースはMPC 20.34秒、CPU証明56.99秒、ローカルWorker応答約0.6秒。
試験POSTは93,664 B、R2は2原本で計93,898 B。元wireやblinderの送信はありません。

同一合成wireの全開示最小JSONは非圧縮229,733 B、gzip 38,514 B。今回のJoltの
gzip比較値91,323 Bは全開示のgzipより大きく、上流もalphaです。現行APPの4 MiBの
MPC上限、正式なSession／Queue／Result、実ゲーム、Hosted CIは今回の測定対象外です。
実測の時間・秘匿性を本番Sparseの有効化に読み替えません。
[測定条件・容量の内訳・次の採用条件](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#joltの新規mpc接続workerr2での再検証)

HTTPヘッダー境界の回帰3件を修正し、新しい固定guestでも証明・Worker処理・R2読戻しを
再確認しました。Keep-Aliveでは現行の遅延復号と終了通知の二つの停止点を再現しました。
オンライン復号、終了通知の送信処理、ローカルのstream/window上限調整を組み合わせると、
応答169,994 Bを受信後、要求の再送なしで証明用TLS接続を閉じられました。同じ署名から
証明を作って再検証した実測の和は約96.7秒、POST 93,662 B、R2計93,896 Bです。
既存Notary設定はこのオンライン条件を許可していません。試作差分は実験ディレクトリにあり、
実APP・実ゲーム・本番に反映していません。

## 新規比較 — 2026-12-08 UltraHonk full-size hash-only

939 Bの要求と169,994 B／18 chunksの応答を長さだけ合わせて合成し、両方向の
SHA-256圧縮ブロック計2,673個を証明しました。UltraHonk用の応答は長い合成文字列が中心で、
JoltのHTTP／JSON意味検証に使った合成応答とは内容が異なります。Pinned Nargo 1.0.0-beta.20と
Barretenberg 5.0.0-nightly.20260324 NativeUnixSocket・16 threadsでは、
10,620,684 gates、proof 14,656 B、生成99.276秒、VK生成40.003秒、検証13.4 ms、
最大RSS 4,918,016 KiBでした。8 threadsの生成は110.346秒で遅く、proofサイズは同じです。
Nargo compileは0.66秒。proofは同一processで検証し、公開digest改変を拒否しました。

これは署名済みPresentationとの結合、HTTP/JSON意味検証、別process／Worker、POST、Result、
R2保存を含まないSHA-only試験です。14,656 Bを有効なSparse POSTや保存量として数えません。
意味検証付きの現在の最良なend-to-end試作はJoltですが、POST 93,664 B／R2 93,898 Bで
gzip Complete POST 38,514 Bに届きません。**容量・時間の両方を満たす同一保証の候補は未達**
で、Complete v2／Sparse v3・APP／正式Worker受理経路・正規設定は変更していません。
独立再測定は14,656 B・生成100.661秒。別の試作で事前生成したVKを
circuitProveへ渡すと82.265秒となり、固定VKと期待digestを用いた別プロセス検証も成功。
これは引き続き合成SHA-onlyです。署名結合・厳密なpadding・意味検証・Workerは未接続です。
[各候補の条件と失敗記録](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)

## Sparseの追加調査 — 実サイズの意味証明とローカルR2保存

939 B／169,994 Bの合成MPC通信で、JSON構文と対象キーの一意性を検査する
Groth16証明を生成し、元の署名済みPresentationと独立照合しました。
専用ローカルworkerdの正例POSTは1,956 B、R2の検証入力と試験用署名Resultは計2,192 B。
R2から両方を読み戻し、独立検証しました。改変等の6件は保存前に拒否しました。
証明生成と変換はCPUで個別計測の合計821.97秒。実運用の速度、APPへの接続、
Session／Queue／DO・正式Result・accepted Evidenceは未達です。
[実測と再実行手順](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#実サイズの意味証明とローカルworker保存)

JoltのローカルCPUは同じ意味の合成証明を56.17秒で生成・独立検証し、
証明サイズは92,477 Bでした。gzip後の試験用POSTでも91,887 B。
OpenVMのCPUは意味証明のApp STARKだけで191.88秒でした。
現時点で、独立検証・小型化・過去のAPP試験の時間条件を同時に満たした方式はありません。
[比較の詳細](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#同じtlsコミットメントを維持するjoltのcpu比較)

## Sparseの追加調査 — Groth16の容量と生成時間

実サイズの合成SHA-256証明はGroth16で641 Bになり、別プロセスと
Node上のWASMで検証しました。固定した公開値から256 Bのsealだけでも検証可能でした。
小型の署名済みTLSN意味証明の試験用JSONは1,954 B（gzipで1,333 B）。
一方、実サイズSHAだけでもCPUの個別計測の合計は134.10秒です。
実サイズの意味証明、実APP、Worker／R2、Resultは未達です。
[測定条件と再実行手順](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#groth16での小型化とcpu時間の実測)

## Sparseの追加調査 — 実サイズSHAのCPU比較

同じ合成入力2,673ブロックで、SP1 Core・CompressedとRISC Zero Compositeの
証明生成、別プロセス検証、公開digest改変拒否を確認しました。SP1 Coreは生成67.40秒・
2,835,775 B、同Compressedは120.36秒・1,272,641 B。RISC Zero Compositeはコマンド全体67.30秒・
268,382 Bでした。いずれもSHA処理だけで、実用Sparseの送信・保存量は未達です。
SP1の秘匿段（Groth16／PLONK）は未計測です。
[測定条件と再現手順](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#実サイズ2673ブロックのsha-256証明を比較)

## Sparseの追加調査 — 辞書照合とSHA単体証明

実応答に近い169,500 Bの合成JSONで、元のJSONパーサーに対する辞書版の処理量は
10,185,799 cyclesから3,912,527 cyclesへ減りました。元bytesに合わないヒントと
エスケープ後の重複キーを拒否しました。18チャンクの合成HTTPSでは、非開示の
署名済みPresentationとの8項目の実行結果照合まで確認しました。receiptは未生成です。

UltraHonkは64-block回路のWASM/native backend比較に加え、Nargo native compileで
2,673-blockのSHA-only proofを生成しました。サイズは14,656 Bですが、生成99.276秒に加え、
Presentation結合・HTTP/JSON意味検証・別環境検証は未実装です。実サイズSparse候補としては未達です。
[実測と再現手順](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)

## Sparseの追加調査 — 保存済み実応答の構造とCPU負荷

保存済みCompleteをローカルで再照合しました。169,500 BのJSONには9,532キーと10,989数値が
含まれ、最頻16種類がキーの総bytesの99.05%でした。実応答のJSON検査だけで約800万cycles。
長い文字列を中心にした実サイズ相当fixtureの約6.5倍でした。元の本文はファイルやログに出していません。

合成MPCからの署名を伴う同サイズwitnessに対する最適化済みCompositeも、330秒以内に
receiptを生成できませんでした。次は実構造に近い合成入力と、反復キーを効率よく検査する
専用回路を比較します。[追加実測と再現手順](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md#実応答の構造とcpu負荷の追加測定)

## Sparseの意味証明のローカル試作 — 2026-12-07 JST

実MPC試験の合成HTTPS応答で、非開示の署名済みTLSNコミットメントに意味証明を結び付け、
小型入力で正常receiptを元wireを持たない別プロセスが検証しました。別接続の有効なPresentationへの
差替え、journal／Image IDの改変も拒否しました。ProductionのSessionや正式Resultの実測は含みません。

小型入力でも最小JSONはComposite **361,146 B**、Succinct **301,130 B**で、過去の実ゲームCompleteの
**242,105 B**を超えました。圧縮したCompleteとの送信・保存比較も削減条件を満たしませんでした。
この2方式は採用候補から外しました。実サイズ、WASM単体、制約と試作ソースは
[Sparseの意味証明と容量の実測](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)に記録しました。
実用Sparseは未達で、現行APP／Worker、Stage A/B/C、Production acceptanceの状態は変わりません。
次節は試作前の記録です。

## 次期Sparseの設計判断 — 設計完了・動作未達

次期profileの採用方針は**案B: Notary署名済みの元transcript全体commitmentに拘束した意味証明**です。案Aの全開示では、要求939 bytesと応答169,994 bytesの合計170,933 bytesが開示され、応答削減はありません。Cookie/bodyなどにcredentialがある場合の秘匿もできません。合成の169,994-byte・18-chunk応答ではComplete parserとfull-range Sparse parserが同じ`16189463`を返しましたが、これは全応答開示でありSparseの容量削減ではありません。現行19-range・311-byteの部分開示候補は意味検証で拒否されています。

| ローカル根拠 | 結果 |
|---|---|
| 939-byte合成POST・62-byteの非空body | Complete request parserが受理し、最終byte欠損を拒否。値は合成のみ。 |
| 169,994-byte・18-chunk応答 | Complete/full-range Sparse parserが同じIDを返し、元wire全体が必要な案Aは応答169,994 bytes開示。19-range・311-byte候補は拒否。 |
| TLSN全体commitmentと部分range opening | full-range SHA-256 commitmentを未開示のまま、選択rangeのBLAKE3 openingをcore test 1/1で確認。Notary署名済みPresentationへの追加、ZKとの関係、Worker検証は未確認。 |
| 追加意味証明 | repo内に汎用application ZK prover/verifierなし。RISC Zero `risc0-zkvm` 3.1.0 Composite receiptを最小prototype候補としたが、依存追加・proof生成・proof size/time・Worker WASM検証は未実施。 |

提案契約、要求／応答の検証表、Result v4とproof binding、旧v2/v3との互換境界、実装順序と受入条件は[次期Sparse設計記録](../../docs/implementation-plans/tlsn-sparse-first-testplay-follow-up.md)に記録しました。現行Complete v2とSparse v3は変更せず、APPは引き続きComplete-onlyです。証明の失敗による全開示fallback、Game Server POSTの再送、生HTTP保存を追加していません。

今回の追加Rust回帰はVerifier library **164/164 passed**、独立CLI **6/6 passed**、TLSN coreのcommitment/opening test **1/1 passed**。関連Worker contract Node testsも**24/24 passed**。実際のSparse Presentation、Worker POST、署名済みResult、Queue/DO/R2、候補、END後資料、別環境CLIでのZK検証は生成・実行していません。Performanceの同条件比較も未完了です。過去の別条件Complete測定（実ゲームComplete browser応答3,899 ms、ローカルNotaryで174,230-byte応答を2,370 msで取得し177,576-byte Presentationをその後約10.76 sで生成）は参考値に限り、今回の合成入力の測定値として扱いません。Worker検証時間とRISC Zero proof size/timeは未計測です。

この状態は**設計完了・Sparse動作未達**です。RISC Zero candidateから、同じ署名済みPresentation／Sessionの差替え拒否、意味回路、Result v4、APP→Worker→Queue/DO/R2→候補→Auth削除前資料→別環境独立検証の順に受入条件を満たすまでSparseを有効化しません。Stage A/B/C、Production acceptance、正規設定、保存済みComplete候補には変更を加えていません。

## Complete実測とSparse実装・要件監査 — 2026-12-07 JST

実ゲームのComplete Presentation・Resultは独立暗号検証とR2原本照合まで成功しました。
同じrunの19-role Bundleは未最終化です。chunked wire framingのSparse計画・検証はローカル実装しましたが、
非開示JSON値を意味的に証明できず候補をfail-closedで拒否します。実APPはComplete専用で、実ゲームSparseは未検証です。
元の応答の169,994 Bに対し、計測用にContent-Lengthへ組み直して選ばれた600 Bは、開示平文の値です。
実際のSparse証明のサイズや短縮時間は、同条件での比較が必要です。

[実装手順・達成条件と、Sparse以外の未完了要件の照合](../../docs/implementation-plans/tlsn-sparse-first-testplay-follow-up.md)
に、元の証明バイト、非開示区間の意味検証、APPから独立検証までの配線、生のHTTP保存、
Auth削除前の独立資料、性能、保管・配送、環境と承認の範囲を記録しました。

## ローカル Sparse framing 回帰 — 意味証明は未達

実ゲーム本文・認証情報を使わず、fixtureと同形の合成HTTP/1.1 chunked応答で元wire byte範囲の計画・検証を追加しました。
169,994 wire bytes・18 chunksの合成応答に対する候補は19範囲・311 bytesでしたが、これは範囲長だけの参考値で、
意味検証は **REJECTED**。Presentation、Worker POST、Result、R2サイズの測定値ではありません。
chunked framingの長さ、区切り、終端とwire/body offset mapは検査し、chunk境界をまたぐキー・数値、曖昧なHTTP framing、
欠落・余剰・上限超過、およびJSONの重複キー・escape・欠落・型／階層・境界不一致の拒否を回帰に含めました。
Proxyの既存Sparse capture pathはこのplannerを元の`raw_response_bytes`に適用し、返されたwire範囲をtranscript commit/revealへ渡します。
APP preflightはComplete-onlyのため、このproducer pathは実行経路として有効化していません。

現行TLSN範囲開示は、同じ認証済み応答に含まれる非開示バイトがちょうど一つの正常なJSON値であり、
対象キーの一意性を保つことを証明しません。APPの範囲申告を根拠にできないため、未開示opaque値を飛び越す入力は
VerifierとResult finalizationで拒否します。これを満たすには、同じTLS transcript commitmentに拘束されたJSON構文・
一意性の暗号証明（例: ZK/circuit等）、または該当構造の追加開示が必要です。

Complete v2のwire/schema/signing fieldsは不変です。Sparse v3はwire/schema/signing fieldsを変えず、
未証明の隠れJSON値を拒否するよう検証受理条件を厳格化しました。Sparse v4は作成・有効化していません。
これは既存の隠れ値を含むSparse候補を新しいVerifierが受理しないという制限であり、旧候補を有効とみなす根拠にはしません。

関連確認: Verifier lib 163/163、独立CLI 6/6、`wasm32-unknown-unknown` の`cargo check`成功、APP preflight
23 passed・1 ignored、Proxy raw-wire回帰1/1、Worker契約Node回帰24/24。APP起動・署名済みSparse設定・Manifest、
Worker Sparse POST、Queue/DO/R2、別プロセスNotary、HTTPS dummy、WASM実行、候補保存・END後資料、
応答／証明／Worker時間・Presentation/Result/R2サイズのComplete対Sparse比較は未実施です。
Sparse経路のraw接続記録非保存も統合確認していません。APPはComplete-onlyのままで、正規設定、承認、保存済み候補、
本番状態には触れていません。Stage A/B/CとProduction acceptanceは変更していません。
`rustfmt --check`の不一致は既存Rust箇所に限られ、新規変更箇所は整形済みです。

## END後の独立資料採取 — synthetic regression only

通常launcherの終了順序を、APP停止・PAC復元確認、candidate保存とreadback、Authが有効な間の
独立資料採取とreadback、Auth/device/mapping cleanup、profile削除前後のローカルreadbackにしました。
Complete候補ごとに、Auth `/user` が返すユーザー、ユーザーBearerでRLS readした端末ID・Ed25519公開鍵、
既存の `collectReplayObservation()` が返す当該proofのHTTP 409 observationを独立照合します。
この資料は `evidence/<runId>/independent/<presentationId>/` にmode `0700` directoryと`0600` filesで保存され、
run・Session・binding・Presentation digestへ結び付けます。candidate manifestは変更しません。

候補がない場合はAuth・DB・Replay照会をせずcleanupに進みます。独立資料の採取または保存が失敗しても、
PAC復元済みなら試験Auth cleanupは続けますが、profileと元候補を保持します。Replay要求前のone-shot markerが
ある状態でtimeout等になった場合、同じproofへの照会は再送しません。`--resume-evidence` はcleanup receipt、
PAC state、保存済みsidecarをローカルで再照合するだけで、AuthやReplay endpointへの再照会はしません。

候補workflowと同じlauncher・refresh・candidate evidence・independent evidence・profile・egress・Auth test selectorを
実行し、**115/115成功、失敗0、skip 0**でした。合成fixtureで3資料の保存とcleanup後readback、候補なし／不完全候補、
captureの分離、ユーザー・端末・Session・proof不一致の409、timeout後の再送拒否、保存失敗、同じrunの保存再照合を
確認しました。Auth・DB・Replay endpointへの本番接続、実APP、ゲーム通信、Runtime Config公開、Hosted CIは
この回帰では実施していません。

2026-12-07に保存したrun `9f1081a4-d279-4588-9145-b9d05b1b850c` の候補は保全済みですが、
当時の試験Auth・端末は削除済みで、独立資料3点は未取得です。この実装で当該runのAuthを復元したり、
以前の資料を新規取得したりしていません。次の実APP runで初めて3資料のlive readを測定し、
保存資料の独立暗号検証・Bundle最終化はその後の別段階です。

## 保存済み実ゲーム候補の独立暗号検証とR2原本の照合 — 2026-12-07 JST

run `9f1081a4-d279-4588-9145-b9d05b1b850c` の保全済み候補1件・23ファイルを、APPと別のプロセスで検証しました。
独立Rust検証器をコミット `95a3c6a033f54d227aa2589649b719e829572c84` からRust 1.98.1、`--locked --offline` で
ビルドしました。実行先は同じホスト上の隔離ソースです。APPが保存した候補のbytesを変更していません。

- 保存済み公開ルート・登録表・承認済み配置記録を使い、epoch 46の署名済みRuntime Configを当時の記録時刻で検証しました。
  当時公開されたWorker参照と4資料は保存済みbytesに一致し、Notary公開設定の独立照合も成功しました。
- Notary署名・標準Web PKIと承認済みanchor、証明から取得した接続先のInventory／Target Approval所属、Completeの
  `require_info` の意味、署名済みSession grantとNotary acceptanceを確認しました。要求939 bytes・応答169,994 bytesの
  検証済みtranscriptから署名対象Resultを再構成し、全フィールド・範囲・digestの一致とResult署名を独立検証しました。
  異なるNotary pinと改変したResult署名は拒否しました。
- Session receiptとconsume receiptを独立registryの鍵で検証しました。所持proofは候補記載の公開鍵に対する署名と
  replay digestが一致しました。候補記載の公開鍵は、DB由来の同時点の権威資料とは区別します。
- Queue実行receiptは対象Worker版の公開鍵と、検証済みRuntime Configの当時の有効期間を使い、既存CLIで
  `SIGNATURE_AND_EXACT_BYTES_VERIFIED` でした。正式採用用の独立Queue trust policy承認は別途です。
- Wranglerでreceiptが指す実配備版を読み取り、ソースSHA・署名鍵・`TLSN_PRESENTATIONS` のR2接続先を照合しました。
  receipt署名を検証してから、本番コードで規定されたattemptのPresentationとResultを読み出しました。
  R2の181,262-byte Presentationおよび230,371-byteの外側Resultは、保存済み `presentation.bin`／`result-exact.bin` と完全一致しました。

実測は同じrunの `independent-verification.json` に記録しました。独立した認証ユーザーと当時有効だった端末の権威資料、
元の端末proofに対応する認証済みHTTP 409の観測は未取得です。このrunの一時Auth・端末は後片付け済みで、
元の認証状態を再発行・復元していません。元の観測が保管済みなら、その記録を使用します。
19-role Bundleの最終化、別環境でのBundle再検証、全Bundleの配送と保持、Production acceptanceは未実施です。
今回の暗号検証およびR2読戻しに、APPの起動やゲームへの再接続は使っていません。

## 実ゲームのComplete captureと同一runの保存復旧 — 2026-12-07 JST

run `9f1081a4-d279-4588-9145-b9d05b1b850c` はRuntime Config epoch 46、接続終了指定を含む実APP
SHA-256 `a69d9874b6cc06e0933b475abe4be8d8a4ae1c2d80df3985f60e2e969d5e307a` で実施しました。
最初の `require_info` がTLSN経路で完了し、Chromiumは開始3,899 msでHTTP 200と本文を受け取りました。
送信記録は1件、`response_received` も1件です。上流接続終了、遅延復号、HTTP本文完了を診断で照合しました。
00:18:32.887 JSTにComplete Presentationを生成、00:18:41.722 JSTにWorker ResultのAPP側検証を完了し、
00:18:41.801 JSTにResultのローカル配送が完了しました。

`END` はPAC復元とAuth／端末削除の後に、`tlsn-artifacts/results/` を候補フォルダーとして扱って停止しました。
profileは保持されていました。配送されたResultと候補内の `result-exact.bin` はバイト単位で同一でした。
保存処理を修正し、APPの命名規則・所有者権限・通常ファイル・候補Resultとの完全一致を検査したうえで、
配送用コピーを重複として扱います。候補に対応しない配送、変更された配送、symlinkは拒否します。

修正後に同じrunを `--resume-evidence` で再開し、候補1件・23ファイルを保存しました。
profile削除前後の読み戻しは `TESTPLAY_EVIDENCE_READBACK_VERIFIED` で一致し、
保存台帳SHA-256は `b7fd7b8b87e405b82e70ffe5b6e58bfaf76214b0031272c8eea5796e4df20175` です。
`presentation.bin` は181,262 bytes、`result-exact.bin` は230,371 bytes、
`verifier-execution-receipt.bin` は984 bytes。23ファイルの長さ・SHA-256・権限を再照合し、不足・未記載項目は0でした。
隔離profileとactive-run記録は削除済みです。元の失敗時 `summary.json` は保持し、実行情報と復旧結果は同じ診断フォルダーに記録しました。
保存状態は `PRESERVED_UNVERIFIED`、候補状態は `CAPTURED_PENDING_OFFLINE_VERIFICATION` です。
独立したEvidence最終化とProduction acceptanceは未実施です。

修正前の回帰で同じ保存エラーを再現し、修正後の候補CI相当のNode選択は106/106成功、skip 0でした。
復旧は同じローカル資料だけを使用しました。再プレイ、APP再ビルド、再配備、Hosted CIは行っていません。

## TLSN上流に応答後の接続終了を指定 — 2026-12-07 JST

12月6日の実試行 `18e6afea-999c-457c-9c76-b5ccf4227618` はTLSハンドシェイク完了後、23:35:37.316 JSTに
最初の暗号化応答が遅延復号へ入りました。origin TCPのEOF・復号開始・復号済みHTTPバイトは観測されず、
ブラウザーが開始から8,007 msで最初の `require_info` を中断しました。次の独立した要求は通常ProxyでHTTP 200。
PAC／Auth／profileの後片付けは確認済み、候補は0件でした。

TLSNが選んだHTTP/1.1上流要求にだけ、送信bytesとdigestの確定前に `Connection: close` を設定します。
ブラウザー側との接続制御ヘッダーをそのまま中継せず、証明に使う上流の要求・応答bytesを保持します。
既存の送信回数制限を使い、送信済み要求の結果が不明でも同じPOSTを再送しません。Notaryの復号設定は従来どおりです。

別プロセスのローカルNotaryと、要求の `Connection: close` に応じて接続を閉じるHTTPS originを使用しました。
174,230-byteの合成応答はTLSN通信開始から5,351 msで読み終え、受信bytesを照合しました。APPのGUI・ブラウザー・
実ゲームの開始からの計測は含みません。133-byteの別ケースでは5,132 msでHTTP応答を読み、Complete Presentationの
要求・応答bytesの独立検証まで成功しました。originへのPOSTは各1回です。サーバーが接続を閉じるまで待つ既存回帰も維持しました。
開発ビルドで174,230-byte応答の証明を続けた初回試験は、応答を5,012 msで取得できましたが、証明段階で60秒の試験期限に達しました。
実起動と同じ120,000 msの交換期限を使った隔離 `--release --locked --offline` 再試験では、同じ174,230-byteの
応答を2,370 msで読み終え、その約10.76秒後に177,576-byteのComplete Presentationを受け渡しました。
Separate Notaryの署名・要求と応答のexact bytesを独立検証し、originのPOSTは1回でした。対象テスト1/1成功。
この計測はローカルのTLSN通信と証明経路です。実ブラウザー、cloud WorkerのResult、実ゲームの証拠保存は未確認です。
Notary統合11/11、TLSN関連単体33/33、Proxyの回帰42/42、署名済みResultの回帰13/13はいずれも失敗・skipなし。

Rust/Cargo 1.98.1で `--release --locked --offline --features tlsn-production,custom-protocol` を使いAPPをビルドしました。
Bootstrap pin・公開設定と成果物digestを照合し、正規のローカル `launch.json` のAPP参照を91,784,744 bytes、
SHA-256 `a69d9874b6cc06e0933b475abe4be8d8a4ae1c2d80df3985f60e2e969d5e307a` へ更新しました。
実ゲーム側が接続終了指定を処理して8秒以内に応答を返すか、実ゲームの候補とWorker Resultが残るかは未確認です。
Hosted CI、commit、pushは未実施です。

## 暗号化応答の到着・遅延復号・HTTP受信を分けて記録 — 2026-12-06 JST

別プロセスNotaryを起動し、同じContent-Length付き133-byte応答を使ってloopback HTTPSを比較しました。
応答後にすぐ接続を閉じた場合はHTTP読取りが完了し、応答を送信・flushした後に接続を保持した場合は
500 ms待ってもAPP側へ応答が戻りませんでした。接続を閉じると遅延復号とHTTP読取りが進み、
両試行で応答bytesが一致しました。originへの送信は各1回で、各Complete Presentationの独立検証に成功しました。
これはローカルで確認した復号の接続終了依存です。前回の実ゲームで中断前にどの暗号化データが
到着していたか、ゲーム側が接続を維持していたかは、既存の記録では確定できません。

`capture-events.jsonl` と `summary.json` に、最初の暗号化済みアプリケーションデータ、origin側TCPのEOF、
遅延復号の開始・終了、最初の復号済みHTTPバイト、ヘッダー末尾、本文完了を試行通番付きで記録します。
APPと同じcompact書式の統合テスト実ログを収集処理へ渡し、両試行の段階が順番どおり、EOFが各1回記録されることを確認しました。
暗号化データからEOFまでの計測値は即時終了で1 ms未満、保持で502 msでした。
診断ファイルにはリクエストURL・クエリ・ヘッダー・本文・鍵・トークンを保存しません。
Notary統合10/10、候補Node回帰101/101、失敗・skipなし。実ゲームの再アクセス、Hosted CIは未実施です。

詳細診断版APPはRust 1.98.1で `--release --locked --offline --features tlsn-production,custom-protocol` を使ってビルドしました。
既存APPとのBootstrap pin・公開設定・機能の一致を確認し、正規のローカル `launch.json` のAPP参照を
照合済みの新バイナリ（91,762,872 bytes、SHA-256 `a2be529299c01ee7833806e21fe552510faf0bde6eba2b022ac03f9ebdbb5a8d`）へ更新しました。
実GUIは起動していません。

## 実ゲームでTLSハンドシェイク完了後にrequire_infoが中断 — 2026-12-06 JST

run `d99b889b-a59b-4198-a956-103948c48e02` で修正後の保存処理が
TLSハンドシェイク完了を記録しました。最初のPOSTは19:20:50.877 JST、
ハンドシェイク完了は19:20:54.114 JST、Chromiumの `ERR_ABORTED` は19:20:58.877 JST。
完了後も約4.764秒応答を待ち、8秒の時点で中断しました。ゲーム側TCP中継は
上流から175,394 bytesを読み取りましたが、復号済みのHTTP応答完了は確認できません。
次のPOSTは通常転送で200。PAC／Auth／隔離profileの後片付けは成功、候補0件です。

次の切り分け候補は、MPC設定がアプリケーションデータの復号を遅延する一方、
APPが応答全体を読み終えてから接続を閉じる経路です。既存のloopback Notary統合fixtureは
応答後にorigin側から接続を閉じます。同じContent-Length付き応答を送って接続を閉じる場合と
開いたままの場合を、ローカルのTLSN／Notaryで比較する必要があります。実ゲームで接続が
開いたままだったことや、受信した暗号化bytesのHTTP上の内容は未確認です。

## HTTP spanの末尾で欠落していたTLSハンドシェイク診断 — 2026-12-06 JST

APPと同じcompact tracing formatterで、CONNECT／POSTのHTTP spanを含むログを生成し、
元のランチャーへ渡しました。SDKのハンドシェイク完了行はHTTP spanの後に
`exchange_sequence` を表示するため、旧処理が `version: HTTP/` 以降を除くと
通番が消失し、そのイベントを保存できません。平坦なテスト行は保存できました。

既知の完了／失敗イベントに限り、専用capture spanの末尾から数値通番を抽出してから
安全な記録を作るよう修正しました。ネイティブログ3件中、修正前は2件、修正後は3件
すべて保存され、合成トークンとURLは保存先にありません。候補ローカル回帰101/101、
失敗・skip 0。修正はランチャー側で、APPの再ビルドは不要です。

実試行 `bea814b7-a07f-44fb-a363-f46b030260c0` では、APPが完了行を出していたかは、
保存済みログだけでは確定できません。ブラウザーの8秒取消は独立に観測済みです。
次の切り分けは修正後のハンドシェイク完了時刻と取消時刻を比較し、必要に応じて
管理下のTLSN／HTTPS試験で最初の復号済み応答バイト、HTTPヘッダー末尾、本文完了を
個別に観測することです。

## Chromiumが8秒で最初のrequire_infoを取り消した実測 — 2026-12-06 JST

run `bea814b7-a07f-44fb-a363-f46b030260c0` の保存済み診断を確認しました。
18:55:55.837 JSTに開始した最初の `require_info` は、18:56:03.837 JSTにChromiumが
`ERR_ABORTED`、`cancelled=true`、8,000 msと記録しました。同時刻にブラウザー中継と
APP Proxy橋渡しがクライアント側EOFを観測し、APPの応答読取りが中断しました。
ゲーム側トンネルはその数ms後、ホスト側もその後にクライアント側EOFを観測しました。
取消を指示したブラウザー内部・ページ側の処理と、ゲーム側の最初のPOST受領は未確認です。

Notary接続、grant承認、ゲームTCP接続、MPC設定は完了。TLSハンドシェイク完了と
TLSN応答の記録はありません。次のPOSTは通常転送で200。19:00:33.950 JSTにENDし、
PAC復元・Auth削除・profile削除を確認しました。候補は0件です。

この試行の要約に出た `lastCaptureState: ready` はブラウザー観測の状態が混入した表示です。
既存の保存済み診断は保持し、次回からAPPのcaptureイベントだけがこの欄を更新するよう
修正しました。focused診断回帰2/2を確認しました。

## ブラウザーの取消とゲーム中継の終了診断 — 2026-12-06 JST

隔離Chromiumの専用パイプから、ゲーム画面と `require_info` の要求開始・応答・取消・
通信失敗をホスト側の診断へ記録します。ゲーム用中継4箇所で先に終了を観測した側、
EOF／error／close、既知のエラーコードと通信量も残します。診断ファイルにURL、
クエリ、ヘッダー、本文、Cookie、Chromium内部IDは保存しません。

候補CI相当ローカル回帰は101/101。隔離実ChromiumのダミーHTTPS回帰は1/1。
別オリジンのゲームフレームで、ブラウザーの取消 `ERR_ABORTED`、正常HTTP 200、
相手側が無応答で閉じた `ERR_EMPTY_RESPONSE` を別々に記録できました。
対象外フレームの無視とテスト用トークンの非保存も確認しました。実ゲームで約8秒の
中断元を特定できるかは、次回の実試行で確認します。

## 実ゲームの最初のcaptureは約8秒で中断 — 2026-12-06 JST

run `0a09cf3e-f69d-4712-af49-8ecabea3f41d` のホスト側診断を読み戻しました。
最初の `require_info` は18:34:59.933 JST。Notary TCP、署名済みgrant承認、ゲーム用
TCP接続、MPC設定は完了しました。TLSハンドシェイク完了の記録はありません。
ローカルの要求バッファ書込みは完了し、応答読取りは18:35:07.932 JSTに中断しました。
最初のPOSTの7.999667秒後で、応答読取りの計測は6,136 msです。正確な送信結果は未確定です。

18:35:08.933 JSTの2回目のPOSTは未完了captureとの競合で通常転送され、HTTP 200でした。
利用者は最初のPOSTから199.904秒後にEND。Runtime Config経路の期限は18:41:19 JSTで、
APPの交換上限は120秒です。したがって利用者のENDやこれらの期限による8秒での終了では
ありません。先行要求を待つHTTP処理が落ちるとcaptureがキャンセルされる経路があり、
クライアント側のタイムアウト／切断は有力な仮説です。切断元と原因の実測はありません。

Auth削除、PAC復元、profile削除を確認しました。候補0件、Presentation／Result未確認。
次の切り分けはブラウザー側の要求キャンセルとProxy側の接続終了を同じ時系列に記録し、
ダミーHTTPSで応答前の切断時に既存のcaptureがどう終了するかを確認することです。

## TLSN transportの段階別診断 — 2026-12-06 JST

前回の実試行は約21秒でENDし、先行 `require_info` は送信意図だけ、後続POSTは通常転送で
HTTP 200、候補0件でした。送信意図だけから実際の送信や失敗段階は確定できません。

診断版APPはNotary接続／grant承認、ゲームTCP、MPC設定、実TLSハンドシェイク、
ローカルの書込み、応答読取り、証明とNotary応答待ちを固定コードで出力します。
ランチャーは通番、開始・終了・中断、経過時間、既知の失敗理由だけを残します。
Runtime Configの期限による経路終了も別に記録します。

ローカルAPPのbaseは `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`、診断用ソースSHAは
`0b40b73cdd859047e09f0dee109c109d939abadf` です。Rust/Cargo 1.98.1のreleaseビルドを完了し、旧採用APPと
public configuration／compiled Bootstrapの一致を確認しました。バイナリSHA-256
`2786ddd88bce397361b93b6e8fb3ccfbb5855e9864f54539e6643d2efc1df0ef`（91,773,944 bytes）を専用起動設定に読み戻し済みです。
同じ起動コマンドで診断版を使います。ローカル回帰100/100、Proxyのalpha.15型検査も成功。
実ゲームを使った診断とcapture成功は未確認です。

## 候補0件でも残るcapture診断 — 2026-12-06 JST

実試行では先行captureのローカル処理が終了しておらず、後続の `require_info` POSTは
通常転送でHTTP 200を受けました。終了後の候補は0件で、先行captureの停止段階は
その試行の保存済み資料から確認できませんでした。

通常ランチャーは既存APPの既知ログと送信記録の集計をホストの
`.tlsn-testplay/diagnostics/<runId>/` に保存します。隔離profileが削除されても、
イベント、候補件数、PAC／Authの後片付け結果を参照できます。ローカル回帰100/100、
失敗・skip 0。候補0件の終了とPAC復旧が必要な中断、トークン付きURLの保存除外を
合成fixtureで確認しました。実ゲームでの診断の読戻しとcapture成功は未確認です。

## 隔離ブラウザーの自動起動と2ホストの追加 — 2026-12-06 JST

画面表示を再試行するため、`cdnjs.cloudflare.com:443` と
`hermes-play.games.dmm.com:443` を既存HTTPSトンネルの個別許可に追加しました。
選択したゲームサーバーは既存のAPP Proxy・Notary・TLSN経路を使います。

画面の `Overall: ready` を確認して端末で `READY` と入力した後、明示 `START` で
インストール済みChrome／Chromiumを検出し、隔離環境から艦これのページを開きます。
ローカル回帰98/98、隔離した実ChromeとダミーHTTPSの回帰1/1、失敗・skipなし。
ダミーの自動URL、追加2ホストの素材とAPI、APP Proxyのゲーム要求1件、対象外の拒否を
確認しました。実ゲームの表示とPresentation／Resultは未確認です。

## ゲーム画面の通常HTTPS転送用CA — 2026-12-06 JST

実試行でChromiumからAPP Proxyにゲーム画面取得のGETが届き、APPからの転送が
`client error (Connect)` で停止しました。実行中のAPP専用CA bundleに専用サービス用
GlobalSign rootとAPPのプロキシCAがあり、Notary設定のdigestと一致する Amazon Root CA 1
がないことをオフラインで確認しました。実接続のエラー詳細は記録されていません。

ランチャーが承認済みゲーム接続先CAを新規APP専用bundleとローカルanchorに追加するよう
変更しました。合成サーバーの証明書が専用サービスCAだけでは拒否され、変更後のbundleと
UbuntuのCA再生成後のbundleでは名前検証込みで通過しました。pin不一致は拒否しました。
候補ローカル回帰は98/98、失敗・skip 0。修正後の実ゲーム接続、Presentation、Resultは未確認です。

## ゲーム対象へのCONNECT到達と隔離ChromiumのCA登録 — 2026-12-06 JST

実試行のログで `w16s.kancolle-server.com:443` へのCONNECTがAPP Proxyへ到達しました。
直後にChromiumの `net_error -202` とプロキシの `CertificateUnknown` が出ており、
ゲームHTTPの送信前にブラウザー側の証明書検証で停止しました。

隔離Chromiumの起動前に、その試行のAPPが生成した公開CAだけを独立したHOMEのNSS DBへ
登録し、証明書bytesとSSL trustを読み戻すようにしました。Ubuntu公式 `libnss3-tools`
から取得した `certutil` を専用設定の `tools` 下へ配置済みです。候補ローカル回帰は
98/98、隔離された実ChromeとダミーHTTPSの回帰は1/1で、失敗・skip 0です。
実ゲームでの再試行、Presentation、Resultは未確認です。通信許可リストは拡張していません。

## ゲーム内フレームの接続先をAuto Listenに反映 — 2026-12-06 JST

実試行のブラウザーはゲーム内フレームを `w16s.kancolle-server.com` に開こうと
しました。サーバー番号16はcanonical APP設定、Origin Inventory、Target Approvalの
443番承認に含まれます。今回の試行では接続先の明示指定がなく、隔離APPのAuto Listenは
承認一覧の先頭にあたる `w01y.kancolle-server.com` を使っていました。

前回の試行が終了してから正規の専用起動設定に `app.targetHostname` として
`w16s.kancolle-server.com` を設定しました。生成プロファイルは選択先をAuto Listenの
設定とプロファイルのdigestに反映します。承認資料に一致しない指定は起動前に拒否します。
選択済みゲームサーバーは既存のAPP Proxy・Notary・TLSN経路を使います。
候補workflow相当のローカル回帰は98/98、失敗・skip 0。設定変更後の実ゲーム画面、
Presentation、Resultは未確認です。

## 承認済みの艦これ共通素材経路 — 2026-12-06 JST

明示承認を受け、`w00g.kancolle-server.com:443` を共通素材のHTTPSパススルーに追加しました。
署名済みOrigin Inventory／Target Approvalと選択済みゲームサーバーへのTLSN経路は維持しています。
実Chromeの隔離回帰で、ダミーの共通スタイルシートが読み込まれ、ページに適用されたことを確認
しました。APP Proxyに届いたのは選択済みダミーゲーム対象の1接続だけです。
関連ローカル回帰は96/96、実Chromeは1/1、いずれもskip 0。実サービスでの再試行は未確認です。

## ゲームページの共通素材とDMM画像 — 2026-12-06 JST

実試行のDevToolsでは、DMMの画像 `media.games.dmm.com`、艦これの共通スタイルシート
`w00g.kancolle-server.com`、プリフライトの `hermes-play.games.dmm.com` が失敗していました。
画像の接続先だけを既存の443番TLSパススルーに追加し、実Chromeによるダミー画像取得と
選択済みゲーム対象が引き続きAPP Proxyを通ることを確認しました。候補workflow相当96/96、
実Chrome 1/1、いずれもskip 0です。

共通スタイルシートのホストは現行のOrigin Inventory、Target Approval、ゲームサーバー一覧の
範囲外です。今回の承認範囲では通信許可を追加できず、ホスト単位のHTTPS追加の明示承認待ちです。
`hermes-play.games.dmm.com` の役割とプレイへの必須性は未確認です。
実環境での再試行とゲームcaptureは未確認です。

## DMMフレーム用スクリプトのHTTPS経路 — 2026-12-06 JST

実試行でログイン後のゲームページへ戻り、DevToolsで `osapi.dmm.com` の
`rpc.js` に応答がないことを確認しました。このホストの443番を入口用TLSパススルーに追加しました。
隔離した実Chromeの合成回帰で、ダミーのログイン後にスクリプトを取得・実行し、APP Proxyに
届くのは選択済みのダミーゲーム接続1件だけであることを確認しました。候補workflow相当96/96、
実Chrome 1/1、いずれもskip 0。実DMMでの再試行と実ゲームcaptureは未確認です。

## DMMログイン先のHTTPS経路 — 2026-12-06 JST

実試行のDevToolsでは `artemis.games.dmm.com` の再同意照会がHTTP 401を返し、
遷移先 `accounts.dmm.com` のHTTPSは `ERR_TUNNEL_CONNECTION_FAILED` で停止しました。
観測済みのログインホストの443番を、TLSを終端しない入口用経路に追加しました。
実Chromeのダミー試験で、ゲーム入口からログイン画面への遷移、合成フォームのPOST、
ログイン後のページに戻る動作を確認しました。APP Proxyへ届いたのは選択済みダミーゲーム対象の
1接続だけです。候補workflow相当の回帰は96/96、実Chromeは1/1、いずれもskip 0。
実DMMでのログインと実ゲームcaptureは未確認です。

## DMMゲーム画面を初期化するHTTPS経路 — 2026-12-06 JST

実試行のChrome DevToolsで、`play.games.dmm.com` のゲームページから発生した初期化要求が
`artemis.games.dmm.com` 宛てで失敗していました。このホストの443番を入口用の
TLSパススルーに追加しました。ゲームサーバー向けのTLSN経路は引き続き別です。
実Chromeの隔離回帰で、ダミーの初期化先にOPTIONSとGETが順に届き、APP Proxyを通った
のは選択済みゲーム対象の1接続だけであることを確認しました。実Chromeは1/1、候補workflow
と同じ関連回帰は96/96、skip 0。実サービスでの再試行は未確認です。

## 専用Signerのgeneration 5有効化 — 2026-12-06 JST

承認後、専用SignerにRelease／Freshnessのgeneration 5委任を設定したversion
`0e05eec2-10d0-4367-81c6-9789005505fd` を作成しました。旧稼働版との比較で、実行モジュール、
動作設定、委任以外のbindingが一致しました。新しい委任2件のexact bytesを照合後、
deployment `396fc39b-bb33-4285-ab05-8c296a3bfbd2` の100%稼働と同じ委任の読戻しを確認しました。

正規のRuntime Config運用設定も3委任を同じgeneration 5に揃え、署名と有効期限を再検証しました。
期限は12月7日04:52:22.720 JSTです。正規設定でepoch 27→28の `--check` は
`CHECKED_NO_PUBLICATION`。epochの設置状態は27で、保留操作はありません。
Manifestの公開は、次回の通常ランチャーに任せます。APP起動・ゲーム通信は未実施です。

## 署名委任の期限切れ検出とgeneration 5の準備 — 2026-12-06 JST

epoch 27の設置確認後にgeneration 4のManifest／Release／Freshness委任が失効し、通常起動が
`delegation is not active at signer time` で停止しました。失効時刻は12月6日01:12:41.809 JSTです。
対象ログで試験Auth・端末のcleanup成功、候補0件、その後の読み取りで保留公開操作とactive-runの
不在を確認しました。

デスクトップランチャーは既存の隔離・Notary検査を保ち、試験Auth作成の前に3委任の署名・期限を
確認します。オフライン準備コマンドで、現行のBootstrap pinと同じ用途・鍵・構成のgeneration 5を
作成し、3委任を既存検証器で再検証しました。候補の有効期限は12月7日04:52:22.720 JSTです。
正規設定を切り替えず、候補を指す一時設定でepoch 27→28の `--check` を実行し、
`CHECKED_NO_PUBLICATION` を確認しました。
専用Signerの有効化と本番用起動設定への切替は、この準備の結果には含まれません。
ゲーム通信、実APPの起動、Runtime Config公開は行っていません。
関連ローカル回帰は直列の再実行で127/127成功、skip 0。先行の並列実行では既存の
APPとprivate D-Busの終了テストが1件失敗しており、失敗した回を成功とは扱いません。

## 隔離Chromeの入口HTTPS経路を分離 — 2026-12-05 JST

直前の `ERR_TUNNEL_CONNECTION_FAILED` は、隔離Chromeの中継が選択済みゲーム対象へのCONNECT
だけをAPP Proxyへ通し、入口用HTTPSを許可していなかったことが原因でした。中継を二つに分け、
APPで選択・検証したゲーム対象だけは既存APP Proxy／Notary／TLSN側へ、根拠付きで固定登録した
`www.dmm.com:443` と `play.games.dmm.com:443` だけはTLSを終端しない入口用HTTPSトンネルへ
渡します。後者はAPP Proxy、TLSN capture、候補出力に入りません。通常HTTP、別ポート、他ホストは
拒否し、拒否前のDNSや接続を行いません。`www.dmm.com` は既存入口設定、`play.games.dmm.com`
は2026-12-05のChrome記録を根拠にしています。ログイン・リダイレクト・素材に必要な全ホストが
この2件だけであることは未確認です。ワイルドカードやリダイレクト先の自動許可はありません。

回帰では、START前のゲーム・入口の名前解決とHTTP要求が0件であることを確認し、START後に
合成入口から許可済みの `play.games.dmm.com` へリダイレクトし、素材を読込み、未承認先への遷移を
拒否しました。ページ発生の選択済みダミーゲーム対象要求はfake APP Proxyへ1件だけ届きました。
実Chrome統合テストは使い捨てXvfbとnetwork namespaceを使い **1/1成功**。候補workflowと同じ
launcher／refresh／evidence／profile／egress／Auth選択は **94/94成功、skip 0**、変更スクリプトの
構文検査と対象 `git diff --check` も成功しました。

初回の実Chrome再実行は、`DBUS_SESSION_BUS_ADDRESS` をChromeへ渡した状態で
`Timed out waiting for isolated Chrome to finish the dummy page flow` となり、dummy originへの
HTTP要求は0件でした（入口ホストのbroker側DNS記録はありました）。private D-Bus上でportal／
secret-serviceの起動が観測されました。テストChromeへセッションbusを渡さないよう修正して再実行し、
同じ隔離構成で1/1成功しました。これは本番ランチャーがAPP／Chrome環境から同変数を削除する既存動作
とも一致します。

この結果は合成環境での経路分離だけを示します。実DMM・実ゲーム、実APP／Notary、実Auth、
Runtime Config公開、実ゲームcapture、署名済みResult、候補保存・読戻しは今回実施していません。
実ホストの追加依存は承認根拠を確認して明示登録するまで利用できません。実環境テストの前には
Manifest／Release／Freshness委任とWorker reference期限を再確認し、必要な更新は既存承認手順と
通常ランチャーで行います。

## DMMゲーム入口のトンネル拒否 — 2026-12-05 JST

`ERR_TUNNEL_CONNECTION_FAILED` が報告された回ではepoch 23でAPP／Notary／Chromeが起動しており、
隔離Chromeのセッション記録には `www.dmm.com` と `play.games.dmm.com` がありました。
どちらも選択済みゲームサーバーと一致せず、現行のAPP Proxy中継は403で拒否します。
確認時点で候補は0件です。ゲーム入口を手動で開くよう促していた案内を、ゲームサーバーに限定した
試験であることが分かる記述へ修正しました。DMM側の到達性は測っておらず、今回の修正で接続先は
追加していません。通常のゲーム起動を含む試験には、DMMの入口・認証・必要な素材ホストの通信経路が残っています。

## Ctrl+C後の専用プロファイル復旧 — 2026-12-05 JST

Ctrl+Cの後、run `eb0f27b6-a54f-4fdd-a171-5cae73db2afb` が `recovery_required` になり、
次回起動は隔離事前検査で停止しました。APP／Notary、中継socket、Notary待受が残っていないことを
確認しました。専用D-Busと元の隔離dconf設定で既存のPAC解除スクリプトを実行し、保存されていた
mode・URL・設定の有無への復元と、通常ユーザーのPAC値が操作前後で一致することを確認しました。
同じrunの試験Auth・device・mappingは既存CLIで削除後の読み戻しに成功しました。
`--resume-evidence` の結果は `NO_CANDIDATE_ARTIFACTS`。専用プロファイルとactive-run記録は消失し、
`--cleanup-isolation` で `NO_TESTPLAY_PROFILE`、`--check-host` で
`TESTPLAY_HOST_ISOLATION_AVAILABLE` を確認しました。中断時にPAC復元が完了しなかった原因は
未特定です。復旧作業ではAPP再起動やゲーム接続を行っていません。

## 実Chrome起動、終了、承認対象の絞り込み — 2026-12-05 JST

実行ログではRuntime Config epoch 21とFreshnessが検証され、`READY` → `START` → `BROWSER` が
受理されました。ChromeのバックグラウンドHTTP／CONNECTがAPP Proxyまで届き、外向き接続は
失敗またはクライアント側TLSで終了しました。ゲームURLへの遷移はこのログから確認できません。
`END` 後は `TESTPLAY_AUTH_DEVICE_CLEANED`、`NO_CANDIDATE_ARTIFACTS` と、試験profile・
active-run記録の消失を確認しました。D-Bus警告が残り、PACの値は別途読み戻していません。

修正後のブラウザー中継は、選択・検証済み対象の443番ポートへのHTTPS `CONNECT` だけを
APP Proxyへ渡します。回帰試験では対象外のHTTPとCONNECTに403を返し、APP Proxyへの
接続が0であること、承認対象のTLS要求は1件だけ到達することを照合しました。候補workflowの
関連選択は **93/93、skip 0**。独立したnetwork namespaceで実Chromeと合成証明書を使い、
承認済みダミーHTTPSページを取得し、APP Proxy相当の受信が承認済みCONNECTだけと確認しました。
修正後の実APPによるゲームcaptureと、候補保存・読戻しは未確認です。

## デスクトップ起動とブラウザー隔離の修正 — 2026-12-05 JST

候補SHA `95a3c6a033f54d227aa2589649b719e829572c84` にローカルのデスクトップ起動入口を
重ねた実行ログでは、VS Code統合端末から隔離とAuthの事前検査、試験Auth準備、Runtime Config
epoch 20の公開とFreshness検証、実APP／Notaryの起動が完了しました。`READY` と `START` が
受理され、承認対象の名前解決を経て専用経路が開きました。`BROWSER` は隔離内で `nft` を
見つけられず失敗し、Chromeもゲームページも開いていません。終了後に `TESTPLAY_AUTH_DEVICE_CLEANED` と
`NO_CANDIDATE_ARTIFACTS` が出て、作業用profileとactive-run記録の消失を確認しました。
D-Busの警告は残っており、この回のPAC mode／URLは別途読み戻していません。

ブラウザーのネットワーク設定コマンドは固定の検索パスで `/usr/sbin` も使います。Chromeは
隔離内で非rootに再マップし、ファイアウォールを設置済みのnetwork namespaceを共有します。
実行APPと同じ検索パスで修正前の `ENOENT` を再現し、修正後は既存のkernel回帰と候補workflowの
関連選択 **93/93、skip 0** が成功しました。実Chrome `158.0.8127.88` では、使い捨てのX11画面と
ローカルのUnix proxyを使ってダミーページを表示しました。試験用の起動ラッパーからダミーURLを
渡し、ネットワーク隔離下でChrome固有のサンドボックスを有効にした状態を確認しました。
修正後の実APPとの一連の試験、実ゲームcapture、候補の実保存・読戻し、Hosted CIは未確認です。

## 一コマンドの実APP開始前試験を完了 — 2026-12-05 JST

候補worktreeは `8b9b24a373dcad1210cacb6208e388d5ec65ded1` の未stage差分を含みます。
既存のAuth事前検査修正を通常コードから実PATで再実行し、専用Supabaseで
`TESTPLAY_MANAGEMENT_PREFLIGHT_PASSED` を確認しました。固定SELECTには後片付けと同じ
DBロールを使い、APIキー参照、テーブルと権限の確認を行います。資格情報は記録していません。

専用Signerの稼働version 6とアップロード済みversion 7は、Cloudflareのversion別モジュール取得
（`include=modules,sourcemaps`）で、main名・型・全ランタイムモジュールのexact bytesが一致しました。
モジュールSHA-256は `59ed40d102294cab3fecfa861d98c9dfac775e92bf483e4ca35a89e9a4bfab0d` です。
稼働設定と他のbindingは一致し、差分は承認済みRelease／Freshness委任の2つだけでした。
ETagの差異は旧記録に残しています。既存のupload operationと候補を使い、再uploadせずに
version `650155da-6adc-47df-818b-2aa344868752` をdeployment
`0bade3c6-9be2-42ab-b843-00fc619f1365` で100%に切り替え、Cloudflareの読戻しで確認しました。
Manifest／Release／Freshnessはgeneration 4で、期限は **2026-12-06 01:12:41.809 JST** です。
正規のRuntime Config設定を同じscopeのgeneration 4に更新し、通常refreshの `--check` は
`CHECKED_NO_PUBLICATION` でした。公開は通常ランチャーの更新だけで進めました。

実機再試行で見つかった、隔離側の `TMPDIR` とprofile rootの不一致、生成済みの証跡ディレクトリへの
再作成、隔離Documentsの欠落、APPによるTOMLの再整形、CA登録コマンドと信頼ストアの不足を
ランチャー側で修正しました。設定を書き直しても値が同じ場合にだけ検証が通ります。
APPのローカルCAは専用サービス用の承認済みストアから作った隔離内のコピーに登録しました。
ホストのCAを変更せず、ホスト側のCA更新フックも使っていません。
途中の試験で作成したAuth・端末・mappingは各回の状態を確認して削除し、残存なしを読み戻しました。

隔離Xvfb・private D-Bus・PTYから、正規 `.env` を読み込む通常コマンド一回で、
最終試験のepoch `19` の設置・Freshnessと、実行中のAPP／NotaryのSHA-256を確認しました。
operationは `6087be25-3405-4f17-8212-6c197f7539ab`、公開Manifest digestは
`-WO_4NYci31WUM9wWVJJ_JWr3H2efyDanPPc9V-k-Yc`、Worker referenceの期限は
**2026-12-05 02:09:12.931 JST** でした。

- APP SHA-256 `9cd25542c91419044d307f448289612252fe6ad4278159e2e22972af9700d8bb`。
- Notary SHA-256 `08e6c163f6c07e3b92ecf4b0aff1e8802c0b7fb531a6e4fc030f8271e379e789`。
- 02:00:09 JSTに画面で `Overall: ready` と `Session grant: ready` を確認しました。
  Proxy、PAC、Runtime Config/Freshness、Worker health、forwarder、候補保存もverifiedでした。
  Session成功応答そのものは別途取得せず、画面は署名付きgrantの検証を通ったAPPの状態です。
- `READY` の受理後、ゲーム向け経路が閉じたまま `END` を入力し、終了コードは0でした。
  PACは `none → auto → none`、URLの読戻しdigestは基線に一致し、apply-stateは消失しました。
  APP／Notary／中継は停止し、専用Notaryポート、broker socket、試験profileは残っていません。
  `TESTPLAY_AUTH_DEVICE_CLEANED` により、試験Auth・端末・mappingの削除後読戻しも確認しました。
- 終了時に `A connection to the bus can't be made` が一度表示されました。出力元は未特定です。
  終了コード0、PAC復元、Auth削除はそれぞれ確認でき、ランチャーのcleanup失敗診断はありませんでした。

候補workflowと同じローカル選択はAPP handoff・Worker referenceが **119/119**、
launcher・refresh・profile・egress・Authが **80/80** 成功、いずれもskip 0です。
委任vector検査、変更スクリプトの構文検査、保護対象を除く `git diff --check` も成功しました。
変更後Hosted CIは未確認です。ゲームの `START`、ブラウザー起動、対象のDNS・TCP・TLS・HTTPは
実施していません。Notaryの台帳は既存のものを再利用し、grantは0件でした。Notaryとの証明接続、
実ゲームcapture、Presentation／Resultは未確認です。今回のreadyは記録時点の観測です。

## Candidate retention after END — implementation and local regression — 2026-12-05 JST

The candidate-worktree changes preserve APP-writer candidate bytes outside the disposable
profile. The normal launcher waits for APP shutdown and PAC recovery, performs the existing
Auth/device/mapping cleanup and readback, saves only the bounded writer allowlist under the
canonical launch checkout's ignored `.tlsn-testplay/evidence/<runId>/`, verifies every saved
file's length and SHA-256, and only then removes the profile. The original
`candidate-manifest.json` is copied unchanged; `preservation-manifest.json` records byte
digests and incomplete status, not Evidence verification or acceptance.

The regression covers multiple captures, exact Presentation/Result/receipt readback after
profile removal, zero-candidate cleanup without an empty evidence directory, incomplete
receipt preservation, write-failure/retry with the same run ID, source retention on failure,
unsafe IDs and symlinks, Auth cleanup despite evidence-save failure, cleanup ordering, and
resume preconditions. The evidence test is included in the candidate workflow's local selector.
The workflow-equivalent launcher/refresh/evidence/profile/egress/Auth selector passed
**88/88; 0 skipped**. This includes synthetic fixtures only; this implementation session did
not invoke a real APP, Auth service, Runtime Config publication, Notary, or game origin. All eight
core implementation/test scripts passed `node --check`; targeted `git diff --check` and the trailing
whitespace scan for new files also passed.

The December 5 real APP `Overall: ready` and `READY` → `END` observation described earlier is
historical and was **not rerun** for this change. No real candidate bundle was produced in this
session, so persistence of an actual APP capture remains **NOT_CHECKED**. No game `START`,
browser, or target-host DNS/TCP/TLS/HTTP was used. Hosted CI was not run; Stage A/B/C and
Production acceptance remain **BLOCKED**. Saved candidates must still be independently
verified using the [Production Evidence operator runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/production-evidence-operator-runbook.md).

## Finalized-copy interruption recovery — 2026-12-05 04:08 JST

The two reported interruptions were reproduced with synthetic run directories: a finalized
`presentation.bin` plus matching `.presentation.bin.partial` previously failed strict
directory validation, and a finalized `preservation-manifest.json` plus matching
`.preservation-manifest.json.partial` previously failed strict run-directory validation.
The first occurred because the existing-final branch returned before removing a leftover
partial; the second because an existing ledger went directly to strict readback.

Recovery now accepts only exact known partial filenames. It requires the source candidate,
final file, and partial to be owner-only regular files with identical byte lengths and
SHA-256 before removing the partial. For an existing preservation ledger, it first verifies
the same run ID, the full recorded candidate/file summaries against the current source, all
finalized output bytes, and any corresponding manifest partial. It keeps the original ledger
bytes and timestamp. Orphan partials without a finalized destination, mismatches, symlinks,
unknown entries, and changed run/source inventories fail closed without deleting the partial
or overwriting finalized files.

`--resume-evidence` now reads the saved destination before profile removal and again after
removal. Auth cleanup receipt and PAC absence are checked first; a failed pre-removal readback
leaves the profile in place. No new Auth/device is created. The workflow-equivalent
launcher/refresh/evidence/profile/egress/Auth selector passed **93/93, 0 skipped**, including
exact-file and exact-ledger recovery, mismatched digest, symlink, orphan/unknown partial,
ledger run-ID and source-inventory mismatch, and profile-removal ordering tests. These were
synthetic fixtures; this session did not run the real APP, Runtime Config publication, Auth
service, Notary, or any game-origin request. Hosted CI and actual post-cleanup candidate
readback remain **NOT_CHECKED**. All eight implementation/test scripts passed `node --check`;
targeted `git diff --check` and the trailing-whitespace scan of new files passed.

## 追試: Signer更新と実PAT事前検査の再確認 — 2026-12-05 JST

候補worktreeはHEAD `8b9b24a373dcad1210cacb6208e388d5ec65ded1` のままです。既存の未stage変更を
保持し、stage・commit・push・Hosted CI実行はしていません。

隔離とAuth管理のread-only事前検査を別々に確認しました。最初にprofile未生成の状態でAuth
`--preflight` を呼び、`No generated testplay profile; run the isolation preflight first` で停止
しました。この時点ではSupabase CLIやAuth操作に進んでいません。順序を直して
`corepack pnpm tlsn:testplay "$LAUNCH_JSON" --prepare-isolation` を実行すると、
`TESTPLAY_ISOLATION_PREFLIGHT_VERIFIED` になりました。run IDは
`4f090774-1f5f-4cad-b488-0fdf638a69eb`、profile manifest SHA-256は
`f124ead0a72ff7ed993772a55060c312b34f462ef8754f50d3bcc2671bef29d3`、network policy SHA-256は
`03827f180b3bd07b8548f92cd305d1f1868111b8cd476232c5638cf192417f76`、service CA bundle
SHA-256は `df68841998b7fd098a9517fe971e97890be0fc93bbe1b2a1ef63ebdea3111c80` です。専用4
サービスだけを検証し、ゲームホストの名前解決・接続はしていません。

既存のowner-only PAT参照をdotenvxで読み、Auth管理CLIの `--preflight` を再実行した結果は、
project `yakmlupdjpgsbxfopjja` の `TESTPLAY_MANAGEMENT_PREFLIGHT_PASSED` でした。これはAPI
key参照とcleanup権限のread-only確認であり、Auth user/device/mappingは作成していません。
続いて `--cleanup-isolation` は同じrun IDで `TESTPLAY_PROFILE_REMOVED` を返しました。

Runtime Configのread-only状態はepoch `14`、operation
`a2ff9cc9-51b6-46a0-859e-c86ff25c2017`、`INSTALLED_READBACK_VERIFIED`、Manifest SHA-256
`xTlkK9sFQV-2ABTHrlX_PH74Qp7iYPL8olI1K6Kep2s` でした。Worker referenceの期限は
`2026-12-03T10:02:07.867Z` です。通常の `--check` は正確に
`delegation is not active at signer time` で失敗しました。generation 3のManifest／Release／
Freshness委任は `2026-12-04T03:23:00.523Z` に失効しています。

generation 4の署名済み候補はオフライン検証済みですが、Signerでは未有効化です。
その委任の有効期間は `2026-12-04T16:12:41.809Z` から
`2026-12-05T16:12:41.809Z` までで、Manifest／Release／Freshnessの候補digestはそれぞれ
`y0yNdjex86VENJjZvRfo_PF1K481QeVTY8K5mtT6XFI`、
`Ltk4m4m4bTAFeJEi4vmHP4Yhu-1kwlLTEHHc82gYi68`、
`4KbD1ZJeHbMvR-RZu9YvTZ-y7W4SW20Fht3ML5qhnlA` です。現行Signer version 6
(`89a72000-6e03-48aa-8003-cdb4a56e148e`) は100% activeのままで、version 7
(`650155da-6adc-47df-818b-2aa344868752`) はアップロード済み・未配信です。activeの
`script.etag` は `fbaafc316f444787444abe7a1519d94058828dc542cbc233dcf77b9c7234eb91`、version 7の
readbackは `5aa7038a784f0f62102285f25d586f150ede2bfbd65a041a671ba45a983f3d46` で一致しません。
version 7へ渡したローカルmoduleのSHA-256は既存active moduleの記録
`59ed40d102294cab3fecfa861d98c9dfac775e92bf483e4ca35a89e9a4bfab0d` と一致しますが、
Cloudflareのscript ETagが異なるため同一コードと確定できず、deployしていません。
現在の候補／元worktreeからの再bundleも既存module digestを再現しませんでした。原因は未解決で、
別のbundleを代替採用していません。

Signer upload operation記録
`signer-upload-4edd7f42-1925-4020-bba9-9de7ac34e8bb.json` は、Cloudflare readbackに合わせて
`UPLOAD_READBACK_BLOCKED` に更新しました。記録にはversion 7のID／ETag、active version 6の
ID／100% traffic／ETag、および `uploaded_script_etag_mismatch` blockerをowner-onlyのまま
保存しています。同じgenerationの再uploadや `--resume` は行っていません。Workerへのdeploy、
Runtime Config `--apply`、Manifest公開も未実施です。

候補workflowと同じlauncher／refresh／profile／egress／Auth selectorは **77/77 passed、
0 skipped** でした。Hosted CI、実APP／Notary起動、画面上の `Overall: ready`、署名付き
Session、`READY` → `END`、PAC復元、試験Authの作成・削除は未確認です。APPは起動しておらず、
ゲーム用ブラウザーを開かず、`START`も送っていません。ゲームホストへのDNS・TCP・TLS・HTTP
要求は行っていません。

**再開時の最初の操作:** まずversion 6/7のdeployment readbackと同じupload operation記録を
照合し、既存active ETagを再現する承認済みbuild/upload経路を確定します。その後、
`pnpm tlsn:runtime-config:refresh "$OPERATOR_CONFIG" --status` と `--check` を再実行します。
`--check` が成功するまでは新しいRuntime Configを公開せず、APP/Auth起動にも進みません。

## 追試: Auth管理CLIの明示資格情報preflight — 2026-12-04

候補worktreeはHEAD `8b9b24a373dcad1210cacb6208e388d5ec65ded1` のままです。既存の
未stage変更を保持し、今回もstage・commit・push・Hosted CI実行はしていません。

Auth/device管理CLIを、ホストのSupabase login/keyringに依存しない方式へ変更しました。
`FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE` は承認済みsecret storeにある、固定project
`yakmlupdjpgsbxfopjja` 用scoped PATのowner-only file pathだけを受け取ります。token本文は
owner-only regular fileから管理helperが読み、Supabase CLI実行時の `SUPABASE_ACCESS_TOKEN`
にだけ入れます。環境から継承した同名token・DB passwordは除去し、APP/Notary/relay/browser
には渡しません。keyringまたは保存済みCLI loginへのfallbackはありません。

`--preflight` は固定projectの `supabase@3.2.0 projects api-keys --reveal` と通常の
`db query` を使い、API key/secretの読出し、cleanup対象5テーブルの存在、
`public` schema usage、`member_id_mapping` のSELECT/DELETE、およびservice-roleがcleanupで
使うSELECT/UPDATE/DELETE権限とRLS bypassを確認します。Auth
`--prepare`/`--resume`/`--ensure`/`--cleanup` の前にも必ず同じ
preflightを行います。DB照会は後片付けと同じ通常のCLI/DBロール経路で、SQLは固定の
権限確認 `SELECT` のみです。事前検査ではDELETEや他の書き込みをしません。結果には
project refとpass/failだけを出し、keyやユーザーデータは出しません。CLIからPATの全scope一覧は読めないため、PAT作成時にprojectをこのrefだけに
限定した承認記録との照合が別途必要です。

利用可能な資格情報を探しましたが、この実行環境では
`FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE` と `SUPABASE_ACCESS_TOKEN` は未設定で、
canonical launch configにもcredential参照はありませんでした。既定のSupabase token file
候補と、`.tlsn-testplay` および first-testplay authority store内の
`supabase`/`access-token`/`credential`/`pat` を含むファイル名も確認しましたが見つからず、
秘密値の内容は読んでいません。よって**実サービスのAuth preflight・Auth作成/削除・
Runtime Config更新・実APP/Notary起動は行っていません**。ゲーム用DNS/接続、PAC変更、
`START` もありません。

合成CLIを使うAuth/deviceとlauncherの直接回帰は **35/35 passed、0 skipped**。候補workflowと同じ
Runtime Config deployment selectorは最新状態で **119/119 passed、0 skipped**、
Freshness/Production/readiness selectorは **112/112 passed、0 skipped**、
launcher/refresh/profile/egress/Auth selectorは **77/77 passed、0 skipped** です。
最後のselectorでは安全なpreflight診断テストも通り、信頼しないstderr内の値を
親プロセスへ転送しないことを確認しました。Hosted CIは今回の変更を含むSHAで実行していません。
実APP画面の `Overall: ready`、署名付きSession、`READY` → `END`、PAC復元、一時Auth/device
後片付けはいずれも**未確認**です。

**再開に必要なアクセス:** 専用Supabase project `yakmlupdjpgsbxfopjja` だけにscopeした
`sbp_fc...` tokenを承認済みowner-only storeへ置き、そのfile pathを
`FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE` に指定します。必要scopeはAPI keys read、
API key secrets read、`database_read`、cleanupのための `database_write` です。以後の最初の
実行は候補worktreeから通常の
`FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE=/absolute/managed/path corepack pnpm tlsn:testplay`
です。ゲーム開始前の試験条件は従来どおり維持し、画面で `Overall: ready` を確認するまで
`READY` を送らず、`START` は入力しません。

## 追試: PTY/Xvfbは操作確認、Auth CLIはkeyringで停止 — 2026-12-04 14:51–14:53 JST

候補worktreeのHEADは `8b9b24a373dcad1210cacb6208e388d5ec65ded1` のままです。
変更は未stageのままで、commit・push・Actions実行はしていません。

前回のTTY不足を解消するため、使い捨て `Xvfb`、private D-Bus、`script` のPTY、
0700の一時 `XDG_RUNTIME_DIR` を同じ環境で起動しました。PTY内の `test -t 0` /
`test -t 1` はどちらもtrueで、プロンプトを確認した後にFIFO経由で入力を送りました。
先にTkの使い捨てテスト画面をスクリーン取得・目視し、XTestでボタンを押して
`GUI_CLICK_OK` を確認しました。これはGUI制御経路の確認であり、FUSOU APPの画面確認
ではありません。

通常コマンド `corepack pnpm tlsn:testplay` は一度実行し、隔離preflightは再度成功しました。
policy SHA-256は
`03827f180b3bd07b8548f92cd305d1f1868111b8cd476232c5638cf192417f76`、
CA bundle SHA-256は
`df68841998b7fd098a9517fe971e97890be0fc93bbe1b2a1ef63ebdea3111c80`。専用4サービスの
SNI/CA/TLS検証も成功し、前記のゲーム通信禁止条件を維持しました。

最初の失敗はAuth準備の `--ensure` です。管理CLIのservice-role credential読出し
(`supabase projects api-keys --reveal`)に進んだ際、private D-Busが
`org.freedesktop.secrets` を起動し、ホストのGNOME login keyring解錠ダイアログが表示
されました。画面にはログイン時にkeyringが解錠されなかった旨が表示されました。
パスワードは入力せず、ダイアログをキャンセルしました。コマンド出力は
`tlsn:testplay: Testplay Auth/device --ensure failed (exit 1)`、続いて
`A connection to the bus can't be made` でした。

コード上、管理CLIのcredential読出しはAuth/device managerの `ensure`／intent作成より
先です。従って今回の試行では専用Authユーザー、端末、mappingは作成されていません。
credential読出し結果は得られず、Runtime Configの `--status`／`--apply` にも到達せず、
新規公開・Freshness更新はありません。Notary/APP起動、PAC変更、Session、画面上の
`Overall: ready`、`READY` → `END` は未実施です。`START` とゲーム向け名前解決・通信も
行っていません。

失敗後、`corepack pnpm tlsn:testplay --cleanup-isolation` は
`TESTPLAY_PROFILE_REMOVED` で完了しました。隔離Xvfb/private D-Busは終了し、
APP/Notaryプロセスと既知のlistenerは残っていません。Auth資格情報やPAC stateも
今回のprofileには作成されていません。

**再開条件:** ホストlogin keyringを解錠したり秘密を入力したりせず、専用Supabase
管理CLIのcredentialをこの隔離実行から利用できる承認済み経路を用意することです。
解決後の最初の操作は候補worktreeから通常の `corepack pnpm tlsn:testplay` です。
画面で `Overall: ready` を実測するまでは `READY` を入力せず、その後も `START` は
入力しません。実APP試験・CI・実ゲーム試験は未完了です。

## 追試: 専用CA/TLS検査は成功、対話端末要件で停止 — 2026-12-04

この節が今回の最新状態です。直下の「Isolated profile regeneration」は、CA入力を
まだ登録していなかった最初の試行の時点記録であり、その「再開条件」は本節のCA/TLS
検査で満たしました。

候補worktree `tlsn-first-testplay-migration-20261203` のHEADは
`8b9b24a373dcad1210cacb6208e388d5ec65ded1`。既存の変更を保持し、今回の変更も含め
stage・commit・pushしていません。`justfile`、roaming APP設定、通常のWEB/PAC/CA設定、
Notary台帳、Worker配備は変更していません。

専用サービスTLS検証用入力として、GlobalSign公式配布元
`https://secure.globalsign.net/cacert/Root-R1.crt` のRoot R1 DERをPEM化して、
正規設定の管理領域 `.tlsn-testplay/service-ca-bundle.pem` に配置しました。
Root DERのSHA-256は
`ebd41040e4bb3ec742c9e381d31ef2a41a48b6685c96e7cef3c1df6cd4331c99`、
期限は2028-01-28、保存したCA PEM exact bytesのSHA-256は
`df68841998b7fd098a9517fe971e97890be0fc93bbe1b2a1ef63ebdea3111c80`。
設定値・ファイルを読戻して照合済みです。今回作成した入力であり、過去の承認済み
CAファイルと同じものだとは扱いません。

`corepack pnpm tlsn:testplay --prepare-isolation` は成功し、隔離egress policyの
SHA-256は `03827f180b3bd07b8548f92cd305d1f1868111b8cd476232c5638cf192417f76`。
固定4専用ホストにSNI付きTLSを行い、CA検証とhostname検証が全て成功しました
（以下のleaf SHA-256は出力記録の短縮表示です）。

| 専用接続先 | 検証済みleaf SHA-256（短縮） |
|---|---|
| `tlsn-verify.fusou.dev` | `55fb1826…cc3d0ad` |
| `tlsn-config.fusou.dev` | `c58b0bdd…cf96bf2` |
| `yakmlupdjpgsbxfopjja.supabase.co` | `eaff459a…d62ae` |
| `tlsn-web.fusou.dev` | `ed257b47…bc1447` |

隔離policyのダミー宛先拒否も成功しました。これらの確認はTLS/egress検査であり、
HTTPやAPPの端末認証を意味しません。ゲーム対象ホストへのresolver/DNS、TCP、TLS、
HTTP、ブラウザーアクセス、`START` は一切行っていません。

続けて通常の `corepack pnpm tlsn:testplay` を実行しました。隔離profile生成と専用
サービス検査の後、最初の停止操作はinteractive terminal preconditionで、
エラーは `Interactive testplay requires a terminal; no Runtime Config was published`
でした。実行環境のstdin/stdoutはいずれもTTYではありません。`DISPLAY` /
`WAYLAND_DISPLAY`、Xvfbとprivate D-Busの実行ファイルはありましたが、この実行経路から
APP画面を操作・観測するGUI bridgeはなく、TTY要件も満たせませんでした。
このfail-closed停止によりAuth CLI `--ensure`、Runtime Config `--status` / 更新、
Notary/APP起動より前で終了し、Runtime Configは公開していません。

失敗後に `corepack pnpm tlsn:testplay "$LAUNCH_JSON" --cleanup-isolation` を実行し、
今回のprofile削除を確認しました。Auth・端末・PAC・APP/Notaryプロセスはこの通常起動
試行では作成・変更されていません。従って、新しいepoch/Freshness、署名付きSession、
HTTP 201、画面上の `Overall: ready`、`READY` → `END`、PAC復元、試験Auth cleanupは
今回いずれも**未確認**です。過去のreadinessを今回の成功とは扱いません。

候補workflowと同じローカル選択を実行しました。runtime-config delegation vectorの
`--check`、先行9ファイルのNode test **119/119**、launcher/refresh/profile/egress/Auth
準備5ファイルのNode test **70/70** が成功し、skipは両方とも0です。変更対象scriptの
`node --check` と対象ファイルの `git diff --check` も成功しました。Hosted CIは未実行で、
同一SHAのCI成功とは扱いません。

**再開時の最初の操作:** APP画面を操作・観測でき、stdin/stdoutがTTYとなる隔離Linux
GUI端末から候補worktreeで `corepack pnpm tlsn:testplay` を実行します。通常コマンドが
同じ回の隔離profile/Authを準備し、Runtime Configのstatus・保留operation確認後に通常
更新へ進みます。画面で `Overall: ready` を実測するまでは `READY` を入力せず、
`START` は引き続き入力しません。今回の停止より先の操作が成功したとは記録しません。

## Isolated profile regeneration — 2026-12-04

This is implementation and local-regression evidence only; it is not a new
real-APP readiness observation. Work continued in candidate worktree
`tlsn-first-testplay-migration-20261203`, based on HEAD
`8b9b24a373dcad1210cacb6208e388d5ec65ded1`. Existing worktree changes were
preserved. The changes from this task remain uncommitted and unstaged.

The launcher can now create a fresh short-lived `/tmp/fusou-tp-*` profile from
approved persistent inputs when the previous profile path is gone. It records
the effective generated file digests in the private profile/run record, uses
the generated profile for the APP and Auth CLI, and runs isolation preflight
before Auth or Runtime Config work. The offline Notary-origin observation
helper also reads the APP config from the active generated profile rather than
the removed legacy path. The Auth lifecycle still verifies ownership and
device-key correspondence; no real Auth operation was run.

The canonical launch config was checked without printing its contents. Its
required `networkIsolation.serviceCaBundlePath` and
`serviceCaBundleSha256` inputs are absent. The first operational attempt was
isolation-only and failed closed:

```sh
pnpm tlsn:testplay "$LAUNCH_JSON" --prepare-isolation
# tlsn:testplay: Missing approved dedicated-service CA bundle path
```

The check was run before Auth, Runtime Config, Notary, or APP startup and did
not create a profile; a follow-up check found no `/tmp/fusou-tp-*` profile
owned by this run. The profile generator rejects missing, mismatched,
symlinked, host-store, or group/other-writable CA inputs; it does not substitute
the host CA store or resolver. No approved CA bundle or matching digest was
available in the permitted launch inputs, so no profile, Auth/terminal
credentials, Runtime Config refresh, GUI APP run, PAC change, `READY`/`END`, or
Supabase write was attempted. The previously recorded epoch 14 Worker
reference remains expired; no new freshness was obtained.

Candidate workflow test selection:

```sh
node --experimental-strip-types --test \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-refresh.test.mjs \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-launch.test.mjs \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-profile.test.mjs \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-game-egress.test.mjs \
  packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.test.mjs
```

Final result: **65 passed, 0 failed, 0 skipped**. This includes repeated
profile creation/removal, old-profile-path removal, CA missing/digest mismatch
gates before Auth or network preflight, egress-preflight failure cleanup,
generated-profile Auth resolution, dedicated-project checks, and owner/device
mismatch cases. The first rerun exposed a test-fixture issue: OpenSSL created
the synthetic CA with group-write permission under this host's umask. The
fixtures now set mode `0600`; the full selection then passed. Changed-script
`node --check` and `git diff --check` passed.

The generated nftables policy was loaded in a disposable user/network
namespace and a loopback dummy listener at `127.0.0.7:18080` was denied. A
host-namespace `nft --check` attempt could not initialize netlink
(`Operation not permitted`); the isolated namespace test is the successful
policy-load and dummy-egress result. The game target resolver was not invoked;
no game-host DNS/TCP/TLS/HTTP or browser access occurred. Two inactive
test-generated profiles from prior local test attempts were inspected, found to
contain no Auth/PAC state and no process references, and removed by exact path.

**Reopen condition:** obtain the approved dedicated-service CA bundle and its
exact SHA-256 from the managed approved store, add those inputs to the canonical
launch config through the authorized path, then rerun the isolation-only
`--prepare-isolation` command above. Only after it passes should the isolated
GUI, Auth `--prepare`, Runtime Config refresh, `--check`, and real APP sequence
resume. No game start is authorized by this record.

## 修正版での実APP再試行 — 2026-12-04 01:36 JST

作業開始時の候補worktreeは `tlsn-first-testplay-migration-20261203`、
HEAD `8b9b24a373dcad1210cacb6208e388d5ec65ded1` で clean だった。
隔離GUIのXvfb/private D-Bus上でテスト画面の表示と入力は確認したが、
これはFUSOU APPの起動確認ではない。

**最初の停止点は隔離profileの欠落。** 元の
`.tlsn-testplay/launch.json` が参照する一時profileが存在せず、
`tlsn-testplay-auth-device.mjs --prepare` はprofileの `lstat` で
`ENOENT` となった。専用Supabase資格情報の読出しやAuth・端末への
リモート書込みより前の失敗であり、今回は一時Auth・端末を作成していない。
APP設定、egress policy/helper、hosts/NSS/resolver設定、CA overlayもこの
profile内で見つからず、承認済みdigestと一致する復元元も確認できなかった。
欠落の原因は未確認。digestを書き換えたり、別内容で代用したりしていない。

復元可能な独立状態として、Runtime Config更新CLIの読み取り専用
`--status` を実行した。epoch `14`、operation
`a2ff9cc9-51b6-46a0-859e-c86ff25c2017` は
`INSTALLED_READBACK_VERIFIED`、Manifest digest は
`xTlkK9sFQV-2ABTHrlX_PH74Qp7iYPL8olI1K6Kep2s`、
approved configuration digest は
`B4-uLviNYxJcC9yIwJT8z93cpvFRd1Ca5uZspeXUDXs`。ただしWorker referenceは
`2026-12-03T10:02:07.867Z`（12月3日19:02:07 JST）までで、今回の時点では
失効済み。通常更新・Freshness取得・APP起動は行っていない。

この試行では `--check`、通常 `tlsn:testplay`、Notary起動、APP起動、
Runtime Config公開、Auth準備を実行していない。`READY`/`END`も未実施で、
PAC復元、署名付きSession、画面上の `Overall: ready`、プロセス終了は
未確認。ゲーム対象へのDNS・TCP・TLS・HTTPはこの試行では行っていない。
実行APP/Notary digestはない。保護されたlaunch設定や実行環境は変更せず、
この節の追記だけを行った。

**再開時に最初に行う操作:** 承認済み保管先から隔離profile一式を復元し、
launch設定に記録された各digestとの一致、ゲーム向け名前解決・通信を
発生させないegress境界、APP設定とCA overlayを起動前に検証する。復元が
確認できた後にのみ、隔離GUIを維持してAuth準備、Runtime Config通常更新、
`--check`、実APP試験へ進む。

## Shutdown regression hardening and validation

This code-level update follows the live APP run below; it was not present in
that run, and no APP, Notary, real PAC setting, Supabase service, or game host
was used for this regression work. The previous run record names the approved
APP digest as
`9cd25542c91419044d307f448289612252fe6ad4278159e2e22972af9700d8bb` and the
approved Notary digest as
`7b64c306cdd7e8e1fb50a62e6d31264c6ec8051be4c88c8e6d8bfa2b1a005301`; it does
not contain an execution-time `/proc/<pid>/exe` digest. Therefore the exact
executed APP and Notary digests for that historical run remain
**UNCONFIRMED**. The separately recorded Notary artifact digest
`08e6c163f6c07e3b92ecf4b0aff1e8802c0b7fb531a6e4fc030f8271e379e789` is not
evidence of which executable ran and does not replace the run record. The
live-run launcher source revision was
`2ee3a11a1fe08c5a67fa4f0c2ff228308e0c6e47`; it predates the changes in this
section.

The launcher now records the running APP and Notary executable hashes from
`/proc/<pid>/exe`, together with the launcher commit/source hash and Runtime
Config epoch. It writes only this non-secret metadata to
`<isolated-app-profile>/.testplay-records/` (directory mode `0700`, record
mode `0600`) and emits a bounded subset to stdout. This is for the next run;
it does not retroactively identify the historical processes.

Cleanup now has fixed diagnostic codes for the failing step, a single-flight
APP shutdown shared by `END` and overlapping cleanup, a PAC-state readback
before reporting `ENDED`, and a preserved recovery state if restoration cannot
be confirmed. The private `dbus-run-session` is awaited through APP exit, so
the bus remains available while the APP handles SIGINT and restores PAC. The
control socket is retained until the `END` handler completes; its response is
sent only after PAC-state readback. The real APP warning recorded below has
not been reproduced with the real APP, so its original cause and whether its
two messages shared a cause remain **UNCONFIRMED**.

Local regression testing uses a disposable fake APP, a private D-Bus, and a
temporary PAC-state file only. The first run exposed a fixture issue: the fake
Node APP exited immediately after announcing readiness because a signal
listener alone did not keep its event loop alive. The fixture now remains
alive deterministically; its SIGINT handler successfully uses the private bus,
removes the PAC fixture, and exits before the private bus socket disappears.
Separate regressions verify successful `END` acknowledgment only after PAC
readback, single-flight shutdown on overlap, and injected PAC-restoration
failure remaining unsuccessful. These results do not establish behavior of
the real APP or OS PAC integration.

Validation in this worktree: the candidate Node selector passed **59/59**
tests across refresh, launcher, game-egress, and Auth/device suites;
`node --check` passed for the changed launcher/Auth scripts; and
`git diff --check` and workflow YAML parsing passed. The candidate workflow
now runs the Auth/device lifecycle tests and installs the private-D-Bus test
dependencies. The source
tree for these local regressions was based on pre-change HEAD
`2ee3a11a1fe08c5a67fa4f0c2ff228308e0c6e47` plus the launcher changes in
implementation commit `f5dce0fca36bea40eee7f6a70b7f6feb982aca29`. These tests
did not launch the real APP. The live APP run above used the older launcher
revision and must not be attributed to this fix.

The test-only Auth/device CLI is fixed to the dedicated project and original
`.tlsn-testplay/launch.json`. For the next scheduled APP run:

```sh
LAUNCH_JSON=/home/ogu-h/Documents/GitHub/FUSOU/.tlsn-testplay/launch.json
node --experimental-strip-types packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.mjs --prepare --launch-config "$LAUNCH_JSON"
```

Only if `--prepare` was interrupted or its result was uncertain, run
`node --experimental-strip-types packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.mjs --resume --launch-config "$LAUNCH_JSON"`
to recover the recorded identity rather than creating another. After `END`
and PAC readback, run
`node --experimental-strip-types packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.mjs --cleanup --launch-config "$LAUNCH_JSON"`.
The CLI reads its server-only key through the managed Supabase CLI, verifies
non-anonymous Auth ownership and the registered Ed25519 public key, and
removes only the identity recorded for that run. Its lifecycle and mismatch
cases were tested against a fake backend; this code update made no real
Supabase writes and created no temporary credentials.

## Live APP readiness and ordered shutdown — 2026-12-03

This is the latest observation and supersedes the earlier "APP blocked before
start" stop point below. The run used branch
`tlsn-first-testplay-migration-20261203` at HEAD
`2ee3a11a1fe08c5a67fa4f0c2ff228308e0c6e47`; no APP, Notary, or Worker rebuild
or deployment was made. The approved APP executable SHA-256 was
`9cd25542c91419044d307f448289612252fe6ad4278159e2e22972af9700d8bb`, and the
approved Notary executable SHA-256 was
`7b64c306cdd7e8e1fb50a62e6d31264c6ec8051be4c88c8e6d8bfa2b1a005301`. Both
remain distinct from the `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf` source
baseline. The existing v2 Worker deployment and Notary ledger recorded below
were reused.

**Runtime Config and Notary.** The `--check` immediately before launch passed,
including offline Notary preflight. The normal launcher refreshed the short-
lived Worker reference, published Runtime Config epoch 14, and reported
Freshness verified. Its isolated launcher confirmed the Notary process bound
`127.0.0.1:47047` before APP startup. This listener check is separate from the
readiness page's TLSN connection observation; no Notary capture was started.

**Real APP observation.** Ran `pnpm tlsn:testplay "$LAUNCH_JSON"` from the
candidate worktree with the original absolute `launch.json`. In the isolated
APP profile, Run Proxy Server was On, the server selector remained at its
Auto Listen default, and Open KanColle was Off. Pressed APP Start, opened
TLSN readiness, and clicked Read current readiness. At
`2026-12-03 18:58:36 JST`, the actual screen showed `Overall: ready`:

- Proxy listener, PAC server, PAC application, Runtime Config / Freshness,
  Worker health, Forwarder initialization, and candidate evidence saving:
  `verified`.
- Session grant and current capture: `ready`.
- The production binding provider requires HTTP 201 Created and verifies both
  the signed Session receipt and Session Context Grant before a binding can be
  ready (`packages/FUSOU-PROXY/proxy-https/src/real_tlsn.rs`). The APP's
  readiness snapshot exposed statuses only; no token, grant, or receipt bytes
  were recorded here.
- Separate browser-via-PAC, Notary connection, observed server identity,
  evidence, and gameplay authorization checks remained `not_checked`. No
  Presentation, Result, Evidence, Stage A/B/C, or Production acceptance was
  attempted.

After visually confirming `Overall: ready`, sent `READY`, then `END` at the
next launcher prompt. `START` was never sent. Open KanColle stayed Off, the
game route remained closed, and no game-host DNS, TCP, TLS, or HTTP was
performed. The dedicated-service egress probe passed before APP startup.

**PAC, process, and identity cleanup.** The isolated PAC mode and PAC URL
digest both matched the recorded pre-run baseline after END, and the APP PAC
apply-state file was absent. The APP, Notary, relay, proxy listeners, and trial
Unix control sockets were closed; Xvfb was stopped and the private run/profile
directories were removed.

Before APP startup, the dedicated Auth/device CLI returned
`TESTPLAY_AUTH_DEVICE_READY`; project, non-anonymous Auth user, owner mapping,
canonical user match, registered device public key, active device state, and
owner-only APP credentials were read back. Its provision/readback/cleanup
lifecycle also passed against the disposable isolated Supabase stack, which
was stopped and cleaned separately.

The dedicated Auth/device CLI was run with `--cleanup`; it reported
`TESTPLAY_AUTH_DEVICE_CLEANED`, with the temporary Auth user deleted, device
revoked/deleted, owner and public-ID mappings deleted, and APP credentials
removed. The cleanup path read back the remote Auth, mapping, device, proof,
and nonce rows before removing the local credential files.

The shutdown log also emitted `A connection to the bus can't be made` and
`Isolated APP/Notary cleanup was not confirmed`. I did not suppress that
diagnostic: independent readback confirmed the APP PAC baseline and absent
PAC-state file, and process inspection found no APP, Notary, relay, or proxy
process remaining. The wrapper's cleanup warning itself remains unexplained.

**Startup blockers encountered and fixed before the successful run.**

1. The original `.testplay-session-` directory suffix exceeded the Unix socket
   path limit; the private run directory now uses `.testplay-`.
2. The isolated system-command PATH omitted `/usr/sbin`, so `nft` was not
   found; only the system-command environment now adds `/usr/sbin:/sbin`.
3. The 10-second control-channel wait was shorter than the egress probe's
   45-second deny check; the isolated startup wait is now 120 seconds.

Validation in this worktree: `node --check` passed for the launcher and its
test file; `node --test packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-launch.test.mjs`
passed 14/14; targeted `git diff --check` passed. No commit or push was made.

## Operational v2 cutover — Notary initialized; APP blocked before start — 2026-12-03

This update supersedes the pre-operation snapshot below. The successful
candidate worktree is based on `a6b0f528dd12f2f6e3ec2978438e8634b3b94833`;
the migration implementation at
`e145a69e7f2601d736c1e531403859c54ea46710` passed Hosted CI #154 and the
readiness-document update at
`2ee3a11a1fe08c5a67fa4f0c2ff228308e0c6e47` passed #155. These operational
steps used that migration worktree, not a rebuilt APP, Notary, or Worker.

**Dedicated deployment and Runtime Config.** The v2 Verification Worker was
read back at 100% on deployment
`284e5645-5268-4d66-8e2d-043cb2692547`, version
`27aa63dd-3cd3-45e3-b61c-326edbc359c1`. The private Signer was read back at
100% on deployment `4ca50ba1-ebbb-4a4a-ba3d-a8dbed92cf33`, version
`89a72000-6e03-48aa-8003-cdb4a56e148e`; only the approved generation-3
delegations changed, with the active code source and bindings preserved.
Manifest, Release, and Freshness generation-3 delegations were applied.
The installed Manifest carries generation-3 Manifest delegation digest
`PiCQQ7WMq3vrrnS7fQpFc2a69retqMDnxwvS4R1cI5o`; the Release and Freshness
delegation digests are respectively
`drI8QHifUb_MNa1JAB5e9M5KhlGR7gUZAl92SQEyCCw` and
`JNeM28wjIPMAAaRq9kNCUduuTQEvCQRWPStNwVdlCY4`. The Release and Freshness
delegations are valid from `2026-12-03T03:23:00.523Z` through
`2026-12-04T03:23:00.523Z`.

The existing Coordinator Release was epoch 7 before migration. Approval and
prepare selected the actual successor epoch 8. `--apply` installed operation
`52f12ec1-2af1-4a11-8a48-a55a68770530`; it returned
`INSTALLED_AND_FRESHNESS_VERIFIED`. The exact Manifest digest is
`3_NR73LF00ylk4lTYznq7zT1y11t5JLplpFnbxa5u-Y`, the approved configuration
digest is `B4-uLviNYxJcC9yIwJT8z93cpvFRd1Ca5uZspeXUDXs`, and the Release Record
digest is `d0sAZ3RtajBJdqeIJSqkXVsZfG4gtnS5DCJ4Jobvl30`. A later read-only
`--status` still returned `INSTALLED_READBACK_VERIFIED` at 2026-12-03
12:44:44 JST. The Worker reference ended at
`2026-12-03T03:41:39.544Z` (12:41:39 JST), before that status check; this
epoch is installed history, not current APP readiness. The Manifest expiry
was `2026-12-03T04:01:34.486Z`.

**v2 Notary.** The offline operational preflight returned
`NOTARY_PUBLIC_CONFIGURATION_MATCHED_OFFLINE` with
`gameplay_authorized:false`; the public export, registration, Session
Authority registry, and trust inputs matched the approved v2 scope. An
initial one-time-init guard failed with
`Prepared v2 Notary scope and loopback config do not match`: the wrapper
looked for identity fields directly on `preparedV2Scope`, but those fields
are recorded under `scopeRecord.scope`. It failed before creating the ledger
directory or invoking `init`. After correcting the field lookup, the single
`fusou-notary init` invocation succeeded at
`2026-12-03T03:37:54.939Z`. Its owner-only record digest is
`5jWZFPxzR5xtFL1SD-wm-70mO6c8_9LffVWPTms-r5U`. The ledger directory is mode
0700; its three files are owner-only mode 0600, and the ledger contains zero
grants. `127.0.0.1:47047` was closed after init; `serve` was not started.

After ledger initialization, the original ignored `.tlsn-testplay/launch.json`
was switched to the recorded v2 Notary, registration, Session Authority
registry, and Runtime Config paths. The independently pinned Bootstrap signer
was retained, and the v2 trust high-water was set from the installed epoch-8
Manifest. The resulting launch-config digest is
`k_-1lfeHK3dJkDpCHMLzc37WmvlpdY0HdKxnRN5eBcM`.

**APP stop point.** The read-only Supabase CLI project listing confirmed the
dedicated `fusou-tlsn-testplay` project is `ACTIVE_HEALTHY`; no Auth or
database write was made. Running
`pnpm tlsn:testplay "$LAUNCH_JSON" --check` stopped with the exact error
`Missing or invalid dedicated APP Auth session`. The isolated profile has
neither `fusou-auth-session.json` nor `fusou-auth-device-key.json`. No
temporary Auth user or device was created. The repository's supported
`anonymous-sync/v2/register` path requires a game `api_member_id` and creates
an anonymous canonical owner when no mapping exists; it is not an approved
way to attach a newly created non-anonymous Auth user to a TLSN device.
Do not fabricate that identifier or insert ownership rows directly.

The check stopped before Runtime Config refresh, Notary/APP startup, PAC
changes, or UI interaction. No signed APP Session/HTTP 201, `Overall: ready`,
`READY`, or `END` was observed. No `START` was sent, and this work made no
game-host DNS or network request. PAC was not touched. The Worker reference
is now expired, so after completing the approved temporary Auth/device
enrollment, first rerun `pnpm tlsn:testplay "$LAUNCH_JSON" --check`; then run
`pnpm tlsn:testplay "$LAUNCH_JSON"` to refresh/install current Freshness and
start the isolated services. The APP's Auto Listen/Proxy/Open KanColle
settings and on-screen readiness still require a real desktop interaction.
This session had no native desktop-control tool; only browser controls were
available.

## v1-to-v2 migration tooling — local verification only — 2026-12-03 (pre-operation snapshot)

The candidate now has an explicit migration-approval command, a prepare path
that runs the existing Notary operational preflight against the exact
publication bytes, and an apply/status/resume path that preserves the same
operation and request bytes across an uncertain result. An installed operation
can be recovered from historical evidence after its play window expires;
expired `NOT_FOUND` candidates are retained and are not resent. The v2
Runtime Config is resolved separately from the Notary operator configuration.

On the candidate worktree based on `a6b0f528dd12f2f6e3ec2978438e8634b3b94833`,
the refresh, launcher, game-egress, Manifest, and Notary-preflight regression
set passed **86/86** with no skips. The Coordinator runtime suite passed
**76/76**. These are local synthetic tests. After commit
`e145a69e7f2601d736c1e531403859c54ea46710`, Hosted CI
[#154](https://github.com/tsukasa-u/FUSOU/actions/runs/46933178093) passed
all four jobs at that exact SHA.

The first operational `--approve` command from that successful worktree stopped
during launch-rooted context loading with `Missing runtimeConfigPath path`.
No signature, Coordinator request, publication, or current-state write occurred.
The referenced `preparedV2Scope` still has no Runtime Config path or independent
registration approval digest; its root-approval and Worker-deployment records
are false, Runtime Config publication and ledger initialization are false, and
the recorded v2 ledger path is absent. Do not change those fields to `true` or
fill the digest from the candidate bytes alone. The existing Manifest approval
key is not a Worker-registry root. The previously recorded Manifest, Release,
and Freshness delegations expired on 2026-12-02; no successor was applied.

The three Cloudflare Workers Builds checks for the candidate push completed,
but read-only Wrangler deployment history still showed the existing active
versions dated 2026-11-29 for `fusou`, `fusou-workflow`, and
`fusou-url-shorter`; no normal production deployment was observed.

Operational v2 readiness remains unestablished: no v2 Runtime Config Release
has been installed, no v2 Notary ledger has been initialized, and no real APP
Session or `Overall: ready` observation has been made. No Auth or device was
created, no APP/Notary was started, and no game-host DNS or connection was
attempted. PAC was not changed.

## Live Freshness retirement completed; successor admission rejected — 2026-11-27

[Candidate run #149](https://github.com/tsukasa-u/FUSOU/actions/runs/45969693009)
passed all four jobs at `1c77b15b5c1a4e150ab1a22af9e859cbf18392fa`.
The dedicated private Signer was updated to Cloudflare version
`7e183a09-c65c-4901-8efe-84e62653c0d3`, with the existing SQLite namespace
and R2 bucket. The signed retirement returned `RETIRED` for the sole
retained issue. A read-only lookup returned the same receipt, with fence
3 retired and fence 4 recorded. The original operation is `REJECTED`, has
no finalized bytes, and its nonce remains consumed.

The signed epoch-2 candidate passed standalone Manifest and artifact
verification. The private update returned HTTP 409 and the operation lookup
returned `NOT_FOUND`. Read-only SQLite metadata showed no admission, no
pending writer and the original epoch-1 head. The exact epoch-1 Manifest
fails current-time verification after expiry and passes at the signed
Release Record's `authorized_at`; the Record binds the same Manifest digest.

The Coordinator now revalidates committed predecessor evidence at the
verified Record's authorization time. New Release admission, install, and
Freshness still validate their current inputs and expiry. The new runtime
regression failed on the original code. With the fix, the Coordinator
typecheck and all 76 local runtime checks passed with no skips. The Gateway's
public domain, live successor publication, APP Session and first authorized
capture are pending. Stage A/B/C and Production acceptance remain `BLOCKED`.

## Candidate CI Ubuntu package sources — 2026-11-27

Hosted run [#148](https://github.com/tsukasa-u/FUSOU/actions/runs/45968849206)
failed in APP preflight before compilation. The runner's Microsoft Ubuntu
repository returned HTTP 403 during `apt-get update`. The candidate workflow
installs its Ubuntu build and test packages using the image's Ubuntu sources
explicitly. The requested packages, Clang pin and test steps are unchanged.

## Signed retirement of an unconfirmed Freshness issue — 2026-11-27

Read-only Cloudflare SQLite queries found exactly one issue with
`RESULT_UNKNOWN`, a retained blocker and a persisted signing claim. Its
response bytes, length and digest are all absent. The Release is still
`AVAILABLE`. The query wrote zero rows. This leaves no finalized response
to read back, and does not establish whether a signature was computed.

The local Coordinator adds a private DO RPC for retiring that exact class of
issue. The operator presents a canonical Ed25519 approval verified against a
separately configured recovery key. The approval covers the Coordinator ID,
profile, chain, restore epoch, issue ID, request digest, old fence, installed
state, incident ID and validity window. One SQLite transaction records the
approval and receipt, advances the fence, and permanently rejects the old
operation while preserving its request and nonce. [Cloudflare SQLite transactions](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#transactions)

An exact authorized replay returns the same receipt, including after a
restart. New Freshness requests remain blocked on the retired Release state.
The existing writer may advance to a newly verified Release, after which
only new challenges can be issued. The regression includes a real fixture
signature lost before finalization and tests rejection of that late signature.
A caller with an unregistered key, an out-of-window approval, or mismatched
target, request, installed state or fence cannot perform the retirement.

The Coordinator runtime suite passed 75/75 with zero skips or RPC disposal
warnings. Coordinator typecheck passed. The retirement regression uses a
generated test authority and isolated SQLite/R2 state. The deployed Signer has no recovery key or management route for this
operation. This change has not been deployed or verified in Hosted CI. The
live issue remains retained and the Gateway remains private. Stage A/B/C and
Production acceptance remain `BLOCKED`.

## Freshness UTC comparison fixed in the local candidate — 2026-11-27

An isolated Coordinator runtime test reproduced a post-claim failure with the
Worker clock one millisecond behind the Coordinator. Before the fix, the
release-state reader returned `RESULT_UNKNOWN` before reaching R2. The fix
compares the two clock observations after exact R2 readback and before the
reader accepts the Release as current. The Coordinator's persisted monotonic
check and the Manifest, Release and delegation validity checks remain in
effect. Cloudflare documents that deployed Workers' timers advance after I/O.
[Workers timer behavior](https://developers.cloudflare.com/workers/runtime-apis/performance/)

When the Worker clock catches up during readback, the runtime test verifies one
signature and exact finalized bytes. With a persistent mismatch it verifies
zero signatures and a retained `RESULT_UNKNOWN` blocker. The private Signer
now logs the phase and a fixed error code when a caught failure leaves an
issue unconfirmed. The deployed failure could still have occurred at another
post-claim step. Its exact cause remains unconfirmed.

Node 22.16.0 passed Domain tests (33/33), Coordinator runtime tests (74/74),
both typechecks and the Gateway runtime suite. The existing candidate
workflow covers these checks.
Changes are local. The deployed retained issue and Release were left alone.
A recovery path with evidence or authorized fencing is still required for that
issue, followed by a fresh Worker observation and signed Release update.
Hosted verification of this change is `NOT_CHECKED`. The Gateway remains
private. Stage A/B/C and Production acceptance remain `BLOCKED`.

## Initial Runtime Config installed privately; Freshness blocked — 2026-11-27

The initial Manifest V3 for selected Worker source
`c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf` was issued after authenticated
Cloudflare deployment and Custom Domain readback. The independent approval,
the Manifest signature, exact bytes of all five artifacts, and trust pins
verified locally. The epoch 1 Manifest SHA-256 (unpadded base64url) is
`Ie2WDzdZpQztaQ2-OU-oUP0rciseSU-chAYrhaQ2aVk`. Its Worker reference age
window ended at `2026-11-27T03:29:26.365Z`.

Seven objects were placed in the dedicated private R2 bucket. The immutable
artifacts and snapshot were written with create-only conditions. The Manifest
pointer was created only if absent, after the immutable byte readbacks.
The signed Release Commit Record binds the actual pointer ETag
`33692ea865e24422385b0325fda6647c` and has digest
`ingKZfCu_F_zWn8sgp8oqcWLrWGzoMTgblbh3Vb1zso`.
Separate Release and Freshness delegations were verified before enrolling
the two child keys and management capabilities on the private Signer.
The Bootstrap and approval private keys stayed local.

Signer version `3bde1d70-efc9-41af-8d93-88e9d2c546e5` registered
Genesis operation `7467e54c-9d93-435c-b24b-751b65e59097` once through the
private Service Binding. The apply response and subsequent read-only status
both reported `INSTALLED`, Release `AVAILABLE`, install `INSTALLED`.
The initial `NOT_FOUND` status uses CLI exit code 1. That status stopped the
first shell sequence before it sent an apply. The subsequent sequence sent
the first and only apply.

Through a private Service Binding to Gateway version
`55aecfbc-8363-4c11-b15c-c1251a5a7a2e`, the Manifest, immutable snapshot, and
all five artifacts returned HTTP 200 with the expected exact bytes. The
Freshness POST returned HTTP 502 `invalid_freshness_response`. The Signer
diagnostic showed `private_signer_result_not_finalized`.
A read-only Coordinator query confirmed one issue in `RESULT_UNKNOWN` with
the signing claim and blocker retained. The Release remained `AVAILABLE`
and current state stayed installed. The query wrote zero rows. The exact
failure point after the signing claim is unconfirmed. The Gateway and Signer
remain private. No Custom Domain was added for `tlsn-config.fusou.dev`.

Preserve the installed Release and issue blocker while diagnosing the
post-claim path. Use an isolated reproduction for new challenges. Follow the
existing [Unknown and recovery contract](docs/runtime-config-freshness-contract-revision-proposal.md)
before any production recovery. The selected revision exposes no operator
recovery RPC for this retained issue. Refresh the Worker observation and
advance the signed Release through the supported path before APP testing once
recovery is possible. Live APP and Game Server traffic were not started.
Stage A/B/C and Production acceptance remain `BLOCKED`.

## Independently signed approval for the initial Manifest — 2026-11-27

The operator approved registration of a separate approval authority for the
first testplay Manifest. Its Ed25519 public key is pinned in the local
operator tooling for source `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`,
epoch 1 and `https://tlsn-config.fusou.dev/tlsn/runtime-config/v2/manifest.json`.
The approval signature binds the Bootstrap root, exact Manifest delegation
bytes and approved configuration digest. The initial preparation path checks
the approval before Cloudflare observation and again before signing. The
generic publisher still has its existing registration gate.

The Bootstrap root and Manifest child were generated separately from the
approval key. Private material remains in the task's permission-restricted
local directory. Local verification passed on the actual public Bootstrap
pin, root-signed Manifest delegation and independently signed approval.
The delegation expires at `2026-11-28T00:46:27.524Z`. Re-observation of the
Worker is still required before issuing a current Manifest.

Read-only Cloudflare checks found the expected private Gateway-to-Signer
binding, Signer DO/R2 bindings, zero objects in the dedicated R2 bucket, and no
exact-name DNS record or Custom Domain for `tlsn-config.fusou.dev`. No Manifest
has been issued. Release/Freshness authority setup, R2 staging, Genesis,
Gateway publication and APP verification are pending. Neither cloud-side
signing secrets nor real Game Server connections were used in this check.

Local Node 22.16.0 passed 119 candidate handoff tests and 73 Coordinator
runtime tests with zero failures or skips. The new regression rejects a
caller-signed approval before Cloudflare access. Hosted CI for the tooling
change is `NOT_CHECKED`. Stage A/B/C and Production acceptance are `BLOCKED`.

## Public Verification Worker and initial Runtime Config inputs — 2026-11-27

The dedicated [Verification Worker health endpoint](https://tlsn-verify.fusou.dev/health)
now serves `fusou-tlsn-verification-production`. Before assigning the Custom
Domain, the Cloudflare control plane reported no exact-name DNS record, no
existing Custom Domain for the hostname, and only the existing disjoint
`fusou.dev/*` and `s.fusou.dev/*` Worker Routes. The single managed domain was
added with preview routing disabled. Readback confirmed the same Zone, Worker,
deployment and active version `53c99c10-d39e-4263-a558-fae8159a2277` at 100%.
The two regular-site Worker Routes remained as before.

Public HTTPS certificate validation succeeded. `GET /health` returned 200
with the selected SHA `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`, matching
active version, Production role, random binding, Queue mode and a valid trust
contract. Unauthenticated requests to `POST /attestation/session` and
`POST /verify/tlsn` both returned 401. This confirms the hosted response and
denial paths. Authenticated Session issuance, Queue execution for a real
Presentation and Result delivery remain unchecked.

The local APP Worker reference was captured by validating the independently
pinned deployment record and two authenticated Cloudflare observations of the
active version and route mapping. The reference is 7,019 bytes with SHA-256
(unpadded base64url)
`46AvVyrfUPoPpwFNIpfs0nqqvMdRHqnvUmAUMqTia98`. The exact reference,
Inventory and Target Approval from the selected SHA, security registry set,
and Result registry envelope passed local independent-input checks against the
unsigned initial payload. The configuration digest for the proposed
`tlsn-config.fusou.dev` Manifest URL is
`kW8e3nTW3X09IBeYBxJ5x-k2V6NSd-L7ot7hUC5O6mU`. Re-observe the Worker when
issuing a time-sensitive Manifest.

The private Runtime Config Gateway has its Signer Service Binding. The
private Signer has its DO and R2 bindings. The readback showed no registered
Manifest URL or signing bindings on these active versions. The next release
work is signing authority registration, initial Manifest and Release Record
issuance, R2 readback and Genesis install. The unsigned inputs are local
preparation. Stage A/B/C and Production acceptance remain `BLOCKED`. No Game
Server was selected or contacted in this check.

## Wrangler deployment evidence for the APP Worker reference — 2026-11-27

The [APP Worker reference tool](../FUSOU-TLSN-VERIFICATION-WORKER/scripts/capture-app-worker-reference.mjs)
now accepts an independently pinned `operator-wrangler-v1` record. Successful
candidate CI is recorded against the selected source SHA. Wrangler deployment
evidence records the account, script, logical deployment, actual deployment,
active version and the approved public manifest bytes. The tool still reads
the active Cloudflare version, public bindings and custom domain mapping before
emitting the reference. Manifest preparation re-observes the same deployment
before signing. Workflow-issued deployment provenance remains supported.

Before the public domain assignment, for selected SHA `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`,
[candidate CI #147](https://github.com/tsukasa-u/FUSOU/actions/runs/45906069426)
passed on attempt 1. A read-only Wrangler check confirmed the same Wrangler
deployment `f87a78d2-5e50-4977-930d-5b508aac37da`, version
`53c99c10-d39e-4263-a558-fae8159a2277` at 100%, 18 expected public
bindings and the version-metadata binding. The local operator draft binds the
existing public-manifest bytes and the recorded WASM build digest. Its
SHA-256 (unpadded base64url) is
`wIlQRklbFhSIBhnn5AGApuDuJP9XLfFfoFu7G7_ohmc`. This is a draft
digest from the local preparation. The Worker is still private and no
final APP Worker reference has been issued.

Local Node 22.16.0 passed all 118 candidate handoff tests and all 174 tag
contract tests, with zero failures or skips. The operator-profile test covers
delegated Manifest V3 preparation, exact Worker-reference digest, and rejection
when the active version differs. Deployment and signing in these tests use
fixtures. Hosted CI for this tooling change is `NOT_CHECKED`.

The next live checks at that point were binding the dedicated
`tlsn-verify.fusou.dev` custom domain, reading its route back to produce the
APP Worker reference, and registering the Runtime Config signer and initial signed release. The
[cloud setup runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/first-testplay-cloud-setup.md#配備ワークフローとwranglerの証跡)
records both provenance inputs and the configuration order. APP live handoff
and actual Game Server capture are pending. Stage A/B/C and Production
acceptance are `BLOCKED`.

## Dedicated operational Verification Worker active privately — 2026-11-27

Wrangler 4.135.0 deployed `fusou-tlsn-verification-production` from
`c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf` with the verified
candidate-bound WASM. Cloudflare reports version
`53c99c10-d39e-4263-a558-fae8159a2277` at 100% and Binding Authority
namespace `6c0b2bf36db1483e8e7aad1b603f8437`. The dedicated
Verification Queue has one producer and one consumer. Its separate
archive R2 and the Runtime Config R2 both had zero objects. The
Worker was deployed with routes empty and `workers.dev` and preview
URLs disabled.

The active version exposes exactly the four intended secret binding
names for Session, Binding, Result and Queue execution signing. Their
public bindings matched the prepared settings. Notary private material
and the Result Registry root private key were kept local. Through a
temporary Wrangler remote Service Binding, hosted `/health` returned
HTTP 200 with the expected source SHA, active version, Production role,
random binding, Supabase auth, Queue execution,
`trust_contract_valid=true` and
`queue_execution_receipt_configured=true`. Unauthenticated
`/attestation/session` and `/verify/tlsn` both returned 401. No active
user/device, Presentation, Queue job or Result was created by this
check.

The actual private deployment and a validated draft public manifest
are recorded separately. The candidate public name
`tlsn-verify.fusou.dev` was exercised in a triggers dry run only.
At the time of this deployment, APP Worker-reference acquisition required both a public
Cloudflare endpoint mapping and independently approved deployment
provenance with `workflow_file_identity=dotenvx+pnpm+wrangler`.
Candidate Actions #147 verified the source and build; this Worker was
deployed separately by Wrangler. No workflow-issued Production
provenance was derived from #147. The handoff path must be able to
represent the observed deployment truthfully before this version is
bound into a signed initial Runtime Config. The public route,
initial Runtime Config, APP live handoff, operational Notary start and
game capture are pending. Stage A/B/C and Production acceptance remain
`BLOCKED`.

## Dedicated Notary and Verification Worker authority inputs prepared — 2026-11-27

The candidate remains `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`. A
single-operator enrollment draft uses `fusou-first-testplay-notary` at
`127.0.0.1:47047`; no listener was present at the time of the placement
check. Separate keys were generated for Notary K256, Session Authority,
Binding Authority, Result signing, Queue execution receipts, and the
Result Registry root. Private files are `0600` in a `0700` directory
outside Git. The Result Registry root is retained locally. The three
authority registry entries have a 30-day initial validity window.

The signed Result Registry envelope, both authority registries and the
Security Registry Set were validated against the candidate's exact inputs.
The ordinary candidate Notary's `export-public` matched the planned
public bytes exactly and refused an altered K256 pin. A disposable
anchor was used for that key/configuration check and was removed; no
operational origin anchor, Notary ledger, or listener was established.

The candidate Verification Worker returned HTTP 200 in the isolated
runtime with `trust_contract_valid=true`, `production` role, `random`
binding, `queue` execution and
`queue_execution_receipt_configured=true`. Substituting the Result
public key for the Queue execution public key yielded HTTP 503. The
worker made zero outbound requests during those checks. The public-only
configuration passed Wrangler dry run with routes, preview URLs and
`workers.dev` disabled.

The status is `PREPARED_NOT_REGISTERED`. No secrets were uploaded,
no Worker was deployed, and no approved Manifest or Game Server was
selected. The prepared public inputs can be used for the dedicated
Worker setup. Before the Notary is started for a real capture, the
chosen host's authorized certificate chain, exact approved Runtime
Config and the independently pinned registration must pass preflight.

## Candidate-bound operational Notary binary verified locally — 2026-11-27

Following the predeployment check below, the isolated checkout of
`c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf` restored only the tracked shared
dependency `packages/configs/configs.toml`. Its Git blob matched the
candidate. APP roaming configuration remained absent. The normal
`operational-notary` release built on Linux x86-64 with Rust 1.98.1,
`--locked --offline` and no fault-injection feature. The Proxy lockfile
did not change. The executable is 23,199,448 bytes, mode `0755`, with
SHA-256 `7b64c306cdd7e8e1fb50a62e6d31264c6ec8051be4c88c8e6d8bfa2b1a005301`.

Both hosted selectors were run locally against those exact executable
bytes in the isolated release-profile harness. Complete Presentation and
same-ledger restart passed. Invalid non-loopback, noncanonical or
mismatched settings were refused before side effects. Both ran one test
with zero failures or skips. The copied binary and the pre/post-test
digests matched. The test used synthetic inputs and loopback only.

The local build gap in the previous record is resolved. Operational Notary
keys and registration, the actual service instance and ledger, Verification
Worker signing inputs and deployment remain pending. No game or other
external service was contacted by the Notary tests.

## Candidate-bound Verification Worker predeployment — 2026-11-27

[Candidate run #147](https://github.com/tsukasa-u/FUSOU/actions/runs/45906069426)
completed all four jobs at `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`.
The Verification Worker WASM was rebuilt offline from that exact SHA in
an isolated checkout using Rust 1.98.1, wasm-pack 0.15.1, wasm-bindgen
0.2.128, Binaryen 133 and Clang 18.1.3. Worker typecheck and provenance
passed. The resulting WASM SHA-256 is
`84012792173d14b9a2c89799f2e63e94fa2f0476592c1e82e07d507077577223`.

The Worker dry run used that WASM, the dedicated Supabase project's
publishable configuration and the existing WEB proof endpoints.
The Worker contract verified the exact Inventory and Target Approval
inputs for all 20 recorded entries without selecting or contacting a
game host. The preview config has the dedicated verification Queue as
producer and consumer, archive R2, Binding Authority DO, version
metadata, and no public route or preview URL. Both live WEB endpoints
returned 401 to unauthenticated requests. The local Worker preview
returned 503 with `trust_contract_valid=false` with its signing and
registry inputs absent.

Wrangler readback showed no deployed operational Verification Worker,
zero Verification Queue producers and consumers, zero objects in both
dedicated R2 buckets, and the existing private Gateway and Signer
versions active at 100%. Cloudflare and Supabase configuration was
unchanged in this work unit.

Hosted #147 also passed its normal operational Notary build and interop
step at the same SHA. The separate local Notary build did not produce a
binary. The isolated file selection omitted the compile-time `configs`
dependency's `configs.toml`. Automatic approval review rejected adding
that file to the isolated checkout, so it was not read or restored in
this work unit. The hosted Notary step did not publish the executable as
an artifact. The next deployment work is to establish the actual
same-host Notary public material, Session/Binding/Result signing and
registry inputs, and verify the complete Worker configuration before
deployment. APP Bootstrap enrollment, signed Runtime Config
publication, game capture and formal Evidence acceptance remain open.

## Private initial Release operator CLI — 2026-11-26

The [Genesis operator CLI](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/genesis-operator.mjs)
checks an independently approved digest and exact input bytes offline,
derives the same operation ID as the Coordinator, and separates status
GET from a single explicit apply POST. The hosted Signer and its admin
endpoint remain private. The temporary Wrangler loopback bridge allows
one request scoped by a random token and a fixed operation/method.

The pinned local runtime verified exact request material, initial
registration, rejection of substitutions and mismatched success reports,
and recovery of the same installed operation after response loss without
automatic resubmission. The actual CLI reached the deployed Signer via
Wrangler and the hosted read-only status operation refused a synthetic
unregistered capability (`403 forbidden`). No hosted Genesis POST or R2
write occurred. Deployment, DNS, signing-key and registration state did
not change during this work unit. Coordinator typecheck and 73/73 runtime
tests passed. Hosted CI was not run for this revision.

The [first-release approval record](../FUSOU-TLSN-VERIFICATION-WORKER/docs/first-testplay-release-approval.md)
collects the proposed dedicated hosts, operating profile and public trust
inputs. It records no approval or new signing key. Approved keys and
scope, the active Verification Worker reference and the exact initial
Release package remain necessary before live initialization. Stage A/B/C
and Production acceptance remain `BLOCKED`.

## Verification Worker wiring preview — 2026-11-26

The [first-testplay cloud setup guide](../FUSOU-TLSN-VERIFICATION-WORKER/docs/first-testplay-cloud-setup.md)
records the dedicated endpoints, the key and delegation inputs, the
initial Release and APP settings, and the boundary before gameplay.
The [Verification Worker example](../FUSOU-TLSN-VERIFICATION-WORKER/wrangler.first-testplay.example.toml)
sets the dedicated WEB proof endpoints, queue producer/consumer, R2,
DO and version metadata. Routes, `workers.dev` and previews are disabled.

Wrangler 4.135.0 confirmed the existing private Gateway and Signer
versions at 100%, no operational Verification Worker, no Queue producers
or consumers, and zero objects in both dedicated buckets. The example
bundled successfully in an isolated dry run with the existing local
WASM. That WASM's recorded SHA differs from current HEAD and the configured
toolchain path lacks `wasm-bindgen`; this run does not verify release WASM
provenance. Worker typecheck and forty focused Node contract tests passed.

At that point Production trust inputs and public hosts were unregistered,
and the private Genesis API only had a test caller. The operator CLI is
now recorded above. No Worker deployment, route, Queue binding, R2 write,
APP session, or game request was made during this work unit. Stage A/B/C
and Production acceptance remain `BLOCKED`.

## Private Runtime Config infrastructure deployed — 2026-11-26

Wrangler 4.135.0 deployed the two Runtime Config Workers from source
`0e3042c70bdecfbe774c7133449e04727f402c6f` using isolated deployment
configurations derived from the existing examples. Neither name had an
existing deployment. The deployment configurations disable `workers.dev`
and Preview URLs and have no routes. Wrangler reported no deployed
targets. There was no change to the ordinary WEB, dedicated TLSN WEB,
test-role Verification Worker, or Verification Queue.

| Worker | Active Cloudflare version | Verified bindings |
| --- | --- | --- |
| `fusou-tlsn-runtime-config-freshness-signer` | `cfc91dda-2f3a-48a8-915d-d81635d4c266` | New SQLite Coordinator namespace `90ed082255654a6c90be9595a31ae3a8` and dedicated `fusou-tlsn-runtime-config-first-testplay` R2 bucket |
| `fusou-tlsn-runtime-config-freshness-gateway` | `07cab25b-7619-4bd9-9a98-e78e3a3f71ff` | Private Service Binding to that Signer |

Both dry runs passed. Deployment and version readback showed each
version active at 100% and confirmed the bindings above. An authenticated
loopback Wrangler probe reached both hosted Workers through remote
Service Bindings. The Gateway rejected the unconfigured Manifest with
`503 runtime_config_unavailable` and Freshness with `503
freshness_unavailable`. The Signer returned `404 not_found` for the empty
R2 Manifest pointer and `403 forbidden` for Genesis without a capability.
The Workers retain compatibility date `2026-11-13` and
`enable_request_signal`. The loopback probe alone used `2026-09-07`
after the CLI's bundled local runtime rejected the newer date.

No operational signing keys, delegation, Genesis authorization, or
public Manifest URL were installed. The DO namespace is provisioned;
the Genesis state was not initialized. The release diagnostic still reports
`BLOCKED_EXTERNAL_INPUTS`. The release owner must approve the APP
Bootstrap public root, the exact HTTPS Manifest URL and scoped signing
delegations before publication. The active operational Verification
Worker and signed Worker reference are separate pending inputs to the first
Manifest. No APP run, game traffic, or fresh Hosted CI run occurred in this
work unit. Stage A/B/C and Production acceptance remain `BLOCKED`.

## Dedicated Queue, private R2 and Worker endpoint preparation — 2026-11-26

Wrangler created the dedicated `fusou-tlsn-verification-production`
Queue and two separate R2 buckets. The verification archive uses
`fusou-tlsn-verification-production`. The Runtime Config release
ledger uses `fusou-tlsn-runtime-config-first-testplay`. Both buckets
reported APAC, zero objects and disabled public access. No custom
domains are attached to either bucket. The Queue has zero producers
and consumers. Existing Workers, buckets and Queue bindings were
preserved.

Worker reference acquisition previously rejected any Worker Route
in the Custom Domain's zone and assumed a 32-character Custom Domain
ID. Cloudflare returned the ordinary WEB and shortener routes in the
active zone and a longer opaque ID for the dedicated WEB Custom Domain.
The observer now accepts other literal hostnames in the same zone and
records the sorted route-pattern digest as mapping schema 2. It still
rejects same-host, wildcard-host, ambiguous or incomplete observations.
It rechecks the endpoint mapping and route inventory before accepting
the reference. The existing route-free and `workers.dev` mapping
formats still use schema 1. The fixed observer reproduced a valid
mapping from the authenticated Cloudflare control-plane response for
`tlsn-web.fusou.dev`. That is endpoint-mapping evidence for the WEB,
independent of any future Verification Worker deployment. Node 22.16.0
passed all 115 candidate APP handoff and Worker reference tests and all
174 release tag contract tests.

At the end of that work unit, the resources were empty and unbound. The Runtime Config publisher
diagnostic still reports the Manifest signer as `NOT_CONFIGURED` and
the root-signed delegation, APP Bootstrap root and Manifest URL as
`NOT_REGISTERED`. The next dependency is an independently approved
key and endpoint registration for the exact first-testplay scope.
The operational Verification Worker, Runtime Config Gateway and
private Signer were not deployed. No object, message, signature,
Session, APP run or game request was produced in this work unit.

## Hosted private Verification Worker Session test — 2026-11-26

The separately deployed test-role Worker `fusou-tlsn-session-testplay`
served version `ded6c9d9-73f2-465d-941b-716867526293` at 100%.
Cloudflare reported no routes, Custom Domain, `workers.dev` endpoint
or Preview URL. A local authenticated
[remote Service Binding](https://developers.cloudflare.com/workers/local-development/#using-remote-resources-with-durable-objects-and-workflows)
invoked a test-only wrapper around the real Verification Worker handlers.
The wrapper accepted only test-role health and Session requests. The
Worker had its own SQLite Durable Object and separate temporary test
Session, Binding and Result keys. The wrapper and deployment config were
generated in an isolated checkout and were not committed.

Worker source and WASM provenance matched
`0e3042c70bdecfbe774c7133449e04727f402c6f`. The WASM build used Rust 1.98.1,
wasm-pack 0.15.1, wasm-bindgen 0.2.128 and Binaryen 133. The build ran
with Cargo offline. Worker typecheck and the deployment dry run passed.
An initial health check returned HTTP 503
`unknown_test_execution_mode` for an explicit `sync` value. Omitting
the optional test-mode setting selected the supported default.

Health returned HTTP 200 with test role, Supabase authentication,
external device proof and random binding. With live
`tlsn-web.fusou.dev` and the dedicated Supabase, missing authentication
returned 401, the other owner returned 403 and the enrolled owner got
201. Independent Ed25519 checks matched the Session receipt and grant
to the previously pinned test public key, exact owner/device, nonce,
binding and 180-second lifetime. A different key and a modified
receipt binding were rejected by the independent check. Reusing the
authentication proof returned 409. The issued Session context drove a
WEB possession proof that returned 200. PostgreSQL held exactly one
authentication proof and one possession proof linked to that device.
The read-only replay response was 409 and matched the possession row
without changing the stored rows.

The two users, their test device and its proof, nonce and member
mapping rows were cleaned up, with zero matching rows on readback.
The local relay was stopped. The private test Worker remains deployed.
Production authority registration, Production Verification Worker,
Runtime Config/Freshness, APP enrollment and same-host Notary remain
open. No game communication or Presentation verification was attempted.
Stage A/B/C and Production acceptance remain `BLOCKED`.

## Dedicated TLSN WEB live proof verification — 2026-11-26

`fusou-tlsn-testplay-web` serves
[tlsn-web.fusou.dev](https://tlsn-web.fusou.dev/) at Worker version
`482d6be4-6388-430e-9404-ba07e87f2750`. The root returned HTTPS 200.
The configured Custom Domain lets Cloudflare manage DNS and TLS for the
new hostname. The ordinary WEB and URL-shortener route mappings were
unchanged in the Cloudflare readback. The source baseline was
`0e3042c70bdecfbe774c7133449e04727f402c6f` plus the uncommitted dedicated
domain configuration and matching build guard. The guard disables the
`workers.dev` and preview URLs and rejects any other hostname. All five
profile tests, the Astro build and the deployment dry run passed.

The WEB points to the separately approved Supabase project
`fusou-tlsn-testplay` (`yakmlupdjpgsbxfopjja`). The initial Auth probe
received HTTP 401 because the CLI's modern server key was masked. A
server-only service-role credential was verified against the dedicated
project before redeploying. Credential values were kept out of the
source, build inputs and recorded evidence.

Two temporary non-anonymous accounts signed in through Supabase Auth.
The service-only registration RPC enrolled a temporary Ed25519 device
for the first account. The public challenge endpoint returned HTTP 200.
Both device-proof endpoints returned HTTP 401 without a bearer token,
HTTP 403 for the other owner, HTTP 200 for the owner, and HTTP 409 on a
duplicate. The dedicated PostgreSQL returned one authentication proof,
one possession proof and one consumed nonce. Read-only replay
observation returned HTTP 409 and the exact stored possession row,
with no change to the proof rows. The fixture users, device, proof rows,
nonce and member mapping were removed. A read-only query verified zero
rows for those fixture IDs after cleanup.

This verified the live WEB/Auth/database boundary. The possession
request used a temporary test Session context. The public APP enrollment
path, Verification Worker Session issuance, Runtime Config/Freshness
publication and same-host Notary are pending. No game traffic was sent.
Stage A/B/C and Production acceptance remain `BLOCKED`.

## Dedicated first-testplay infrastructure preparation — 2026-11-26

The source baseline was `0e3042c70bdecfbe774c7133449e04727f402c6f`.
[Candidate run #146](https://github.com/tsukasa-u/FUSOU/actions/runs/45737507898)
passed all four jobs. The [Linux verification artifact](https://github.com/tsukasa-u/FUSOU/actions/runs/45737507898/artifacts/15080792936)
matched the GitHub ZIP digest and pinned source SHA. The Debian package was
29,579,082 bytes with SHA-256
`6724becee367a5f9f3ed5d606baec668a9ad74c2b62bb70df31e54e94a26c864`.
It was inspected without installation. A game-ready APP still needs approved
public Bootstrap inputs.

Wrangler 4.135.0 confirmed separate active deployments for the ordinary
`fusou` WEB and the legacy TLSN test, canary and replay Workers. The planned
`fusou-tlsn-testplay-web`, `fusou-tlsn-verification-production`,
`fusou-tlsn-runtime-config-freshness-gateway` and
`fusou-tlsn-runtime-config-freshness-signer` returned Worker-not-found
in the selected account. The existing `fusou-tlsn-verification-test` Queue
has the legacy test Worker as both producer and consumer.
Wrangler dry runs passed for the Gateway, private Signer and Verification
Worker, with a temporary Queue binding for the last. The Verification
Worker dry run used cached WASM from `0dd7a8e92d3ad90b7fc6a9865741c9273266534c`
and serves as a configuration check. A deployment needs newly verified
WASM provenance for its approved source.

The operator approved a separate zero-dollar Supabase project in Tokyo
named `fusou-tlsn-testplay` with ref `yakmlupdjpgsbxfopjja`. CLI 3.2.0
applied the first two pinned migrations, the existing pristine-only
legacy prelude, then all 23 remaining original migrations. Postgres
17.12 reported all 25 original migration IDs in order, the UUID cutover,
proof storage RLS, and the service-role-only consume and replay RPCs.
Auth users, registered devices and proof rows were all zero at readback.
The prelude SHA-256 was
`3ec53be2b00c0d96baaadcd189c52e9755d832157b905d4783d3d613acfcc7a7`.
It was previously ignored by Git. The narrow ignore exception exposes
only that SQL file for the next commit.

The dedicated WEB built from the isolated source copy using the new
Supabase public origin and its single-host allowlist. The generated
Wrangler config passed the repository guard for `tlsn-web.fusou.dev/*`
and the deployment dry run. The WEB build did not use service-role
credentials. Live proof requests remain untested.

Cloudflare deployment, real key and authority registration, Auth
enrollment, Session issuance and same-host Notary preflight remain open.
No game hostname was selected and no game traffic was sent. Stage A/B/C
and Production acceptance remain `BLOCKED`.

## APP release tag contract repair

[Candidate run #145](https://github.com/tsukasa-u/FUSOU/actions/runs/45682873014)
passed all four jobs at `97d5729d877aa3a9168ac80af1a13020c1ad74ac`,
including the Queue source check and Linux verification APP artifact upload.
The separate release tag contract reproduced 17 failures at that revision.
The release producer and consumer now use the APP's current Bootstrap report
command and schema-4 build record. The consumer checks the pinned Bootstrap
inputs and digest and still verifies the Worker reference independently.
Node 22.16.0 passed all 174 tag contract tests, 113 candidate APP handoff
and Worker reference tests, and 75 candidate Worker proof and replay tests.
The repair's Hosted CI and actual release execution are `NOT_CHECKED`.

## Hosted CI run 45674634194 and local Queue source fix

[Candidate run 45674634194](https://github.com/tsukasa-u/FUSOU/actions/runs/45674634194)
failed at source `4e67163b28be4c952ad917604ec1953a611fa1cc`.
The [node-contract-tests job](https://github.com/tsukasa-u/FUSOU/actions/runs/45674634194/job/139418769935)
failed at step 28 with 74 passing tests and one failure.
The Proxy and Rust preflight jobs succeeded. Steps 29 through 35 and the
Linux verification APP artifact job were skipped.

The release source inventory omitted three tracked imports of the Verification
Worker entrypoint. The import closure reported `production_queue_receipt.js`
first. The repair includes `production_queue_receipt.ts`, `execution-mode.ts`,
and `queue-policy.ts` in the release source inventory and verifies that
omitting any one of them still blocks the release source check.

Node 22.16.0 reproduced the original missing import. After the repair, Worker
typecheck and all 75 step 28 tests passed. In an isolated source copy,
the Freshness and readiness checks passed, including the Gateway runtime,
73 Coordinator runtime cases and 112 contract tests. The contract suite
compiled the APP and exercised its Freshness verifier. The Queue receipt
suite passed 3 tests, the isolated APP Manifest harness passed 45 tests,
and the APP build handoff and Worker reference suite passed 113 tests.
The tracked lockfile guard, offline locked fetch and Manifest vector check
also passed. The Linux artifact job was not rerun.

A supplemental release check outside the failed workflow reproduced the same
17 failures before and after the fix. Its first failure is an APP bootstrap
report field inventory mismatch. The candidate repair's Hosted CI is
`NOT_CHECKED`. Stage A/B/C and Production acceptance remain `BLOCKED`.

## Native Linux APP finalizes and independently verifies a local 19-role Bundle — 2026-11-26

**LOCAL_APP_19_ROLE_BUNDLE_VERIFIED.** A fresh capture from the candidate
worktree at `0dd7a8e92d3ad90b7fc6a9865741c9273266534c` reached both
`finalize_candidate` and the ordinary offline `verify_bundle`. Each returned
`VERIFIED`. The manifest carried all 19 required roles,
`verification_status=VERIFIED`, and `production_evidence_status=BLOCKED`.
The Queue execution receipt separately returned
`SIGNATURE_AND_EXACT_BYTES_VERIFIED` under the independently configured test
execution trust. The exported manifest, material and negative controls were
temporary files from this run.

**Health compatibility.** Schema-3 multi-origin Production health now binds
its Inventory and Target Approval digests at both the top level and
`security_identity` to the already verified signed Result and independent
inputs. The selected origin and profile are still verified from the
Presentation, Result and independent pins. Health remains an unsigned
observation. Single-origin health retains the origin and profile checks.
Production role and binding mode must agree at both deployment levels. The
synthetic regressions verified exact output health bytes and rejected a
missing digest at either level, matching-but-wrong digest copies, conflicting
roles, an invalid trust report, and mixed single-origin fields.

**Environment and capture.** Built the native Linux APP, operational-feature
Notary and offline Verifier from an isolated source snapshot using Rust 1.98.1
and locked offline dependencies. The Docker network was internal with isolated
gateway mode and no published container ports. The stack used a fresh local
Supabase Auth user and PostgreSQL device row, all 25 original migrations,
the dedicated prebuilt WEB bundle, Runtime Config/Freshness, and a
Production-role Verification Worker under local Miniflare Queue, DO and R2.
The disposable Worker selected the local CA for Complete origin checks using
the existing WASM verification exports, scoped to `capture.fusou.internal`.
The APP validated Runtime Config, five artifacts and Freshness, obtained a
Session (HTTP 201) and reported `Overall: ready`. The game launch switch was
off. One request went to the dummy HTTPS origin. The 170-byte request carried
no correlation header or Cookie. The 417-byte HTTP 200 response and request
digests matched the Result's authenticated transcript. The APP submitted
once (HTTP 202), polled the same job (HTTP 202, then 200), and retained the
Result and execution receipt. One Queue delivery was observed. The DO record
was `consumed`. R2 readback digests matched the HTTP/APP Result and
submitted/saved Presentation.

**Evidence inputs and checks.** One read-only WEB replay POST returned a
539-byte HTTP 409 observation for the same proof. The stored-proof response
matched the single existing DB row, which was byte-for-byte unchanged before
and after the replay query. The six independent local roles came from Auth,
the active PostgreSQL device, the Notary registry checked against its public
export, the configured Session and Binding Authority registries, and the
local origin trust anchor. The offline finalizer generated the semantic
report. The declared lengths and digests matched all 19 role files, and
health, captured metadata, both device proofs, replay observation, Presentation
and inner Result matched the exact input bytes. Removing the device role,
changing the receipt signature, changing the exact outer Result, or
substituting the health Inventory digests rejected finalization without
creating an output directory. For byte mutations, updating local descriptors
did not avoid rejection.

| Material | Bytes | SHA-256 (base64url) |
|---|---:|---|
| Complete Presentation | 4,240 | `8211dxoEuat1uVLuj1oo5mHbH5-KZO9ZUWEdhYNzUUw` |
| Exact outer Result | 3,179 | `bYy-5W1WTqFzWtlZ8SY7j9R4flYVrvT6cos9ZUDvBCI` |
| Queue execution receipt | 987 | `Kw_xOJgwEtn2A1raqUsVYB0kLCUxIUWItWtXxZ6fS8w` |
| Worker health | 3,548 | `33UaiAa-_DtkLmbcwdHK1EYn1yGjDn6HqobtAKELI1E` |
| Finalized Bundle manifest | 25,088 | `OWJ4yy0u7WtEVk5Cwmn9zz3imeBffeo6PhOAKa2vVxU` |

The locked offline Verifier library (159 tests), CLI (6 tests) and WASM
target check passed. Unrelated pre-existing format differences remain
outside the edited test and verifier sections. SIGINT exited the APP with
code 0 and restored the isolated PAC to `none` with an empty URL.
Task-owned containers, DB volume, network, bridge listeners and temporary
inputs, keys, builds and evidence were removed.

Hosted CI, live deployment, production authorities, actual gameplay,
and formal Production retention/delivery were outside this run. No
connections were made to an actual game server or to the public FUSOU WEB.
Production acceptance and Stage A/B/C remain `BLOCKED`.

## Unsigned observation timestamp compatibility and multi-origin health diagnosis — 2026-11-26

**LOCAL_TEST_VERIFIED** on the candidate worktree at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`. The finalizer reproduced the
PostgreSQL `stored_proof.consumed_at` rejection first and, after that
field was accepted, the APP `proxy_provenance.created_at` rejection.
These two unsigned fields now use the existing RFC 3339 validator.
The APP can retain nanoseconds and a numeric UTC offset. The replay
response can retain PostgreSQL's microseconds and numeric UTC offset.
The comparison of replay body bytes, their length and digests, and the
stored-proof context remains in force. The published replay and metadata
artifacts matched their inputs byte-for-byte.

The 19-role synthetic Bundle finalized and passed ordinary independent
verification. An impossible replay date, an invalid APP offset and a
Session Authority receipt signed with the fixture key using the unsigned
observation format were each rejected without publication. Signed receipt
timestamps and validity-window calculations retain the existing parser.
Rust 1.98.1 locked offline regressions passed (158 library and 6 CLI tests),
as did the WASM target library check and 11 Node replay collector tests.

**Remaining blocker reproduced.** A separate disposable source snapshot
used a synthetic Complete candidate with a schema-3 production/queue
health observation shaped like the current Worker. The Inventory and
Target Approval digests matched the independent inputs and the signed
Result. The observation omitted the single-origin fields, as the Worker
does in this deployment role. The actual finalizer rejected it at
`result_identity/health`, because it expects `server_identity` and
`profile_sha256` in `security_identity`. It created no output directory.
This diagnostic changed the fixture only. The production health test and
the single-origin test still need to exercise their respective inputs
through the same verifier after a contract change. The next comparison
can bind multi-origin health to the independently checked Inventory and
Target Approval while deriving the selected origin and profile from the
Presentation and Result. The health observation is unsigned.

No fresh native APP capture, live service calls or Hosted CI run were
performed. Stage A/B/C and Production acceptance remain `BLOCKED`.

## APP device-proof signature encoding compatibility — 2026-11-26

**LOCAL_TEST_VERIFIED** on the candidate worktree at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`. The offline Verifier now decodes the
APP's canonical padded standard Base64 for the authentication and possession
proof signatures. Both cases require exactly 64 decoded bytes and Ed25519
verification with the same independently pinned device key and message.
Canonical unpadded Base64url remains valid for earlier evidence. The proof
artifacts and their exact-byte checks are preserved. The shared Base64url
decoder and authority, Result and Queue receipt signature formats are unchanged.

The focused regression accepted both canonical encodings and rejected a changed
signature, message or public key, wrong signature length and noncanonical
representations. The Queue finalization regression ran against the synthetic
19-role Bundle with both device proofs in APP format. It compared the two
published proof files byte-for-byte, and the normal offline verifier accepted
the published Bundle. Rust 1.98.1 locked offline tests passed (157 library
tests and 6 CLI tests). The locked offline `wasm32-unknown-unknown` library
check passed. The candidate workflow already runs the Rust suites. Hosted
CI for this change and a fresh integrated native APP capture are `NOT_CHECKED`.

The next contract check is the exact timestamp representation in unsigned
APP provenance and PostgreSQL replay observations. An isolated check against
the two existing parser functions confirmed that the RFC 3339 validator accepts
both previously recorded observation formats and rejects impossible dates,
invalid offsets and missing time zones. The signed authority parser still
rejects those observation forms and accepts the canonical millisecond UTC
format. A separate check is required for the
multi-origin Worker health binding to the independently approved Inventory
and Target Approval. The synthetic Bundle result does not establish that
the real APP candidate from the previous run can finalize. Stage A/B/C and
Production acceptance remain `BLOCKED`.

## Native APP Queue capture and replay observation verified; 19-role finalization rejected — 2026-11-25

**Scope.** Disposable Linux test at source baseline
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, including the candidate worktree
changes present at build time. Built the native APP and the operational-feature
Notary with Rust 1.98.1 and the locked offline dependencies in an isolated
source snapshot. The local Miniflare Verification Worker used the Production
Queue role and actual WASM verification with the disposable origin CA for
`capture.fusou.internal`. The isolated WEB used the available prebuilt dedicated
bundle. These are local keys, registries, trust inputs and services. Open KanColle
was off. No actual game server, public FUSOU service or deployment was used.

**Capture.** An initial start exposed two harness issues. Candidate saving
needs `proxy.tlsn.candidate_capture_enabled`, and the D-Bus session needs the
same XDG configuration environment as the APP. After correcting those values,
the APP reported `Overall: ready`. An initial connection reached the Runtime
Config ingress address and failed certificate-name validation before an HTTP
request reached the origin. The dummy HTTPS origin then ran at a separate
address. A new Session and a distinct locally generated POST produced the only
HTTP exchange, with a 170-byte request and a 417-byte HTTP 200 response. The
transcript digests matched the recorded origin bytes. The request carried no
added correlation header or Cookie. The APP made one verification submission
(HTTP 202) and polled the same job (HTTP 202, then HTTP 200). There was one Queue
delivery, the Binding Authority state was `consumed`, and the R2 Result readback
digest matched the final HTTP body and the APP's saved bytes.

| Material | Bytes | SHA-256 (base64url) |
|---|---:|---|
| APP Presentation and submitted Presentation | 4,242 | `VudBZ254JU8xrsbAFhYNLaZazRMfzluF9um9GjwVozM` |
| Final HTTP body and APP `result-exact.bin` | 3,179 | `YzHTnJSQcnvBjfHr9ZttSM53PPPBxgYqGouESxwjfVk` |
| Queue execution receipt | 987 | `Ogc_6fBKf0pQWbDfltNkI6m2fEWTU_sT3h2vSsvd30w` |

**Replay and independent inputs.** The real candidate reproduced a replay
collector bug before HTTP. Complete and Sparse Result JSON uses `device_id`,
while the collector and its fixture incorrectly used Rust's internal
`canonical_device_id`. The corrected [collector](scripts/collect-replay-observation.mjs)
performed one read-only POST. The WEB returned HTTP 409 with a 539-byte body
whose stored-proof fields matched the same single DB row. The read-only DB
snapshot was byte-for-byte unchanged. This is an unsigned observation.
The six local independent inputs were the authenticated user from actual
Supabase Auth, the non-revoked device read from PostgreSQL, the configured Notary
registry checked against Notary's public export, the separately configured
Session and Binding Authority registries, and the disposable origin trust anchor.

**Finalization.** The standalone CLI verified the receipt against independently
prepared Queue execution trust with `SIGNATURE_AND_EXACT_BYTES_VERIFIED`. The
unchanged finalizer rejected the Complete candidate at `device_authentication`
with `Ed25519 signature: invalid strict base64url`. The exact APP authentication
and possession proofs each carry a canonical padded standard Base64 signature.
An independent Ed25519 check using the DB public key accepted both original
signatures and rejected both one-byte mutations. The current finalizer requires
the exact captured authentication request. Changing the signature representation
in the candidate or supplying a modified request as material would violate that
requirement.

Two further contract differences were identified by comparing the unchanged
inputs with the code. They have not been reached in the full finalization run.
PostgreSQL's unsigned stored-proof timestamp carries microseconds and a numeric
UTC offset, and APP provenance carries nanoseconds with a numeric UTC offset.
Both are checked by a millisecond-only parser. The exact multi-origin Worker
health observation carries matching Inventory and Target Approval digests.
The health verifier still expects the single-origin `server_identity` and
`profile_sha256` fields. Any future contract fix should keep signed timestamp
formats, exact-byte binding, the single-origin checks where applicable, and
independent verification of the selected origin and profile.

No 19-role Bundle was published and normal verification of a published Bundle
could not run. The unchanged CLI rejected all three controls with no output
directory: missing `device_identity`, a changed receipt signature with updated
candidate descriptors, and a whitespace change to the exact outer Result with
updated descriptors. The replay collector suite passed 11/11, including rejection
of the internal Rust field without any HTTP request. The Verifier library passed
156/156 and its CLI passed 6/6. The candidate workflow already selects the
replay collector suite. Hosted CI for this worktree remains `NOT_CHECKED`.

The APP exited successfully on SIGINT and the isolated PAC returned to mode
`none` with an empty URL. The test containers, internal network, DB volume,
listeners and temporary inputs were removed. Stage A/B/C and Production
acceptance remain `BLOCKED`.

## Native APP receives a local Queue execution receipt and offline verification passes — 2026-11-25

**LOCAL_APP_QUEUE_RECEIPT_VERIFIED:** From the candidate worktree at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the native Linux APP submitted one
Complete Presentation after one HTTP 200 exchange with the disposable HTTPS
origin `capture.fusou.internal`. Open KanColle was off. The origin captured a
121-byte request and a 417-byte response. The transcript matched the origin's
recorded bytes, with no added correlation header or Cookie.

The isolated runtime used a fresh Supabase Auth user and registered device,
production-role Verification Worker with the local Miniflare Queue and R2,
the dedicated WEB server bundle, Runtime Config/Freshness and a same-host
operational-feature Notary. The network was internal with isolated gateway
mode and no published container ports. The disposable Worker bundle selected
only the local CA for the two Complete origin certificate checks. The stock
WASM trust path rejected the same Presentation with
`certificate_path_invalid`. The APP had verified the runtime prerequisites
and showed `Overall: ready` before sending. Both the Worker reference
and the new Session had at least 120 seconds remaining.

**Delivery and storage.** The first submission was HTTP 202, with one actual
Queue delivery. The APP polled the same job twice, receiving HTTP 202 and
HTTP 200 with `verified=true`. The authoritative record was `consumed`
with an empty Queue backlog. The signed execution receipt matched the
observed job `60c6e5f4-4267-4c74-8a0e-7fc8bee074ce` and the Durable Object's
attempt `94da004c-e7c9-463b-8f87-5758cdef951e`. The Result and consume-receipt
signatures and their Session, device, binding and transcript checks passed.
The disposable DB contained exactly one matching possession-proof row for
this Session and replay digest. An extra read-only status query to the same
job returned the same exact Result and receipt header. No additional proof
submission, Queue delivery, or origin exchange was observed.

| Material | Bytes | SHA-256 (base64url) |
|---|---:|---|
| APP Presentation, submitted proof and R2 Presentation archive | 4,021 | `55zZZAqLc_blJECAGX3ebXMBUjQ0Hg9gvOTgvrVGkBk` |
| Final status body, R2 Result archive and APP Result files | 3,114 | `hf3JLP7aXGZ7zJOJPIzuhJ7RyNN9eL2ASSfeMm4ZuUk` |
| APP execution receipt decoded from the 1,316-byte HTTP header | 987 | `cLwd8oiGm8sL06z5V-99Pwf6uSDRTHOI_l840wcL4CM` |
| Queue execution trust policy generated from test configuration before capture | | `S4TEMtJf-yJBJl3hH6ItnVwseexMoNHCPXKC5_F89e8` |

**Independent verification.** The Node candidate identity verifier accepted
`yu4RQ2JGM6GNHVMiRb3t7wFXjbAtlg0Q9hVpb07dCPc`. All 22 local descriptors
matched the files they described. The candidate recorded
`CAPTURED_PENDING_OFFLINE_VERIFICATION`, `CAPTURED` for the receipt and
`UNAPPROVED` for approval. The Rust
`verify_fusou_tlsn_evidence --verify-queue-execution-receipt` entry accepted
the saved directory and the separate test trust policy with
`SIGNATURE_AND_EXACT_BYTES_VERIFIED`. It rejected a mismatched Worker version
pin, a changed receipt attempt ID, and a trailing byte added to the Result
body. The two file changes were tested after rebuilding the candidate's
affected descriptor and top-level digests. The changed attempt also had
its saved header rebuilt.

The APP displayed `Latest capture state: result_ready`. The separate
next-capture readiness issue also reproduced. The same authentication
nonce caused seven HTTP 409 `device_nonce_replayed` responses while the
APP queued another Session. A second Session was eventually issued. No
second capture was sent.

The APP and normal-feature debug Notary were rebuilt with Rust 1.98.1,
`--locked --offline`. APP SHA-256 was
`83366e84e0c96f24aa9b16428b17b4a056ba124057fa74bf166fd69f9a8ff6ea` and
Notary SHA-256 was
`dbdc16b5eeb1a8251e66f56379e7412c1111f1920566495a1e0a490c18429f19`.
The test reused the existing generated WEB testplay server bundle and
existing verifier WASM. It did not redo their builds or WASM provenance.
Node was 22.16.0 and the Runtime Config harness used Miniflare
5.20261113.0-beta. On SIGINT, the APP exited with code 0 and the same D-Bus
session read back PAC `mode=none` and an empty URL. The disposable services,
DB volume, listeners and private work files were removed.

This run established the receipt gate on the local APP path. It did not
assemble the live capture's strict 19-role Evidence Bundle or observe
remote delivery. Production issuer/policy approval, deployment, Hosted CI
and real gameplay remain unverified. Stage A/B/C and Production acceptance
remain `BLOCKED`. The next Evidence verification is the same isolated
capture with the read-only replay observation and independently sourced
materials, followed by strict finalization and ordinary Bundle verification.

## Production Queue execution receipt source and local verification — 2026-11-25

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** The Production-role Queue
consumer signs a detached execution receipt with a dedicated Ed25519 key.
It binds the exact Presentation and outer Result body to the job, attempt,
profile, signing time, deployment, Worker runtime version, source SHA and
signer identity. The existing authority transaction stores those bytes with
the Result and archive catalog. Authenticated status uses the committed
receipt bytes in the existing header. Queue submission requires a working
receipt signer before auth or proof handling. A missing signer on an
in-flight job causes Queue retry. The consumer checks existing terminal
Results through the normal authoritative readback.

The status and capture paths were tested with local HTTP and synthetic
keys. The Proxy saved the receipt header, decoded receipt and exact outer
Result, and the independent Rust verifier checked the saved directory with
a separately supplied trust pin. The Worker and Rust verified the same
signature vector. The Queue receipt finalization regression finalized,
published and verified a synthetic 19-role Bundle. The same test rejected
an absent independent pin and a changed attempt ID even after refreshing
the candidate's local digest inventory. Prior Canary and earlier Bundle
contracts retain their established checks.

A network-disabled Miniflare smoke used the real Worker entrypoint and
local Queue binding. Health and an unauthenticated initial POST returned
200 and 401 with the configured receipt key. Removing the private key
returned 503 at health and 503 `queue_execution_receipt_unconfigured` on
initial POST, before authentication. This smoke did not submit a job.
The positive worker-to-Rust vector, Proxy archive test and synthetic full
Bundle test exercised the receipt and persistence boundaries locally.
The previous native APP and Queue run captured a Result before receipt
issuance was implemented.

Worker typecheck, three signer contract tests on Node 22.16.0, 13 Proxy
Result-binding tests, and 156 Verifier library and six CLI tests passed.
The receipt-only CLI also accepted a signed fixture and rejected the same
candidate under a mismatched source pin.

**OPEN:** The independent signer approval, public policy registration
and revocation rules require operator records. The subsequent native
APP and Queue receipt test is recorded above. Hosted CI on this worktree,
deployed Production receipt
issuance, accepted Evidence, and full-Bundle delivery remain unverified.
Stage A/B/C and Production acceptance remain `BLOCKED`. The observed
same-nonce wait before another capture remains open.

The policy fields and command are in the
[Evidence operator runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/production-evidence-operator-runbook.md#production-queue-execution-receipt).

## Native Linux APP through the local Queue consumer — 2026-11-25

**LOCAL_TEST_VERIFIED:** The native APP sent one Complete Presentation.
The actual Worker entrypoint queued it, the local Miniflare Queue delivered
it once, and the consumer performed WASM verification, signed the Result,
archived the Presentation and Result in R2, and committed the Binding
Authority Durable Object to `consumed`. The APP verified the signed Result
and wrote its exact bytes. This run covers local Queue delivery with test
trust material.

The branch was `tlsn-first-testplay-candidate` at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, using the existing worktree
changes. The native APP and normal-feature Notary were built with Rust
1.98.1 and `--locked --offline`. APP SHA-256 was
`c0ec39e934dad9c5280e84bf3166221a6139a4b08364653c7b44063a66ec651e`.
The debug Notary build used `operational-notary` without fault injection
and its SHA-256 was
`9520794e9e773dae5eac4bf52ffa922f7d2b8bfb6e259b0ea91a586b2d0f8f35`.
Node was 22.16.0 and the Runtime Config harness used Miniflare
5.20261113.0-beta. The Worker used the existing WASM artifact with SHA-256
`Ed3uMoEPsadNDEEd-pLKziOmPDM-jz7h3QZe0tvKoWg` (base64url).
WASM provenance was not regenerated in this run.

The Docker network was internal with isolated gateway mode and no
published container ports. The initializer's API/DB relays listened on
host loopback. The local Supabase stack applied all 25 migrations through
the existing historical-schema initializer. The APP ran in a disposable
Xvfb/D-Bus desktop. The full WEB build failed during static-page
prerendering after emitting the generated server bundle. The dedicated WEB
was run from that bundle. Its unauthenticated proof POST returned 401 and
the real authenticated device and possession proof handlers completed the
capture flow. The prerender log recorded an unsuccessful Cloudflare
metadata DNS lookup. This run does not verify a complete WEB build or all
DNS activity. The runtime Wrangler process was started with
`CLOUDFLARE_CF_FETCH_ENABLED=false`.

**Trust boundary:** The Worker reported its Production role, Queue mode and
`trust_contract_valid=true` for local test keys, inventory and approvals.
Only the disposable bundle redirected the two Complete WASM certificate
checks to the existing custom-root functions, pinned to the generated CA
and `capture.fusou.internal`. This allowed a positive local roundtrip with
the dummy origin. The default WASM trust path independently rejected the
very same Presentation with `certificate_path_invalid`. No production
source, deployment, trust store, or approvals were changed. The APP's
Open KanColle option was off. No game or actual Game Server was used.

| Boundary | Observation |
|---|---|
| APP preparation | `Overall: ready`, signed Manifest and five artifacts, Freshness, health and Session HTTP 201. The Manifest had over 120 seconds of Worker-reference validity at send time. |
| Origin | One 121-byte POST to the dummy HTTPS service, one HTTP 200 with a 417-byte response. No correlation header or Cookie. The authenticated transcript matched the recorded bytes. |
| Worker and Queue | `/verify/tlsn` POST once, HTTP 202. The APP polled the same job twice, HTTP 202 then HTTP 200 with `verified=true`. Actual Queue delivery was recorded once, with `attempts=1`, and backlog was zero after completion. |
| Authority and APP Result | DO `consumed`. The Result and consume-receipt signatures and Session, device, binding, Presentation, and transcript comparisons passed. APP showed `Latest capture state: result_ready`. |
| Candidate | Existing Node identity validation passed. All 20 artifact descriptors matched their actual lengths and digests, including `result-exact.bin`. Candidate remained `INCOMPLETE_MISSING_EXECUTION_RECEIPT` and `UNAPPROVED`. |

The observed job was `a612337c-029e-421a-8f53-b93ca4bbc5d7`. R2 archive
readback was checked both through its indexed key/digest and by direct
byte comparison with the APP files. The transient input object is cleaned
up after commit, so the Presentation comparison used its retained
attempt archive.

| Exact material | Bytes | SHA-256 (base64url) |
|---|---:|---|
| APP Presentation, submitted proof and R2 Presentation archive | 4,020 | `SyoxkKS0RGvppBMwwH6IQeFePYttS4XVF0z-Z0CYjTA` |
| Final status HTTP body, R2 Result archive and both APP Result files | 3,114 | `gv9ZPoNPWXC-iRVXkxwTzhguwZN07Ng0w_OIVJvYouc` |

**Next-capture readiness observed:** After the first Result was saved, the
APP automatically attempted to prepare another Session. In the sampled
window it received six HTTP 409 `device_nonce_replayed` responses while
sending the first Session's authentication nonce. At the next
300-second challenge bucket, the same device used a different nonce
and automatically obtained a second Session (HTTP 201), about 86 seconds
after the first Session. The DB had two authentication consumptions and
one possession consumption for this device. No second capture was sent.
Review how the APP schedules the next preparation and reports this wait
before testing consecutive captures. Preserve the replay rejection.

Worker typecheck and the focused execution-mode, Queue policy and
Production Result contract tests passed 12/12. On SIGINT the APP exited
with code 0 and the same D-Bus session reported PAC `mode=none` with an
empty URL. The task-owned containers, DB volume, network, loopback relays
and private scratch data were removed.

The serving Worker currently issues a formal verifier execution receipt
only on its Canary path. The Production-role Queue Result and its signed
consume receipt therefore leave the capture incomplete at the existing
Evidence gate. Hosted CI for this worktree, deployed execution, formal
Queue execution receipt and accepted Evidence remain unverified. Stage
A/B/C and Production acceptance remain blocked.

## Local Linux APP same-job Result recovery and candidate persistence — 2026-11-25

**LOCAL_APP_RESULT_VERIFIED:** On branch `tlsn-first-testplay-candidate`,
the native Linux APP was built from the permitted worktree at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c` with the candidate-writer fix,
Rust/Cargo 1.98.1, `--locked --offline`, and
`tlsn-production,custom-protocol`. The resulting APP SHA-256 was
`c0d7e63dcd27f21da6fe5dde6912a458e361a5414b59b5f373e485b028f4ef5f`.
The local Notary used the normal `operational-notary` feature without fault
injection (debug build, SHA-256
`2358c4a06252594d288253eb50523512d2a2fdd4ea04d92d8b7b74ac8b0b1a91`).
The test used an Xvfb/D-Bus Linux session, a Docker internal isolated network
without published host ports, and a fresh Supabase Auth/DB stack initialized
with 25 existing migrations after the historical-schema initializer. The
APP's Open KanColle switch was off. The only origin was
`capture.fusou.internal`, a dummy HTTPS service on the isolated network.

APP startup verified Runtime Config, its five artifacts, Freshness and
Worker health. The real local Verification Worker issued a fresh Session
with HTTP 201 through the dedicated WEB and local Supabase Auth. The screen
showed `Overall: ready`, and the accepted Manifest digest was checked just
before the single dummy request, with over 120 seconds remaining for both
Worker reference freshness and the Session. The origin received one
121-byte request without a correlation header or Cookie and returned one
421-byte response (HTTP 200). The local verifier verified the Notary
signature, the fixture CA, the Session grant and acceptance, and the
request/response transcript against the origin's recorded bytes.

The test-only Result endpoint verified APP possession proof and the exact
Presentation with the existing local WASM verifier, then signed the Result
and consume receipt with local test keys. It returned
`503 queue_enqueue_unconfirmed` for the single initial `/verify/tlsn` POST.
The APP polled the same job `cd5138d7-e349-4be0-8dc4-dbf6b632f5c9` twice,
receiving HTTP 202 then HTTP 200. The test recorded no repeated proof
submission or origin send. The final screen showed
`Latest capture state: result_ready`.

| Checked material | Exact bytes | SHA-256 (base64url) |
|---|---:|---|
| APP Presentation and submitted proof | 4,308 | `H1YVPbL6E3ByaZWZStu9XlK5iEJXihN-5dFrhMeQ7mU` |
| Final status response, `result-exact.bin`, and APP local Result delivery | 3,120 | `PBllBr9NCqBep9FaOkwh1EqcKFRPqQUEPItI6mu3z-s` |

The APP wrote the candidate and all 20 inventory entries matched their
actual lengths and digests. The existing Node
`assertCandidateArtifactIdentity` verified the APP's exact identity,
metadata and Presentation bytes against candidate ID
`lCtIiJZJ62lmi-LL3MFyeLjb6UVmQ_sQP26FkQzBruA`.
The candidate is `INCOMPLETE_MISSING_EXECUTION_RECEIPT` and
`UNAPPROVED`, with gameplay/readiness effects `NONE`. The inventory
check covers local candidate files. The 19-role Evidence Bundle has its
own independent inputs and finalizer.

**Defect reproduced and fixed:** An initial fixture error returned 502
after a valid Presentation. After fixing the fixture, a separate Session
demonstrated that the unmodified writer accepted the signed Result but
rejected the APP's v3 public configuration fingerprint and removed the
incomplete candidate directory. The Rust writer now reads the shared
fingerprint contract, recomputes its combined digest and emits the
current v2 candidate identity with separate original and authenticated
request digests. The third capture used the fixed build, a fresh device
and Session, and one new dummy origin request. The prior proof requests
were not retried. The local startup scripts also honor supplied test root
keys, call the existing test bootstrap RPC and accurately report the
Wrangler metadata-fetch setting. The live Wrangler process had
`CLOUDFLARE_CF_FETCH_ENABLED=false`. A full DNS trace was not collected.

**Regression and cleanup:** The Proxy `real_tlsn::tests::` suite passed
48 tests with one existing ignored case. The candidate-writer regression
checks a Node-derived candidate ID and rejects malformed or inconsistent
fingerprints. The candidate workflow explicitly selects it. APP Node
pre-capture readiness passed 12 tests. The APP exited normally on SIGINT
and PAC readback in the same D-Bus session was `mode=none` with an empty
URL. The task's containers, DB volume, internal network and private
scratch data were removed.

The Result endpoint drove the APP recovery test without a real Queue
delivery or a formal execution receipt. Hosted CI for the worktree,
deployed Production verification, accepted Evidence and gameplay
authorization remain unverified. Stage A/B/C and Production acceptance
remain blocked. No game was launched and no real Game Server was used.

## Test-role local Trigger completion roundtrip — 2026-11-23

**VERIFIED (local test role only):** On branch `tlsn-first-testplay-candidate`
at HEAD `0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the existing dirty and
untracked worktree was preserved. The previously initialized internal-isolated
Supabase stack, dedicated WEB, and real Worker entrypoint at
`packages/FUSOU-TLSN-VERIFICATION-WORKER/src/index.ts` were reused. The local
Worker health response reported `environment=test`,
`deployment_role=test`, `binding_mode=random`, `auth_mode=supabase`, and
`device_auth_mode=external-endpoint`; `trust_contract_valid` was not present
for this test-role health response. This is not Production trust evidence.

The local Trigger executor used the Worker's task
`tlsn-local-verify`, the existing verification-job schemas, and
`internalRequestSignature`. It accepted the Worker request, fetched the
Presentation from local R2, compared its exact bytes and digest, and sent the
completion body with its HMAC. Trigger.dev was not contacted or configured.
The executor's private environment contained no Result signing key; it did
not create Results or execution receipts. The Worker ran with
`TLSN_EXECUTION_MODE=trigger`, the actual `TlsnBindingAuthorityDurableObject`,
and task-local Miniflare R2/SQLite state. Wrangler was `4.135.0`.

The local Auth users were non-anonymous and signed in through the dedicated
Supabase Auth. Each tested Session was issued by the Worker with HTTP 201 and
its Session receipt signature was verified. The Rust fixture independently
verified each fresh Session Context Grant against the pinned Session Authority
key, including Session, device, binding, challenge, and validity. Complete
Presentations were generated by the existing
`worker_session_grant_produces_independently_verified_complete_presentation`
fixture. Its normal release Notary binary was built from source
`46f11efede83d83a672614f7dc575f27a47f4120`, had SHA-256
`702a27898ec7908c8a3a6b37503bb68a24cdb5e1d6bb6d77ef72736245423fa3`, and
was the `operational-notary` release artifact (not a fault-injection Notary).
The test harness itself enables its existing
`local-test-notary-fault-injection` test feature; it does not change that
Notary binary. The fixture used Notary ID `synthetic-notary-v1`, key ID
`fixture-k256`, environment `local-test`, and an ephemeral loopback endpoint.
All fixture traffic used a local test origin with identity `game.example.test`,
not a real Game Server.

| Case | Session / job / attempt | Exact input SHA-256 (base64url), bytes | Completion | Status | Result objects under attempt prefix |
|---|---|---|---|---|---:|
| Positive | `b3e7f0fc-2ffa-4107-acde-54ddf5a53229` / `a2aec5ee-756a-4620-9be5-efaa1c5f7dda` / `2644d907-0435-416a-8b60-74fcf576f75f` | `T-P3422kTIhamPLsxXDIBKqz5KykKHAPl1gqquKFhbA`, 3,473 | HTTP 200 | HTTP 200, `verified=true` | 1 (2,645 bytes) |
| Invalid HMAC | `6ed20909-98bc-4a05-844a-b34695ed9b58` / `ac018752-9d33-4daa-ac56-8d4a2e2e083c` / `572437b8-2422-404b-963c-61678dc17645` | `LihAVUtLoaOYJ9_TrjTsErdbUgJMprmzkbtRUu3yBfk`, 3,475 | HTTP 401, `unauthorized` | HTTP 202, `verified=false` | 0 |
| Corrupted Presentation | `41a8c714-3e9a-45ae-8451-cef34fb0f6b0` / `7ef0ad5e-e5c0-4ce2-afd7-06dabb7d4693` / `07de826c-b4f7-4d54-9cb7-9002b9274727` | `EJEs7Qi-Y4-ZfvTD5HjTZfUgwQfmWwyAALfLCrAHTgw`, 3,475 | HTTP 422, `verification_failed` (valid HMAC) | HTTP 200, `verified=false`, `not_verified` | 0 |

For the positive Presentation, the Rust fixture independently verified the
Notary signature, Web PKI chain, grant, and exact Complete transcript. The
Presentation digest was the same `T-P3422...` value above; the request
transcript was 116 bytes with SHA-256
`gzYVao4vpETB5tCJVWvCCpXdGCBkAf7EUYoiKYVxwIM`; the response was 133 bytes
with SHA-256 `N0yEyvskourUXRQzHIc2OqQJzr_DJEui9usxOGweVcU`. The Worker Result
was Complete v2, profile
`fusou-require-info-v3-notary-session-binding`, profile SHA-256
`PM_SInpqWytwvYbRYo39aG7rPwqhL649MDKzTbEN3vE`, and outer-byte SHA-256
`1OVDG6NyGKjCPm4WkZQwhiDnQoA79gb8zeaPBJDD1_A` (base64url). The independent
verifier derived the Result signing bytes with the current verifier WASM and
verified the inner Ed25519 signature. It separately verified the
consume-receipt signature with the Binding Authority public key and confirmed
its nonce matched this Session. The Result's Presentation digest and transcript
metadata matched the independently verified Presentation.

After the positive completion, the same Trigger request was replayed and
rejected with HTTP 409; the local executor state was unchanged and still
showed one execution, one input fetch, and one initial completion request.
The exact signed completion body was also replayed; the Worker returned
HTTP 200 with `accepted=true`. A fresh authenticated status request after the
replay remained byte-identical to both the initially observed response and
the exact local R2 object. The attempt prefix still contained one Result
object. The status route only returns the authoritative Result after the
Durable Object reports the job `consumed`; no debug route was added.

For the invalid-HMAC job, the executor fetched the exact expected input once,
but the Worker rejected completion before commit. For the corrupted case, the
valid callback HMAC and exact R2 input digest were checked before the Worker
verification-complete path invoked `verifyPresentationToPreparedResult`;
the WASM verifier rejected the changed Presentation, the DO reached
`not_verified`, and no Result archive was created. The original valid
Presentation for that fresh grant was independently verified before the
client flipped its first byte. The corrupted input digest above matches the
Worker's fetched R2 bytes. The local R2 metadata query confirmed one Result
object for the positive attempt and zero for both rejection attempts.

One intermediate Session attempt using the same device within its 300-second
challenge bucket received the expected HTTP 409 `device_nonce_replayed`; no
Session was issued. The corrupted case then used a separately signed-in
non-anonymous test user and newly registered device, and received a fresh
Session. This expected anti-replay rejection is not counted as a Trigger job
or a Presentation test case.

**REPEATABLE LOCAL HARNESS:** The private executor and client are
`packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-harness.mjs`
and `packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs`.
After recreating a private test config/env directory and local services, the
flow is below. Replace `RUN_DIR`, `SESSION_ID`, and `JOB_ID` with the
task-private paths and IDs returned by the preceding command; populate the
Cargo fixture's required `FUSOU_TEST_*` environment from the same private
config without printing it.

```sh
RUN_DIR=/path/to/private-run-dir
node --experimental-strip-types --env-file="$RUN_DIR/trigger.env" \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-harness.mjs serve

FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node --experimental-strip-types \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs issue-session
SESSION_ID=the-session-id-from-issue-session

cargo test --locked --offline \
  --manifest-path packages/FUSOU-PROXY/proxy-https/Cargo.toml \
  --test local_notary_interop \
  --features "local-test-notary-fault-injection operational-notary" \
  operational::worker_session_grant_produces_independently_verified_complete_presentation \
  -- --exact --nocapture

FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
FUSOU_LOCAL_SESSION_FILE="$RUN_DIR/sessions/$SESSION_ID.json" \
FUSOU_LOCAL_PRESENTATION_FILE="$RUN_DIR/presentation.bin" \
  node --experimental-strip-types \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs submit valid
JOB_ID=the-job-id-from-submit

node --experimental-strip-types --env-file="$RUN_DIR/trigger.env" \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-harness.mjs replay-trigger "$JOB_ID"
node --experimental-strip-types --env-file="$RUN_DIR/trigger.env" \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-harness.mjs replay-completion "$JOB_ID"
```

The Cargo fixture requires the `FUSOU_TEST_*` input/output paths and pinned
Session Authority public configuration, plus
`FUSOU_OPERATIONAL_NOTARY_BIN`; keep their values in a mode-0600 private
environment, not in this report. Use a fresh Worker Session for every
submission. The client also supports `submit invalid-hmac` and `submit corrupt`,
and `verify-outer <job-id>` for the exact Result/R2/signature checks.

**CHECKS:** Verification Worker `typecheck` passed. The focused
`device-proof-client.test.mjs`, `session-context-grant-contract-test.mjs`,
and `production-result-contract.test.mjs` run passed **35/35**, with 0
failures and 0 skips on Node `22.21.1` and pnpm `10.14.0`. The exact-HEAD
Worker WASM provenance check passed for
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c` using Rust/Cargo `1.98.1`,
wasm-pack `0.15.1`, wasm-bindgen `0.2.128`, and wasm-opt `133`. The Rust
Presentation fixture passed **3/3** invocations (one test each; 13 other
tests filtered per invocation). `node --check` passed for both local Trigger
scripts. Rust emitted only existing unused-function warnings. Two earlier
provenance invocations were blocked by the default PATH/toolchain selection;
no tool was installed or changed, and the final check passed with the retained
pinned tools on PATH and `RUSTUP_TOOLCHAIN=1.98.1`.

**CLEANUP VERIFIED:** The Trigger executor, Worker, WEB, and Supabase host
relay were stopped. Supabase project `fusou-tlsn-testplay-supabase-iIeq0u`
was verified as the only target stack for this run; its containers and DB
volume were removed, as were its owner-labeled internal network and relay
container. The private run directory, test credentials, Worker R2/DO state,
and Supabase work directory were deleted. No listeners remained on the
Worker, WEB, relay API/DB, or Trigger ports. Other Supabase work directories
were not touched.

This proves only the local test-role Trigger roundtrip and test Result
signature. Production acceptance remains **BLOCKED**. Production execution
infrastructure, a formal execution receipt, accepted Evidence, APP Result
receipt, and hosted CI were **NOT_CHECKED** in this run. No real Game Server,
Cloudflare deployment, or Trigger.dev service was contacted; no files were
staged, committed, or pushed.

## Isolated real-APP Complete Presentation — 2026-11-23

**VERIFIED (local Complete Presentation only; not Result, Evidence, or
Production acceptance):** On `tlsn-first-testplay-candidate` at HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the existing dirty and untracked
worktree was preserved. The run reused the isolated Linux APP binary; its
SHA-256 was
`7f9d5e5c461bc5fd970d5ed9c0d2c38f8ee60850b7404a0a9bf1941b84771011`.
`--tlsn-compiled-bootstrap` reported the same source SHA, release profile,
`tlsn-production` and `custom-protocol`, the local Runtime Config Manifest
URL, and key ID `local-test-manifest-root`. The compile-only bootstrap status
was `EMBEDDED_UNVERIFIED`; runtime readiness had separately verified the
local signed configuration. The compiled public-configuration digest was
`WbNV4im41_JTZ4no8iw1u0MEax7goZtBOnCkaVvI1i0`.

The normal release `fusou-notary` was built from the task-local isolated source
copy's `packages/FUSOU-PROXY/proxy-https` source. Its SHA-256 was
`4491785308fb9484da323279e0436b0937bb8a543f4ab35a0e90bdd0d83244e7`; its
Cargo fingerprint enabled `operational-notary` and did not enable
fault-injection. The independently exported public configuration matched the
prepared pins: `environment=production`, `wire_version=1`, endpoint/listen
`127.0.0.1:47047`. A new task-local ledger was initialized before serving.
The APP, Notary, dummy origin, and one-shot client used the internal-isolated
Docker network; only `capture.fusou.internal` resolved to the dummy origin.
No real Game Server, production Worker, or Cloudflare deployment was used.

The APP Start/readiness path had reached **Overall: ready** with Run Proxy
Server on and Open KanColle off. The Worker observer recorded Session issuance
HTTP 201 at `2026-11-23T19:23:44.659Z` and another HTTP 201 at
`2026-11-23T19:25:46.033Z`. The capture metadata Session ID selected the first
response; the independent verifier matched its exact `session_context_grant`
bytes to the grant embedded in the Presentation. No grant bytes or credentials
were written to this report.

One HTTP/1.1 `POST
https://capture.fusou.internal/kcsapi/api_get_member/require_info` with an
empty body was sent through the APP proxy. The dummy origin recorded exactly
one 121-byte request
(`14bf5f96615492f97781edfe7f0fe7daea26ecf0764f92ed4d478809d7bc9cd9`) and
the exact 133-byte response fixture
(`374c84cafb24a2ead45d14331c87363aa409cebfc3244ba2f6eb31386c1e55c`). The
client received HTTP 200 and the expected 75-byte body. The recorded request
had no query, body, Cookie, or `X-Attestation-Binding` correlation header.
The APP artifact and private helper capture were byte-identical:
4,275-byte Presentation, SHA-256
`badba34d92cc78d9cf3966e122ea103152c2e3854f71729426a4b2aa01a221a3`.

A temporary, task-local verifier test in the isolated source copy passed **1/1**
using the existing APIs from
[local_notary_interop.rs](../FUSOU-PROXY/proxy-https/tests/local_notary_interop.rs):
`verify_alpha15_presentation_with_trusted_notary_key_and_trust_anchor` and
`verify_require_info_with_session_extension`. It validated the trusted
Notary signature and CA chain, observed identity
`capture.fusou.internal`, Session Authority grant signature and exact grant
match, and Notary acceptance. Reconstructed Complete request/response
transcripts matched the origin's exact recorded bytes, lengths, and hashes.
They were 121 and 133 bytes respectively, with the digests above. The only
compiler diagnostic was the existing unused-function warning in the verifier
library; the test had 0 failures.

The APP's single `/verify/tlsn` submission was forwarded without response
replacement, and the real local Worker returned **HTTP 503**:
`TLSN verification Trigger is unavailable` (`trigger_unconfigured`). Thus
there is no verified Result, accepted Evidence, or Production Result from this
run; those remain **BLOCKED**. The success boundary is the independently
verified Complete Presentation only.

**CLEANUP VERIFIED:** After recording the capture, the APP received SIGINT and
exited. PAC read back over the same D-Bus session as `mode=none` and an empty
`autoconfig-url`. The Notary exited; task-owned containers, Supabase volume,
internal network, D-Bus/Xvfb processes, and listeners were stopped/removed.
No game launch, game-target DNS/TCP/HTTP, `/verify/tlsn` retry, second origin
request, or Presentation retry was performed. Hosted CI and Production
acceptance remain **BLOCKED**.

## Linux PAC shutdown reproduction — disposable GNOME/Xvfb — 2026-11-23

**OBSERVED (local APP only; no product change):** On branch
`tlsn-first-testplay-candidate` at HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the three shutdown paths were
compared in fresh APP processes with PAC active. The reusable Linux binary has
SHA-256
`b311ece43cc938fbf47a42c96fdd1fee8e499bd153abe17462aa71e29f183043` and came
from source commit `4b402486bce85d31cd2c7c8e19ca3f6954e130cf`. The tracked
`packages/FUSOU-APP` tree matches current HEAD, but this was not a fresh build
of the entire current monorepo; no broader build-input parity is claimed.

The disposable Ubuntu 24.04 container used Xvfb `:177`, GNOME Shell 46.0 /
Mutter 46.2, a private D-Bus session, and a task-only home directory. Every
APP container used Docker `network=none`; the final container had only `lo`
and no IP routes. Open KanColle was off, and no game WebView or external
browser was opened. Google Fonts names were pinned to loopback; a startup
period-tag request to `fusou.dev` failed closed in the no-network container.
No game, Notary, or external endpoint could be reached. The APP's generated
test CA was installed and checked only inside the disposable containers
because `pkexec` was unavailable; the host trust store was not changed.

Each case began with GNOME PAC `mode=none` and
`autoconfig-url=http://pac-shutdown-test.invalid:8123/previous.pac`. After
Start, Run Proxy Server was on and Open KanColle was off; PAC read back as
`mode=auto` and the generated local URL:

| Operation | Start and active PAC | Result |
|---|---|---|
| Main-window Alt+F4 | Start at `16:11:21.267 UTC`; APP host PID `675434`; proxy `127.0.0.1:46485`; PAC `http://localhost:43329/proxy.pac` | The normal WM close hid the main window, but the APP and tray remained alive. There was no exit code/signal or PAC-cleanup event; mode and URL remained `auto` and the same local PAC URL. The keypress was not separately timestamped; it occurred after Start and before a tray Quit at `16:13:21.463 UTC`, which then restored the original PAC pair. |
| Tray Quit, fresh process | Start at `16:14:27.852 UTC`; APP host PID `691807`; proxy `127.0.0.1:46601`; PAC `http://localhost:34937/proxy.pac` | `PacCleanedExit` was logged at `16:14:43 UTC` after cleanup; the APP exited with code 0 by `16:14:47 UTC`. PAC returned to `mode=none` and the exact original `.invalid` URL; the recovery state file was absent. |
| PTY Ctrl+C, fresh process | Start at `16:16:14.854 UTC`; APP PID `904` in its disposable container; proxy `127.0.0.1:35165`; PAC `http://localhost:39147/proxy.pac` | The PTY delivered `\x03` at about `16:16:29 UTC`; the APP logged `Received Ctrl+C, shutting down.`, ran its existing cleanup, and exited with status 0 (`docker exec` status 0). The container supervisor remained alive until cleanup. PAC returned to the exact original pair and the recovery state file was absent. |

No valid operation emitted `BadDrawable`. The earlier incident's exact window,
operation, emitter, and timestamp remain **UNKNOWN**; the current tests do not
reproduce it. A separate diagnostic used `xdotool windowclose`, which destroys
an X11 window instead of requesting a normal WM close. Before PAC was applied,
that invalid probe emitted GDK/GLib warnings at
`2026-11-23T16:02:47.900`; it is excluded and did not establish the cause of
the earlier `BadDrawable`.

The results match the existing behavior in
[window_event.rs](../FUSOU-APP/src-tauri/src/builder_setup/window_event.rs):
closing the `main` window hides it and prevents close, so the APP continues in
the tray and keeps its PAC active. Tray Quit and Ctrl+C use the existing
PAC-cleanup-before-shutdown path in
[setup.rs](../FUSOU-APP/src-tauri/src/builder_setup/setup.rs) and
[native_cmd.rs](../FUSOU-APP/src-tauri/src/cmd/native_cmd.rs). Thus Alt+F4
explains an apparently closed main window with PAC still active, but cannot be
attributed to the prior incident without its missing operation trace. Tray
Quit and Ctrl+C both restored PAC in actual APP runs. No product fix was
justified; no source behavior changed, so repository test suites and tray
Restart were not run.

**CLEANUP VERIFIED:** No manual PAC restoration was performed. The final PAC
pair was read back as `none` plus the original `.invalid` URL before stopping
the private D-Bus session. The three
task containers, GNOME/Xvfb/D-Bus processes, and
`/tmp/fusou-pac-shutdown-repro-20261124` were removed; the Xvfb socket and
named containers were absent afterward. The regular user's PAC, CA, and
roaming settings were not changed. TLSN capture, Notary, Presentation,
`/verify/tlsn`, gameplay, Hosted CI, and Production acceptance remain
**NOT_CHECKED** by this PAC-only reproduction.

## Isolated Docker APP start and capture-readiness — 2026-11-23

**LOCAL_APP_CAPTURE_READINESS_VERIFIED (container-only; not a capture):**
On branch `tlsn-first-testplay-candidate` at HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the existing dirty and untracked
worktree was preserved. This retry reused the previously built isolated
`/usr/bin/fusou`; it did not rebuild or install the APP. The binary's
`--tlsn-compiled-bootstrap` output reported the matching source SHA, `release`
profile, `tlsn-production` and `custom-protocol` enabled, and
`https://runtime-config.fusou.test/tlsn/runtime-config/v2/manifest.json` with
signer key ID `local-test-manifest-root`. Its public-key fingerprint matched
the local Runtime Config fixture. The compile-only summary reports
`EMBEDDED_UNVERIFIED` / `UNVERIFIED`; only the subsequent runtime checks below
establish that the local Manifest and Freshness were verified. The
`--app-compiled-public-configuration` diagnostic returned digest
`WbNV4im41_JTZ4no8iw1u0MEax7goZtBOnCkaVvI1i0`; no token or private key was
printed.

The local Runtime Config report at `2026-11-23T12:03:15.996Z` had
`contract_status=VERIFIED`: Manifest HTTP 200, 4,033 bytes, exact-byte match,
and SHA-256 `iBuj_0ZSpXuQf0mWbubUe3Rn14DCqXFryuf2gVjQscI`. All five artifacts
returned HTTP 200 and matched their pinned lengths/digests:

| Artifact | Length | SHA-256 (base64url) |
|---|---:|---|
| `worker-reference` | 6,187 | `-65bE7wInGuzRcZVtUA-bkhLx-2LlPzZBUaWs6SrAUc` |
| `origin-inventory` | 1,876 | `oPGCXkdYTkTCfif4bmujVhtHP-vOSmF1CB8R6eo-XZ0` |
| `target-approval` | 899 | `LMq3_l4PVfOv1K3rKXVekG1N7VOOxn5rQBZRr-J7z78` |
| `security-registry-set` | 410 | `d9w0sv469ochAC8lN76DivSlPtZqNnyYccabL0qC_J8` |
| `result-registry-envelope` | 702 | `e_f_rHsFcvqGyFrqnlOHFKEw6F2RyG2J8gc8hjrkyVU` |

Freshness returned HTTP 200, verified its signature/release, and bound to the
Manifest digest. Worker `/health` returned HTTP 200 with
`worker_name=fusou-tlsn-verification-production`,
`deployment_id=runtime-readiness-20261123`, `deployment_role=production`,
`binding_mode=random`, and `trust_contract_valid=true`. The local harness
checked the health Git SHA, active version, security-registry/origin/approval
digests, Result registry and root, Session Authority, Notary, and Verifier
identities against the fixed public inputs before signing the Manifest. The
observed local version ID was
`3da9156b-0bfe-48c0-9359-96e04177fbb8`; these local version/deployment values
are not evidence of a Cloudflare deployment.

The first APP attempt exposed two disposable-environment setup issues: the
active APP device had no matching `user_devices` row (challenge requests
returned 404), and launching without a session D-Bus caused PAC application
readback to fail and roll back. Only the disposable PostgreSQL was repaired,
registering the active local Auth user's existing Ed25519 device. The
successful retry ran `dbus-run-session -- /usr/bin/fusou` in the isolated
desktop with `DISPLAY=:99`,
`FUSOU_TLSN_EXCHANGE_TIMEOUT_MS=120000`,
`FUSOU_TLSN_CLEANUP_TIMEOUT_MS=10000`, and
`FUSOU_TLSN_MAX_NOTARY_ATTESTATION_BYTES=1048576`. In the Start UI, Run Proxy
Server was on and Open KanColle was off; Open App displayed only the internal
data viewer. No game WebView was started.

The APP made one Worker `POST /attestation/session` in this retry and received
HTTP 201 at `2026-11-23T12:04:25.956Z`. The response's receipt and context
grant signatures were independently verified with the pinned local Session
Authority key and the existing `attestation_receipts.ts` signing-byte
contracts, not a key from the response. Receipt claims matched the active
local Auth user, device, authentication nonce, Session ID, binding, device
challenge, and expiry. The grant's signed bytes matched the same Session,
binding, device commitment, challenge, and timestamps; an unrelated Result
signing key failed both signature checks. The Session expired at
`2026-11-23T12:09:25.933Z`; the APP's readiness snapshot was confirmed at
12:05:30 local time, while the Session was still valid. The later signature
check establishes signature/claim integrity, not that the expired Session is
currently usable.

During the Session's lifetime, the private harness called the real
`DurableObjectBindingAuthority.lookupBinding`: HTTP 200, active record, with
the same Session ID, binding, user, device, authentication nonce, Session
nonce, challenge, creation time, and expiry. A same-Session PostgreSQL query
found exactly one active owner/key device row, one non-anonymous Auth user,
one matching `anon_sync_nonce_consumptions` row, and one matching
`tlsn_device_proof_consumptions` authentication row with `session_id IS NULL`.
There were zero authentication rows with a non-NULL Session ID and zero
possession-consumption rows for this Session. No possession proof was sent.

The APP's **Read current readiness** result was **Overall: ready**:
Proxy listener, PAC server/application, Runtime Config/Freshness, Worker
health, forwarder initialization, candidate evidence saving, Session grant,
and current capture readiness were all verified. The separate browser-PAC,
Notary connection, observed server identity, evidence, and gameplay checks
remained `not_checked`; `Current capture: ready` means preparation only.
The local readiness fixture permitted Worker paths `/health` and
`/attestation/session` only. No `/verify/tlsn`, Presentation generation, or
Result execution occurred.

The 1,190-packet APP capture stayed on the Docker network
`fusou-tlsn-testplay-supabase-4KCkmA` (`internal=true`, `172.20.0.0/16`):
all TCP SYN destinations were in that subnet, and zero outside IPv4/IPv6
packets were observed. There were zero DNS queries for a game target, zero
packets to the APP proxy listener or Notary port 7047, and zero game-target
TCP/HTTP traffic. The capture did include 96 DNS packets to Docker's
`127.0.0.11` resolver; 48 responses were `SERVFAIL` for
`fonts.googleapis.com` and its resolver-search-suffix variants. Therefore
this run does not claim that no DNS queries occurred.

After measurement, closing the APP stopped its process but left the isolated
PAC mode set to `auto`; the X11 client also reported `BadDrawable` during
window close. The disposable desktop's original `mode=none` and empty
`autoconfig-url` were restored manually in a new D-Bus session and verified.
This is a manual cleanup result, not evidence that APP shutdown automatically
restores PAC. The packet capture was stopped and flushed. After the evidence
was recorded, all ten task-owned containers (including the TCP relay), the
dedicated Supabase volume and internal network, and
`/tmp/fusou-tlsn-testplay-supabase-4KCkmA` were removed. Final checks found no
task containers, published container ports, Docker-proxy TCP listeners,
volume, network, or temporary work directory. The APP-only retry used Node
22.21.1, pnpm 10.14.0, Docker 29.10.0, Wrangler 4.135.0, and
PostgreSQL 17.12; the Runtime Config harness used Node 22.16.0 and Miniflare
5.20261113.0-beta. The disposable Supabase stack had been initialized with
Supabase CLI 3.2.0. No repository tests or APP rebuild were run in this
runtime-only retry.

**NOT_CHECKED / OUT_OF_SCOPE:** No Notary connection, possession proof,
Presentation, `/verify/tlsn`, Production Result, gameplay, or real Game Server
identity was exercised. The APP's `ready` snapshot is local preparation
evidence only. Hosted CI, real deployment, Stage A/B/C, and Production
acceptance remain **BLOCKED**.

## Runtime Config read-only delivery — local HTTPS verification

**LOCAL_RUNTIME_VERIFIED:** The [Freshness Gateway](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY/src/index.ts)
now serves `GET /tlsn/runtime-config/v2/manifest.json` and the five
content-addressed artifact kinds through its existing Signer Service Binding.
The [private Signer](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/src/private-signer-worker.ts)
reads the exact Manifest pointer bytes and bounded immutable artifact bytes from
the existing R2 binding; artifact responses require the stored-byte SHA-256 to
match the canonical digest in the path. Both Workers cap each object at
1,048,576 bytes. The Gateway constructs fixed internal paths and does not expose
R2 or Release-management routes.

The local HTTPS test origin was `https://gateway.fusou.test`. Against the
existing signed Release fixture, the [runtime integration test](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/runtime.test.mjs)
matched the pointer and all five artifacts byte-for-byte, including lengths and
SHA-256 digests. The same origin's existing Freshness POST returned a signed
response that passed the existing request/response verifier and exact Manifest
binding check. Instrumented GETs made six R2 reads, zero R2 writes/deletes,
zero signatures, and zero Genesis/Release-management requests; the test also
removed the DO binding during each private read. Wrong origin, unknown route or
kind, noncanonical digest, query, Range, disallowed method, missing binding or
object, oversized Manifest/artifact, and corrupted artifact all failed closed
without exposing private route or R2 details.

**LOCAL_TEST_VERIFIED:** Both package type-checks passed. The Gateway runtime
harness reported 12 PASS checks, 0 FAIL/SKIP. The Coordinator/private Signer
runtime suite reported 73 tests passed, 0 failed, 0 skipped. The local runtime
used Node 22.21.1, Miniflare 5.20261113.0-beta, and workerd 1.20261113.1. The
existing candidate workflow includes both packages' type-check and runtime
commands; Hosted CI for this change is **NOT_CHECKED**.

**NOT_CHECKED:** This synthetic local R2/Worker run does not establish a
Cloudflare deployment, production R2 contents, or APP acceptance. GET alone
does not establish Runtime Config authenticity or currentness; the APP must
still verify the signed Manifest/artifacts and the Freshness response.

Remaining before first play: dedicated WEB deployment; APP Bootstrap and
Notary registration/placement; and the Production Result execution path.
Production service health and authentication, Verification Worker-issued
Session issuance, game-server communication, and production evidence remain
unverified. Local WEB/Auth proof handling is recorded below. Stage A/B/C and
Production acceptance remain **BLOCKED**.

## Dedicated TLSN testplay WEB — local verification (2026-11-22)

**LOCAL_BUILD_VERIFIED:** The WEB package now has an isolated
[Astro config](../FUSOU-WEB/astro.config.tlsn-testplay.mjs),
[Wrangler config](../FUSOU-WEB/wrangler.tlsn-testplay.toml), and
`build:tlsn-testplay` entrypoint. The build accepts only an explicit
verification Supabase origin and exact single-host allowlist, disables dotenv
loading/process-environment injection, and rejects the regular WEB Worker,
route, or resource bindings. The normal `fusou` / `fusou.dev/*` configuration
was not changed.

The local build used only `http://127.0.0.1:54321` with allowlist
`127.0.0.1`. Astro generated the expected
`https://tlsn-web.fusou.dev` sitemap and
`dist-tlsn-testplay/server/wrangler.json`; a build-output guard checks the
generated Worker name, `entry.mjs`, exact route, assets path, and absence of
service, storage, queue, and workflow bindings. Wrangler's dry-run against
that generated config packaged `fusou-tlsn-testplay-web` for
`tlsn-web.fusou.dev/*`; it showed only `ASSETS` and the public site URL and
exited without uploading. The source TOML is an Astro build input; the
generated `server/wrangler.json` is the effective post-build Wrangler config.

**LOCAL_HTTP_VERIFIED:** The generated Worker ran with Wrangler's local mode
and no remote bindings. POSTs to both existing handlers returned HTTP 401
without a bearer token:

- `/api/auth/anonymous-sync/v2/device-proof`
- `/api/auth/anonymous-sync/v2/tlsn-device-proof`

**LOCAL_AUTH_HTTP_VERIFIED (2026-11-22):** The generated Worker was rebuilt
with the disposable Supabase API at `http://127.0.0.1:56421` and ran at
`http://127.0.0.1:56431`. Two non-anonymous test users were created and signed
in through the real local Supabase Auth API. A test Ed25519 device was
registered in the matching temporary Postgres database; all requests stayed on
loopback, and user tokens/private-key material were kept out of logs and files.

The first live run exposed a Worker-runtime incompatibility in the proof
handler's guarded Supabase fetch: Cloudflare Workers does not implement
`redirect: "error"` and throws a `TypeError` before sending the request. The
[proof handler](../FUSOU-WEB/src/server/routes/anonymous-sync-v2.ts) now uses
`redirect: "manual"` and explicitly rejects every 3xx response, preserving the
no-follow behavior. A regression test verifies that Auth redirects fail
closed without consuming a proof. This follows the
[Workers Request redirect contract](https://developers.cloudflare.com/workers/runtime-apis/request/).

Measured over the built WEB's real HTTP handlers and local Supabase:

- Both APIs returned HTTP 401 without a bearer token.
- `device-proof` returned HTTP 200 for a signed challenge from the owning user;
  the response user/device matched, one proof row and one nonce-consumption row
  were stored, and replay returned HTTP 409 without adding a row. A second
  user's token returned HTTP 403.
- `tlsn-device-proof` returned HTTP 200 for a valid signed proof; the response
  user/device matched and `replay_digest_hex` matched the independently
  computed digest. One proof row was stored; replay returned HTTP 409 without
  adding a row. A second user's token returned HTTP 403.
- After revoking a separate test device, the challenge endpoint and both proof
  APIs returned HTTP 409. No proof-consumption row was created for that device.

The possession `session_id` and `binding_value` above were test inputs only;
they were not issued by the Verification Worker and do not establish a real
Session or TLSN capture.

**LOCAL_TEST_VERIFIED:** `pnpm exec tsc --noEmit --pretty false` passed. The
four candidate proof test files passed **73/73**, 0 failed and 0 skipped, using
an isolated PostgreSQL 16.15 test instance. The build-profile regression suite
passed **5/5**. The dedicated build command passed; Astro reported 0 errors,
0 warnings, and 1 hint (the build also emitted non-blocking existing Vite
chunk/dynamic-import warnings). These test commands are selected by the
existing candidate workflow; that workflow was not run in this task.

The local run used Node 22.21.1, pnpm 10.14.0, Wrangler 4.135.0, Docker
29.10.0, Supabase CLI 3.2.0, and the Supabase database's PostgreSQL 17.12.
PostgreSQL 16.15 test binaries were downloaded and unpacked under a temporary
directory, not installed as a system service. Commands:

```sh
FUSOU_TLSN_TESTPLAY_SUPABASE_URL=http://127.0.0.1:56421 \
FUSOU_TLSN_TESTPLAY_SUPABASE_ALLOWED_HOSTS=127.0.0.1 \
pnpm --dir packages/FUSOU-WEB run build:tlsn-testplay

cd packages/FUSOU-WEB
pnpm exec tsc --noEmit --pretty false
pnpm exec vitest run \
  src/server/routes/__tests__/tlsn-device-proof.integration.test.ts \
  src/server/routes/__tests__/anonymous-sync-v2-endpoints.test.ts \
  src/server/routes/__tests__/anonymous-sync-v2.test.ts \
  src/server/schemas/__tests__/anonymous-sync-v2.test.ts
node --test scripts/tlsn-testplay-build-profile.test.mjs
```

The Vitest run set `FUSOU_TEST_PG_BIN`, `FUSOU_TEST_PG_SHARE`, and
`FUSOU_TEST_PSQL` to the temporary PostgreSQL 16.15 tools. Wrangler used
`dist-tlsn-testplay/server/wrangler.json`, `--local`, a mode-0600 temporary
runtime env file, and the loopback listener on port 56431. After verification,
the disposable Supabase containers/database volume/network, temporary
credentials and Wrangler state, and extracted PostgreSQL tools were removed;
the test ports were confirmed closed.

**NOT_CHECKED:** Hosted CI and Cloudflare deployment were not run. The planned
hostname was not registered or called; no Verification Worker-issued Session,
real Notary, game-server communication, or production Auth/DB behavior was
tested. These local HTTP results do not authorize a game connection.

For the Verification Worker deployment, retain the existing proof handlers
and configure:

```text
TLSN_CANDIDATE_DEVICE_AUTH_URL=https://tlsn-web.fusou.dev/api/auth/anonymous-sync/v2/device-proof
TLSN_CANDIDATE_DEVICE_POSSESSION_AUTH_URL=https://tlsn-web.fusou.dev/api/auth/anonymous-sync/v2/tlsn-device-proof
TLSN_CANDIDATE_DEVICE_AUTH_ALLOWED_HOSTS=tlsn-web.fusou.dev
TLSN_CANDIDATE_SUPABASE_URL=<the same verification-only Supabase used by the WEB>
TLSN_CANDIDATE_SUPABASE_ALLOWED_HOSTS=<that Supabase host only>
```

No Supabase address or deployed value is asserted here. Before first play,
the dedicated WEB and matching verification Supabase Auth/DB still need
approved deployment and registration; APP Bootstrap and Notary registration,
and the Production Result execution path, also remain outstanding. Stage A/B/C
and Production acceptance remain **BLOCKED**.

## Testplay launcher token and cancellation regressions — 2026-12-01

At 2026-12-01 23:22 JST, the local launcher regression work was completed on
branch `tlsn-first-testplay-candidate`, HEAD
`15d87c4e71b288e14a7e333b7dae5156f900f607`. The worktree already contained
uncommitted and untracked changes; they were retained.

**CAUSE AND FIX:** `launchTestplay()` generated `sessionToken` but passed an
undefined `token` when creating the host egress broker. This occurred after
the Runtime Config refresh boundary and before Notary/APP startup. The broker
now receives the same `sessionToken` used by the handoff and control messages;
the token is not logged. A local-only regression run with the old undefined
reference restored failed with `ReferenceError: token is not defined` in
`launchTestplay()`. Restoring the fix made the normal-start regression pass.

The host broker also previously could accept a resolver result after a
concurrent `DISABLE`, `close()`, or expiry. Broker shutdown is now terminal;
the resolver operation is checked both before it starts and before its result
can be adopted, and a pending START receives a closed response. The isolated
route start guard similarly prevents late route setup after shutdown and
closes resources that finish creating after cancellation. The launch timeout
is cleared when the child exits early.

**LOCAL VERIFICATION:** The exact three candidate-workflow test files were
run together:

```sh
node --experimental-strip-types --test \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-refresh.test.mjs \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-launch.test.mjs \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-game-egress.test.mjs
```

Result: **21/21 passed**. This includes the normal `launchTestplay()`
orchestration regression and three deterministic resolver races (`DISABLE`,
`close()`, and expiry), with resolver completion controlled by the test.
`READY` caused zero resolver calls and zero origin requests. After `START`, a
synthetic HTTPS request through the broker/proxy path received the expected
HTTP 200 `dummy-ok` response; the loopback-only dummy origin observed exactly
one `GET /probe`, with only the expected Host and Connection headers and no
Cookie or TLSN correlation header. After `END`, reconnect was refused and
the test confirmed the broker, control socket, proxy listeners, temporary
session sockets, and synthetic PAC state were cleaned up. A separate route
guard test confirmed a late resource is closed rather than retained.

The tests use the real host broker and local proxy/relay code with a
synthetic isolated controller, disposable loopback HTTPS identity, and
substituted publication, preflight, process-launch, and operator-input
boundaries. They do **not** exercise the native APP, Notary, Chromium,
operating-system PAC restoration, or a real Linux mount/namespace lifecycle.
Changed JavaScript syntax checks and whitespace checks passed. The readiness
document and new scripts were checked without reading or diffing the protected
`justfile` or APP roaming configuration.

**NOT VERIFIED / NEXT:** No Runtime Config was published, no real Notary was
initialized or started, no real APP/Chromium was launched, and no game-host
DNS or network request was made. Hosted CI was not run. Before an operational
testplay, the separately tracked Notary release/signature, ledger-use
approval, current Runtime Config authority, and real isolated APP/PAC
readiness still require their existing operational checks. This local dummy
verification is not evidence of a real-game capture, Presentation/Result,
Stage A/B/C, or Production acceptance.

## Candidate launcher push and operational gate — 2026-12-01

**CANDIDATE CHANGE:** Commit `b9ae45e98c33ab0fca9f1ca628276340def6a8cf`
was pushed normally to `tlsn-first-testplay-candidate`. This launcher commit
does not change the separately selected APP/Notary/Worker source baseline
`c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`. Hosted candidate CI run
[46672003976](https://github.com/tsukasa-u/FUSOU/actions/runs/46672003976)
targets that exact commit. At 2026-12-01 14:51 UTC the run was still in
progress; completed steps had passed and no final conclusion was available.

**LOCAL VERIFICATION:** The three candidate-workflow launcher tests passed
21/21 with no skips. A staged-tree snapshot containing only the intended
commit files and the two offline approval fixtures also passed 21/21. Changed
JavaScript syntax checks, example JSON parsing, workflow YAML parsing, and
`git diff --cached --check` passed. No APP Cargo suite was run locally.

**DUMMY CHROMIUM:** A disposable headless Chromium ran in isolated Linux user
and network namespaces against a loopback-only synthetic HTTPS origin and a
synthetic APP Proxy. Exactly one approved dummy HTTPS request reached the
origin; the expected SNI was observed, there were zero direct-origin hits,
and seven non-dummy proxy requests were rejected before forwarding. This is
not a native APP or real-browser-configuration test and does not establish
real APP readiness, real PAC restoration, or a real-game capture. The
temporary harness and test key were removed.

**NOTARY BLOCKER:** The selected local Notary artifact matched its
`build-record.json` and `SHA256SUMS`: 23,207,224 bytes,
SHA-256 `08e6c163f6c07e3b92ecf4b0aff1e8802c0b7fb531a6e4fc030f8271e379e789`,
for source `c25f1b71e830ab2fd27fcb07f67bff9c4e847dcf`; the recorded same-source
Hosted CI run `45906069426` succeeded. No `notary/v0.1.1` tag was present,
and no approved tag-signer fingerprint or signing method was established by
the inspected records or Git signing configuration. The available approval
files do not prove exclusive scope for the Session Authority key or a
complete absence of prior or unresolved grant admissions. An absent ledger
or listener is not first-use evidence. Therefore no release tag was created,
no ledger was initialized, and no Notary was started.

**NOT RUN / NOT VERIFIED:** No `pnpm tlsn:testplay --check`, Runtime Config
prepare or publish, Notary `init`/`serve`, dedicated Supabase Auth/device
creation, or real APP launch was attempted. The current delegation and
Worker deployment were not refreshed in this blocked attempt. No real-game
host DNS, TCP, TLS, or HTTP operation was made; `START` was not entered.
Consequently, a new signed Session, `Overall: ready`, `READY`/`END`, and
isolated PAC restoration remain **NOT_CHECKED**. Real APP/Chromium behavior,
Presentation/Result, Stage A/B/C, and Production acceptance remain outside
this verification.

**HOSTED CI FOLLOW-UP:** Both run
[46672003976](https://github.com/tsukasa-u/FUSOU/actions/runs/46672003976)
and run
[46672752208](https://github.com/tsukasa-u/FUSOU/actions/runs/46672752208)
failed at the kernel user/network-namespace probe because the hosted runner
reported `unshare: write failed /proc/self/uid_map: Operation not permitted`.
The launcher suite otherwise passed; this failure is a runner capability
restriction, not an application assertion. The probe now skips only for the
explicit `uid_map`/`gid_map` permission-denial message; other `unshare`
failures remain failures. On the local Linux host, the workflow's three test
files still pass 21/21 with no skips, including the actual namespace probe.
The hosted run for this narrow adjustment is pending.

## Verification Worker-issued Session and WEB possession proof — local integrated verification (2026-11-22)

**LOCAL_SESSION_FLOW_VERIFIED:** From the built TLSN-only WEB and disposable
Supabase stack above, the actual Verification Worker entrypoint handled
`POST /attestation/session` in Wrangler's local Workers runtime with
`TLSN_ENVIRONMENT=test` and the real `TlsnBindingAuthorityDurableObject`
bound through `TLSN_BINDINGS`. WEB, Supabase Auth/PostgREST/PostgreSQL, and
Worker listeners were loopback-only: WEB `127.0.0.1:56431`, Supabase API
`127.0.0.1:56421`, and Worker `127.0.0.1:43477`. The Supabase database was
PostgreSQL 17.12. Two non-anonymous users were created and signed in through
the local Auth API; the first user's Ed25519 device was registered in that
same database. The challenge came from the built WEB, and the signed
authentication proof's first submission was to the Worker.
No `TLSN_DEPLOYMENT_ROLE` or `TLSN_TEST_*` auth/device/binding override was
set. The Worker used distinct local-only Session Authority and Binding
Authority keys.

The Worker returned HTTP 201 with a Session. The harness independently
verified the receipt and context-grant signatures using the public key pinned
by the committed Session-context-grant vector, not a key taken from the
response. It checked the user/device/authentication nonce, Session ID,
binding, device challenge, and expiry relationships. Altered signed data and
an unrelated public key failed verification. The existing
`DurableObjectBindingAuthority.lookupBinding` found persisted DO state
matching the Worker response. The session's device challenge, binding, and
Session ID were then used to sign a possession proof; the built WEB returned
HTTP 200 and the expected independently computed `replay_digest_hex`.

Measured HTTP outcomes were Worker `401` (no bearer), `201` (Session),
`409` (authentication-proof replay), and `403` (another user's token for the
device); possession proof returned `200`, and replay returned `409`. Rejected
Session responses contained no Session ID, binding, receipt, or grant.
PostgreSQL queries confirmed exactly one authentication consumption, one
possession consumption, and one nonce consumption for the test device;
counts remained unchanged after replay. The Session context was created by
this local Worker run; it is not a production Session and does not establish
Notary, Presentation, `/verify/tlsn`, or Production Result acceptance.

**LOCAL_TEST_VERIFIED:** Worker type-check passed. A combined
`node --test` run of `device-proof-client.test.mjs` and
`session-context-grant-contract-test.mjs` passed **31/31** (29 and 2 tests
respectively), 0 failed and 0 skipped. The local integration harness passed
with all assertions, including the HTTP, signature, DO, and database checks
above. The existing WASM build and provenance check also passed and bound the WASM source to HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`. This used Node 22.21.1,
pnpm 10.14.0, Wrangler 4.135.0, Supabase CLI 3.2.0, and Docker 29.10.0.
The integrated flow completed at `2026-11-22T16:52:44.152Z`.
The dedicated WEB build command was
`pnpm --dir packages/FUSOU-WEB run build:tlsn-testplay`; Worker commands were
`pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run build:wasm`,
`pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run typecheck`, and
`node --test packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/device-proof-client.test.mjs packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/session-context-grant-contract-test.mjs`.

The disposable Supabase project was stopped with its data volume removed;
its test users, the Worker harness, temporary credentials, and the WEB
`.dev.vars` link were removed. The Supabase containers for project
`fusou-tlsn-261122` were absent after shutdown, and loopback ports 43477,
56421, 56422, and 56431 were confirmed closed. The ignored WEB/WASM build
outputs remain available locally; they contain no test credentials.

**MIGRATION LIMITATION:** The disposable database reached the current schema
using a test-only copy of the migrations. Two early migrations reference
legacy `user_member_map` columns before a later destructive cutover recreates
that table, so those legacy-only statements were omitted from the temporary
copy. No repository migration was changed. This does not verify that the
unmodified migration chain applies cleanly to an empty database.

**NOT_CHECKED:** Hosted CI and Cloudflare deployment were not run. No
production Auth/DB, Notary, production Session, Presentation, `/verify/tlsn`,
Production Result, APP, or game-server communication was exercised. The
temporary test fixture credentials and local services are not production
configuration. Stage A/B/C and Production acceptance remain **BLOCKED**.

## #142: same-host Notary release candidate built and tested

**HOSTED_CI_OBSERVED:** Actions
[#142](https://github.com/tsukasa-u/FUSOU/actions/runs/44944308825)
completed with all four jobs successful at source SHA
`46f11efede83d83a672614f7dc575f27a47f4120`, matching this build candidate.
The successful `proxy-capture-source-unit-tests` job includes the normal
Notary release build and exact binary tests. Its uploaded artifact
`fusou-linux-x86_64-verification-46f11efede83d83a672614f7dc575f27a47f4120`
(ID `14724630764`, digest
`sha256:e618311e3e92a2f66da4584d746715662b33ee89934d8f332b3329a823d5812c`)
is the verification APP package, **not** a Notary binary.

**SOURCE_AND_BUILD_VERIFIED:** The clean isolated source snapshot came from
the candidate commit; the existing worktree was not used as build input.
Builder: Ubuntu 24.04.5 LTS, Linux x86_64; `rustc 1.98.1
(48a229cea 2026-09-01)`, Cargo `1.98.1 (797e8a9bc 2026-08-05)`,
target `x86_64-unknown-linux-gnu`. The release command was:

```sh
cargo +1.98.1 build --release --locked --offline \
  --manifest-path packages/FUSOU-PROXY/proxy-https/Cargo.toml \
  --features operational-notary --bin fusou-notary
```

The binary was built with `operational-notary` only. The tracked Proxy
`Cargo.lock` SHA-256 was
`e001bb7815a4af743fd60f906ae6aad86dd4e59be68f6a478e6805b9d42f1dc6`
before and after dependency fetch, build, and tests. The TLSN SDK upstream
revision is `47aee45b53e06648c1b2ad3689b367b8c923fdec`; its FUSOU tree ID is
`a6726d9c69108b0d93ea6b3d4041052620e6cab9`.

**LOCAL_ARTIFACT_VERIFIED:** The tested and locally retained candidate file
`fusou-notary` is an executable x86-64 Linux ELF, mode `0755`, length
`23,204,144` bytes, SHA-256
`702a27898ec7908c8a3a6b37503bb68a24cdb5e1d6bb6d77ef72736245423fa3`.
`SHA256SUMS` passed, and the copied file compared byte-for-byte with the
release output. The same digest and length were verified before and after the
tests.

**LOCAL_TEST_VERIFIED:** The two exact candidate selectors ran against this
binary using test-harness features
`local-test-notary-fault-injection,operational-notary`; those are distinct
from the release artifact's features:

| Exact test | Result | Observed scope |
|---|---|---|
| `operational::normal_binary_complete_and_restarts_using_the_same_ledger` | **PASS, 1/1** | Synthetic credentials, ephemeral IPv4 loopback, temporary ledger, Complete capture, public export/offline preflight against the synthetic signed vector, and restart using the same ledger. |
| `operational::normal_binary_rejects_invalid_loopback_settings_before_side_effects` | **PASS, 1/1** | Wildcard, non-loopback, IPv6, hostname, zero-port, and mismatched endpoint settings were rejected before the tested side effects. |

No production endpoint, key, registration, trust anchor, APP Bootstrap,
service placement, or durable ledger was used. Reusable exact-selector
commands are in the [Notary release runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/notary-release-runbook.md).
The #142 `.deb` is the Linux APP job's uploaded verification package;
`fusou-notary` is a separate local candidate and was not uploaded. The local
candidate binary, `RELEASE-RECORD.md`, and `SHA256SUMS` remain in local storage.
Their terminal-specific location is provided in the local handoff report, not
in this shared document.

**OPERATOR_APPROVAL_NOT_CHECKED:** Still required before release or placement:
an approved signed `notary/vX.Y.Z` tag and signer; approval of this binary
digest; actual Notary ID/environment; an operator-selected nonzero loopback
port; production K256 Notary pin; dedicated Session Authority key ID/SPKI;
independently approved registration-table digest; approved Web PKI anchor;
protected key/config paths; dedicated durable ledger custody; stop/recovery
and compatibility procedure; and host/instance, ingress, preflight, and
resume approvals. None of these are supplied by the synthetic test fixtures.

No tag, publication, installation, production configuration, key registration,
ledger initialization, service start, or deployment was performed. APP
Bootstrap and service confirmation remain subsequent work. Stage A/B/C and
Production acceptance remain **BLOCKED**.

## Candidate CI #141: PostgreSQL output capture correction

**HOSTED_CI_OBSERVED:** Actions [#141](https://github.com/tsukasa-u/FUSOU/actions/runs/44937896359)
ran at baseline SHA `cd4c8535bacb7c8527548e814ee5754111304f15`. The WEB
PostgreSQL concurrency check failed: 67 tests passed and one failed; the
verification APP artifact job was skipped. The failed assertion expected seven
replay rejections but observed six. This is the pre-fix run, not post-fix
Hosted verification.

**ROOT_CAUSE_REPRODUCED:** `ProofPostgres.concurrent()` finalized stdout on the
child `exit` event, although stdout may still deliver data before `close`. A
deterministic mock emitted `exit` before its successful stdout; the regression
failed against the old handler with expected `"ok"` and received `""`. The
helper now collects stdout/stderr through `close`, rejects spawn and stream
errors, and reports nonzero exits or signal termination as failures. The same
mock passes with the corrected handler. Additional deterministic cases cover
spawn failure, nonzero exit with stderr diagnostics, and signal termination.

**LOCAL_VERIFIED:** In an isolated container with networking disabled, Node
`22.16.0`, pnpm `10.14.0`, Vitest `4.1.11`, and PostgreSQL `16.15`:

- The workflow WEB type-check (`pnpm exec tsc --noEmit --pretty false`) passed.
- All four workflow Vitest files passed: 4 files, 72 tests, zero skipped.
- The complete PostgreSQL integration file passed in three independent runs,
  each with 33/33 tests passing and a newly initialized temporary database.
  Each run exercised eight concurrent connections and asserted exactly one
  `ok`, seven `device_proof_replayed` results, and one saved row with the
  expected owner and device key.

The eight-result assertion includes every returned value in failure output.
The SQL, replay contract, workflow, and artifact-job dependency were unchanged.

**NOT_CHECKED:** Hosted CI for the post-fix revision. No Production database,
migration, APP Cargo build, APP-launching Node suite, or Actions run was used.
The changes remain local and unstaged.

Stage A/B/C and Production acceptance remain **BLOCKED**.

## #140 hosted artifact verified; disposable Linux PAC observed

**HOSTED_CI_OBSERVED:** [Actions #140](https://github.com/tsukasa-u/FUSOU/actions/runs/44903160622)
completed successfully with all four jobs green, including Linux verification
APP packaging and upload. The run SHA, artifact manifest `sourceSha`, and local
HEAD are all `4b402486bce85d31cd2c7c8e19ca3f6954e130cf`.

**ARTIFACT_VERIFIED:** Artifact ID `14706959705`,
`fusou-linux-x86_64-verification-4b402486bce85d31cd2c7c8e19ca3f6954e130cf`.
The downloaded archive is 29,248,512 bytes and SHA-256
`c952b31d494d51bcb11fcb6d8b4a27f984240b0231153e1fa6cdf4a554bb72d5`, matching
the GitHub artifact digest. `MANIFEST.json` and `SHA256SUMS` identify
`fusou_0.5.0_amd64.deb` at 29,569,016 bytes, SHA-256
`776989992e6a335b141072530882473672c43108db7f5ddd3fc59d9db5edc2d6`; the
manifest source SHA matches the run and HEAD, and `sha256sum --check` passed.
Package extraction verified the executable APP and four executable Linux
scripts, the readable common PAC helper, both PAC files and bundled default
config; the expected bundled roaming-config path was absent. The package was
installed and run only in the disposable container described below. The host
package database, user configuration, trust store and proxy settings were not
changed.

**DEVICE_OBSERVATION:** **OBSERVED (disposable container only).** The APP ran
in Ubuntu 24.04 with Xvfb `:99`, GNOME Shell 46.0 / Mutter 46.2 and Chrome
158.0.8127.36. This was an internal-only Docker network, not a full VM,
physical desktop or normal GNOME login; those environments remain
**NOT_CHECKED**. The test endpoint `pac-test.invalid:8123` resolved to
`172.19.0.2`; the APP/browser container was `172.19.0.3`. No external route
was available.

Runtime observations were recorded on 2026-11-22 from 03:12 to 03:23 JST.

The test user received a full config derived from the tracked default, with
TLSN and candidate capture disabled, custom PAC enabled, and
`pac-test.invalid` as the only selected target. Open KanColle was off for every
Start. No existing roaming config was copied and no Production setting was
changed. Initial GNOME readback was mode `none` and
`http://pac-test.invalid:8123/previous.pac`. After Start, readback was mode
`auto` and the APP's generated `http://localhost:<port>/proxy.pac`. The
generated PAC returned `PROXY 127.0.0.1:<port>` for `pac-test.invalid`.

The first Start stopped before PAC setup because the container lacked XDG
Documents metadata; adding the test user's `Documents` directory and
`user-dirs.dirs` allowed the attempt to continue. CA installation then stopped
because `pkexec` was unavailable. The generated test CA was trusted only in
the disposable container with `update-ca-certificates`; the host trust store
was not touched, and the next Start succeeded.

Chrome was launched without a manual proxy argument. Its NetLog recorded
`from_system: true`, the APP PAC URL, a PAC fetch, and selection of
`PROXY 127.0.0.1:34631` for
`http://pac-test.invalid:8123/observed/browser-pac-02`. Chrome sent the
absolute-form request through that proxy; the APP Proxy log recorded status
`200 OK` for the same path from `127.0.0.1:40738`, and the test HTTP server
recorded the same path from `172.19.0.3`. This correlates browser PAC
resolution, Proxy handling and endpoint receipt; it is not evidence about
TLSN or a real Game Server.

Tray Restart, tray Quit and a terminal Ctrl+C each restored mode `none` and
the original `/previous.pac` URL; the recovery state was absent after each
confirmed cleanup. In a separate run, changing only the PAC URL to
`http://pac-test.invalid:8123/user-selected.pac` while mode remained `auto`
was preserved as the same auto-mode/URL pair after tray Quit.

The first Chrome attempt lacked `XDG_CURRENT_DESKTOP=GNOME` and NetLog showed
an empty system proxy config with `DIRECT`; rerunning with the GNOME session
environment made Chrome consume the system PAC. Chrome also required
`--no-sandbox` because this container could not create the browser's namespace
sandbox. One initial omnibox selection attempted a Google search, which failed
inside the internal-only network and is excluded from the test evidence. The
APP's period-tag request also failed closed; no external service was allowed.
No PAC defect was reproduced, so no APP implementation or regression test
changed. Results remain limited to this container session.

**TEST CONFIG:** For repeat runs, use a full config in a fresh test user's
roaming directory, never a partial TOML file or existing roaming config. Keep
both TLSN switches false, enable `proxy.pac.use_custom_pac`, set `pac_script`
to that user's generated `ROAMING_DIR/pac/proxy.pac`, and use port `0`. Set
`app.connect_kc_server.kc_server_name` and the selected proxy target to the
managed test hostname only. Keep egress default-deny and Open KanColle off;
do not allow the period-tag service as a workaround.

Stage A/B/C and Production acceptance remain **BLOCKED**.

Historical sections below preserve `NOT_CHECKED` and `NOT_RUN` statuses as of
their named source baseline or run; they are not the current status unless
explicitly stated. The current #140 and disposable-container results are
recorded above.

## Candidate artifact pnpm setup — preventive correction

**HISTORICAL SNAPSHOT:** The local correction was checked on 2026-11-21 JST
against the #138 baseline SHA below (session record: 20:10 JST; exact command
completion time was not retained).

**BASELINE:** Actions [#138](https://github.com/tsukasa-u/FUSOU/actions/runs/44834317244)
passed all three jobs at `e81af0d3e9744ca3fc25238584fbb0ee288dcb4a`; it
published no verification APP artifact. The conflicting action input was
identified from source; no Hosted failure log exists for it.

**SOURCE_CORRECTED:** Removed the artifact job's explicit
`pnpm/action-setup@v4` version so the action resolves the root
`packageManager` pin, including its integrity hash, as the existing jobs do.
The subsequent exact `pnpm --version` check and
`pnpm install --frozen-lockfile --ignore-scripts` remain in place. No
dependency, hash, lockfile, Tauri build setting, artifact condition, or
existing test job was changed.

**LOCAL_VALIDATION:** Workflow YAML and the artifact job were parsed; the
explicit version is absent while the root pin, version check, and frozen
install command remain. With a fresh `COREPACK_HOME`, `corepack pnpm
--version` resolved `10.14.0`; this local check used Node `v22.21.1`, not the
workflow's Node `22.16.0`, and did not execute the GitHub Action or install
project dependencies. At that handoff, GitHub Actions had not run, so Hosted
CI and artifact generation were **NOT_CHECKED**. That state was superseded by
the successful #140 run and artifact verification recorded above.

Stage A/B/C and Production acceptance remain **BLOCKED**.

## Candidate artifact job rejected before execution — #139

**HISTORICAL SNAPSHOT:** This correction followed the #139 rejection at base
SHA `0d723e8555f6ad413862eeb7f18c9d6c85a3bca7`, recorded on 2026-11-21 JST
(session record: 20:52 JST; exact local validation completion time was not
retained).

**HOSTED_CI_OBSERVED:** Actions [#139](https://github.com/tsukasa-u/FUSOU/actions/runs/44898661267)
was rejected while evaluating `linux-verification-app-artifact`: job-level
`env.CARGO_TARGET_DIR` referenced `${{ runner.temp }}`, which is not an allowed
context for `jobs.<job_id>.env`. All jobs were unexecuted and no artifact was
produced.

**SOURCE_CORRECTED:** Removed only that job-level `CARGO_TARGET_DIR`
expression. A Bash initialization step now creates the same isolated path
under `$RUNNER_TEMP` and writes it to `$GITHUB_ENV` before Cargo is used.
The package build inherits this value, and package inspection reads the same
`$CARGO_TARGET_DIR`. Existing jobs, artifact conditions, lockfiles, Tauri
configuration, and the pnpm root pin/version check remain unchanged.

**LOCAL_VALIDATION:** Workflow YAML, expression placement, and the initialization
shell were checked. With mock `RUNNER_TEMP` and `GITHUB_ENV`, the script saved
the expected target path; the build and package-check steps both use
`CARGO_TARGET_DIR`. `actionlint` was unavailable; the placement was checked
against GitHub's [official context-availability table](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability),
where `runner` is absent for `jobs.<job_id>.env` and allowed for step-level
contexts. Hosted CI was not run; the corrected workflow, Debian package
generation/upload, and real PAC inspection were **NOT_CHECKED** at that
handoff. This was superseded by #140's successful package generation/upload
and by the disposable-container PAC observations above. A normal GNOME login
remains **NOT_CHECKED**.

Stage A/B/C and Production acceptance remain **BLOCKED**.

## Linux verification APP artifact — candidate CI path

**BASELINE:** Candidate Actions [#138](https://github.com/tsukasa-u/FUSOU/actions/runs/44834317244)
passed all three jobs at `e81af0d3e9744ca3fc25238584fbb0ee288dcb4a`; that run
published no verification APP artifact.

**SOURCE_IMPLEMENTED:** The candidate workflow now builds a Linux x86_64
verification-only Debian package after all three existing jobs pass. It runs
only for a push to `tlsn-first-testplay-candidate` or a manual dispatch on that
branch, not for pull requests. The build pins Ubuntu 24.04, Rust 1.98.1, Node
22.16.0 and pnpm 10.14.0; uses the committed APP Cargo lockfile and repository
pnpm lockfile; explicitly enables `tlsn-production` and `custom-protocol`;
and records the default Cargo feature set. Vite uses an empty runner-temp
environment directory, and the Tauri dotenvx wrapper is not invoked. No
Production TLSN bootstrap values, private signing keys, secrets or roaming
user configuration are supplied. The package is unsigned, updater artifacts
are disabled, and the verification overlay has no updater endpoints.

The workflow extracts the Debian package before upload and requires the APP
binary, Linux PAC scripts, shared PAC helper, PAC files and bundled default
config at their runtime paths. It checks executable/read permissions and
uploads the package with `MANIFEST.json` and `SHA256SUMS`. The manifest records
the actual checkout SHA, runner OS, target, features, toolchain versions,
package filename, byte length and SHA-256. This is a test artifact, not a
release or production acceptance artifact.

**HOSTED_CI:** At the original implementation handoff, the new workflow had
not yet run. This was superseded by the successful #140 run and artifact
verification recorded above; no additional run was started for this PAC task.

**DEVICE_OBSERVATION:** Refer to the current #140 status above. Artifact
creation and package inspection do not establish that a browser fetched PAC
or sent traffic through the Proxy.

Stage A/B/C and Production acceptance remain **BLOCKED**.

## Candidate CI #134 — Playwright CLI resolution

**HOSTED_CI_OBSERVED:** [Actions #134](https://github.com/tsukasa-u/FUSOU/actions/runs/44694490416/job/136147867774#step:6:1)
failed at `node-contract-tests` step 6:
`pnpm --dir packages/FUSOU-APP exec playwright install --with-deps chromium`
reported `ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL Command "playwright" not found`.
Step 7 (the readiness Storybook regression) and later checks were skipped.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** Added `playwright` as an exact
APP devDependency at `1.58.2`. The lockfile change adds it only to the APP
importer; both the Playwright CLI and the `@vitest/browser-playwright` provider
resolve to `1.58.2`. The existing required Chromium-install and Storybook
regression workflow steps are unchanged.

In an isolated `node:22.16.0-bookworm` container with fresh `node_modules`,
`pnpm install --frozen-lockfile --ignore-scripts` passed using pnpm `10.14.0`,
and `pnpm --dir packages/FUSOU-APP exec playwright --version` returned
`Version 1.58.2`. `playwright install --with-deps chromium` passed inside the
container, and the specified Storybook command passed **1 file / 1 test**.
The existing ready → refresh clears the old ready/time → IPC failure assertion
was unchanged and passed.

The first isolated run omitted the APP's sibling `FUSOU-TESTDATA` Storybook
aliases, so Vite's dependency scan failed and Vitest reported no tests. The
rerun mounted the two alias directories read-only at their expected location;
the test then passed. Vite still printed non-fatal unresolved React
`optimizeDeps.include` warnings. No workflow edit, Actions rerun, or external
service access was made. Modified Hosted CI remains **NOT_CHECKED**; Stage A/B/C
and Production acceptance remain **BLOCKED**.

## APP TLSN readiness refresh and PAC state — local verification

**HISTORICAL SNAPSHOT:** These local checks used baseline SHA
`75ff8c7c6287629e8bb120742396137da4ae1a4d` during the 2026-11-20 JST session
(recorded start: 15:22 JST; exact test completion time was not retained).
The #133 result below was pre-change baseline evidence only.

**BASELINE:** Work continued on `tlsn-first-testplay-candidate` at
`75ff8c7c6287629e8bb120742396137da4ae1a4d`. Actions [#133](https://github.com/tsukasa-u/FUSOU/actions/runs/44636473582)
passed all three jobs for that pre-change SHA; it is baseline evidence only.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** Read-only APP readiness now
separates Proxy listener, PAC server startup, Linux PAC application,
Runtime Config/Freshness, Worker health, forwarder initialization, candidate
saving, grant, and capture state. PAC server binding is fallible and a startup
error is reported as `pac_server_start_failed`; Linux PAC application is
verified only after the existing command succeeds. Attempt IDs prevent an
older asynchronous startup result from overwriting a newer attempt. The actual
candidate-saving setting is shared by readiness, Result signing, and artifact
saving. Start and `/app` use the same UI: beginning a refresh clears the prior
snapshot, a successful result shows its check time, and a failed query shows
`unavailable` with its fixed diagnostic code.

The readiness snapshot is read-only: it does not reapply PAC, request
Runtime Config/Freshness or Worker/Session services, obtain or consume a grant,
admit to the Notary, or contact the origin. `ready` is only the APP's
preparation state at the displayed check time; it does not prove browser PAC
traffic, live Notary connectivity, observed Game Server identity, evidence
capture, or gameplay approval. The existing no-game retry for `grant_expired`
(tray **Restart**, then Proxy on / Open KanColle off / **Start**) was checked
against the source path, not reproduced against live services.

**LOCAL_TEST_RESULTS:** The isolated APP-source Manifest harness passed 37/37;
the Proxy capture/lifecycle harness passed 38/38, including grant expiry,
cleanup, pre-send fallback, and no-resend cases. The new Storybook browser
interaction passed 1/1, exercising ready followed by a failed refresh with no
stale ready state. The Vite build, focused Rust formatting, Prettier, and
Rust 1.98.1 `cargo check --locked --offline` for `proxy-https` passed. The
frontend `tsc --noEmit` remains blocked by 20 existing TS1117 duplicate
properties in `FUSOU-TESTDATA/storybook/ipc/1-5/cells.ts`; it reported no
readiness component/story errors. Targeted ESLint could not run because the
installed ESLint/Minimatch stack throws `TypeError: expand is not a function`.

The candidate workflow installed Chromium on its ephemeral runner and ran the
readiness interaction story. At that snapshot, Modified Hosted CI was
**NOT_CHECKED**. No APP Cargo build or APP-launching Node suite, real OS PAC
change, actual browser-route observation, real service, gameplay, or
deployment had been used for that local work. The later #140 hosted and
container-only evidence is recorded above; a normal GNOME login remains
**NOT_CHECKED**. Stage A/B/C and Production acceptance remain **BLOCKED**.

## Linux PAC shutdown readiness ordering — local verification

**HISTORICAL SNAPSHOT:** This local validation followed the #137 baseline SHA
`929a9d6392447f78a99d7f9c50409a2dbb6d83d5` on 2026-11-21 JST (session
record: 07:40 JST; exact test completion time was not retained). The Hosted CI
and desktop statuses below describe that snapshot only.

**BASELINE:** Actions [#137](https://github.com/tsukasa-u/FUSOU/actions/runs/44824868180)
passed all three jobs at `929a9d6392447f78a99d7f9c50409a2dbb6d83d5`.
That baseline included 26/26 mocked PAC cases and the 1/1 Chromium readiness
interaction; it predates this change.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** Linux tray **Restart**/**Quit**
and Ctrl+C now mark PAC cleanup as `cleanup_in_progress` with
`pac_cleanup_in_progress` before waiting for the serialized cleanup. PAC
application results are recorded while the operation gate is held, and the
readiness-state lock rejects same-attempt delayed success or failure after
cleanup starts, completes, or becomes unconfirmed. Successful restoration is
recorded as `pac_application_removed` before shutdown is queued; a queue failure
therefore remains unready. Cleanup failure and an unknown process result remain
`pac_cleanup_unconfirmed`. When PAC setup was skipped, its stage remains
`skipped` while the overall report becomes `pending` with
`app_shutdown_in_progress` (or `failed` if cleanup is unconfirmed). Existing
startup-attempt rejection and PAC setup behavior remain unchanged.

**LOCAL_TEST_RESULTS:** The Rust 1.98.1 isolated APP-source Manifest harness
passed 44 unit tests plus 1 integration test. New deterministic regressions
cover cleanup waiting behind an in-flight apply, readiness remaining unready
through shutdown (including skipped PAC setup), delayed same-attempt results,
cleanup failure/unknown result, and successful restoration followed by
shutdown-queue failure. The existing mocked Linux PAC suite passed 26/26 and
the Chromium readiness regression passed 1/1. Focused `rustfmt --check` passed
for the readiness implementation, `native_cmd.rs`, and harness tests. A
whole-file check of `setup.rs` still
reports pre-existing formatting differences outside this change. The workflow
already runs the Manifest harness with `--all-targets` and the PAC/browser
regressions; no selector change was needed.

At that snapshot, Modified Hosted CI was **NOT_CHECKED**. The APP had not been
built or launched for that local change; actual Linux desktop scheduling,
tray/Ctrl+C behavior, and live PAC readback had not been observed. No real PAC
settings or services were touched. The later #140 hosted package and
container-only runtime observations are recorded at the top; a normal GNOME
login remains **NOT_CHECKED**. Stage A/B/C and Production acceptance remain
**BLOCKED**.

### #137 handoff snapshot — 2026-11-21 (historical; superseded)

This table preserves the state at the #137 handoff, not the current status.
The current #140 artifact and container observations are recorded at the top
of this document.

| Evidence at that handoff | Status then | Result and scope |
|---|---|---|
| Actions [#137](https://github.com/tsukasa-u/FUSOU/actions/runs/44824868180), SHA `929a9d6392447f78a99d7f9c50409a2dbb6d83d5` | OBSERVED | All three jobs succeeded: `rust-tlsn-preflight`, `node-contract-tests`, and `proxy-capture-source-unit-tests`. This was the unchanged-HEAD baseline, not a result for the then-current edits. |
| Hosted run for the then-current edits | NOT_CHECKED | At that handoff, the six permitted worktree changes were unstaged and no commit SHA contained them. No Actions run had been started. |
| Local mocked regressions | VERIFIED | APP-source Manifest harness 44/44 unit tests plus 1/1 integration test; GNOME/KDE PAC mocks 26/26; Chromium readiness interaction 1/1. These do not establish desktop behavior. |
| Linux desktop operation | NOT_CHECKED | At that time, no authorized disposable VM/user session or prepared verification APP and managed destination was available. No desktop, browser, PAC URL/mode, proxy traffic, Restart/Quit, or Ctrl+C observation had been made; DE/browser versions were not recorded. |

The VM probe reported no VM and the expected APP release-binary paths were
absent at that handoff. The missing observation was later completed to
container-only scope in the #140 results at the top of this document. A normal
GNOME login remains **NOT_CHECKED**; the container result does not substitute
for it.

## Notary offline preflight and placement checks — local verification

**BASELINE:** Work continued on branch `tlsn-first-testplay-candidate` at
`bfaad877cfba1c2354a73cc711bb3f8f185dcc9e`. Actions [#131](https://github.com/tsukasa-u/FUSOU/actions/runs/44606865454)
passed all three jobs (`proxy-capture-source-unit-tests`,
`node-contract-tests`, and `rust-tlsn-preflight`) for that SHA. The previously
blocked step-29 lockfile fetch, step-30 isolated harness (30 tests), and
step-31 APP build handoff/Worker reference checks (110 tests) passed. This is
the pre-change Hosted CI baseline, not evidence for the edits below.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** The Notary offline preflight now
limits each of the five Runtime Config artifacts to the APP's inclusive
1,048,576-byte cap in both CLI file reads and direct checker calls. Direct and
CLI tests cover exact limit and one byte over for every artifact. A synthetic
valid signed Manifest with an exact-digest Worker reference succeeds at the
limit and is rejected one byte over. The targeted Node test file passed 10/10.

The existing normal-binary loopback regression now binds its synthetic signed
Notary endpoint, approved registration, `export-public` output and actual
loopback `listen` value to the same endpoint before ledger initialization.
The normal release binary was built with Rust 1.98.1,
`--locked --offline`, and an isolated `CARGO_TARGET_DIR`; SHA-256:
`f6af67872c250a2af084b52b0ed1dadf606218462356211910c0d61f2cec33e7`.
The normal-binary Complete/restart test passed 1/1: the Presentation and
transcript were verified, the origin received one headerless request, and
same-ledger finalized-result readback remained exact. Its unavailable-Notary
case failed before origin HTTP, with zero origin requests. Existing confirmed
pre-send fallback tests passed 2/2; the ambiguous-failure no-fallback test
passed 1/1. All Rust checks used `CARGO_NET_OFFLINE=true` and the same isolated
target.

The candidate workflow already runs the edited preflight Node test file and
selects the exact normal-binary loopback test, so no workflow selector change
was needed. The Notary runbook now distinguishes synthetic same-host loopback
from unimplemented separate-host transport security. The Evidence operator
runbook documents the tracked Worker `/attestation/session`, WEB
`device-proof` and `tlsn-device-proof` routes, first-APP live-service checks,
and independent Stage B `device_identity` acquisition from the authorized
WEB/DB operator.

Only synthetic Runtime Config/keys and loopback Notary/origin traffic were
used. No APP Cargo or APP-launching Node suite, Production service, real
Notary/Game Server, deployment, actual owner/device enrollment, Hosted CI, or
Actions was run for these changes. Modified Hosted CI is **NOT_CHECKED**.
Stage A/B/C and Production acceptance remain **BLOCKED**; actual placement
and Production endpoint values remain undecided.

## Isolated APP-source Manifest harness lockfile — Actions #130

**BASELINE:** Work continued on `tlsn-first-testplay-candidate` at
`bfd90e11aaab8859c1a9f1c8481f2421c6047a97`; the allowed worktree and index
were clean at task start. In Actions #130,
`proxy-capture-source-unit-tests` and `rust-tlsn-preflight` passed.
`node-contract-tests` failed at step 29 while running the isolated harness
`cargo fetch --locked` (exit 101), so steps 30 and 31 were skipped.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** The proxy manifest declares
`tracing-subscriber = "0.3.8"` as a normal dependency, but the isolated
harness lockfile's `proxy-https` dependency list omitted it. The lockfile
already contained `tracing-subscriber` 0.3.23 and its checksum. Added only the
missing dependency edge; package versions, checksums, and Git revisions were
left unchanged. The candidate workflow already runs the harness in steps 29
and 30, so no workflow change was needed.

With Rust 1.98.1 and a protected-file-free temporary workspace, the
step-29-equivalent `cargo +1.98.1 fetch --locked` passed with network access
allowed (`CARGO_NET_OFFLINE=false`). The step-30-equivalent
`cargo +1.98.1 test --locked --offline --all-targets` passed using a new
`CARGO_TARGET_DIR`: 29 unit tests and the shared delegation-vector integration
test passed (30 total). The corrected lockfile SHA-256 was
`6d60a62ca4d08569d2e6fee6028bb28953ac86db91f80419a737b1c66a8e4b43` both
before and after Cargo validation. The lockfile remains Git-tracked and not
ignored.

The APP build handoff and Worker reference Node tests from step 31 were not
run locally; APP Cargo and its Node suite remain outside this task's scope.
Actions #130 remains the pre-fix failure record. Modified Hosted CI is
**NOT_CHECKED**. Stage A/B/C and Production acceptance remain **BLOCKED**.

## Notary MPC-TLS configuration gate — local verification (2026-11-20)

**BASELINE:** Work continued on `tlsn-first-testplay-candidate` at
`576ece2188280113e6005a590677338d6caf32f0`, preserving the existing unstaged
changes.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** Proxy and Notary share the
128 KiB sent-data and 4 MiB received-data ceilings. Before `Verifier::accept`,
the Notary checks the proposed `MpcTlsConfig`: both byte limits are inclusive;
online receive decryption is at most the pinned Proxy default of 32 bytes;
record-limit fields must remain omitted; deferred decryption must start
enabled; and the network setting must remain `Latency`. The fixed alpha.15
SDK defaults omitted online receive decryption to 32 bytes, deferred
decryption to `true`, and network to `Latency`. Its `deps.rs` passes those
settings into setup, applies record caps only for `Some`, and maps `Latency`
to `low_bandwidth()`. Runbook acceptance rationale is recorded in the Notary
release runbook.

An unsupported proposal is sent through the SDK's `reject()` path before
MPC setup. The live grant lease then persists `Unknown`, so it is neither
returned to `Unused` nor re-admitted; the integration test confirms no
finalized result is available.

With Rust 1.98.1, `--locked --offline`, and isolated temporary
`CARGO_TARGET_DIR`s, the five in-memory Notary MPC policy tests passed 5/5.
The actual loopback Notary rejection test passed 1/1. The combined
separate-process suite passed 10/10, including Complete and Sparse transcript
verification, exact finalized-result replay, and the normal
`operational-notary` binary Complete/same-ledger restart regression. The
normal release binary was built without test fault injection; SHA-256:
`f6af67872c250a2af084b52b0ed1dadf606218462356211910c0d61f2cec33e7`.
The candidate workflow now selects all five policy tests and the new
loopback rejection test; its fault-injection loopback selector discovered
9/9 required tests. Changed Rust files passed `rustfmt +1.98.1 --edition 2021
--check`; workflow YAML parsing and the allowed-scope `git diff --check`
passed.

Only synthetic grants and loopback Notary/origin fixtures were used. APP
Cargo, APP-launching Node suites, real Notary/Game Server traffic, deployment,
Hosted CI, and Actions were not run. Modified Hosted CI remains
**NOT_CHECKED**. Stage A/B/C and Production acceptance remain **BLOCKED**.

## Notary persistence-failure stderr diagnostic — local verification

**BASELINE:** Work continued on `tlsn-first-testplay-candidate` at
`576ece2188280113e6005a590677338d6caf32f0`, preserving the existing unstaged
changes. No real service, deployment, or Hosted CI run was used.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** Normal `fusou-notary serve`
initializes the shared stderr tracing subscriber. On the first transition to
durability-uncertain, the ledger emits the stable error identifier
`target=fusou_notary::ledger event=notary_ledger_persistence_uncertain`.
The fail-closed state is set before logging and does not depend on log output;
subsequent rejected queries do not repeat the transition notification. The
event contains no grant, key, credential, ledger, or Attestation bytes. The
test-only Notary uses the same diagnostic initialization, while the normal
binary has no fault-injection feature or option.

With Rust 1.98.1, `--locked --offline`, and isolated temporary
`CARGO_TARGET_DIR`s, all 16 `synthetic_notary::tests` passed and the
separate-process loopback `local_notary_interop` suite passed 9/9. The
parent-directory-sync failure case verified that repeated result queries
remain rejected and produce exactly one diagnostic without logging synthetic
grant or Attestation bytes. The normal operational-binary regression passed
1/1, including ordinary connection-rejection diagnostics, fault-option
rejection, unchanged canonical `export-public` output, and exact finalized
bytes after same-ledger restart. The `operational-notary` binary was built
without fault injection; SHA-256:
`f3c88bc9bed3879025fc945cd5f4c9e3028ef7a5bd968405a5c6ccc926e3f27f`.
Changed Rust files passed `rustfmt +1.98.1 --edition 2021 --check`;
candidate workflow YAML parsing and the allowed-scope `git diff --check`
passed. Existing candidate selectors already cover the exercised tests.

The [Notary release runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/notary-release-runbook.md)
documents stderr monitoring, the event identifier, ingress shutdown, and
same-ledger confirmation/synchronization before service resumes. Modified
Hosted CI remains **NOT_CHECKED**. Stage A/B/C and Production acceptance remain
**BLOCKED**.

## Notary ledger durability uncertainty — local verification

**BASELINE:** Work continued on `tlsn-first-testplay-candidate` at
`576ece2188280113e6005a590677338d6caf32f0`, preserving the existing unstaged
Proxy changes. Hosted CI and external services were not started or contacted.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** A failed ledger save now marks
that Notary process durability-uncertain while its exclusive ledger lock is
still held. Reads, writes, normal Attestation responses, and `QueryFinalized`
are then refused; lease cleanup cannot turn a visible post-rename
`Finalized` row into a published result. Restart opens and re-saves the same
ledger, including file and parent-directory synchronization, before serving.
Only a durably confirmed `Finalized` row returns its stored exact bytes;
interrupted `Admitted`/`Signing` work becomes `Unknown` after process loss and
cannot be re-admitted or re-signed.

With Rust 1.98.1, `--locked --offline`, and isolated temporary
`CARGO_TARGET_DIR`s, all 16 `synthetic_notary::tests` passed, including the
two new deterministic parent-directory-sync failures. The separate-process
loopback Notary suite passed 8/8: after a successful temp-file sync and
`rename`, the injected directory-sync failure exposed neither the normal
Attestation response nor a separate query result; the already received,
headerless origin response was preserved and origin was sent exactly once.
The same-ledger restart returned the byte-identical finalized result and
rejected replay without another origin send. The normal
`operational-notary` binary built without the fault-injection feature
(SHA-256 `71497f65b248e22fb76870df03bcf12e90652af066ba48f2e36464ce489b92e8`);
its existing same-ledger Complete/restart integration passed 1/1. Candidate
workflow selectors and the Notary runbook now include the new regression and
the mandatory stop/recovery procedure. The local synthetic request builder
also passes the parsed grant expiry into its binding while preserving the
original encoded grant bytes, keeping the fault-injection test feature
compatible with prepared-binding expiry checks.

No APP Cargo, APP-launching Node suite, real Notary, Game Server, or
Production deployment was used. Modified Hosted CI remains **NOT_CHECKED**.
Stage A/B/C and Production acceptance remain **BLOCKED**.

## Prepared Session grant expiry — 2026-11-19

**BASELINE:** Work continued on `tlsn-first-testplay-candidate` at
`576ece2188280113e6005a590677338d6caf32f0`, preserving the existing unstaged
capture-isolation and cancellation-cleanup work. Hosted CI #129 is a
pre-change baseline only; no Actions run was started. All repository changes
remain unstaged; no commit or push was made.

**SOURCE_IMPLEMENTED:** The prepared binding now retains `expires_at_ms` from
the Session Context Grant only after the existing grant-signature verification
and Session Receipt/expiry match. `capture_ready()` and `issue_binding()` both
reject at `now >= expires_at_ms`. Expiring an unused grant calls the existing
provider cleanup once and blocks replacement preparation until the old Session
context is released; in-use bindings are not revoked or replaced. The next
capture uses the next background-prepared grant. Grantless synthetic bindings
remain supported. Synthetic grant construction also carries expiry from its
verified parsed grant.

**LOCAL_TEST_VERIFIED:** With Rust 1.98.1, `--locked --offline`, and an
isolated temporary `CARGO_TARGET_DIR`, all seven new exact tests passed:
exclusive deadline (including at-deadline and after-deadline cases), expiry
recheck after readiness, in-use capture retention, pre-send fallback and
replacement grant delivery, serialized concurrent cleanup/repreparation,
grantless compatibility, and preservation of a replacement Remote Session
context. Ten related exact regressions also passed: reserved-header rejection,
two loopback pre-send fallback cases (one origin request each), ambiguous-send
no-retry, Complete and Sparse synthetic transport, capture-scoped Presentation
and Result cleanup, and both forwarder cancellation cleanup points. The
non-test `alpha15-tlsn` Proxy `cargo check` passed. Rust formatting, workflow
YAML parsing, and the protected-path-excluded `git diff --check` passed. The
build emitted one existing verifier dead-code warning,
`from_verified_alpha15_partial`.

No APP Cargo or APP-launching Node suite, real Notary, Game Server, or other
live service was used. Modified Hosted CI remains **NOT_CHECKED**. Stage A/B/C
and Production acceptance remain **BLOCKED**.

## Forwarder-owned cleanup after cancellation — 2026-11-19

**BASELINE:** The worktree remains on `tlsn-first-testplay-candidate` at
`576ece2188280113e6005a590677338d6caf32f0`. The existing capture-isolation
changes were preserved; #129 remains a pre-change baseline and does not verify
these regressions.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** Added two deterministic,
unit-test-only pause points in the normal forwarder pipeline. The first stops
after a synthetic Presentation is pending in the shared handoff but before the
Presentation verifier is called. The second stops after the fixture's signed
Worker Result has passed `ResultSignatureVerifier` and been registered, but
before the actual `SignedResultBoundary` begins local persistence. In both
cases `forwarder.cancel()` stops the existing lifecycle; the forwarder-owned
`CaptureAttemptOwner` performs cleanup. Tests do not call `discard_capture`,
`finish_capture`, or store deletion methods.

Both interrupted captures returned their loopback game response and ended in
`Cancelled`, not an evidence-success state. The first case confirmed A's
Presentation was pending and the verifier had not started; the second confirmed
A's verified Result was stored and the Result boundary had not started. After
owner cleanup, the same forwarder accepted B with the same serialized HTTP
bytes and a different binding. B's delivered Result signature verified and its
`presentation_sha256` and binding matched B's exact synthetic Presentation and
binding. The loopback origin received exactly one request from each capture;
the bytes contained no binding header, Cookie, or binding value.

The two new tests each passed 1/1. With Rust 1.98.1, `--locked --offline`, and a
temporary `CARGO_TARGET_DIR`, related suites passed: `real_tlsn::tests::` 42
passed/1 ignored, `experimental_tlsn::tests::` 22, `production_tlsn::tests::`
28, `synthetic_notary::tests::` 14, `proxy_server_https::tests::` 42, and the
separate-process loopback Notary integration 7/7. The non-test
`alpha15-tlsn` Proxy `cargo check` passed with one existing verifier dead-code
warning. Workflow YAML parsed; the modified forwarder/test files pass rustfmt.
The whole-file `production_tlsn.rs` rustfmt check still reports two
pre-existing formatting differences outside the new test inspection helper.

The new cancellation tests use synthetic Presentation/Worker fixtures and a
loopback TCP origin; they do not establish a TLS session or contact a Notary.
The separate Notary integration tests use only their managed loopback Notary
and origin. APP Cargo, APP-launching Node suites, real services, and Game Server
traffic were not run. Modified Hosted CI is **NOT_CHECKED**. Stage A/B/C and
Production acceptance remain **BLOCKED**.

## Capture-scoped Proxy handoff follow-up

**HOSTED_CI_OBSERVED (pre-change only):** The user-provided Hosted CI #129
baseline passed all three jobs at `576ece2188280113e6005a590677338d6caf32f0`.
That result predates this change and is not evidence for the updated source.

**SOURCE_IMPLEMENTED:** Presentation handoff and Worker Result storage now use
the capture binding identifier as their ownership key while retaining request
and response SHA-256 checks for exact-byte verification. Cleanup is capture
scoped, duplicate publication/registration is rejected until capture cleanup,
and shared Proxy transport send-once state is per serialized capture rather
than global across later captures. No game-server correlation data or wire
contract was added.

**LOCAL_TEST_VERIFIED:** Rust 1.98.1 with `--locked --offline` passed the
`real_tlsn::tests::` selection (40 passed, 1 existing ignored), the
`experimental_tlsn::tests::` selection (22 passed), and the
`production_tlsn::tests::` selection (28 passed). The separate-process
loopback Notary integration suite passed 7/7, including the existing
Complete/Sparse roundtrip and the new shared-transport test: two captures with
identical HTTP request bytes each produced one origin request, the received
bytes matched the authenticated request transcript, and independent
Presentation verification succeeded. Replaying a finalized capture did not
increase the origin request count. All network traffic was to managed
loopback services; APP Cargo and APP-launching Node suites were not run.

**HOSTED_CI_VERIFIED: NOT_CHECKED** after this change. Stage A/B/C and
Production acceptance remain **BLOCKED**.

## Hosted baseline #128 and current operational preflight — 2026-11-18

**HOSTED_CI_VERIFIED (baseline only):** [Run #128](https://github.com/tsukasa-u/FUSOU/actions/runs/44178936943)
passed all three candidate jobs for `434aab9a19be57503e101d11ec205cd841cc5190`
on `tlsn-first-testplay-candidate`. The workflow and job records/logs establish:

| Hosted job | Successful baseline scope |
|---|---|
| [APP preflight](https://github.com/tsukasa-u/FUSOU/actions/runs/44178936943/job/134377737433) | 23 passed, 1 ignored, 0 failed; #127's fingerprint test passed. The subsequent health/Runtime Config selection ran and passed all 47 tests. |
| [Proxy capture](https://github.com/tsukasa-u/FUSOU/actions/runs/44178936943/job/134377737970) | 20 required Proxy/Notary cases and 6 separate-process loopback Notary cases passed; the separate Proxy health selection also passed 4 tests. |
| [Node contracts](https://github.com/tsukasa-u/FUSOU/actions/runs/44178936943/job/134377738408) | Current-source WASM generation and provenance checks preceded the Worker typecheck. The contract group including Gateway-to-APP passed 112/112 (zero skipped); APP handoff/Worker reference passed 103/103. |

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** The
[operator runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/production-evidence-operator-runbook.md)
now describes the Complete APP path, the first-capture gates and the
11 candidate-connected + 1 offline semantic + 1 replay + 6 external roles.
The [offline checker](../FUSOU-TLSN-VERIFICATION-WORKER/scripts/notary-operational-preflight.mjs)
uses existing signed Runtime Config and independent artifact verification to
compare public Notary/Session Authority settings with an independently pinned
scope registration and a separately acquired operator configuration. The
checker makes no network requests and detects key reuse within the supplied
registration. It cannot establish off-register key custody or live peer
behavior. Node v22.21.1 passed the 46 explicit offline/loopback cases; Rust
1.98.1 `--locked --offline` on the standalone Verifier passed the two exact
missing-role and synthetic Complete 19-role finalization cases. Neither run
included the full APP or any live deployment; real replay remains `NOT_CHECKED`.

**Notary operator model: SELECTED; release and deployment: UNAPPROVED.**
The FUSOU developer operates a single-host, single-instance Notary. The
[release runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/notary-release-runbook.md)
specifies a signed, immutable `notary/vX.Y.Z` source tag, separate artifact
digest approval and manual placement/handover record. The separate
`fusou-notary` release build has no fault-injection CLI and uses the same
wire-v1 admission, grant-v1 lease and exact Attestation persistence as the
loopback server. `init` is separate from `serve`; `serve` locks and reopens
only the existing, configuration-bound ledger. Run its `export-public`
through the offline checker before any placement. The accepted grant/wire
formats, headerless send rules, current v3 profiles, Complete Result v2 /
Sparse Result v3, exact bytes and receipt gate were not changed.

**LOCAL_TEST_VERIFIED (operational release path):** The normally built
artifact passed a separate-process loopback Complete capture using the real
Proxy transport that APP constructs, with independent Presentation
verification and exactly one origin HTTP request matching the authenticated
transcript. The actual public export passed the signed synthetic configuration
checker. An external process stop after admission and restart of the **same
binary** preserved `Unknown`, refused both grants on re-admission, and returned
unchanged finalized Attestation bytes. This is not a cross-version upgrade,
APP executable test, real release tag, or deployment validation.
Normal release build and SHA-256 readback passed; Rust 1.98.1 `--locked
--offline` passed the operational case (1), the existing Proxy/Notary
selections (20) and the existing separate-process selections (6). The two
explicit Node Notary/Runtime Config files passed 36/36. No selected case
failed or was skipped in these local verification runs.

**HOSTED_CI_VERIFIED: NOT_CHECKED** for these changes. Real settings, external
Notary/WEB/Worker operations, Production execution authority, approved
gameplay and full-Bundle delivery/retention remain unverified. Stage A/B/C
and Production acceptance remain **BLOCKED**. Earlier sections below are
historical snapshots at their stated baselines.

## Worker Result profile contract fixture follow-up — 2026-11-17

**HOSTED_CI_OBSERVED (pre-fix):** Run [#124](https://github.com/tsukasa-u/FUSOU/actions/runs/44072846697), for commit `29c3b1f7716e0e7906cc9109eeab833d5a3ec4f5`, failed at `node-contract-tests` step 25 with 72/74 tests passing. The Complete and Sparse Result success fixtures used historical profile IDs while the current contract requires the v3 Notary-session-binding IDs. Subsequent job steps 26–31 were skipped, including the candidate readiness contract suite.

**SOURCE_IMPLEMENTED:** `scripts/release-worker-integration.test.mjs` now imports the current Complete/Sparse profile constants for its success fixtures and rejects each historical profile ID. Complete Result remains version 2 and Sparse Result version 3. Existing exact-Presentation, Production digest, mutation, and canonical-identity assertions remain intact; production profile validation was not changed.

**LOCAL_TEST_VERIFIED:** The two targeted Result tests passed (2/2), the full integration file passed (24/24), and the exact step 25 Node test list passed (74/74, 0 skipped); Worker typecheck passed using current-source WASM bindings generated in temporary output with verified provenance. Local Node was v22.21.1 (workflow: v22.16.0); pnpm was v10.14.0. Existing ignored WASM artifacts were restored unchanged.

**HOSTED_CI_VERIFIED: NOT_CHECKED** after this fix. Run #124 remains the pre-fix failure record; Stage A/B/C and Production acceptance remain **BLOCKED**.

## Headerless ingress and local Notary durability follow-up — 2026-11-18

**SOURCE_IMPLEMENTED:** The Hudsucker APP proxy now rejects any
case-insensitive `X-Attestation-Binding` occurrence, including duplicates,
before route selection, body reads, capture admission, binding issuance, or
ordinary-proxy fallback. The optional Rama ingress applies the same guard
before authority routing or upstream service calls. Both return `400`; the
serializer's existing rejection remains defense in depth. Ordinary game
headers and body bytes are not stripped or rewritten. Confirmed pre-send
`NotSent` fallback still forwards once; an ambiguous post-send failure returns
an error response rather than an ordinary-proxy request.

The feature-gated synthetic Notary now separates explicit `initialize_new`
from `open_existing`. Initialization creates a new lock and installs the
initial state without overwriting an existing file; ordinary open, status, and
update require the existing lock and state. A missing initialized state is an
error, never an empty ledger or `Unused` result. Corrupt, unreadable, truncated,
and unsupported-schema stores also fail closed. File locking, atomic state
replacement, file sync, and parent-directory sync are retained. An absent
grant in a successfully initialized store is `Unused`; admission,
pre-signature claim, exact-result finalization, restart/interruption `Unknown`,
and quarantined `Rejected` states remain distinct. The Notary generates the
operation and live-connection identifiers itself. A non-clonable operation
lease is moved into and returned by the TLSN verifier task that owns the
protocol instance; extension validation uses that lease with the task's output,
requires the exact admitted grant, and durably claims it before attestation
signing. The validated, signed TLSN Attestation is saved as exact bytes; result
lookup returns those bytes and never signs again. Restart turns unfinished
admission/signing states into `Unknown`, while a finalized result remains
readable.

The existing grant v1 signature has no explicit audience, Notary, or
environment fields. The local adapter pins one dedicated synthetic Session
Authority key ID/public key and has fixed local Notary/environment scope. A
real integration must enforce a distinct authority key and pin for each
authorized Notary/environment tuple, or version the grant to sign those scope
fields; no production scope registration is claimed here.

**LOCAL_TEST_VERIFIED:** Thirteen candidate persistent-store test cases pass,
covering explicit non-overwriting initialization, missing-file rejection for
`Admitted`, `Signing`, `Unknown`, and `Finalized`, corrupt/unreadable/
unsupported-schema rejection, concurrent single admission,
cross-connection and Session/device substitution, invalid authority pin,
client acceptance injection, actual child-process restart recovery, and
exact-result byte readback after restart.
Hudsucker handler tests pass for
mixed-case/duplicate rejection before body polling, raw loopback origin
receipt count and bytes on both unavailable-capture and confirmed-`NotSent`
fallbacks, and no ordinary request after an ambiguous failure. The optional
Rama guard test also passes with `rama-experimental`. The real alpha.15 SDK
synthetic integration passes in both Complete and Sparse modes; the concrete
Hudsucker handler path still verifies the actual TLSN Presentation and
test-signed Result.

The candidate workflow fetches locked dependencies with `cargo fetch
--locked` (which does not accept feature flags); `synthetic-tlsn` remains on
the feature-aware test/list commands, which run offline. It lists the required
test names before invoking each with exact matching, so a filter typo cannot
pass with zero tests. The 20 required invocations cover Complete and Sparse
transport paths, handler regressions, and persistent Notary tests.
Locally, the corrected Rust 1.98.1 fetch completed with a fresh temporary
`CARGO_HOME` and network access enabled; all 20 exact invocations then passed
offline using that populated cache. This does not establish a Hosted runner's
first-fetch result.
**HOSTED_CI_VERIFIED: NOT_CHECKED** after these changes; Actions were not
started. **PRODUCTION_VERIFIED:
NOT_VERIFIED**; no real Notary, Game Server, Worker deployment, key enrollment,
or Production evidence was exercised. Stage A/B/C and Production acceptance
remain **BLOCKED**.

## Separate-process loopback Notary interop — 2026-11-18

**HOSTED_BASELINE_OBSERVED:** Run [#125](https://github.com/tsukasa-u/FUSOU/actions/runs/44078508976) passed all three jobs on baseline commit `d4728204435e8da2ad44353b19555c2ca4426e80`. This is pre-change baseline evidence only; it does not verify the implementation below. The earlier #124 failure record above is retained.

Repository inspection found no independently runnable external Notary source,
entrypoint, or deployment configuration. The new
`fusou-local-test-notary` binary is a repository-local integration adapter; it
uses the existing persistent `LocalTestNotary` state machine and the pinned
TLSN alpha.15 SDK dependency (`0.1.0-alpha.15`,
revision `47aee45b53e06648c1b2ad3689b367b8c923fdec`). It is not evidence that an
external Notary implements this protocol.

**SOURCE_IMPLEMENTED:** The local adapter accepts only loopback TCP connections
and uses a bounded, versioned admission/query frame. The Proxy sends the
Session Authority grant before opening the origin connection. The Notary
verifies the grant signature against its configured key ID/public-key pin,
purpose, claims, and validity window, generates the operation and live
connection identity, and durably admits the grant. It signs an acknowledgement
binding a fresh nonce, grant digest, Notary ID, and environment; the Proxy
checks the pinned Notary key and expected scope before proceeding. The same
TCP stream then carries the alpha.15 MPC/TLSN session. Its verifier output and
non-clone live lease are the only inputs accepted for the attestation
extension check. The Notary persists the signing claim before signing, creates
the acceptance itself, signs it together with that connection's TLS
commitments in the Attestation, persists the exact serialized Attestation, and
returns those exact bytes. A finalized-result query reads the saved bytes and
does not sign again. An unfinished admission or signing claim becomes
`Unknown` on restart and cannot be re-admitted.

The loopback harness uses an ephemeral test CA and server key, an isolated
temporary store, and a distinct Notary child process. The child is stopped and
waited before temporary state is removed; it has parent-death cleanup and
handles interrupt/termination signals. Fault injection is a test-only startup
option, not a request endpoint. Game Server HTTP bytes are not augmented with
grant, acceptance, correlation, or FUSOU headers/query/cookies.

Grant v1 has no signed audience, Notary, or environment field. This adapter
therefore fixes one synthetic Notary/environment and a dedicated authority
key ID/pin. A real integration must register and enforce a distinct authority
key/pin per authorized Notary/environment tuple, or revise the grant
contract if that cannot be guaranteed. This local configuration cannot prove
that a key is not reused in another environment. No claim is made that an
external Notary has registered the key, implements this wire protocol, or
enforces an operational policy merely because a policy ID matches.

**LOCAL_TEST_VERIFIED:** Rust 1.98.1 ran the separate-process suite with
`--features local-test-notary-fault-injection --test local_notary_interop`:
6 passed, 0 failed, 0 ignored. Complete and Sparse each completed a real
alpha.15 TLSN exchange with the child Notary and loopback HTTPS origin; the
independent verifier checked the signed Presentation, Web PKI chain, Notary
key, Session Authority grant, and Notary acceptance. The origin's received
HTTP bytes matched the serialized request exactly, with one request per
successful capture and no FUSOU correlation header. Wrong authority pin,
invalid signature, expiry, wrong Notary signature pin, foreign live-grant
reuse, client-supplied acceptance, and same-grant concurrent admission were
rejected; no unauthorized/retried HTTP request was observed. Restart tests
confirmed `Admitted` and `Signing` interruption become `Unknown`, and a
finalized grant returns identical saved Attestation bytes after restart.
Missing and corrupt initialized stores prevented server startup. Rejected
proof processing preserved the already received game response and did not
cause an ordinary fallback or resend; after restart, a later client request
was accepted only with a fresh Session grant as a distinct capture.

The candidate workflow keeps its existing 20 exact-name synthetic TLSN,
handler, and persistent-store invocations and adds a separate six-test
loopback Notary integration step. The step checks the complete discovered
test list and invokes each name exactly with Rust 1.98.1 and offline locked
dependencies. The workflow was edited but not run.

**HOSTED_CI_VERIFIED: NOT_CHECKED** after these changes; no Actions run was
started. **PRODUCTION_VERIFIED: NOT_VERIFIED**; no external Notary, real Game
Server, Worker, Production database, deployment, key registration, or
Production Result/receipt flow was exercised. Real integration still needs
the external Notary source/revision and wire-protocol owner, public Session
Authority key ID and SPKI pin for the authorized tuple, Notary ID/environment,
Notary TCP endpoint and signing-key public pin, target identity policy, and
approved runtime store/network configuration. No private key should be
provided through this readiness record. Stage A/B/C and Production acceptance
remain **BLOCKED**.

## Headerless Session binding — initial implementation verification

The verification snapshot below predates the persistent Notary and ingress
follow-up above. Its in-memory-ledger description and test counts are
historical, not the current implementation state.

**SOURCE_IMPLEMENTED:** The current complete and sparse profiles are
`fusou-require-info-v3-notary-session-binding` and
`fusou-require-info-v3-sparse-notary-session-binding`. The origin serializer
does not inject `X-Attestation-Binding`; it rejects a client-supplied instance
and carries FUSOU context separately as typed metadata. The Session Authority
grant is signed under `FUSOU-TLSN-SESSION-CONTEXT-GRANT-V1\0` and binds the
purpose, canonical Session ID, binding, device commitment, challenge, signer
key ID, and issue/expiry times. It is carried as
`fusou.session-context.grant.v1`. The verified Presentation must contain
exactly that grant and `fusou.notary.session-context.accepted.v1`; the latter
binds the grant digest, fixed policy ID, and validation time. Rust's shared
verifier checks the exact extension set and signature, and the offline Evidence
Bundle verifier matches the grant against the signed Session receipt and
Result. The v3 profile IDs and per-identity canonical profile digest derivation
are recorded in the tracked
[Worker profile contract](../FUSOU-TLSN-VERIFICATION-WORKER/src/origin-trust-contract.mjs).

**LOCAL_TEST_VERIFIED:** Rust verifier library tests passed (**154/154**),
including complete and sparse 19-role Bundle finalization with independent
semantic-report verification, including malformed and unknown-version
Session-context encoding rejection. The proxy library suite passed
(**188 passed, 1 ignored**); its headerless handler path verifies the
Notary-signed Presentation, Session grant, and test-signed Result, and confirms
the ordinary pre-send fallback adds no tracking header. The local synthetic
TLSN/Notary path passed in complete and sparse modes; exact origin bytes match
the authenticated transcript, signed Session context is recovered, Results
verify, and duplicate sends are rejected. Sparse capture passed separately
(**1/1**). The ignored proxy test is the APP/Worker roundtrip and remains
**NOT_CHECKED**. Worker Session/evidence contract tests passed (**55/55**).
TypeScript typecheck passed against temporary WASM
bindings generated from the current verifier source; a local WASM build also
confirmed all four extension-aware exports load. This temporary build used
`wasm-pack 0.13.1`, not the workflow-pinned `0.15.1`. The checked-in
commit-bound WASM artifacts and provenance were left unchanged. A direct
typecheck against those unchanged bindings still fails because they lack the
four new exports; the candidate workflow regenerates them before typecheck, and
the release provenance guard was not bypassed.

The candidate workflow already rebuilds the Worker WASM from the exact clean
commit, verifies its provenance, typechecks the Worker, and runs the shared
Session/evidence contract tests. No workflow change or Actions run was needed.
Post-change Hosted CI is **NOT_CHECKED**.

The synthetic Notary's one-use ledger is in-memory and local. No real Notary,
Game Server, Worker deployment, key enrollment, or non-synthetic Production
Presentation was tested. A real Notary must independently validate the
pinned Session Authority grant, all bound claims and validity, consume it
once, and sign the acceptance in the same attestation as the live TLS
transcript commitments. There is no legacy header-injection fallback. APP
process/image authority and browser input correctness remain out of scope.
Stage A/B/C and Production acceptance remain **BLOCKED**.

## Worker compatibility guard parser hardening — 2026-11-15

**SOURCE_IMPLEMENTED:** The compatibility guard previously extracted matching
lines with regular expressions. It could accept impossible calendar dates,
malformed arrays, and an indented duplicate assignment. The shared
[guard](../../scripts/worker-compatibility-settings.mjs) now parses the whole
TOML document with `smol-toml@1.8.0` and reads only the document's root
`compatibility_date` and `compatibility_flags`; TOML parser errors propagate
instead of being skipped. The parser is now a direct root devDependency; this
version was already present transitively in the lockfile. The guard requires
a quoted `YYYY-MM-DD` real calendar date and a root array of non-empty strings
without surrounding whitespace or duplicates. Empty arrays remain valid.
TOML comments, multiline arrays, and trailing commas follow parser behavior.
No compatibility date, flag, or runtime pin changed in this hardening.

The positive and negative guard cases run before the Miniflare tests in the
[Coordinator suite](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/runtime.test.mjs)
and [Gateway suite](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY/scripts/runtime-http.test.mjs);
the existing [candidate workflow](../../.github/workflows/tlsn-testplay-candidate.yml)
executes both runtime scripts. Tests cover the three reported reproductions,
valid and invalid calendar dates including leap years, missing/type-invalid
fields, repeated flags, root versus environment-table fields, TOML comments
and trailing commas, and date/flag mismatches.

**LOCAL_TEST_VERIFIED:** Guard cases and all four Gateway/Signer/Coordinator
configuration reads/parity passed. Coordinator typecheck and runtime suite
passed (**72/72**, 0 skipped); Gateway typecheck and HTTP runtime suite passed.
Both used Miniflare `5.20261113.0-beta`, workerd `1.20261113.1`, and the
existing `2026-11-13` / `enable_request_signal` settings. Gateway exact-byte,
deadline, and reset assertions passed; the previously noted Signer-body
cleanup boundary remains **OBSERVED**, not resolved by this guard change.
No RPC-stub disposal or unhandled-promise warning appeared, and runtime
temporary directories were removed.

The guard validates TOML syntax and the two consumed root settings; it does
not replace Wrangler's full configuration-schema validation. `smol-toml` has
documented edge cases for some invalid TOML-native date values; the consumed
compatibility date must be a quoted string and is independently calendar
validated here.

**HOSTED_CI_VERIFIED:** **NOT_CHECKED** after this change. Hosted run
[#122](https://github.com/tsukasa-u/FUSOU/actions/runs/43587188696) remains
the pre-change baseline at `73f6800c8dfa78bee84349445e7a346317770697`; no
Actions run was started.
**PRODUCTION_VERIFIED:** **NOT_VERIFIED**. Production acceptance and Stage
A/B/C remain **BLOCKED**.

## Workers compatibility parity — 2026-11-15

**SOURCE_IMPLEMENTED:** The former `2026-11-13` examples were tested with
older Worker settings (`2026-11-08` for the Coordinator and `2026-11-06` for
the Gateway), while Miniflare/workerd were pinned to the November 4 build.
Kept the intended November 13 date and upgraded the two runtime harnesses to
Miniflare `5.20261113.0-beta` / workerd `1.20261113.1`. The Coordinator's
`@cloudflare/workers-types` is `5.20261113.1`; Node in local runs is
`v22.21.1`, esbuild is `0.28.2`, and candidate CI uses Node `22.16.0`.

| Worker/configuration | compatibility date | flags | Local runtime coverage |
|---|---|---|---|
| Gateway `wrangler.toml` and Gateway service-binding example | `2026-11-13` | `enable_request_signal` | Miniflare 5.20261113.0-beta / workerd 1.20261113.1 |
| Private Signer example and test-only Coordinator DO wrapper config | `2026-11-13` | `enable_request_signal` | Same pinned runtime; settings are read independently and compared |
| Test-only request-signal probe | Gateway settings | Gateway flags | Same pinned runtime |
| TLSN Verification Worker `wrangler.toml` | `2026-09-07` | omitted in that config | No corresponding Miniflare runtime suite; not changed or claimed verified |

The harnesses now read the actual Wrangler compatibility fields, require
exactly one valid date and flags array, and pass each Worker its own parsed
settings. Missing/malformed fields or date/flag mismatches fail before runtime
startup; positive, missing-field, malformed-field, and mismatch guard cases
are exercised. No configuration placeholders or secrets are passed to test
Workers.

The first Gateway parity run exposed that the separate Signer Worker also
needs `enable_request_signal`: with its previous empty flags, the Gateway's
deadline and disconnect while awaiting Signer headers did not reach the
Signer-side `Request.signal`. The private Signer example and local Coordinator
config now explicitly enable the flag. Cloudflare documents that cancellation
can continue through Service Bindings and that incoming `Request.signal`
requires this flag before the November 17 default change
([Service Bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/),
[Request.signal change](https://developers.cloudflare.com/changelog/post/2026-11-02-request-signal-default/)).
The Gateway retains its distinct 7-second deadline and flag contract.

The chosen path was to update the pinned local runtime rather than lower the
Production examples' date. Cloudflare's November 17 default transition is
after the selected November 13 date, so the explicit request-signal flag
remains intentional. The root Wrangler CLI remains locked at `4.135.0`; its
bundled Miniflare/workerd (`5.20260918.0-alpha` / `1.20260918.1`) is not used
by these runtime harnesses. No Wrangler dev/dry-run or deploy was performed;
that separate local preview path is **NOT_CHECKED**.

**LOCAL_TEST_VERIFIED:** Domain typecheck and unit tests passed (**33/33**);
Coordinator typecheck and runtime suite passed (**72/72**, 0 skipped); Gateway
typecheck and HTTP runtime suite passed with the November 13 settings,
including exact response bytes, the Gateway-owned deadline, and reset while
awaiting Signer headers. The runtime logs identify the per-Worker settings
and actual Node/Miniflare/workerd versions. The existing Signer-body
disconnect case still reports unconfirmed cancellation/cleanup and retains
admission; that outcome remains **OBSERVED**, not verified cleanup. Related
Node Manifest/Production artifact contract tests passed (**81/81**). The
separate `tlsn-runtime-config-freshness-test.mjs` was not run because it
starts APP Cargo, which is outside this verification scope. No RPC-stub
disposal or unhandled-promise warning appeared; test temporary runtime
directories were removed.

Hosted run [#122](https://github.com/tsukasa-u/FUSOU/actions/runs/43587188696)
is the pre-change baseline for branch `tlsn-first-testplay-candidate`,
HEAD `73f6800c8dfa78bee84349445e7a346317770697`; all three jobs succeeded.
It did not verify this compatibility change. Post-change Hosted CI is
**NOT_CHECKED**. No real Cloudflare deployment, resource/key registration,
Production materials, Game Server/Notary communication, or Production
acceptance was performed. Stage A/B/C and Production acceptance remain
**BLOCKED**. The compatibility statements in the historical entries below
describe their original test conditions and are superseded for current local
runtime parity by this section.

## Production artifact semantic verification — local hardening

**SOURCE_IMPLEMENTED:** Independent review reproduced that valid Manifest and
artifact hashes could admit a Worker reference whose identity did not match
the signed Manifest. A Workers-compatible Production artifact verifier now
checks the exact five ordered publication objects and their content-addressed
bytes, Worker identity/build/bindings and observation time, freshness, Origin
Inventory, Target Approval, security registry cross-references, and the
root-signed Result registry envelope. The private HTTP route and Coordinator
RPC admission both run it before admission or R2 writes; persisted exact inputs
are rechecked before Release progress and `ADVANCE` install. The Node and
Workers-compatible verifiers agree on the shared positive vector and invalid
artifact cases. This does not claim APP process/image attestation.

**LOCAL_TEST_VERIFIED:** The correctly hashed and correctly child-signed
identity-mismatch reproduction is rejected by the formal Node verifier, the
private route, and direct Coordinator RPC. The test confirms the root-signed
Manifest delegation remains unchanged and that R2 pointer, ledger head,
current-state binding, Release signature count, and install state do not
change. Shared-contract tests cover Worker identity/observation/freshness and
JSON failures, role/order/duplicate/missing publication objects, and semantic
inconsistency in all four other artifacts. Domain tests passed **33/33**,
Node Manifest tests **28/28**, and Coordinator runtime tests **72/72**;
Coordinator and Domain typechecks passed. Gateway runtime checks passed,
including exact response bytes and cleanup/reset scenarios. No RPC-stub
disposal or unhandled-promise warnings were reported.

The local Coordinator runtime used Miniflare `5.20261104.0-beta`, workerd
`1.20261104.1`, `compatibility_date = "2026-11-08"`, and flags `[]`.
The private Signer example date `2026-11-13` remains **NOT_CHECKED**.
Candidate workflow already runs the Domain tests, Coordinator runtime suite,
and Node Manifest tests; no workflow change was needed.

**HOSTED:** Changed-source Hosted CI is **NOT_CHECKED**. Hosted run [#121](https://github.com/tsukasa-u/FUSOU/actions/runs/43469695925)
remains only the pre-change baseline.
**PRODUCTION:** No registration, deployment, or Production operation was
performed. Stage A/B/C and Production acceptance remain **BLOCKED**.

## One cloudflare-operator Release update — local implementation

**SOURCE_IMPLEMENTED:** The update uses the configured Production
`cloudflare-operator-v1` profile, environment, chain, Coordinator name/DO, and
current restore epoch. Admission binds the stable operation ID and exact
Manifest V3/publication bytes to the expected prior Release head and current
state. The private Release-management capability is separate from the Genesis
capability and ordinary Freshness challenge; the caller cannot choose or
declare an approved target.

The root-delegated Manifest V3 and exact Worker-reference artifacts are
verified against the configured pins and allowed configuration. Manifest
signing and `release-commit-record-v1` signing use separate purpose-limited
keys/delegations; the latter is claimed and persisted by exact bytes before
append. The Node publisher is preparation-only for this path. The DO
coordinates immutable R2 writes, the sole mutable pointer update, exact
readback, conditional ledger append, `AVAILABLE`, and conditional `ADVANCE`
binding install. Completion is reported only when the installed current state
matches the committed Release.

Same-operation POST resumes only the exact persisted request; a changed input
or competing/stale operation is rejected. GET is read-only. R2 write,
Release-signing, append, readback, and install outcomes remain distinct:
Unknown is not cleared by timeout, restart, or a negative read, and a new
operation ID cannot bypass a retained writer. A persisted signer result is
reused; an unresolved Release signature is not re-signed.

**LOCAL_TEST_VERIFIED:** Test-signed Manifest/Release material traverses the
private route, DO coordination, local R2, Gateway, and independent
verification. Tests cover concurrent same-operation POST, exact replay and
conflict, Release signer result loss/Unknown across restart, R2 write and
readback recovery, append response loss, both `ADVANCE` install interruption
boundaries, read-only GET, no duplicate install/signature, and post-recovery
Freshness exact-byte verification. Test-only faults are isolated to the local
runtime Worker/subclass.
The complete Coordinator runtime suite passed **72/72**, with **0 failed**,
**0 skipped**, and no RPC-stub disposal or unhandled-promise warnings.

Hosted run [#121](https://github.com/tsukasa-u/FUSOU/actions/runs/43469695925)
is the **pre-change** baseline (all three jobs passed; Coordinator runtime
68/68). Hosted CI after this Release-update change is **NOT_CHECKED**.
Local runtime compatibility is Miniflare `5.20261104.0-beta`, workerd
`1.20261104.1`, date `2026-11-08`, flags `[]`. The private Signer example uses
`2026-11-13`; compatibility parity at that date remains **NOT_CHECKED**.

Production operator/resource/key/pin registration, initial material issuance
and R2 publication, deployment/restore validation, and renewal/continuous
publishing were not performed. Stage A/B/C and Production acceptance remain
**BLOCKED**.

## Genesis binding-install recovery — local verification follow-up

**SOURCE_IMPLEMENTED:** The independently reproduced recovery failure was
caused by treating the `VERIFYING` install's own persistent writer gate as a
new-bootstrap blocker. Recovery now distinguishes pristine one-time bootstrap,
the exact same approved `VERIFYING` install, and a matching durable `INSTALLED`
result. The `VERIFYING` path rechecks the operation/input and approval binding,
Release/head and restore-epoch binding, writer owner and fences, install state,
and blocker/quarantine conditions before reusing the existing finalizer. The
`INSTALLED` path validates the durable install/current-state relationship and
returns the existing result without reinstalling or issuing authorization.
Later monotonic fence advancement is accepted only when the persisted fences
remain canonical and no lower than the installed fence.

**LOCAL_TEST_VERIFIED:** The runtime suite now exercises interruption after
install admission but before finalization, runtime recreation, read-only GET,
and same-input POST recovery through `INSTALLED`; it also exercises interruption
after install commit but before the Genesis status update, including read-only
GET and same-operation status repair after recreation. Both cases verify that
the install is not duplicated and that authorization, writer ownership, fences,
and current state are preserved as applicable. Concurrent same-operation
recovery and refusal of changed approval/input, foreign writer/fence, Release
head/restore mismatch, and quarantined or inconsistent state are covered.
Coordinator typecheck passed and the full runtime suite passed **68/68**, with
**0 failed, 0 skipped** and no RPC-stub disposal or unhandled-promise warnings.

The local suite used Miniflare `5.20261104.0-beta`, workerd `1.20261104.1`,
`compatibility_date = "2026-11-08"`, and flags `[]`. The example configuration
uses `2026-11-13`; parity at that date remains **NOT_CHECKED**.
**Hosted CI after this recovery change: NOT_CHECKED.** Production genesis,
resource/key registration, deployment, and restore validation remain
unperformed. Stage A/B/C and Production acceptance remain **BLOCKED**.

## Hosted baseline before Production genesis changes — 2026-11-13

Hosted run [#120](https://github.com/tsukasa-u/FUSOU/actions/runs/43368457187),
attempt 1, passed all three jobs for branch
`tlsn-first-testplay-candidate`, baseline HEAD
`20d5d090cc9b8b263720850a07d7b9da1a5b601e`. The Coordinator runtime
reported **67/67**, including Gateway → private Signer → DO/R2 →
finalization → exact response bytes. This is pre-genesis-change evidence;
Hosted CI for the genesis implementation below is **NOT_CHECKED**.

## One-time fixed-approval Cloudflare/operator genesis — local implementation

**SOURCE_IMPLEMENTED:** The private Signer now has a separate management-only
genesis route, distinct from the ordinary Freshness challenge. It requires the
operator-managed canonical `FRESHNESS_GENESIS_APPROVAL_JSON` and a dedicated
`FRESHNESS_GENESIS_ADMIN_CAPABILITY` secret at both the HTTP and DO RPC
boundaries. The caller cannot declare approval or supply an operation ID. The
deterministic operation ID is derived from the exact fixed approval.

The approval pins the Production environment/profile, chain, coordinator
name and actual DO identity, restore epoch, initial position/generation,
exact Release Record and Release delegation digests, Manifest epoch/digest/
immutable reference/URL/audience digest, and the Release/Manifest root public
key pins. The existing verifiers check the signed Record, delegation and
Manifest, their time and reference bindings, and exact R2 pointer/snapshot
bytes and ETag before durable admission. A short SQLite transaction admits
only a pristine target and sets the writer gate; the existing Release append,
exact R2 readback/`AVAILABLE`, and conditional current-state install are then
reused. Freshness remains blocked until install succeeds.
The current Release Record schema has no `chain_id`; chain binding comes from
the fixed approval and Coordinator profile/config, not from a chain field in
the Record signature. `restore_epoch` is likewise an operator-managed
binding, not an independent witness or common-rollback detector.

Same-operation lookup is read-only. Same exact input may continue an admitted
operation through the existing verified stages; changed or unapproved input,
other operation IDs, retained history, mismatch, or quarantine cannot reset
or bypass it. A post-admission R2 readback fault remains `RESULT_UNKNOWN`
across runtime recreation and blocks Freshness. Only a same-operation retry
that observes exact positive R2 evidence can continue. Test-only R2 fault
injection exists only in the runtime test Worker; successful genesis state is
not inserted directly into SQLite.

The [private Signer example](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/wrangler.private-signer.example.toml)
now names the fixed approval setting and required management capability
secret. It remains placeholder-only, has `workers_dev = false`, no public
route, and is not selected by deployment automation. No Production resource,
operator, key, pin, initial material, or R2 object was registered or
deployed.

**LOCAL_TEST_VERIFIED:** Coordinator typecheck passed. The full pinned
Coordinator runtime suite passed **68/68**, **0 failed**, **0 skipped**. The
genesis integration uses test-signed material and the real production genesis,
Release, install, private Signer, Gateway, and independent state/response
verifiers. It checks pre-initialization Freshness denial, exact approved
Record/head binding, missing approval and mismatched DO/environment/profile/
chain rejection, wrong digest, invalid Record signature, expired Release
delegation, and missing/corrupt R2 rejection before admission. It also checks
concurrent same-operation calls, post-admission `RESULT_UNKNOWN`, Unknown
retention across runtime recreation, rejection of a different operation ID,
same-operation recovery only after exact readback, discarded-response result
lookup, finalized exact response bytes, and replay without a second response
signature. RPC-stub disposal warnings and unhandled/background-promise
warnings were not observed.

The pinned workerd runtime supports `compatibility_date = "2026-11-08"` with
the example's flags `[]`; the example's `2026-11-13` date is newer than the
runtime's observed maximum `2026-11-11`. Therefore behavioral parity at the
example date is **NOT_CHECKED**. No APP Cargo or APP-launching Node group was
run.

**Hosted after this change: NOT_CHECKED.** Production configuration,
registration, genesis material issuance/R2 publication, deployment, and
restore validation remain unperformed. Continuous Manifest/Release issuance
and renewal also remain outstanding. Stage A/B/C and Production acceptance
remain **BLOCKED**.

## Latest Hosted baseline before private Signer integration — 2026-11-13

Hosted run [#119](https://github.com/tsukasa-u/FUSOU/actions/runs/43261801324),
attempt 1, passed all three jobs for baseline HEAD
`08dd6f9d0e22a8111383ba5467bb99c8deff4b63` on
`tlsn-first-testplay-candidate`. It reported APP Runtime **46 passed**,
Manifest harness **28 unit + 1 shared-vector passed**, Coordinator runtime
**66 passed**, Verifier **149 library + 5 CLI passed**, and Proxy **29 + 4
passed**. This is pre-change evidence only. Hosted CI for the private Signer
integration below is **NOT_CHECKED**.

## Gateway-to-private Signer connection — local implementation snapshot

**SOURCE_IMPLEMENTED:** The Gateway's existing `TLSN_RUNTIME_CONFIG_MANIFEST_URL`
and `TLSN_FRESHNESS_SIGNER` contract now has a private Worker entrypoint in
[private-signer-worker.ts](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/src/private-signer-worker.ts).
It validates the bounded canonical challenge, environment and Manifest
audience, constructs the existing operator issue core with the Release reader,
SQLite DO, R2 adapter and Worker-readable signer, and returns only finalized
response bytes. The operation ID is derived from the exact challenge,
environment-bound configuration and chain; the HTTP caller cannot supply one.
DO stubs are created per request rather than cached across Worker requests;
only parsed configuration and cryptographic key material are cached.
The first local integration failure exposed why: caching a DO stub across
requests violates Workers' request-scoped I/O ownership and produced an
`OutgoingFactory` error. The restart check also now creates a fresh Miniflare
stub, and compares Gateway bytes to the persisted response-byte DTO shape.

The existing one-time persistent signing claim, state/fence checks,
independent response verification, durable finalization and exact-byte replay
remain in the shared operator core. A timeout, Gateway disconnect, negative
read or new request does not clear an Unknown operation or prove it was
cancelled. Test-only metric/configuration routes are in the runtime wrapper,
not the production Worker entrypoint.

The unregistered configuration examples are
[private Signer](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/wrangler.private-signer.example.toml)
and
[Gateway](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY/wrangler.private-signer.example.toml).
They disable workers.dev and Preview URLs, define no public route, contain
placeholder pins/resources, and are not selected by CI. The private signing
key is only named as a required secret; no secret value is present. No
Production key, resource, operator, or genesis registration or deployment was
performed.

**LOCAL_TEST_VERIFIED:** The existing candidate workflow already runs the
Gateway and Coordinator runtime suites, so the new integration test is reached
without changing CI selectors. Coordinator typecheck passed, and the complete
Coordinator runtime suite passed **67/67**, **0 failed**, **0 skipped**. The
new end-to-end case verifies finalized response length, digest and exact bytes
through Gateway, replay without a second response signature, concurrent
one-operation signing, Unknown retention and runtime-restart recovery.
It also rejects missing bindings, wrong pins/keys, malformed or expired
delegations, wrong audience/chain, and an uninitialized profile.
Gateway typecheck passed and its local HTTP runtime suite passed all **11**
reported checks. Domain typecheck and all **27/27** Domain tests passed.
Wrangler **4.135.0** local `deploy --dry-run` succeeded for both examples and
performed no upload. The Worker runtime suite remains on the pinned Miniflare
compatibility date `2026-11-08`; the example configs use the current
`2026-11-13` compatibility date and were build-checked, not runtime-tested at
that date. No RPC-stub disposal warning or unhandled-background-promise warning
was observed.

**Hosted after this change: NOT_CHECKED.** Production configuration,
registration and deployment remain unperformed. Continuous Manifest/Release
issuance and renewal, genesis, real Game Server/Notary evidence, Production
execution/delivery receipts and human gameplay remain outstanding. Stage A/B/C
and Production acceptance remain **BLOCKED**.

## Hosted CI history — APP Runtime Config epoch-state failure (#118)

Hosted run [#118](https://github.com/tsukasa-u/FUSOU/actions/runs/43233657703),
attempt 1, tested baseline
`d3c180cd076a04f8f5dd1cd7ce2db93035d4f281`. The
`rust-tlsn-preflight` job failed its `tlsn_runtime` test selection with 44
passed and one failed:
`epoch_state_starts_empty_and_roundtrips_canonical_state_atomically`.
`write_atomic()` wrote the fixture, but `read()` rejected its 43-character
`"B".repeat(43)` delegation digest as noncanonical base64url and the test
unwrapped that error. Production digest validation was not the defect.

The local regression change uses the existing `sha256_base64url()` helper for
valid roundtrip digests, asserts the persisted Manifest digest, authority
generation and delegation digest, and adds a separate noncanonical-digest
rejection case. No schema, state transition, or authentication contract was
changed.

Rust 1.98.1 isolated verification compiled the actual APP Runtime Config
runtime, Manifest and Freshness source files directly, with a new empty target
directory and the existing harness lockfile. The selected epoch-state tests
passed (**6 passed**, including the roundtrip and rejection cases; 28 filtered
out); the copied lockfile remained byte-identical. The run was offline and
used the existing Cargo download cache. APP Cargo and Node groups that could
launch it were not run. Changed-source Hosted CI remains **NOT_CHECKED**;
run #118 remains the pre-fix failure, not evidence for this change.

Stage A/B/C and Production acceptance remain **BLOCKED**.

## Hosted CI baseline before the Runtime Config epoch-state failure — 2026-11-11

The Manifest-delegation work starts from branch
`tlsn-first-testplay-candidate`, baseline HEAD
`47ff1f6a70f8825cbbc6ea8511a8400fd1382a3f`. Hosted run
[#117](https://github.com/tsukasa-u/FUSOU/actions/runs/42970415077), attempt 1,
completed successfully for that exact SHA: all three jobs passed. The
`node-contract-tests` job reported Coordinator runtime **65/65**, Verifier
library **149/149**, and Verifier CLI **5/5**. The run is pre-change evidence;
Hosted CI for the Manifest-delegation changes in this work is **NOT_CHECKED**.

Run [#116](https://github.com/tsukasa-u/FUSOU/actions/runs/42638941184) remains
successful evidence for its older baseline SHA
`69d30a7b1e3c62ae06018e405af019c3a3fba727`; it is not the current baseline.
Run #117 supersedes it only for baseline SHA
`47ff1f6a70f8825cbbc6ea8511a8400fd1382a3f`.

Hosted CI does not verify Production bindings, key custody, deployment,
continuous Manifest issuance, real Game Server/Notary exchange, or
Production acceptance. Stage A/B/C and Production acceptance remain
**BLOCKED**. Current contract decisions and the approval draft are in the
[Freshness contract revision proposal](./docs/runtime-config-freshness-contract-revision-proposal.md).

## Manifest-only delegation — local implementation snapshot (2026-11-11)

The local implementation adds an explicit Manifest envelope v3 while keeping
the existing root-signed envelope v2 unchanged. V2 continues to require the
external offline Bootstrap root pin. V3 requires the same root to verify a
root-signed, Manifest-purpose-only child delegation; it does not try v2 or
direct-child-pin fallback after a v3 failure. Release/Freshness signing
purposes and their limits are unchanged.

The root-approved configuration digest covers the Production environment,
Manifest URL audience, payload schema, Worker/deployment/build identity,
complete compile inputs, Production authority pins and Result Registry pins.
Only epoch and Manifest validity timestamps plus the Worker reference digest
and its matching observation time are reissuable. The reference remains bound
to the approved Worker identity, version, commit, compile inputs, bindings and
the exact referenced bytes; unknown Manifest/delegation fields are rejected.
The root-signed delegation is limited to 24 hours from its signed `issued_at`,
`not_before` cannot extend that interval, and the existing 30-second clock
skew policy remains explicit. Revocation is expiry plus per-client generation
high-water, not immediate revocation of an extracted child key.

APP state tracks Manifest delegation generation/digest separately from
Manifest epoch and Freshness delegation high-water, scoped to Production and
the Manifest URL audience. Existing epoch/Manifest/Release/Freshness
high-waters are retained on state migration; state writes remain after full
Manifest, artifact, response, deadline and transition verification. Local
test-only keys exercise the same publisher, Node/Domain verifier, APP Rust
source and strict/operator Release readers; no Production key is registered.

Local regression status: selected Node Manifest/R2/publisher suites
**43/43** (Manifest file **26/26**) and deterministic vector `--check` pass;
Domain **27/27** plus typecheck, Coordinator Workers runtime **66/66** (strict
and operator cases; no skips or RPC-stub disposal warnings), isolated
APP-source Rust **28/28 unit + 1/1 shared-vector test**, and Gateway typecheck/
runtime regression pass. The Rust harness includes the APP Manifest/Freshness
source directly; it is not the full APP Cargo integration build.

The Gateway-to-APP Node integration entrypoint was not included in the final
selected run because it launches APP Cargo as a child process. An earlier
parallel test command inadvertently included that entrypoint; its child APP
Cargo build failed before tests with `E0277` because the newly migrated legacy
epoch state lacked `Serialize`. That derive is now present and the isolated
APP-source harness passes, but the APP Cargo child test was not rerun; its
integration status remains **NOT_CHECKED**, and its indirect compile-time
access was not audited. Changed-source Hosted CI is **NOT_CHECKED**.
Continuous Production Manifest issuance, key/operator/genesis registration,
real artifacts and external Game Server/Notary evidence remain unverified;
Stage A/B/C and Production acceptance remain **BLOCKED**.

## Manifest harness lockfile follow-up — 2026-11-12

The root `Cargo.lock` ignore rule now has a narrow exception for
`packages/FUSOU-APP/src-tauri/manifest-verification-harness/Cargo.lock`.
The existing lockfile was retained unchanged, is no longer ignored, and is
still untracked in this unstaged worktree; include it and the new harness
sources/tests/manifest in the next user commit. The candidate workflow now
checks existence, Git tracking and ignore status before fetching dependencies.

Rust 1.98.1 verification passed in a clean temporary tree containing only the
harness, its referenced APP source and vectors, and required path-dependency
crate files. `cargo fetch --locked` and
`cargo test --locked --offline --all-targets` passed; the lockfile hash was
unchanged. The existing Cargo download cache was reused with network disabled.
The protected APP roaming config, `.git`, existing `target`, `node_modules`
and dotenv files were not copied. The workflow parsed with PyYAML; actionlint
was not available. Changed-source Hosted CI remains **NOT_CHECKED**.

## Private Signer authorization audit — local result (2026-11-11)

An independent local DO diagnostic had shown that the private
`cloudflare-operator-v1` Signer could produce a valid response for a missing
issue operation or a `RESULT_UNKNOWN` operation. This was a typed private
Signer authorization-boundary defect, not evidence that the ordinary public
issue route bypassed admission.

The Signer now requires a persistent, one-time `IN_PROGRESS` claim in the
SQLite issue ledger before response signing. The transaction matches the
fixed profile/environment/chain, operation and signer-operation IDs, exact
request bytes/digest/nonce/audience, issue fence, admission-time state and
the current installed Release/head; it also requires no writer or other
retained issue blocker. Generic Release reads no longer accept an operation
ID that suppresses its blocker. The issue-specific read requires the exact
claimed binding. Existing rows without the new claim column migrate
fail-closed as already claimed; newly admitted operations start unclaimed.
Unknown, rejected and finalized operations cannot start another signature.
Only exact finalized bytes are returned, and same-operation lookup does not
re-sign.

Local verification: Coordinator runtime **65/65 PASS** (56 strict plus nine
operator-profile cases), no skipped cases and no RPC-stub disposal warning;
the new direct-Signer tests measured exactly one Freshness response signature
for concurrent calls and zero for rejected/replayed calls. Claim persistence
was exercised across runtime recreation while the operation remained
`IN_PROGRESS`; Unknown remained blocked across restart and did not re-sign.
Domain typecheck and **26/26** Domain tests pass; Coordinator typecheck passes.
The existing candidate workflow step 27 already runs these package checks and
was not changed. Hosted run #116 is pre-change evidence; changed-source
Hosted status is **NOT_CHECKED**. Production acceptance and Stage A/B/C remain
**BLOCKED**.

## Cloudflare/operator Freshness profile — pre-claim local snapshot (2026-11-10)

The explicitly selected `cloudflare-operator-v1` profile is implemented and
verified locally; this does not approve Production deployment, operator/key/
genesis registration, or external resource creation. The existing
`strict-journal-witness-v1` profile remains separate, including its 8-second
issue authorization bound and mandatory Journal/witness validation. A missing
strict witness does not fall back to the operator profile.

The operator profile uses the SQLite Durable Object Release ledger and issue
coordination as canonical local state. Release verification, DO
`LEDGER_COMMITTED`, exact R2 pointer/snapshot/reference/ETag readback,
`AVAILABLE`, and current-state install remain distinct; DO and R2 are not a
distributed transaction. Issue operations bind profile, environment, chain,
state, request digest/nonce/audience, Release head and fence. Raw signer
results are private until exact response verification and durable
finalization. Same-operation lookup returns exact persisted bytes without
re-signing; Unknown is not cleared by timeout, negative R2 read, restart or a
new operation ID.

The local profile omits only the elapsed-time eight-second issue cutoff.
Release/delegation, Manifest and Freshness-response expiry checks remain.
The host UTC path and a deterministic test-only time sequence verify the
expiry guard near Release commit; neither proves an authenticated clock or
bounded accuracy. APP's 10-second and Gateway's 7-second deadlines,
Bootstrap-root offline custody, the 24-hour Freshness delegation, the
30-day Release delegation, and Manifest's 600-second reference age are
unchanged. Worker-readable child keys are allowed only for Runtime Config
Release/Freshness in this profile and are not HSM-equivalent.

Local results: Coordinator typecheck passes and the pinned Workers runtime
suite passes **63/63** (56 strict plus seven operator-profile cases) with no
RPC-stub disposal warning. Domain typecheck passes with **26/26** tests.
Gateway typecheck and its isolated Workers runtime regression pass; the
runtime reports eleven PASS checks. The shared Domain Node wire-contract suite
passes 26/26. The combined Worker-to-APP handoff test was not run because its
entrypoint invokes APP Cargo as a child process; that indirect read path is
excluded by the protected-file constraint. Candidate workflow step 27
already runs the Domain, Gateway and Coordinator checks; the workflow was
not changed. Run #116 remains pre-change Hosted evidence; changed-source
Hosted status is **NOT_CHECKED**.

The APP still verifies Manifest v2 directly with the offline Bootstrap root.
It has no delegated Manifest signer compatibility, while its 600-second
reference-age limit prevents indefinite reuse of one Manifest. Manifest
signer separation/APP compatibility and Freshness delegation renewal are a
separate implementation unit. External roles, real materials,
execution/delivery receipts, continuous Manifest issuance, real
Presentation/Result, real Game Server/Notary, Stage A/B/C and Production
acceptance remain **BLOCKED**.

## Historical candidate CI incident and local follow-up — run #113

Hosted run [#113](https://github.com/tsukasa-u/FUSOU/actions/runs/42456497746)
for `886e9e40669188e9ffdf254a32cf63b5a6b9aff2` failed in three jobs:

- `rust-tlsn-preflight` could not run the Gateway runtime test because `pnpm`
  was not installed in that job (`pnpm: command not found`, exit 127).
- `proxy-capture-source-unit-tests` passed the isolated capture harness
  (29/29), then `cargo fetch --locked` for the Proxy package failed because
  `packages/FUSOU-PROXY/proxy-https/Cargo.lock` was ignored and not tracked.
- `node-contract-tests` reported 148 Verifier tests passed and one failed:
  `experimental_probe_runs_on_a_prover_owned_connection`, with forwarding
  `BrokenPipe`/`WriteZero` and a panicking task. The later Freshness and
  Coordinator step did not run.

The local follow-up moves the Gateway runtime command into
`node-contract-tests`, after that job's pinned Node/pnpm setup and frozen
dependency install; it is not duplicated in the Rust-only job. The Proxy
package lockfile exception is now explicit, and the workflow checks that the
lockfile is tracked and not ignored before fetching with `--locked`. The
existing local lockfile passed that fetch and the health/candidate selector;
it remains untracked until included in a user-created commit.

The Verifier failure was not reproduced in the pre-fix local standalone or
parallel test runs. Source review found that the test origin shut down as soon
as it wrote the response while the probe was still completing its owned
connection, and the failing test detached both Session driver tasks. The
fixture now waits for the client close before shutting down the origin, and
the test joins both drivers. Exact request/response and binding assertions
remain unchanged. After the change, the standalone regression test passed
1/1, and the parallel Verifier library/CLI suites passed 149/149 and 5/5.

Local Freshness checks passed: Domain typecheck and 24/24 tests, Gateway
typecheck/runtime test, and Coordinator typecheck and 16/16 runtime tests.
The Proxy health/candidate selector passed 4/4; the isolated capture harness
type-check passed and its 29/29 tests passed. The workflow parsed with PyYAML;
`actionlint` is unavailable locally.

Post-fix Hosted CI is **NOT_CHECKED**; no workflow rerun or dispatch was made.
Stage A/B/C and Production acceptance remain **BLOCKED**.

## Current capture-scoped send policy — user-confirmed 2026-11-06

The selected contract is one Game Server send at most per capture. A pre-send
failure may send zero times. Once a send starts, timeout, cancellation,
disconnect, or an unknown outcome terminates that capture; it is not resumed
or resent, including after restart. If the Game Server response succeeds but
proof, Notary, Worker, Result, or delivery handling fails, preserve the game
response and reject that capture's incomplete evidence without another origin
send.

After local capture work is confirmed finished, the next client request may be
a new capture even when its method, path, and body are identical. This does not
deduplicate semantic game operations or claim Game Server exactly-once
processing. A logical operation ID or new origin reservation authority is not
required. Existing admission/preparation/concurrency restrictions and
Session/Device Proof/Result/Evidence binding and replay protections remain.
Ordinary-proxy fallback is allowed only when no origin send is confirmed;
ambiguous sends never fall back. Cleanup-unconfirmed local resources remain
unavailable, but remote `Unknown` alone does not permanently block later
independent captures.

This decision supersedes the earlier audit's
`authority_issued_logical_origin_attempt_reservation_missing` Stage B blocker.
Stage B remains **BLOCKED**: eleven roles are candidate-connected and the
offline finalizer can generate `semantic_verification`; an explicit offline
collector now supports `replay` and is locally verified, but no real
Production replay observation has been acquired. Six roles still require
independent external input, and the candidate execution-receipt gate remains.
Stage A/C and Production acceptance are not promoted by this policy.

### Current implementation and local verification

The Proxy [experimental capture forwarder](../FUSOU-PROXY/proxy-https/src/experimental_tlsn.rs)
now keeps state, origin outcome, lifecycle, and proof-task ownership per
capture. An `Unknown` origin outcome does not block a new capture after local
cleanup is confirmed. An active capture or `CleanupUnconfirmed` state still
blocks capture admission; dropping a task after send start leaves its local
slot unavailable. A binding is completed and prepared again only after local
cleanup is confirmed. The durable send journal remains responsible for
unfinished-send `Unknown` recovery and binding-attempt replay rejection.

Regression tests were added for an ambiguous send followed by an identical
new request with a fresh binding, reuse of a binding, old-capture state
isolation, task drop, not-sent versus ambiguous fallback, and
cleanup-unconfirmed admission. The existing durable send journal is responsible
for restart recovery; its separate tests were not run in this task.

The [isolated capture test harness](../FUSOU-PROXY/proxy-https/capture-test-harness/README.md)
uses relative `include!` wrappers for the actual Proxy source and nested
lifecycle tests.
Its separate lock pins the direct dependencies to versions resolved in the
Proxy lock; it is a focused module harness, not a `proxy-https` package
integration test. This avoids compiling the Proxy build script/dependency
graph, which includes [`configs.rs`](../configs/src/configs.rs) and its
protected APP roaming config.

Local harness verification with Rust 1.98.1:

- The lifecycle assertion now reads the lifecycle from the active
  `CaptureExecution`, fixing the stale `forwarder.lifecycle` E0609 reference.
- `cargo check --locked --offline --lib`: **PASS** for the isolated source
  modules; this is not a full Proxy type-check.
- `cargo test --locked --offline --lib`: **29 passed, 0 failed, 0 ignored**.
  The first run had **27 passed, 2 failed, 0 ignored** because two existing
  pre-send failure assertions expected `Ready`; capture-local terminal state is
  `Unattested`. They now assert that explicit terminal state; neither test was
  removed, skipped, or weakened.
- `rustfmt --check`: **PASS**. Formatting/syntax validation is distinct from
  the successful harness type-check and test run.

The candidate workflow has a separate job to fetch the harness lockfile and
run its offline type-check and tests. Hosted run #113 passed those harness
tests but failed later when fetching the main Proxy package dependencies; see
the current CI status above. The existing acceptance-stage tests passed
**3/3**, and the updated JavaScript syntax checks passed. Production acceptance
and Stage A/B/C remain **BLOCKED**.

## Earlier Runtime Config Freshness issuer-core status snapshot

The shared
[Runtime Config domain package](../FUSOU-TLSN-RUNTIME-CONFIG-DOMAIN/src/index.ts)
now exports a provider-independent
[Freshness issue core](../FUSOU-TLSN-RUNTIME-CONFIG-DOMAIN/src/freshness-issue.ts)
and purpose-specific
[signer/operation bindings](../FUSOU-TLSN-RUNTIME-CONFIG-DOMAIN/src/signers.ts).
The core verifies the canonical Production challenge rather than trusting a
caller-supplied “verified” value, binds the operation and signer IDs to the
exact request digest/nonce/environment/audience, and reads/verifies current
Journal, coordination, R2 pointer/snapshot, Manifest, and anti-rollback
evidence through an injected adapter. It checks the issue lease and current
state after signing, verifies the exact signed response bytes with the shared
Freshness verifier, and returns bytes only after a matching finalization
receipt. A mismatched signer operation or unknown signer/persistence outcome
returns no bytes and retains the modeled blocker; same-operation retries do
not re-sign.

| Boundary | Current contract |
|---|---|
| APP | Existing single 10-second monotonic request/verification deadline. It is not a new guarantee that state persistence always returns within 10 seconds. |
| Freshness Gateway | Separate 7-second HTTP response deadline. Client disconnect/timeout does not prove signer work stopped or release an issue blocker. |
| Freshness signer lease | Maximum 8 seconds from acquisition, bounded by the selected clock's uncertainty. This is an authorization bound, not an SLO; expiry rejects signing/finalization but does not erase an unresolved operation. |
| Final response | Only exact bytes/digest durably finalized for the same operation, request, lease, release generation, and fence may be returned. |
| External signer | The model enforces logical return-path fencing only. It does not claim that HSM work physically stops. |

The provider-independent core's Node tests inject a fake clock, test signer,
map-backed operation store, and synthetic witness. Those snapshot-restoration
tests remain protocol-model evidence only. Separately, a dedicated
SQLite-backed Durable Object adapter now runs through the pinned local
Miniflare/workerd runtime, with a temporary storage path and explicitly
test-only clock, witness, bootstrap, Release controls, and fault injection.
Its 16 integration cases verify concurrent operation admission, blocker
retention, exact finalized-byte persistence, and operation lookup after
disposing and recreating the runtime with the same Durable Object ID. This is
local runtime evidence, not Production clock bounds, independent PITR
resistance, HSM idempotency/cancellation, or deployed authority.

| Evidence | Status |
|---|---|
| Shared issuer source | **SOURCE_IMPLEMENTED** |
| Domain Node tests and type-check | **NODE_UNIT_VERIFIED**; 24 tests pass locally |
| Local SQLite DO adapter and issuer-core integration | **LOCAL_WORKERS_RUNTIME_VERIFIED**; 16 pinned Miniflare/workerd integration cases pass, including concurrency and runtime recreation; no Production binding is wired |
| Hosted CI | **NOT_CHECKED** |
| Production signer, Journal, DO binding/coordinator authority, R2 adapter, trusted clock, independent witness, routes and registrations | **NOT_IMPLEMENTED / BLOCKED** |
| Stage A/B/C and Production acceptance | **BLOCKED** |

Reproduce the local adapter suite with
`pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR run test:runtime`.
Hosted CI has not been run. The next implementation boundary is reviewed
Production adapter conformance and registration for the trusted clock, signer
operation ledger/HSM, Release Journal/checkpoint, R2 reader, and independent
rollback witness. Do not select or register a provider from the local test
model. The checked-in
[Web device-proof route](../FUSOU-WEB/src/server/routes/anonymous-sync-v2.ts)
and [Worker device-proof client](../FUSOU-TLSN-VERIFICATION-WORKER/src/device-proof-client.ts)
exist in source; their existence does not establish deployment, domain
routing, production authorization, or real service verification.

## Current Release reader and snapshot status — 2026-11-08

Hosted run [#115](https://github.com/tsukasa-u/FUSOU/actions/runs/42484486660)
passed all three candidate jobs for baseline
`8a87314a055f45d37f1ae5b0524561575ab9b7ea`. That run predates this follow-up;
the current changes have not been run on Hosted CI (**NOT_CHECKED**).

The shared
[current-state reader](../FUSOU-TLSN-RUNTIME-CONFIG-DOMAIN/src/freshness-current-state-reader.ts)
now verifies the exact Release Commit Record/delegation, injected Journal
receipt and latest-head proof, signed Manifest, R2 pointer/ETag and
content-addressed immutable Manifest envelope, Coordinator snapshot, and
injected external-witness evidence. The issue core performs the verification
before and after signing; tests confirm that changed or invalid current state
does not release response bytes. The local test Journal and witness
signatures are test-only and are not an approved Production evidence format.

The SQLite-backed
[Coordinator snapshot RPC](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/src/sqlite-freshness-issue-coordinator.ts)
checks the operation, lease, fence, writer state, current head, witness, and
restore epoch in one synchronous storage transaction. It is a private DO RPC,
not an HTTP endpoint. The Node
[R2 store](../FUSOU-TLSN-VERIFICATION-WORKER/scripts/tlsn-runtime-config-r2-store.mjs)
now reads the exact current signed-envelope pointer and immutable snapshot;
the publisher writes and verifies the immutable snapshot before pointer CAS.
The mutable pointer's body is still the signed Manifest envelope itself.

| Evidence | Status |
|---|---|
| Freshness issue core | **SOURCE_IMPLEMENTED / NODE_UNIT_VERIFIED**; Domain typecheck and 26/26 tests pass locally |
| Provider-neutral Release reader | **SOURCE_IMPLEMENTED**; local issue-core integration uses test-only Journal/witness adapters |
| SQLite Coordinator snapshot and reader/core integration | **LOCAL_WORKERS_RUNTIME_VERIFIED**; 20/20 pinned Miniflare/workerd integration cases pass, including snapshot RPC, runtime recreation, issue/replay, and state-change rejection |
| Node R2 read adapter and immutable Manifest publication | **SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED**; R2-store tests 12/12 and Manifest/publisher tests 25/25 pass against fake clients |
| Production Journal/latest-head and authenticated append-time contract | **UNRESOLVED / NOT_IMPLEMENTED** |
| Production trusted clock, independent witness/checkpoint and restore epoch | **NOT_IMPLEMENTED / BLOCKED** |
| Production R2 permissions/registration, HSM/signer, Release authority and deployment | **NOT_IMPLEMENTED / BLOCKED** |
| Hosted CI after this follow-up | **NOT_CHECKED** |
| Production acceptance and Stage A/B/C | **BLOCKED** |

No Production R2, Journal, DO, signer/HSM, or deployment operation was
performed. The local snapshot reload does not prove Production PITR
resistance or independent anti-rollback. APP's 10-second deadline, Gateway's
7-second deadline, and the 8-second issue authorization bound are unchanged;
the lease is not an SLO.

## Successful-capture material handoff — source implementation

The local finalizer consumes the exact candidate bytes and overlays them onto
the existing 19-role material manifest before calling the existing independent
verifier. The eleven candidate-available roles are `presentation`, `result`, `health`,
`session`, `device_authentication`, `possession_proof`, `consume_receipt`,
`result_registry`, `result_registry_envelope`, `capture_metadata`, and
`subject`. The original five roles retain their candidate paths; the finalizer
also forwards the captured device-authentication request, capture
`metadata.json`, exact runtime Result registry bytes, and exact
`worker-health.json` response body, and derives `subject` hashes from the
strictly parsed candidate Result. The verifier rechecks the generated subject
against its independently verified Result; it is not an identity source.

Candidate-supplied bytes are checked against any same-role descriptor already
present in the external manifest. When the descriptor is absent, its path,
length, and digest are added only in memory to the material manifest. The
finalizer can generate `semantic_verification` only when that role is absent.
It runs the shared independent verification core over the exact Presentation,
Result, trust inputs, profile, observed target, and Session bindings before
building the report from the derived values. It does not treat manifest PASS
declarations or a copied input Result as verification. This report-generation
step is not complete-Bundle verification: the finalizer then runs the ordinary
strict verifier with all 19 roles, including the generated report, before
publishing any output. An externally supplied semantic report is never
replaced; if it is invalid, finalization fails. Missing other roles or any
verification failure prevent publication.

The material input must have `verification_status: NOT_CHECKED`; only after
strict verification succeeds does the finalizer set the published manifest to
`VERIFIED`. The artifact's `offline_finalizer` provenance identifies this
local report-generation path only. `verifier_identity` and `verified_at` do not
establish Production execution authority, trusted process/image identity, or an
external timestamp. Overall, Production, and P0-05 statuses remain `BLOCKED`.

Local regression coverage now exercises actual Complete and Sparse
`finalize_candidate` outputs through ordinary Rust `verify_bundle` and the
Worker's Node `assertProductionEvidenceManifest` contract. The Node check uses
the published manifest/report bytes, not a separately assembled success
fixture. These synthetic cross-runtime checks do not establish Hosted CI or
Production acceptance.

The current source classification is 11 candidate-connected roles, one
offline-generated semantic report, one offline replay-observation collector,
and six independent external inputs (19 roles total). The collector is
source-implemented and locally verified, but the replay artifact is not yet
acquired from a real Production authority. Stage acceptance remains blocked
by the six independent inputs, real material acquisition and the retained
execution-receipt gate.

| Classification | Roles | Current boundary |
|---|---|---|
| `EXTERNAL_INPUT_REQUIRED` | `notary_registry`, `authenticated_user`, `device_identity`, `session_authority_registry`, `binding_authority_registry`, `trust_root` | Require independently supplied raw material and trust pins; candidate declarations or embedded Bundle keys cannot serve as pins. |
| `OFFLINE_COLLECTION_SOURCE` | `replay` | Explicit collector and local authority/mock checks are verified; a real Production rejection remains `NOT_CHECKED`. |
| `OFFLINE_GENERATED` | `semantic_verification` | Generated by the local finalizer only after the actual independent verification core succeeds; this is not an APP candidate artifact or Production execution authority. |

`health` is now `AVAILABLE_AND_CONNECTED` for new APP candidates. APP fetches
the Worker `/health` response once during proxy initialization using the
existing 10-second, no-redirect client, rejects bodies over 1 MiB, validates
the parsed schema and independently configured identity, then retains the same
body bytes. The cap reuses the existing 1 MiB APP Runtime Config artifact
bound. An immutable snapshot is copied into each capture context and
saved as create-only `worker-health.json`; its candidate descriptor records
the exact byte length and SHA-256. No JSON reserialization or second health
request is used for the evidence role.

The health snapshot is unsigned. APP validation against Runtime Config, HTTPS
transport, exact-byte retention, and offline verifier consistency checks are
separate facts; none turns the response into a signature, process/image
attestation, or Production authority. The snapshot is fetched before the
forwarder is installed and reused immutably across captures for that runtime.
There is no health TTL or freshness contract, so it does not prove that the
reported deployment is current at each capture time. Existing candidates
without `worker-health.json` may still use the external `health` material; if
both sources provide health, their exact bytes must agree with the external
descriptor and file. If neither source provides it, finalization reports the
missing role.

Origin Inventory and Target Approval remain independent raw CLI inputs, not
Evidence roles; Production Result requires their digest pair. Additional
independent verifier options include the Result evidence-root pin, user/device
pins, profile hashes, verifier key ID, and the Web PKI DER trust anchor.
The candidate execution receipt remains a separate required gate, and its
current Canary producer is not a Production authority.

The reproducible local invocation remains the existing CLI:

```sh
cargo +1.98.1 run --locked --offline \
  --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml \
  --bin verify_fusou_tlsn_evidence -- \
  --bundle /secure/material-input/manifest.json \
  --finalize-candidate /secure/candidates/<capture-id> \
  --replay-observation /secure/material-input/replay-observation.json \
  --output /secure/evidence/<new-directory> \
  --evidence-root-key-id <independently-approved-id> \
  --evidence-root-public-key-spki <independently-approved-spki> \
  --trusted-notary-registry /secure/trust/notary-registry.json \
  --session-authority-registry /secure/trust/session-authority-registry.json \
  --session-authority-key-id <independently-approved-id> \
  --session-authority-public-key-spki <independently-approved-spki> \
  --binding-authority-registry /secure/trust/binding-authority-registry.json \
  --binding-authority-key-id <independently-approved-id> \
  --binding-authority-public-key-spki <independently-approved-spki> \
  --canonical-user-id <independently-pinned-uuid> \
  --device-id <independently-pinned-uuid> \
  --device-public-key <independently-pinned-key> \
  --server-identity <canonical-lowercase-dns-hostname> \
  --origin-inventory /secure/trust/origin-inventory.json \
  --target-approval /secure/trust/target-approval.json \
  --profile-sha256 <approved-profile-digest> \
  --verifier-key-id <approved-verifier-id> \
  --trust-anchor-der /secure/trust/web-pki-anchor.der
```

The sidecar is optional when a material manifest already supplies `replay`.
For an explicit collection, the operator runs the one-shot candidate-only
collector separately, using the authenticated WEB owner endpoint and an
authorized token from the environment:

```sh
FUSOU_REPLAY_OBSERVATION_ENDPOINT='https://<WEB-host>/api/auth/anonymous-sync/v2/tlsn-device-proof' \
FUSOU_REPLAY_OBSERVATION_BEARER_TOKEN='<authorized-user-token>' \
node packages/FUSOU-TLSN-VERIFIER/scripts/collect-replay-observation.mjs \
  /secure/candidates/<capture-id> \
  /secure/material-input/replay-observation.json
```

This sends the saved candidate proof only to WEB's read-only observation mode;
it does not call the Worker verification route, Game Server or Notary and
never retries. The response is an unsigned observation, not an authority
receipt. The finalizer compares a sidecar byte-for-byte with any externally
supplied `replay` role and refuses conflicts.

`material-input/manifest.json` must still describe the other required role
materials, evidence predicates, timestamps, and trust graph; the finalizer
does not manufacture these claims. The paths above are placeholders for
separately obtained and approved inputs, not a way to trust candidate content.
An output path must be new. Test-only full-path fixtures use an ephemeral
CA/server certificate and TLSN Presentation over in-process duplex TLS,
temporary Ed25519 keys, and synthetic authority, identity, receipt, registry,
and health materials. With no semantic report pre-supplied, the real
`finalize_candidate` entry point generates it for both Complete and Sparse
Results, publishes all 19 roles, checks saved bytes/lengths/digests, and
reopens the output through ordinary `verify_bundle`. Negative cases reject
missing roles, cross-session/user/device material, Presentation and Result
mutation, external trust-root and Notary-pin mismatch, profile and target
identity mismatch, invalid externally supplied semantic reports, and missing
or mismatched execution-receipt bytes without publishing output.

This establishes **SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED** for the
synthetic contract path only. The fixture's production-shaped schema values
and test-only receipt do not represent real services, approved authorities,
Production material, or Production finalization. The material input remains
`NOT_CHECKED`; output verification may become `VERIFIED` while overall,
Production-evidence, and P0-05 statuses remain `BLOCKED`. Real Production
finalization remains **UNVERIFIED**, and Stage A/B/C and Production acceptance
remain **BLOCKED**.

For a structurally valid `NOT_CHECKED` manifest with all eleven current
candidate materials, but without the six external roles and without either an
external replay artifact or an explicit sidecar, the finalizer reports those
seven unavailable materials. `semantic_verification` is not listed as missing
because the eligible finalizer path can generate it. Replay now has a
collection source; this diagnostic does not mean that a real replay response
has been acquired:

```text
required evidence roles are missing: notary_registry, authenticated_user, device_identity, replay, session_authority_registry, binding_authority_registry, trust_root
```

Older candidates without `worker-health.json` can still use an external
`health` role; if both candidate and external sources provide it, exact bytes
must agree. If neither source provides health, `health` is included in the
missing-role list.

If the exact Result registry and signed envelope are absent from the candidate,
both roles are also reported; if only one is present, the candidate entry point
rejects the incomplete pair. Structural manifest/status, timestamp, and
predicate validation remains mandatory. Once that passes, the finalizer reports
the stable-order list of missing non-generated roles before checking
evidence-item artifact dependencies. The semantic report is generated only
when its prerequisites are available; all dependencies and the trust graph are
then checked again through the ordinary complete-Bundle verifier. Invalid
paths, byte digests/lengths, schemas, signatures, or trust inputs remain
rejection cases; no failure publishes an output directory or completion
marker.

## Previous independent remediation audit — pre-decision snapshot at baseline `7c54b933e01762ce65968c4a3f3a2a76fc50a7dd` (2026-11-06)

The following audit is retained as a historical record from before the
capture-scoped policy was selected. Its authority-reservation blocker and
validation results do not override the current policy above.

This is the newest source-backed assessment in this file. The dated sections
below are historical snapshots at their stated baselines; their test results
and status labels are not evidence for the current HEAD.

### Git and scope

- Repository: `tsukasa-u/FUSOU`
- Branch: `tlsn-first-testplay-candidate`
- Starting HEAD: `7c54b933e01762ce65968c4a3f3a2a76fc50a7dd`
- Parent: `bbf1811cdbb6503ccec5851929da5b755dfc4496`
- The index and working tree were clean at audit start when checked with the
  protected paths excluded. No `.codegraph/` directory or `AGENTS.md` was
  found.
- The root `justfile` and APP roaming `configs.toml` were not inspected,
  searched, listed by Git status/diff, tested, built, changed, or staged.
- No Production resource, secret, deployment, migration, real Game Server,
  Notary, game traffic, or human gameplay was used.

### Current source findings

| Area | Current evidence | Status and boundary |
|---|---|---|
| Production identity and Result binding | Worker [index](../FUSOU-TLSN-VERIFICATION-WORKER/src/index.ts) derives identity from the inspected TLSN Presentation, resolves it against the independently pinned Origin Inventory and Target Approval, and checks the prepared Result against exact Presentation bytes and both digests. Production task validation requires both digests. The Rust Complete v2 / Sparse v3 Result serializers and verifier retain the signing-domain and digest checks. | **OBSERVED in source; synthetic tests only.** No real Presentation or Production Result was verified. |
| Origin attempt and retry | The APP/Proxy [origin journal](../FUSOU-PROXY/proxy-https/src/production_tlsn.rs) records a binding-derived digest, canonical target, and serialized request digest before origin I/O. Restart converts an unfinished send to `Unknown`; that attempt is not replayable. | **No authority-issued reservation.** A new binding yields a new local attempt key. Under the selected capture-scoped contract, cross-capture semantic deduplication and exactly-once operation authority are not requirements and are not Stage B blockers. |
| Candidate materials | The verified APP Runtime Config supplies seven exact public artifacts to the Proxy [candidate writer](../FUSOU-PROXY/proxy-https/src/real_tlsn.rs). The offline [finalizer](./src/evidence_bundle/finalization.rs) forwards eleven candidate-available roles, including the exact bounded Worker health response, and derives subject hashes from the strict Result. When absent, it generates `semantic_verification` only after its shared independent verification core succeeds. A separate explicit collector accepts a read-only replay sidecar for `replay`; it does not run during capture. | **PARTIAL CONNECTION; full collection remains BLOCKED.** Six roles require independent external input, and no real Production replay response is acquired. Runtime Config artifacts remain supporting material, not seven new roles; the offline report is not an APP candidate artifact or Production authority. |
| Execution receipt | Candidate finalization still requires exact receipt bytes and the matching header encoding. The Worker receipt implementation remains Canary-scoped; no approved Production receipt issuer/verification contract was found. | **BLOCKED.** No Canary-to-Production promotion, synthetic receipt, or receipt-gate bypass was added. |
| Runtime Config Freshness / P2 | At this earlier audit snapshot, the signer interface lacked operation/lease/fence/finalization bindings and no issuer core existed. | **Historical snapshot only; superseded by “Current Runtime Config Freshness issuer-core status” above.** The current shared core is locally verified; Production adapters remain **NOT_IMPLEMENTED / BLOCKED**. |
| Freshness deadlines | APP creates its 10-second monotonic deadline immediately before the Freshness POST and checks it through verification and the pre-replace guard. State persistence then writes/fsyncs a temporary file, renames it, and syncs the parent directory. No deadline check follows rename and parent-directory sync before successful return. If the parent sync fails after rename, the writer returns an error although the local high-water may already have advanced; it is not rolled back. | **No worst-case 10-second durable-acceptance guarantee is established.** Rename, durability completion, return, and use of the verified config are distinct. Performance is **NOT MEASURED**; no post-rename error or high-water rollback was introduced. |
| Eight-second issue lease | At the time of this earlier snapshot, the P2 design's SLO wording conflicted with the normative at-most-eight-second lease. | **Historical note:** the SLO interpretation is rejected. The maximum eight-second authorization lease remains the contract; Production clock/finalization adapters are unselected and blocked. |
| Historical `undefined.length` failure | The previously reported smoke/finalizer test names and error text were not found in the current tracked source/workflow search. | **NOT_CHECKED against historical run logs.** This audit does not claim that the old CI failure was fixed or reproduced. |

### Earlier local validation snapshot (before evidence material handoff)

| Check | Result | Scope |
|---|---|---|
| APP acceptance-stage and pre-capture tests, Worker Freshness and Production evidence graph tests, new Production Result contract tests (`node --test`) | **95 passed, 0 failed** | Synthetic/local contracts; no live service or Production evidence. |
| Runtime Config domain typecheck | **PASS** | Shared TypeScript wire/domain package. |
| Runtime Config domain golden-vector tests | **6 passed, 0 failed** | JS validators and shared vectors; not a Production authority test. |
| Worker TypeScript typecheck | **PASS** | `tsc --noEmit`; no deployment. |
| Independent Verifier library and candidate finalizer (`cargo +1.98.1 test --locked --offline --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml --lib`) | **140 passed, 0 failed, 0 ignored** | Synthetic/local fixtures; does not establish real evidence validity. |
| APP/Proxy Cargo tests or builds | **NOT RUN** | The APP/Proxy dependency graph includes `packages/configs`, whose Rust source uses compile-time `include_str!` on the protected APP roaming config. |
| Hosted CI for this local working tree | **NOT RUN** | Workflow edits are local and have no corresponding hosted run. Older run #108 is not evidence for this baseline. |
| Production resources, real Game Server/Notary, real capture, human gameplay | **NOT RUN** | No Production acceptance evidence was created. |

The candidate [CI workflow](../../.github/workflows/tlsn-testplay-candidate.yml)
includes the Freshness, Production Result, trust-graph, acceptance-stage,
pre-capture, and independent Verifier library checks. Current material collection diagnostics now distinguish eleven
candidate-connected roles, the six roles requiring external input, and the
two roles whose producers are not implemented.

### Current successful-capture material handoff validation

| Check | Result | Scope |
|---|---|---|
| Verifier library and finalizer CLI (`cargo +1.98.1 test --locked --offline --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml --lib --bin verify_fusou_tlsn_evidence`) | **148 library tests and 5 CLI tests passed; 0 failed, 0 ignored** | Includes the test-only `finalize_candidate` → publish → ordinary `verify_bundle` path, actual-entry missing-role diagnosis, candidate/external health fallback and mismatch, and negative cases; synthetic/local fixtures only. |
| APP exact Worker health snapshot tests (`cargo +1.98.1 test --locked --offline --manifest-path packages/FUSOU-APP/src-tauri/Cargo.toml --features tlsn-production --lib tlsn_runtime`) | **44 passed, 0 failed; 47 filtered** | Actual APP library test target; includes exact-byte retention, malformed/oversized response, identity mismatch, and runtime-config tests. Filtered tests were not run by this selector. |
| Proxy health/candidate tests (`cargo +1.98.1 test --locked --offline --manifest-path packages/FUSOU-PROXY/proxy-https/Cargo.toml --features alpha15-tlsn --lib health`) | **4 passed, 0 failed; 179 filtered** | Actual Proxy package library tests; verifies immutable capture snapshots, exact candidate health inventory, and one origin send on health artifact export failure. Filtered tests were not run by this selector; this is not a full Proxy suite or integration test. |
| Isolated Proxy capture harness, Rust 1.98.1 (`cargo check --locked --offline --lib`, then `cargo test --locked --offline --lib`) | **Type-check PASS; 29 passed, 0 failed, 0 ignored** | Direct references to the actual Proxy source and nested tests; not a full Proxy package build or integration test. |
| Acceptance-stage readiness Node test | **3 passed, 0 failed** | Local stage diagnostics; no readiness promotion. |
| Full synthetic 19-role finalization success fixture | **LOCAL TEST VERIFIED** | The actual `finalize_candidate` publishes all 19 test-only roles and the ordinary `verify_bundle` revalidates the saved output; ephemeral loopback TLS/Notary and synthetic authorities are not Production evidence. |
| Rust formatting (`rustfmt +1.98.1 --edition 2021 --check` on changed Rust sources) | **PASS** | Formatting validation only; distinct from type checking and test execution. |
| Candidate workflow YAML parse; scoped diff and updated-document link checks | **PASS** | Static local checks only; `actionlint` and Prettier were unavailable locally. |
| Candidate workflow on a GitHub-hosted runner | **NOT RUN** | The workflow now connects the APP health selector, Proxy health/candidate selector, Verifier library, and isolated capture harness; local test success is not hosted-CI evidence. |
| Real Production material / real Game Server, Notary, or testplay | **NOT RUN** | No Production acceptance evidence was created. |

Rust type-checking, unit tests, formatting checks, and hosted CI are separate
claims. The results above do not establish Stage A/B/C or Production
acceptance.

`IDENTITY_BOUND_TESTPLAY_READY` remains **BLOCKED_CODE /
BLOCKED_EXTERNAL_INPUTS**. Stage A, Stage B, Stage C, and Production acceptance
remain **BLOCKED**. Browser integrity and APP process/image authority remain
outside scope; AD-5 remains **OUT_OF_SCOPE**.

## Historical identity-bound testplay snapshot — audit base `bbf1811cdbb6503ccec5851929da5b755dfc4496`

This continuation rechecked the current source path and readiness boundary
without registering Production trust, changing a service, or performing a
testplay.

### Git and hosted-CI baseline

- Repository: `tsukasa-u/FUSOU`
- Branch: `tlsn-first-testplay-candidate`
- Starting HEAD: `bbf1811cdbb6503ccec5851929da5b755dfc4496`
- Parent: `ab818c266361b582eef86d001afc40bf2c467706`
- The local tracking ref and the GitHub branch API both reported the same HEAD
  when checked. The scoped worktree and index were clean; protected
  configuration paths were excluded from status and content inspection.
- Latest observed hosted workflow: [run #108](https://github.com/tsukasa-u/FUSOU/actions/runs/41401374741),
  `TLSN testplay candidate checks`, completed successfully for the exact
  starting SHA. This predates the local changes described in this continuation
  and is not evidence of live service operation or game-server acceptance.

### Current source findings

| Boundary | Current observation | Status / limit |
|---|---|---|
| TLSNotary revision and interoperability | The [alpha.15 audit](../../docs/implementation-plans/tlsnotary-alpha15-revision-attestation-id-interoperability-audit.md) records the effective patched source graph and local characterization. | P0-01 factual mapping has evidence; independent compatibility, security, and license approval remains `BLOCKED_EXTERNAL_INPUTS`. P0-10 remains `UNRESOLVED`; the source-derived corpus is not an owner-approved normative oracle. |
| APP Runtime Config / Freshness | [RuntimeConfigManager::refresh](../FUSOU-APP/src-tauri/src/tlsn_runtime_config_runtime.rs) calls the Freshness verifier before returning a verified Manifest. The verifier uses the signed `LATEST_AT_ISSUANCE` response and local high-water state. | The checked-in Worker has no Runtime Config Freshness route or service adapter. Production Bootstrap values, signer/delegation, endpoint and service registration remain `NOT_REGISTERED` / `NOT_IMPLEMENTED`; the APP path cannot treat this as configured. No P2 or wire-contract change was made. |
| WEB Device Proof | The Worker client calls both exact-owner handlers mounted by [anonymous-sync-v2.ts](../FUSOU-WEB/src/server/routes/anonymous-sync-v2.ts); [the migration](../FUSOU-WEB/supabase/migrations/20261030000000_tlsn_device_proofs.sql) locks/rechecks the existing device row and atomically consumes proof/replay claims. | Source implementation is present. Deployment, real owner enrollment, live Supabase migration and service behavior are `NOT_CHECKED`; no migration was applied. |
| Worker Result and raw archive | In Production inventory mode, the Worker archives and reads back the exact Presentation and outer Result, binds the archive snapshots to the authority record, and only then commits the verified Result. | `OBSERVED` in source, not a deployment claim. Stage C whole-Bundle remote delivery/retention is separate and remains `NOT_IMPLEMENTED`. |
| Evidence roles and local finalization | The [offline verifier](./src/evidence_bundle.rs) requires the existing 19 roles. The [candidate finalizer](./src/evidence_bundle/finalization.rs) supplies five candidate artifacts and requires the other role material separately; it rejects a missing execution-receipt sidecar and checks its exact header/bytes. | No role is fabricated or relaxed. A candidate receipt sidecar does not become a 20th role or a Production trust root. The current capture path does not collect all authoritative real-material roles end to end. |
| Execution receipt | The optional receipt is Canary-scoped in the Worker implementation. Candidate capture is marked complete only when receipt bytes exist; synchronous Production handling does not create that Canary receipt. | The retained receipt gate remains. No Production execution-receipt authority, registry, or independent approval was found/registered; Canary material is not promoted to Production evidence. |
| Origin send | The APP/Proxy durable local journal keys a send record from the issued binding digest, records target/request digest before transport, and persists `NotSent`, `Unknown`, or `ResponseReceived`. An unfinished send becomes `Unknown` on restart. | This is local single-use/recovery evidence, not a dedicated authority-issued reservation binding an authenticated request and target to a durable logical origin-attempt ID. That contract remains a Stage B code blocker; ambiguous origin sends are not retried. |
| Pre-capture report | The existing preflight keeps `gameplay_authorized=false`, target identity `NOT_YET_OBSERVED`, and Production acceptance `BLOCKED`. | This continuation adds the missing authority-issued logical origin-attempt blocker to the machine-readable Stage B report; it does not grant capture or gameplay permission. |

### Validation and current decision

| Check | Result | Scope |
|---|---|---|
| Verifier library tests, `cargo test --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml --locked --offline --lib` | **140 passed, 0 failed, 0 ignored** | Local tests; TLSN fixtures and test keys are synthetic. Does not verify a real Presentation or external service. |
| Focused candidate finalization tests | **14 passed, 0 failed** | Local byte-binding, receipt-presence, missing-material and fail-closed output tests. |
| Worker contract suites under Deno (`--no-check`, sanitized environment) | **140 passed, 0 failed** | Device Proof client, Freshness, Manifest, Bootstrap trust and Production evidence trust-graph fixtures; no network permission. This is not the Worker TypeScript typecheck. |
| APP pre-capture and acceptance-stage helpers under Deno (`--no-check`, sanitized environment) | **15 passed, 0 failed** | Report/preflight contract only; no APP launch, protected config use, or gameplay. |
| Latest hosted workflow at starting SHA | **PASS** | Run #108; completed before this continuation's uncommitted change. |
| Node/Vitest, Worker TypeScript typecheck, WEB PostgreSQL integration, APP/Proxy Cargo checks | **NOT RUN** | Node/npm/pnpm are unavailable in this environment. Deno execution used `--no-check`; no typecheck was established. No live service or external database was used. |
| Production resources, real Game Server/Notary, human gameplay | **NOT RUN** | No Production secrets, trust roots, migrations, deployment, R2 operation, real capture, or game traffic. |

The only implementation change in this continuation is additive blocker
reporting and its regression assertion. It does not create the missing
authority, weaken a trust boundary, alter the 19-role schema, remove the
candidate receipt requirement, or enable Stage A as an independent APP path.

`IDENTITY_BOUND_TESTPLAY_READY` remains **BLOCKED_CODE /
BLOCKED_EXTERNAL_INPUTS**. Stage A, Stage B, Stage C, and Production acceptance
remain **BLOCKED**. Stage C's full-Bundle remote delivery is not a Stage B
acceptance condition; the existing Worker raw Presentation/outer-Result archive
readback and candidate finalizer receipt gate remain intact.

## Phase 1 follow-up verification — audit base `4183a4c6d54b92f253504546a4e674cae682d866`

The follow-up audit started on branch `tlsn-first-testplay-candidate` at
`4183a4c6d54b92f253504546a4e674cae682d866`, parent
`2211b3964c8779f5032a5444165eb9daaa2ccca7`. The index was empty. Existing
local edits to the root `justfile` and APP roaming config were preserved and
excluded from this work.

| Area | Status | Evidence and limit |
|---|---|---|
| Test-only release/freshness authority | **VERIFIED — TEST ONLY** | The focused Freshness suite passed 21/21. It exercises signer-clock `authorized_at`, strict Journal append ordering, exact-attempt replay rejection, orphan signatures, every commit/recovery boundary, ambiguous R2 outcomes, restart chain validation, multiple leases, and recovery waiting. The adapter does not provide production service bindings. |
| Related Runtime Config Worker tests | **VERIFIED — LOCAL TESTS** | 79/79 Freshness, Manifest, R2-store, publisher-readiness and Bootstrap trust tests passed with zero skips. |
| Worker TypeScript | **VERIFIED** | `npm run typecheck` passed. No Worker runtime source or binding was changed. |
| APP `tlsn-production` build/check | **VERIFIED — LOCAL** | `cargo check --features tlsn-production --lib` passed. |
| APP Runtime Config/preflight Rust tests | **VERIFIED — LOCAL** | `cargo test --features tlsn-production --lib tlsn_runtime_config` passed 28 tests; 57 unrelated tests were filtered out. This compiled and exercised the changed final-deadline state-preservation test. |
| Rust formatting | **PARTIAL** | `rustfmt --edition 2021 --check` passed for the changed Freshness Rust file. Workspace `cargo fmt --check` reports existing formatting differences in unrelated files; those files were not reformatted. |
| Hosted CI | **NOT_CHECKED** | No hosted workflow was started or observed for this follow-up. |
| Production Freshness implementation | **NOT_IMPLEMENTED** | There is no deployed route, production DO/R2/Journal/HSM adapter, binding, key, or registration. The in-memory adapter and genesis sentinel are tests only. |
| Human trust-owner approval / Production registration | **BLOCKED** | Trust-owner approvals, Release/Freshness key custody, Journal authority/retention, service registration and APP release remain external prerequisites. |
| Stage A — protocol-only `TLSN_PROTOCOL_TESTPLAY` | **BLOCKED** | No qualifying protocol-only testplay or approved live inputs were supplied. |
| Stage B — identity-bound `IDENTITY_BOUND_TESTPLAY` | **BLOCKED** | No real Game Server, Notary or identity-bound testplay was performed. |
| Stage C — `PRODUCTION_EVIDENCE_DELIVERY` | **BLOCKED** | No Production signer, Journal, Freshness service or evidence delivery was registered or exercised. |
| Production acceptance / deployment / real-game evidence | **BLOCKED** | Local tests and builds do not establish deployment, real Presentation/Result validity, gameplay, or Production acceptance. |

`authorized_at` in the in-memory adapter is sampled from its injected test
clock, not supplied by a caller. The Phase 0 contract has no separate
authorization-to-append age limit beyond strict delegation bounds and
`authorized_at <= appended_at`; see the protocol follow-up record for the
resulting constraint and why no unapproved threshold was invented.

## Initial Phase 1 implementation snapshot (historical) — based on `b2a546986aaa31eae46aa8944304df6508d83be1`

The implementation work started on branch `tlsn-first-testplay-candidate` at
`b2a546986aaa31eae46aa8944304df6508d83be1`, parent
`42bd255bb128bef97b1d6e01fb3dbcf323437fd6`. The source/test implementation
is committed as `2211b3964c8779f5032a5444165eb9daaa2ccca7`; this record
distinguishes local protocol code and tests from deployed Production
readiness.

| Area | Status | Evidence and limit |
|---|---|---|
| Worker Freshness verifier and in-memory authority adapters | **VERIFIED — TEST ONLY** | Twelve adversarial Node tests pass against fake in-memory R2, Journal, DO, clocks and ephemeral test keys. The verifier is under Worker `scripts/`; it is not imported by the deployed Worker entry point and does not use Cloudflare DO, R2, Journal or HSM bindings. |
| APP Freshness source path | **OBSERVED / UNVERIFIED** | Feature-gated Rust verification, a dedicated bounded Freshness HTTP client, exact Manifest snapshot/artifact checks, state-v2 high-waters, v1-state migration and final synchronous atomic-rename deadline check are present. Rust compilation and execution were not verified. |
| APP epoch state failure behavior | **OBSERVED** | Valid v1 state is retained as a migration high-water; malformed or unsupported state fails closed rather than resetting the high-water. New state is persisted only after full Manifest/artifact verification. |
| APP Rust tests | **NOT_CHECKED** | Focused state-migration, corrupt-state and failed-final-check tests were added but not run. Cargo would compile `packages/configs`, whose source uses `include_str!` for protected `configs.toml` files; the requested protection against reading those files therefore prevents Cargo validation. Rust formatting/syntax check passed. |
| Worker TypeScript typecheck | **VERIFIED** | `npm run typecheck` passed. |
| Freshness and existing Runtime Config Worker tests | **VERIFIED — LOCAL TESTS** | The focused Freshness suite passed 12/12; the combined Freshness, Manifest, R2-store, publisher-readiness and Bootstrap trust suites passed 70/70 with zero skips. No R2 integration test or live service was run. |
| Hosted CI for this implementation | **NOT_CHECKED** | No hosted run was started or observed for this implementation. |
| Production Freshness endpoint and service adapters | **NOT_IMPLEMENTED** | No deployed Worker route, DO, HSM, Journal, production R2 access, binding or key was added or registered. The test-only genesis sentinel is not a Production genesis-approval contract. |
| Human trust-owner approval / Production registration | **BLOCKED** | Root-signed delegations, HSM custody, Journal genesis/retention/access authority, DO/R2/service registration, endpoint and APP release remain external prerequisites. |
| Stage A — protocol-only `TLSN_PROTOCOL_TESTPLAY` | **BLOCKED** | This local test implementation is not a protocol-only testplay and supplies no required live or approved inputs. |
| Stage B — identity-bound `IDENTITY_BOUND_TESTPLAY` | **BLOCKED** | No real Game Server, Notary or identity-bound testplay was performed. |
| Stage C — `PRODUCTION_EVIDENCE_DELIVERY` | **BLOCKED** | No Production signer, Journal, Freshness service or evidence delivery was registered or exercised. |
| Production acceptance / deployment / real-game evidence | **BLOCKED** | Local tests do not establish deployment, real Presentation/Result validity, gameplay, or Production acceptance. |

`RuntimeConfigManager::refresh` now uses the Freshness path and does not fall
back to the old direct Manifest GET path. The old 15-second generic Manifest
fetcher remains available to the existing private test helper; the Freshness
path has its own 2-second connect / 10-second request limits and one 10-second
monotonic acceptance deadline through the pre-rename check. The Worker scripts
and in-memory adapters are test scaffolding only, not a Production service.

## Historical Phase 0 review-start snapshot — HEAD `42bd255bb128bef97b1d6e01fb3dbcf323437fd6` (2026-11-01)

## Source/readiness snapshot at review start — HEAD `42bd255bb128bef97b1d6e01fb3dbcf323437fd6` (2026-11-01)

At review start, the inspected branch was `tlsn-first-testplay-candidate`;
local HEAD was `42bd255bb128bef97b1d6e01fb3dbcf323437fd6`, with parent
`891ec66a729da4dc832cb70fbd6ff5cd3e620cae`. This is a local documentation
follow-up to the previous Phase 0 review snapshot `254967c4fb77d279a608da91b8836b5b9d8f551e`;
it has not been pushed. The runtime-source baseline remains
`43ab72e6284deee3ad202be7fb50e3f0199af304`; the scoped APP/Worker
Runtime Config source-path comparison found no source changes from that
baseline. At task start, the worktree had only the pre-existing
[justfile](/home/ogu-h/Documents/GitHub/FUSOU/justfile) and APP roaming
config edit, with an empty index; both were preserved.

### Historical verification status at that review start

| Area | Status | Evidence and limit |
|---|---|---|
| Hosted workflow for previous source baseline `254967c` | **HOSTED_CI_VERIFIED** | Run #95 (`41245477137`) completed `success` with `head_sha` exactly `254967c...`; it does not validate the later documentation review commits or Freshness implementation. |
| `node-contract-tests` / `rust-tlsn-preflight` for `254967c` | **PASS** | Both Run #95 jobs completed successfully. They cover selected Node/WASM/APP handoff contracts and APP preflight, not Freshness protocol code. |
| Cloudflare `Workers Builds` check-runs for `254967c` | **PASS — build only** | `fusou`, `fusou-url-shorter`, and `fusou-workflow` reported successful build check-runs; not Production runtime or binding verification. |
| CodeFlow for `254967c` | **ANALYSIS_REPORTED, NOT A TEST PASS** | Reported `191 errors and 5368 warnings`; individual findings are **NOT_CHECKED**. |
| Branch protection / required checks | **PREVIOUSLY_OBSERVED NOT ENFORCED** | The previous source-snapshot review reported `protected: false` and zero rulesets; it was not rechecked in this design review. |
| Existing Runtime Config Node tests from the previous source review | **58 passed, 0 failed, 0 skipped** | Bootstrap/Result Registry, Manifest/publisher, fake R2 store and publisher-readiness suites. Existing code only; not Freshness tests. |
| APP Rust Runtime Config-specific local tests | **NOT_RUN in this documentation review** | No APP source changed; the prior Hosted Rust job was the `rust-tlsn-preflight` target. |
| Human trust-owner approval | **NOT_GRANTED** | Root/delegation authority, HSM custody and Journal operation approvals remain external prerequisites. |
| APP Bootstrap source readiness | **SOURCE_VERIFIED / COMPILED_VALUES_NOT_CHECKED** | Source has only the three Manifest URL/signer ID/SPKI pins; all absent is unregistered and partial input fails. No actual Production values or compiled APP artifact were registered/verified here. |
| Runtime Config signature verification readiness | **MANIFEST_V2_SOURCE_VERIFIED / FRESHNESS_NOT_IMPLEMENTED** | Existing Rust/JS Manifest v2 signing domain and checks are unchanged; the proposed delegation/commit-record/Freshness verification chain has no implementation. Production signer registration remains blocked. |
| Worker independent trust readiness | **NOT_REVALIDATED_IN_THIS_DESIGN_PASS** | No Worker source was changed; the Freshness protocol does not make an APP freshness claim Worker authority. Existing Worker verification is not a new Production acceptance result from this documentation-only task. |
| Freshness design | **DESIGN_SPECIFIED / TRUST_APPROVAL_PENDING** | Option B / `LATEST_AT_ISSUANCE`, authorization-versus-commit semantics, Journal linearization, DO lease ordering, and delegation expiry rules are specified in [runtime-config-freshness-protocol.md](./docs/runtime-config-freshness-protocol.md). |
| Freshness source implementation | **NOT_IMPLEMENTED** | No APP/Worker code, delegation verifier, Release Authority, Journal, signer or binding was added. |
| Freshness-specific unit/integration tests | **NOT_RUN / NOT_IMPLEMENTED** | No Freshness code exists to test; no live R2, key, endpoint, or service integration was used. |
| Freshness HTTP/deadline implementation | **NOT_IMPLEMENTED** | Current Manifest fetch remains 5-second connect / 15-second total timeout; the separate Freshness client and end-to-end monotonic deadline through final state commit are not in source. |
| Production registration | **NOT_REGISTERED / NOT_CHECKED** | Bootstrap values, HSM key providers, Release Journal/retention, DO namespace and Worker bindings, scoped operation credentials, endpoints and deployed services remain unregistered or unverified. |
| Stage A — protocol-only `TLSN_PROTOCOL_TESTPLAY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** | No new protocol-only testplay was implemented or performed; required inputs remain unapproved. |
| Stage B — identity-bound `IDENTITY_BOUND_TESTPLAY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** | No identity-bound testplay or real Notary/Game Server verification was performed. |
| Stage C — `PRODUCTION_EVIDENCE_DELIVERY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** | Production Freshness, signer/Journal registration and evidence delivery remain unimplemented/unregistered. |
| Deployment / real-game evidence | **NOT_VERIFIED** | No deployment validation, real Notary, Game Server, gameplay, Presentation, or Production Result was performed. |

With an honest signer, issue-lease serialization and the end-to-end APP
deadline bound post-issuance staleness to under 10 seconds. A compromised
Freshness signer is different: for one fixed Manifest, APP source requires
`expires_at > app_now - 30s` and
`app_now - source.observed_at <= 600s`; with an APP clock at most 30 seconds
slow, its true-time bound is
`min(expires_at + 60s, source.observed_at + 630s)`. The worst fixed-Manifest
limit is 660 seconds from a current publisher policy time because the source
permits `observed_at` up to 30 seconds ahead. The source does not attest that
`policy.now` is the actual wall clock, so this is not an absolute deployed
bound. If releases continue, a compromised signer can roll back to successive
recent Manifests until the Freshness delegation's `not_after`. The root-signed
validity is capped at 24 hours from delegation `issued_at`; assuming the
offline root ceremony timestamp is trusted, the APP's conservative 30-second
clock-safety window keeps true-time acceptance within that cap when the APP
clock error is bounded by ±30 seconds. An untrusted root timestamp, unbounded
or deliberately changed APP clock removes any absolute wall-time bound. The
10-second deadline does not limit signer compromise; fresh-client immediate
delegation revocation is unavailable.

Run #95 validates previous source baseline `254967c...`, not review-start HEAD
`42bd255...` or the current documentation changes. No push or new Hosted CI
run is part of this task.

## Historical status snapshot — `a0cb49250df53132ee8df42ca02fbce91e10c7d2` (2026-11-01)

The inspected branch is `tlsn-first-testplay-candidate`; local HEAD, local
tracking ref, and GitHub branch head are `a0cb49250df53132ee8df42ca02fbce91e10c7d2`.
Its parent is `8820ec1877f4c4552005ae03fc717a233a8b036c`. The changes since the
runtime-source baseline `43ab72e6284deee3ad202be7fb50e3f0199af304` are
documentation-only; no APP or Worker source changed. At task start the only
worktree changes were the pre-existing `justfile` and APP roaming config edits;
the index was empty and those edits remain uncommitted.
Run #94 validates `a0cb492...`, not this later documentation-only commit; no
push or new Hosted CI run is part of this Phase 0 task.

### Verification status at this historical snapshot

| Area | Status | Evidence and limit |
|---|---|---|
| Hosted workflow for `a0cb492` | **HOSTED_CI_VERIFIED** | Run #94 (`41225866303`) completed `success` with `head_sha` exactly `a0cb492...`; it is the only Actions workflow run returned for that SHA. |
| `node-contract-tests` | **PASS** | Job completed successfully. Its pass covers the workflow's selected Node/WASM/APP handoff tests, not the new Freshness protocol, which is not implemented. |
| `rust-tlsn-preflight` | **PASS** | Job completed successfully; this is the workflow's APP preflight target, not a Freshness delegation verifier test. |
| Cloudflare `Workers Builds` check-runs | **PASS — build only** | `fusou`, `fusou-url-shorter`, and `fusou-workflow` reported successful build check-runs. This is not Production runtime, binding, or acceptance evidence. |
| CodeFlow | **ANALYSIS_REPORTED, NOT A TEST PASS** | Latest status for this SHA is `success`, with `191 errors and 5368 warnings`. The individual analysis findings were not retrievable through the available interface and are **NOT_CHECKED**. |
| Branch protection / required checks | **NOT ENFORCED** | GitHub reports `protected: false` and zero repository rulesets. Candidate required checks are `node-contract-tests` and `rust-tlsn-preflight`; CodeFlow is separate static analysis. |
| Existing Runtime Config Node tests run during this audit | **58 passed, 0 failed, 0 skipped** | Worker Bootstrap/Result Registry, Manifest/publisher, fake R2 store and publisher-readiness suites. These exercise existing code only; they do not implement or test Freshness delegation. |
| APP Rust Runtime Config-specific local tests | **NOT_RUN in this Phase 0 audit** | The Hosted Rust job is `rust-tlsn-preflight`; the selected local run was the existing Node suite. |
| Freshness protocol design | **DESIGN_SPECIFIED** | The selected design is Option B / `LATEST_AT_ISSUANCE`; see [runtime-config-freshness-protocol.md](./docs/runtime-config-freshness-protocol.md). Bootstrap-root delegations, Release Authority records, journal, signer, and APP verifier are **NOT_IMPLEMENTED**. |
| Freshness source implementation | **NOT_IMPLEMENTED** | No APP/Worker source code or bindings changed. |
| Freshness unit/integration tests | **NOT_RUN / NOT_IMPLEMENTED** | No Freshness response, delegation, commit-record, or replay-protection code exists to test. No live R2 or service integration was run. |
| APP Freshness HTTP/deadline behavior | **NOT_IMPLEMENTED** | Existing Manifest fetcher remains 5-second connect / 15-second request timeout. The specified separate Freshness client and end-to-end 10-second deadline through final atomic state commit are not in source. |
| Production registration | **NOT_REGISTERED / NOT_CHECKED** | Bootstrap values, signer providers, endpoint, Release Authority, journal and deployed bindings are not registered or verified here. |
| `TLSN_PROTOCOL_TESTPLAY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** | No authorization change. |
| `IDENTITY_BOUND_TESTPLAY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** | No authorization change. |
| `PRODUCTION_EVIDENCE_DELIVERY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** | No authorization change. |
| Deployment / real-game evidence | **NOT_VERIFIED** | No deployment validation, real Notary, Game Server, gameplay, Presentation, or Production Result was performed. |

Evidence tiers are intentionally distinct: the Freshness protocol is
**DESIGN_SPECIFIED**; its source implementation and protocol-specific unit
tests are **NOT_IMPLEMENTED**; integration tests are **NOT_RUN**; external
root/delegation/Journal/service registration is **NOT_REGISTERED**; Production
demonstration and real-game evidence are **NOT_VERIFIED**.

Run #94 had two successful jobs and no failed steps. The Runtime Config source
and test inventory below is historical and remains useful, but its earlier
`NOT_RUN` / `NOT_CHECKED` entries describe their named snapshots. The older
snapshot also proposed direct online use of the Bootstrap signer; that proposal
is superseded by the delegated-key design below and was never implemented.
The current result does not promote Production acceptance.

With an honest signer, the issue lease holds the current committed generation
through response signing and the APP's 10-second monotonic deadline is checked
again before final state persistence. A release after signing may be ahead at
APP acceptance for less than 10 seconds. A compromised Freshness signer is
different: it can sign a fresh nonce response for an older still-valid
root-signed Manifest. For one fixed Manifest, APP source requires both
`expires_at > app_now - 30s` and
`app_now - source.observed_at <= 600s`; with an APP clock at most 30 seconds
slow, the true-time bound is
`min(expires_at + 60s, source.observed_at + 630s)`. The source permits
`source.observed_at` up to 30 seconds ahead of the publisher verification
time, so under a current `policy.now` the maximum fixed-Manifest window is
660 seconds from that policy time; the reference-age condition is tighter
than the one-hour Manifest lifetime. The source does not attest that
`policy.now` is the actual wall clock, so this is not an absolute deployed
bound. If releases continue, a compromised signer can roll back to successive
recent Manifests until its delegation expires (maximum 24 hours); renewing a
compromised key extends that exposure and is forbidden. Local delegation
generation high-water helps existing installs, but fresh-client immediate
revocation is unavailable without an APP Bootstrap-root rotation.

## Historical status snapshot — runtime-code SHA `43ab72e` (2026-11-01, earlier)

This snapshot was for runtime-code commit `43ab72e6284deee3ad202be7fb50e3f0199af304`
on `tlsn-first-testplay-candidate`. At inspection time, the local HEAD, local
`origin/tlsn-first-testplay-candidate` ref, and GitHub branch head all matched
that SHA. The two commits immediately before this snapshot are
`f6c6b951d3ad5f36e2564a1c086a2d81369cdb72` and
`43ab72e6284deee3ad202be7fb50e3f0199af304`.
This is a documentation follow-up; Run #93 validates the runtime-code SHA
above, not this later documentation commit.

### Verification status recorded for runtime-code SHA `43ab72e`

| Area | Status | Evidence and limit |
|---|---|---|
| Hosted workflow for `43ab72e` | **HOSTED_CI_VERIFIED** | Run #93 (`41215720970`) completed `success` with `head_sha` exactly `43ab72e...`. This is the only GitHub Actions workflow run returned for that SHA. |
| `node-contract-tests` | **PASS** | All job steps, including APP clean-capture tests, proof-handler tests, Worker WASM build/provenance checks, typecheck, and APP handoff/Runtime Config tests, completed successfully. |
| `rust-tlsn-preflight` | **PASS** | The locked APP TLSN preflight test step completed successfully. |
| Cloudflare `Workers Builds` check-runs | **PASS — build only** | `fusou`, `fusou-url-shorter`, and `fusou-workflow` reported successful build check-runs for this commit. These are not proof of Production runtime behavior, active deployment correctness, or Production acceptance. |
| CodeFlow | **ANALYSIS_REPORTED, NOT A TEST PASS** | The latest status for this SHA is `success`, with the description `191 errors and 5368 warnings`. The older `pending` status is superseded. The CodeFlow result page was not readable through the available unauthenticated interface, so individual findings and severity classifications are **NOT_CHECKED**. |
| Branch protection / required checks | **NOT ENFORCED** | GitHub reports the branch as `protected: false` and repository rulesets as empty. The detailed branch-protection endpoint requires authentication, but no effective branch protection or ruleset was reported. Candidate required checks are `node-contract-tests` and `rust-tlsn-preflight`; CodeFlow remains a separate static-analysis result. |
| Deployment verification | **NOT_VERIFIED** | No Production Worker binding, Runtime Config endpoint, signer, or R2 publication was verified by this run. Worker build check-runs are not deployment acceptance evidence. |
| Real-game evidence | **NOT_VERIFIED** | No real Game Server, Notary, gameplay, Presentation, or Production Result was used. |

The GitHub Actions run had two jobs and no failed step: `node-contract-tests`
and `rust-tlsn-preflight` both completed successfully. No failed-job log exists
for this run. The older checks and CodeFlow result attached to PR #231 refer to
a different head commit and are not evidence for `43ab72e`.

### Readiness summary recorded for runtime-code SHA `43ab72e`

| Property | Current status |
|---|---|
| Runtime Config source contract | **SOURCE_VERIFIED** at the inspected source revision; local and Hosted CI tests cover their stated synthetic/code scope. |
| Production Bootstrap values | **NOT_REGISTERED**; no production values were inferred or supplied. |
| Production signer provider and manifest endpoint | **NOT_CONFIGURED / NOT_REGISTERED** in the publisher registration contract. |
| APP–Proxy target policy | **SOURCE_VERIFIED / TEST_VERIFIED** for the current unique-hostname, port-443 contract; no real target was observed. |
| APP–Worker Result Registry trust | **SOURCE_VERIFIED / TEST_VERIFIED** for independent source and local synthetic tests; deployed Worker bindings are **NOT_CHECKED**. |
| Fresh-client Manifest replay protection | **BLOCKED / NOT_IMPLEMENTED**. The design proposal is in [runtime-config-freshness-protocol.md](./docs/runtime-config-freshness-protocol.md); it is not an implemented protocol. |
| `TLSN_PROTOCOL_TESTPLAY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** |
| `IDENTITY_BOUND_TESTPLAY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** |
| `PRODUCTION_EVIDENCE_DELIVERY` | **BLOCKED_CODE / BLOCKED_EXTERNAL_INPUTS** |

The historical `NOT_RUN` and `NOT_CHECKED` entries below describe their
individual earlier audit snapshots; they are retained as history and must not
be read as the current result. The current snapshot does not promote
`DEPLOYMENT_VERIFIED`, `REAL_GAME_EVIDENCE_VERIFIED`, or Production acceptance.

## Scope and evidence

Testplay decision: **BLOCKED_CODE**, with additional **BLOCKED_EXTERNAL_INPUTS**.
Actual APP GNU checking and selected local contracts pass;
real gameplay, real TLSN evidence acquisition and independent verification are
**NOT EXECUTED**. This document is a source/validation record, not permission
to launch the APP, contact services, publish or deploy.

The [device-proof contract and nineteen-role data lineage](DEVICE-PROOF-MATERIAL-LINEAGE.md)
separates **TLSN_PROTOCOL_TESTPLAY**, **IDENTITY_BOUND_TESTPLAY** and
**PRODUCTION_EVIDENCE_DELIVERY**. All currently have `BLOCKED_CODE`, for
different reasons. The APP has no independent protocol-only entry: its current
route already depends on proof APIs and Session/Binding services. The WEB proof
handlers now exist; deployment, complete material assembly and candidate receipt
prerequisites remain unresolved.
Complete-Bundle remote retention is not required by the local nineteen-role
verifier. The existing candidate execution-receipt prerequisite is retained by
the user's explicit decision, not described as an intrinsic TLSN requirement.
The existing pre-capture report now includes this source-only stage assessment,
without enabling a path or granting gameplay.

The preceding implementation follow-ups were:

* `929bbf58350b9641e6c1589235c3e854f5e8cd18`: bounded exchange ownership.
* `7ea2ba9d026c9b74d5ea8b30e8d471b29f651dee`: current-exchange Result admission.

They follow baseline `f8965eaf4d83fe67123c5ace6bb88b53cf3bf92c`
on `tlsn-first-testplay-candidate`. Earlier native, corpus and hosted-run
results are historical; they were not rerun or promoted here.

The preceding finalization audit started at `fbafee38f6da832f780bd9c2756651201a8ebf10`,
parent `7ea2ba9d026c9b74d5ea8b30e8d471b29f651dee`, on that same branch.
The cached upstream was `origin/tlsn-first-testplay-candidate`, ahead/behind
0/0, with a clean scoped worktree/index. No fetch or external operation was used.
Its validation is recorded separately below. The newer contract/lineage
follow-up starts at `ec37f88e7be4937dfae49f7ec6917c736992592c` and records its
own commands/results in the linked lineage document; do not merge the runs.

Linux native-launch/cgroup/quarantine mechanisms are not dependencies of the
actual APP normal/build closure. No privileged helper, process/image authority,
TPM or Browser-integrity gate is added. The local TLSN fork's compatibility,
security and license decisions remain separate, not implicitly approved.

## Readiness map, not a new authorization framework

These labels describe the existing
[pre-capture report](../FUSOU-APP/scripts/testplay-pre-capture-readiness.mjs)
and runtime gates. They do not replace them or create a release policy.

| Stage | Current status | Owner / completion evidence | Refusal / next action |
|---|---|---|---|
| CODE_READY | BLOCKED_CODE | Strict local finalizer and WEB proof handlers exist. Nine required material roles and the retained candidate receipt prerequisite still block broader completion. Capture initialization is backgrounded; unavailable capture leaves ordinary proxying active. | Do not call candidate files a finalized Evidence Bundle or enable a protocol-only bypass. |
| LOCAL_BUILD_READY | VERIFIED, GNU check only | Actual APP `tlsn-production`, its own manifest/lock and library/binary targets checked. | Not a GUI launch, release package, clean candidate handoff or live-bootstrap test. |
| CONFIG_READY | BLOCKED_EXTERNAL_INPUTS | Trust/release operator supplies approved embedded bootstrap and fresh signed manifest/artifacts; APP independently verifies them. | Missing/expired/mismatched/unregistered inputs reject; no fixture or stale-manifest fallback. |
| TARGET_APPROVAL_READY | BLOCKED_EXTERNAL_INPUTS | Deployment operator supplies the actual canonical hostname, reviewed Inventory and Approval bound by the manifest. | No real target/approval was admitted in this task. Candidate selection is not observed identity. |
| SERVICE_CONNECTIVITY_READY | NOT_CHECKED | Operators confirm intended Worker, Session Authority, device-auth, Notary and storage contracts/version. | Local mocks/health JSON are not execution or deployment proof. |
| CAPTURE_READY | BLOCKED | Existing runtime gates plus explicit human approval and the three local limits below must pass. | No real capture command was run; no gameplay permission follows from a local report. |
| DEVICE_AUTHENTICATION_READY | IMPLEMENTED_AND_CONNECTED source; deployment NOT_CHECKED | WEB exact-owner handlers, shared framing, atomic PostgreSQL proof/nonce claims and bounded Worker consumer are locally tested. | Only an existing non-anonymous exact owner is accepted. No anonymous-owner transfer or new enrollment policy is invented. |
| EVIDENCE_FINALIZATION_READY | PARTIAL | CLI consumes ten candidate-available roles, derives `subject` from the Result, and uses the existing material manifest for the remaining roles and independently pinned inputs; all 19 roles must pass the real verifier before local publication. | Missing receipt/material or invalid bindings reject. Full synthetic success and real Production finalization were not verified. |
| EVIDENCE_DELIVERY_READY | PARTIAL locally; remote UNVERIFIED | Private create-only local handoff with byte readback is implemented. Worker separately archives Presentation and exact outer Result before authority commit. | No full-Bundle remote upload/retention receipt or APP-to-collector transport is established. |
| INDEPENDENT_VERIFICATION_READY | IMPLEMENTED source; real run UNVERIFIED | Independent verifier uses externally pinned roots/registries and real artifacts. | No actual evidence verifier/attestation command was executed. |
| HUMAN_TESTPLAY_REQUIRED | NOT_EXECUTED | Human release/protocol authority approves exact scope/profile, operator, stop conditions and evidence review. | Unresolved fork/P0-10 decisions are not waived by this document. |

The report deliberately keeps `gameplay_authorized=false`,
`target_identity=NOT_YET_OBSERVED`, service connectivity `NOT_CHECKED`,
post-capture delivery/verification pending, and Production acceptance `BLOCKED`.
`target_approval: POST_CAPTURE_REQUIRED` refers to evidence of the observed
identity match, not permission to skip pre-capture runtime Target Approval.

## Prior Stage A source-path and runtime-input follow-up (baseline `1877824`)

This historical source-only follow-up starts from `18778247cb7b5641378e5bed4a153a9cd555531c`.
The prior hosted candidate run at that baseline passed its two jobs; it does not
validate the local follow-up or prove a real-game exchange.

The APP path still has no independent protocol-only entry. Its production
dependency graph constructs Session Binding and the identity-bound Worker
verification/result path. The Worker `/verify/tlsn` contract requires the
authenticated user/device proof flow. There is no approved identity-free
Result signing API in the inspected source. This remains `BLOCKED_CODE`; no
anonymous Worker route, local signer, or synthetic authority was introduced.
Runtime bootstrap pins, the reviewed target/approval, and Notary endpoint/key
are also `BLOCKED_EXTERNAL_INPUTS`. Resolving the signer/API trust contract
requires explicit human approval. The e7c0676 audit update below supersedes
this baseline's profile-routing and response-parser status.

The origin transport now accepts either a single `Content-Length` or the
existing strict chunked-response profile (hex chunk sizes, no extensions or
trailers). It preserves the exact wire response bytes for the TLSN transcript
and response digest; chunked bytes are decoded only for browser forwarding and
semantic parsing. Close-delimited and other transfer codings remain rejected.
The target server's actual response framing and body-size distribution are
`UNKNOWN` because no real-game connection was made. Existing limits were not
changed: request capture remains bounded by its existing TLSN admission
contract, the Prover receive setting remains 4 MiB, and the verifier response
transcript limit remains 16 MiB. No ordinary-proxy body or concurrency limit
was added.

Source instrumentation records request/wire-response/body byte counts,
response status and framing, origin and Notary TCP connection time, TLS
handshake time, request-write and response-read time, then elapsed durations
for Presentation/Notary processing, Worker verification, and signed-Result
signing/delivery. It does not record request/response bodies, auth material,
keys, or proof bytes. The last two stages are end-to-end durations; internal
remote signer time is not separately observable. These logs are measurement
support, not evidence that any stage completed against the real services.

| Input group | Source and consumer | Stage / current handling |
|---|---|---|
| `FUSOU_TLSN_RUNTIME_CONFIG_MANIFEST_URL`, `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_KEY_ID`, `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_PUBLIC_KEY_SPKI` | The only TLSN operational values embedded by the APP build; consumed by `RuntimeConfigBootstrap` | Public Bootstrap locator and initial Ed25519 trust anchor. All three are required together; compiled reports distinguish `UNREGISTERED` from `EMBEDDED_UNVERIFIED`. They do not prove Manifest verification or APP integrity. |
| `FUSOU_TLSN_NOTARY_ENDPOINT`, `FUSOU_TLSN_NOTARY_VERIFYING_KEY` | Signed Runtime Config Manifest V2 `compile_inputs`; APP reads them from `VerifiedRuntimeConfigManifest` | Not APP build inputs. The APP uses these values only after local Manifest verification; the Worker uses its own Notary registry and key binding. Production values remain unregistered/unverified. |
| `FUSOU_TLSN_EXCHANGE_TIMEOUT_MS`, `FUSOU_TLSN_CLEANUP_TIMEOUT_MS`, `FUSOU_TLSN_MAX_NOTARY_ATTESTATION_BYTES` | Runtime environment parsed by `exchange_lifecycle` | Required explicit limits with range/canonical checks and no defaults; an operator must supply approved values. |
| Origin Inventory, Target Approval, Web PKI trust roots, and signed Runtime Config artifacts | Manifest-pinned raw artifacts for APP preflight; Worker-owned shipped artifacts and bindings for verification | APP verifies artifact digests and derives its local Proxy identity/port policy from the Manifest-approved targets. The current Production inventory contract requires exactly 20 unique canonical hostnames on port 443, so same-host multiple-port entries are rejected. The Worker independently checks its own inventory, approval, Notary registry set, and observed Presentation identity. |
| `FUSOU_TLSN_RESULT_PUBLIC_KEY_SPKI`, `FUSOU_TLSN_RESULT_SIGNER_KEY_ID`, `FUSOU_TLSN_RESULT_SIGNING_KEY_REGISTRY` | Signed Runtime Config V2 for APP Result verification; Worker-owned signer bindings for result generation | The Manifest signer may update the APP-side Result Registry pin, but cannot update Worker bindings. The Worker verifies the Result Registry envelope against its own root before accepting production configuration. |
| `FUSOU_TLSN_EXPECTED_ACTIVE_VERSION_ID`, `FUSOU_TLSN_EXPECTED_BINDING_MODE`, `FUSOU_TLSN_EXPECTED_DEPLOYMENT_ID`, `FUSOU_TLSN_EXPECTED_GIT_COMMIT_SHA`, `FUSOU_TLSN_EXPECTED_WORKER_NAME`, `FUSOU_TLSN_RUNTIME_ATTESTATION_ENDPOINT`, `FUSOU_TLSN_VERIFICATION_ENDPOINT` | Signed Runtime Config V2 `compile_inputs`, derived from the operator-approved Worker reference | Fetched and verified at APP runtime; these values are no longer supplied to the APP build environment or emitted in its compiled Bootstrap report. |
| `FUSOU_TLSN_SESSION_AUTHORITY_ENDPOINT`, `FUSOU_TLSN_SESSION_AUTHORITY_KEY_ID`, `FUSOU_TLSN_SESSION_AUTHORITY_PUBLIC_KEY` | Session receipt verification and binding prewarm | Stage B identity/session inputs, not intrinsic TLSN Presentation verification inputs. They remain required by the existing APP path and were not bypassed. |
| APP E2E variables, `FUSOU_TLSN_EVIDENCE_BUNDLE`, and `FUSOU_TLSN_ROUNDTRIP_CONFIG_PATH` | Test harnesses and evidence CLI only | Test/CLI inputs, not production runtime configuration and not proof of real service readiness. No values were inspected. |
| `artifact_output_path` and capture toggles | APP user configuration and local filesystem sink | Local path/behavior inputs; protected user configuration values were not inspected. No real artifact path or output was created. |

## Historical local implementation validation — baseline `fc29aac29d454bf949510e0d97acbd3cd7e68e5b`

Follow-up baseline: `fc29aac29d454bf949510e0d97acbd3cd7e68e5b`.
The earlier hosted candidate run at that SHA passed; it is not CI for these
new local changes. No workflow dispatch, deployment or real service call was made.

| Check | Current observation |
|---|---|
| Actual APP GNU `tlsn-production --locked --offline --lib --bins` | Exit 0; eight pre-existing warnings. Native/WASM entry separation avoids loading the protected WASM bridge. WASM build/provenance NOT_RUN. |
| APP TLSN library tests (`-- tlsn_`) | 64 PASS, 0 FAIL, 1 pre-existing ignored harness-only test, exit 0. The ignored generated-config/offline-preflight test requires its separate round-trip harness; it is not a real-service test or a PASS. |
| Actual Proxy synthetic-feature selected contracts | 129 PASS, 0 FAIL, 1 pre-existing ignored harness-only test, exit 0. Loopback TLSN/Notary and actual HTTP handler pass; the separately orchestrated APP/Worker synthetic E2E is not run or counted as PASS. |
| Independent Bundle/finalization and CLI | 39 + 5 PASS, exit 0; real evidence NOT_RUN. |
| WEB actual handler/Ed25519/PostgreSQL/Worker consumer | 63 PASS, exit 0, including 24 new cases; local Auth/PostgREST adapters, not deployed Supabase. |
| Node proof/stages/pre-capture/finalizer/delivery/catalog | 112 PASS, exit 0. |
| Closed Worker source inventory / release driver regressions | 35 PASS, exit 0; actual parse-only source closure plus in-memory build/WASM/archive adapters, not native/WASM execution or deployment. Both proof client and new framing source are mandatory inventory inputs. |
| WEB / Worker type checks; frozen offline pnpm lock | Exit 0. No Production bindings or secrets used. |

APP now retains seven independently verified Runtime Config public artifacts
and sends them to the real candidate writer as immutable exact bytes. This
partial collector does not complete the nineteen roles. The five existing
finalizer overrides and independent authentication/registry comparison remain.

The origin transport connects directly to the target, not through the Worker.
After a complete origin response, proof/Worker/signing/archive failure can no
longer overwrite the independent `ResponseReceived` origin outcome. Controlled
tests hold each proof stage, receive the browser response first, then observe
the exact evidence failure with one origin send. Pre-send refusal is `NotSent`;
send-start failure is `Unknown`/`AmbiguousOriginSend`, never automatic retry.

**Nonblocking-capture follow-up (source status):** The APP starts the ordinary
proxy before background Runtime Config refresh, preflight, Worker health checks
and TLSN dependency construction. It installs the capture forwarder only after
those gates pass; initialization failure leaves capture unavailable while the
ordinary proxy remains active. Matching requests are admitted individually
only when a prepared binding and capture capacity are available. An unready
binding, competing request, unsupported body framing or unavailable ingress
capacity falls through to the ordinary proxy before the body is consumed.
There is no listener-global permanent one-shot.

Once selected body collection begins, a read failure/timeout/limit failure
cannot be reconstructed from the consumed stream; that request fails closed
without upstream fallback or retry. A claimed binding remains in use through
proof-task cleanup, so later target requests use the ordinary proxy until a
new binding is prepared. The APP's append-only journal synchronously records
the binding-derived attempt digest, target and serialized-request digest before
origin I/O; unfinished records recover as `UNKNOWN` and the same attempt digest
cannot be reused. This is local restart protection, not an authoritative
logical-operation reservation: the Worker Binding Authority record does not
bind a stable Game Server operation ID, request digest or origin-send intent.
No new Worker policy or endpoint was introduced. Do not waive authentication,
classify a possibly sent operation as unsent, or treat a different binding as
proof that a repeated logical operation is new.

Ingress-only Linux measurement, one test process/thread: eight retained 1 MiB
bodies, ninth rejected; baseline RSS 16,612 KiB, process high-water 30,380 KiB,
retained body bytes 8,388,608; growth below the test's 64 MiB ceiling. The
measurement runs in a dedicated child test process, including when selected
from a parallel suite, so unrelated tests cannot pollute its high-water metric. This is
not full TLSN/MPC/proof/process-wide memory accounting. Existing ingress limits
and the three explicit exchange/cleanup/Notary inputs remain unchanged.

## Earlier APP build and ownership snapshot (historical)

The GNU metadata normal/build closure contains 901 packages, enables proxy
`alpha15-tlsn` and `tokio-util/rt`, and contains no native-launch crate.
APP lock versions include `time=0.3.55`, `time-core=0.1.9`,
`time-macros=0.2.32`, `tokio-util=0.7.20`. APP, proxy and verifier lockfiles
are unchanged. Standalone proxy success is not substituted for APP checking.

The operator must explicitly choose all three values; there are no defaults:

| Input | Meaning |
|---|---|
| `FUSOU_TLSN_EXCHANGE_TIMEOUT_MS` | One absolute, monotonic deadline from typed request selection through session binding, capture, proof, Worker verification and Result delivery. |
| `FUSOU_TLSN_CLEANUP_TIMEOUT_MS` | Separate maximum wait for tracked local completion after success/failure/stop. |
| `FUSOU_TLSN_MAX_NOTARY_ATTESTATION_BYTES` | Bounded Notary read with a one-byte oversize sentinel before deserialization. |

All must be canonical positive integers within native timer/buffer ranges.
Fixture numbers are not recommended settings, independent resource policy or
a shared budget issuer. The launcher forwards only the explicit allowlisted
variables. Both runtime construction and active Production preflight require
the limits; disabled TLSN does not acquire a new active requirement.

| Work | Owner and completion behavior |
|---|---|
| TLSN driver and prover | Shared actual spawn helper returns abort-on-drop handles; normal code awaits their results; the exchange tracker observes registered task exit. Error/drop requests abort rather than detaching owners. |
| MPC worker entry-points | Local `Session::new_with_worker_spawn` uses tracked blocking work. Executor shutdown requests stop; the tracker observes entry-point return, not destruction of Tokio's pooled OS threads. |
| Post-browser proof continuation | Forwarder retains an abort-on-drop task owner. It shares the same exchange context/deadline and cannot reopen a consumed forwarder. |
| Admitted artifact export and Result persistence | Tracked local IO retains its completion owner if the awaiting caller is cancelled. Already-admitted IO can drain; new work cannot start after observed stop. |
| Worker request/poll | Covered by the same outer absolute deadline plus existing HTTP/poll limits. A server job already submitted may continue remotely. |

The first **observed** cancel/deadline reason is immutable. A result finishing
after the deadline is rejected even if synchronous work delayed timer polling.
Success requires Result delivery, tracked cleanup and a final stop/deadline
check before `ResultReady`. Cleanup timeout yields `CleanupUnconfirmed`, not
success or reuse. Cancel/final success serialize on the same state lock.

Send intent is consumed before transport IO and again before prover write/
flush. Ambiguous writes, proof failures and late cancellation never retry or
fall back. Preparation failure may send zero requests; normal success tests
observe one send, not a universal exactly-once delivery promise.

Abort is cooperative: CPU/OS calls are not forcibly preempted; drop cannot
synchronously await all cleanup. Authentication/filesystem dependencies and
remote jobs are not certified as all-FD/all-thread terminated. Browser response
precedes proof by design and is not `ResultReady`. No process attestation follows.

## Runtime Config and Target Approval

The release bootstrap is the separately approved public tuple:

* `FUSOU_TLSN_RUNTIME_CONFIG_MANIFEST_URL`
* `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_KEY_ID`
* `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_PUBLIC_KEY_SPKI`

These are embedded release inputs, not arbitrary runtime environment authority.
`from_embedded` can accept a complete valid tuple; registration is not an
unconditional hardcoded APP refusal. However, the repository's
[Production signing registration](../FUSOU-TLSN-VERIFICATION-WORKER/scripts/tlsn-runtime-config-production-registration.mjs)
still reports signer provider NOT_CONFIGURED, independent signer pin/APP
root/manifest endpoint NOT_REGISTERED and publication disabled. No fake pin
or registration was added.

The v2 signed manifest binds the 15 Worker inputs, source/version/deployment
reference, authority/security artifacts and signed Result registry/root.
The APP independently fetches digest-addressed raw artifacts, verifies hashes,
signature/freshness, target subset and registry authorization, then persists
verified epoch/digest state to reject rollback and same-epoch equivocation.
Local time/state do not become trusted time or adversary-resistant storage.
Binding and Origin wrappers revalidate freshness and expected manifest hash
before their underlying calls.

Inventory contains 20 ordered canonical DNS targets on port 443. Approval is
the current schema-1, production, APPROVED, FUSOU_DEPLOYMENT_OPERATOR artifact:
it binds the exact inventory digest, approval timestamp and nonempty ordered
subset, rejecting fixture identities. Do not invent a separate detached
Approval signature or expiry field: its raw-byte authority binding comes from
the signed manifest/security set. Actual approved artifacts were not fetched.

### Runtime Config Freshness service path — current source state

| Stage | Current entry point | Status | Required external input / local evidence |
|---|---|---|---|
| APP bootstrap and startup | [`lib.rs`](../FUSOU-APP/src-tauri/src/lib.rs) registers `RuntimeConfigManager` and starts a refresh when TLSN is enabled; [`RuntimeConfigManager::refresh`](../FUSOU-APP/src-tauri/src/tlsn_runtime_config_runtime.rs) loads the embedded bootstrap tuple. | APP verifier and startup connection are implemented. The Production tuple remains `UNREGISTERED` in the current build. | Approved Manifest URL and root public-key pin must be supplied by a controlled APP release. No tuple was registered by this work. |
| APP Freshness request | [`tlsn_runtime_config_freshness.rs`](../FUSOU-APP/src-tauri/src/tlsn_runtime_config_freshness.rs) posts to `/tlsn/runtime-config/v2/freshness/v1`, then verifies the signed response before fetching the immutable Manifest and referenced artifacts. | Implemented; existing no-redirect, 2-second connect, 10-second request/deadline, and bounded-body checks remain. | No live endpoint response has been observed. |
| Freshness Gateway route | [`Freshness Gateway`](../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY/src/index.ts) validates the configured Manifest URL and same-origin audience, enforces shared request/response byte limits, validates the challenge through the shared domain contract, sends only its canonical validated form through an optional private Service Binding, and returns bounded response bytes unchanged. Each admitted request has one 7-second monotonic deadline and admission is capped at 16 in-flight requests per Worker isolate; overflow fails immediately with `503`. The Wrangler config explicitly enables incoming `Request.signal` for the unchanged `2026-11-06` compatibility date. Signer response bodies are owned from fetch resolution through EOF or confirmed cancellation; pending cleanup retains the slot, and unconfirmed cancellation/reader release permanently retains the slot for that isolate. | Source route implemented and fail-closed. Its Wrangler source has no public route or signer binding, so an unconfigured service returns `503`; no Production endpoint is active. Deadline, signal propagation, per-isolate admission, and local body cleanup behavior are tested; Cloudflare runtime disconnect propagation and a service-wide concurrency bound are not verified. | A reviewed route/domain and the approved private signer binding are not registered. Per-isolate admission is not a service-wide cap; no shared limiter was introduced. |
| Freshness signer and current-state authority | The selected protocol requires a separate signer that reads the current Release Journal, DO committed state/issue lease, R2 pointer/snapshot and Manifest signature. | **NOT_IMPLEMENTED / NOT_REGISTERED.** The current in-memory R2/Journal/DO and signing implementation under Worker `scripts/` remains explicitly test-only. No Production signer Worker or authority adapter was added. | Bootstrap-root delegations, non-exportable Freshness/Release Authority keys, independently administered append-only Journal, separate DO namespace, read-only R2 access and worker deployment identities all require approval and registration. |
| Manifest/artifact verification | APP [`verify_freshness_response`](../FUSOU-APP/src-tauri/src/tlsn_runtime_config_freshness.rs) and [`verify_runtime_config_manifest`](../FUSOU-APP/src-tauri/src/tlsn_runtime_config_manifest.rs) verify the challenge, signatures, Release Commit Record, Manifest and independent artifact pins. | **VERIFIED** locally against the exact bytes returned by the Gateway handler using synthetic keys and test-only authority state. The route test also checks the exact response body length/digest; APP Rust re-verifies the response, Manifest and all required artifacts. | This is synthetic local integration evidence only. No Production response, root delegation, Manifest or artifact was fetched. |
| Capture initialization | [`wrap_proxy.rs`](../FUSOU-APP/src-tauri/src/wrap_proxy.rs) refreshes Runtime Config, runs preflight, validates disclosure/health and installs the capture forwarder only after success. | Existing fail-closed connection remains. A failed/unregistered Freshness bootstrap leaves TLSN capture unavailable while ordinary proxying remains available. | A real first capture still requires the approved bootstrap, deployed Gateway/Signer/authority bindings, verified live response and the other existing Notary/Worker/device/trust inputs. |

The local Gateway integration injects the test-only authority explicitly; no
test adapter is imported or selected by the Gateway Worker source. It passes
the handler's exact response bytes to the APP Rust verifier. Node tests cover
an explicit `AbortController`, pre-aborted input, incomplete request and
signer-response bodies, a non-settling signer fetch, late resolve/reject,
admission overflow and retained slots, as well as redirect, missing binding,
invalid audience and oversized request/response rejection. This does not verify
Cloudflare's incoming disconnect event in a Workers runtime: that behavior is
configured by `enable_request_signal` but has not been runtime-tested locally
or in Production. The candidate `node-contract-tests` job now installs the
Linux build dependencies required by its APP Cargo integration test; Hosted CI
has not been run. These local results do not establish Production service
availability or capture readiness.

### Signer response-body cleanup hardening

The Gateway now creates one body owner immediately when a Signer `Response`
arrives, before checking whether the request has already disconnected or
expired. It reads a valid response to EOF, or cancels an unread/partially read
body through its one owned stream/reader path. The body is considered cleaned
only after EOF, or after cancellation resolves and an acquired reader releases
its lock. Invalid/oversized Content-Length rejection therefore cancels the
unread body rather than returning while leaving it unowned.

The 7-second HTTP response deadline remains independent of cleanup. A delayed
cancel can leave the operation pending under `ctx.waitUntil()` and its
per-isolate admission slot stays occupied until cleanup settles. A rejected
cancel or failed reader unlock cannot prove resource release; the request
returns its existing failure response but the slot is intentionally retained
for the remainder of that isolate's lifetime. This is fail-closed capacity
degradation, not a service-wide limit or a claim that the underlying resource
was reclaimed. Local handler tests cover late streaming responses after
disconnect/deadline, early malformed/oversized Content-Length cancellation,
deadline response while cancellation is unsettled, and admission behavior
before and after cleanup. They do not exercise Workers-runtime client
disconnect delivery.

Local verification on 2026-11-07: the Freshness/Production Result/evidence/
readiness Node group passed **104/104**, including the Gateway-to-APP test,
which asserts that the exact handler response is accepted by one APP Rust
verifier test. Runtime Config domain tests passed **6/6**; Gateway and
Verification Worker typechecks passed. Wrangler 4.135.0 type generation and
`deploy --dry-run` passed; the dry run reported no bindings. No local Workers
runtime disconnect test or Hosted CI run was performed.

Local verification for this cleanup change: the selected Gateway handler
regression set passed **11/11**; Gateway `tsc --noEmit` and Node syntax checking
passed. The existing Gateway-to-APP exact-byte integration passed **1/1**,
including the Rust APP verifier invocation with Rust 1.98.1, the committed
lockfile, and offline mode. Its selected `--lib --exact` test uses the
`freshness-gateway-integration-test` feature. The APP build script calls
`tauri_build::build()` and its configured resources are under
`src-tauri/resources/`; the `roaming/user/configs.toml` include is in the
`configs` crate's `#[cfg(test)]` module, which is not compiled as a dependency
unit-test target by this selection. The protected file was not read.
Hosted CI is **NOT_CHECKED**. These local synthetic tests do not establish
Workers-runtime disconnect behavior, Production Signer availability, or
Production acceptance; Stage A/B/C and Production acceptance remain
**BLOCKED**.

The selected route must already be approved before capture. The actual
identity still comes from Web PKI/TLSN Presentation verification and is matched
against Inventory/Approval. URLs, ports, IPs, wildcards, certificate fingerprints
and custom CA roots are not Production target identities.

### Local Workers runtime disconnect check — current follow-up

The real Gateway source is exercised through a local Miniflare HTTPS listener
and an explicitly test-only Service Binding Worker. A separate minimal signal
probe contains no Gateway, domain validation, or Signer. Local versions were
Node `v22.21.1`, Miniflare `5.20261104.0-beta`, workerd `1.20261104.1`, and
esbuild `0.28.2`; the candidate workflow pins Node `22.16.0`. The harness
binds only to `127.0.0.1` on runtime-assigned ports. It checks the Production
Gateway's `wrangler.toml` and passes its unchanged `2026-11-06` compatibility
date and `enable_request_signal` flag to every local Worker. The reserved
`.test` name is sent as Host/SNI without DNS.

The HTTP client explicitly owns its `ClientRequest`, Agent, TLS socket, and
underlying TCP socket. After test-Worker request-arrival observation, it
separately calls `net.Socket.destroy()` or
[`net.Socket.resetAndDestroy()`](https://nodejs.org/download/release/v22.16.0/docs/api/net.html#socketresetanddestroy).
Node documents the latter as sending a TCP RST; no packet capture independently
confirmed the wire packet. Ordinary `destroy()` produced no incoming
`Request.signal` event within the 7.5-second probe window via either the
Miniflare entry or direct Worker socket; its wire close type is unknown.
Explicit reset produced an incoming signal via
both paths.
The test accepts either a consistent `signal` or `watchdog` result for ordinary
`destroy()`; for `resetAndDestroy()`, an incoming signal and
`outcome="signal"` are mandatory. The ordinary-destroy result above records
that run only and is not a guarantee for other runtimes.
The runner is limited to 120 seconds; interruption or timeout signals its
isolated test process group, waits 5 seconds for runtime cleanup, then escalates
to `SIGKILL`. The supervisor removes its temporary root only after child exit.
Both signal paths were exercised (exit codes 130 and 143); the 120-second
timeout escalation was not run separately.

| Boundary | Result |
|---|---|
| Minimal probe: ordinary `destroy()` | **LOCAL_WORKERS_RUNTIME_VERIFIED** for the pinned local runtime only: no signal observed within 7.5 seconds through the Miniflare entry or direct socket. The wire close type is unknown. |
| Minimal probe: `resetAndDestroy()` | **LOCAL_WORKERS_RUNTIME_VERIFIED**: incoming `Request.signal` abort observed through both the normal entry and direct Worker socket. |
| Normal Gateway response | **LOCAL_WORKERS_RUNTIME_VERIFIED** for exact bytes only: actual Gateway response length and SHA-256 match the test Signer's whitespace/newline-containing bytes. No signature or APP acceptance is asserted. |
| Gateway-owned deadline | **LOCAL_WORKERS_RUNTIME_VERIFIED** for the 7-second `504`: the Service Binding request received the deadline abort, the test Signer observed it, `waitUntil` cleanup settled, and a later exact-byte request succeeded in the same Gateway isolate. This does not claim full 16-slot recovery. |
| Explicit reset during request-body read | **LOCAL_WORKERS_RUNTIME_VERIFIED**: incoming signal, body cancellation, reader release, and `waitUntil` settlement were observed; the Signer was not called. |
| Explicit reset while Signer headers were pending | **LOCAL_WORKERS_RUNTIME_VERIFIED**: incoming signal reached the Gateway's internal signal and Service Binding request, the Signer wait ended, and `waitUntil` settled. |
| Explicit reset while Signer body was being read | **UNVERIFIED** for signal propagation. The body read rejected before an incoming signal was observed; reader cancellation then rejected, the reader lock was released, the isolate admission slot was retained, and the handler returned `502`. No Service Binding signal, Signer cancellation, or test-Signer pull settlement was observed. `waitUntil` was absent because the read-error operation completed as `502`, not because the test assumed cleanup had settled. |

The prior expectation that every socket close would produce an incoming
`Request.signal` was incorrect for the chosen ordinary `destroy()` operation;
the minimal probe now distinguishes that from explicit TCP reset. The
Signer-body observation is a separate order: read rejection, failed cancel,
reader release, slot-retention log, then handler response. The Gateway's
fail-closed slot behavior is confirmed; cleanup of the test Signer's pending
pull is not. The test now allows signal-first or read-error-first outcomes,
requires `waitUntil` only for the interrupted response path, and records the
actual body/cancel/slot events. The exact lower-layer cause (workerd,
Miniflare listener, or Service Binding stream cancellation) remains unknown;
the result does not establish a Production defect or guarantee. No Gateway
Production code or trust boundary was weakened.

Reproduce with
`pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY run test:runtime`.
The required candidate-workflow step invokes this command without skip or
continue-on-error. The selected **11/11 Gateway handler regressions** are
**NODE_UNIT_VERIFIED**; Node `AbortController` tests do not substitute for the
real HTTP cases. No APP Cargo target was selected or run, and no APP Rust
source was changed. Gateway source is **SOURCE_IMPLEMENTED**. Hosted CI is
**NOT_CHECKED**; `HOSTED_CI_VERIFIED` and `PRODUCTION_VERIFIED` are not
established. Production Signer/Journal registration, real service execution,
Stage A/B/C, and Production acceptance remain **BLOCKED**.

## APP to services: source exists, execution not checked

| Boundary | Current source and contract | Real condition still required |
|---|---|---|
| APP to Notary | [Real transport](../FUSOU-PROXY/proxy-https/src/real_tlsn.rs) connects to configured host/port, runs the TLSN Session/MPC, sends the bincode Attestation request, bounds the returned bytes and validates the response before Presentation construction. | Approved compatible Notary service/key, protocol/runtime compatibility, reachability and real evidence. No Notary service was contacted. |
| APP to Session Authority | [Worker](../FUSOU-TLSN-VERIFICATION-WORKER/src/index.ts) has `/attestation/session`: bearer/device authentication, canonical-user/device-owner equality, binding issue and signed Session receipt. APP verifies the receipt and uses the binding/device challenge. | Intended deployment, authority registry/root, authenticated user and registered non-revoked device. |
| External device authentication | Worker forwards bearer and device nonce/signature to configured `deviceAuthUrl` with redirects rejected, then validates returned user/device and propagates replay/revocation/ownership failures. Production configuration uses `TLSN_CANDIDATE_DEVICE_AUTH_URL`. | Matching endpoint implementation, operator and live contract remain UNKNOWN in the bounded current source trace. WEB refresh/revoke and `user_devices` code are not substitutes for that handler. |
| APP to verification Worker | `/verify/tlsn`, sparse/status/retry handlers and job state exist. APP posts exact Presentation/session/device proof and polls async jobs. | Actual active version/deployment, approved Result/Notary registries and WASM provenance, connectivity and live failure behavior. |
| Result generation/archive | Worker derives observed identity from Presentation, matches approval/profile, prepares/signs inner Result, serializes outer response once and binds execution receipt to exact bytes. [Archive code](../FUSOU-TLSN-VERIFICATION-WORKER/src/result_archive.ts) performs length/hash/readback checks before authority commit and reports cleanup failures. | Actual storage bindings/permissions, exact readback/retrieval, service execution and retention. Source is not evidence that these ran. |

Unsigned health/configuration observations cannot prove the running source or
remote process image. Approved references/public pins and external deployment
evidence remain distinct. No credential, device key, actual endpoint secret or
registered evidence was read/created by this work.

## Result, candidate export and independent evidence

The real backend checks signature/registry and strict Complete v2 or Sparse v3
before admission. The shared acceptance/cache function then requires exact
Presentation hash, approved expected DNS identity, current session/binding/
nonce, user/device/challenge and captured transcript sizes. Complete checks
both captured full hashes; Sparse does not invent full transcript hashes.
Both Production authority digests must match the verified manifest. Generic
null-authority fixtures cannot accept non-null Production Results. Mismatch
rejects before cache insertion or `VerifiedTlsnEvidence`; duplicate insertion
cannot replace an unconsumed operation. Signing domains/bytes are unchanged.

The candidate sink writes raw Presentation and unverified metadata into private
create-only output. The remote Result signer preserves `result-exact.bin`,
compact canonical inner Result, receipt bytes/header, session/consume/device material
and inventory; filesystem Result delivery is a separate JSON output. Pretty
JSON is not the authoritative exact response-byte source. These files remain
unapproved candidates, not an automatically finalized Evidence Bundle.

The new operator caller is the existing offline CLI's paired
`--finalize-candidate PATH --output NEW_DIRECTORY` path. Its implementation is
[finalization](src/evidence_bundle/finalization.rs), not an automatic APP
callback. It takes the existing Production manifest and external material via
`--bundle`; the five APP-owned roles are loaded from the candidate instead of
requiring manually copied duplicates. Their descriptor hashes/lengths must
already match. Other required artifacts/predicates are not fabricated.
All candidate sidecars are preserved separately under `candidate/`.

The previous pretty inner export was incompatible with the independent
canonical Result parser. New APP exports are compact; exact outer
`result-exact.bin` is unchanged. Old pretty exports are not silently rewritten.
Candidate-write cleanup errors are now returned explicitly rather than ignored.

The [offline CLI](src/bin/verify_fusou_tlsn_evidence.rs) still supports legacy
path arguments or explicit `--path-mode`. Its external inputs include bundle,
evidence signer root, Notary/Session/Binding registries and authority roots,
canonical user/device/public key, server identity, Inventory/Approval, profile
digests, verifier key ID and Web PKI trust-anchor DER. Trust-anchor material is
not target identity or permission to substitute a synthetic/custom CA.
The formal `--fd-abi-v1` registration gate remains closed; it is not a
prerequisite for the existing path-mode testplay verification route.

[Evidence verification](src/evidence_bundle.rs) checks artifact path/length/
hash, externally supplied registry/root equality, signatures/receipts, actual
Presentation semantics and observed target, mandatory Production authority
pair, exact Presentation binding and independently transcript-derived Result
contents, plus session/device/consume/replay. This independent derivation is
not replaced by the APP signature/context check. Real evidence acquisition,
Production archive retrieval, and independent verification of a real
finalized Bundle remain **NOT EXECUTED**. Local Rust fixtures, collector mock
responses, and the WEB handler with ephemeral PostgreSQL are separate local
contract tests, not Production evidence.

## Evidence finalization and delivery contract

The actual source chain is:

1. APP runtime/verified Runtime Config builds the Proxy dependencies.
2. Per-request capture admission calls the production forwarder only when a
   prepared binding and local capture capacity are available; Prover-owned
   TLS/MPC creates the actual Presentation, then the deferred proof invokes Worker
   verification. Browser response completion is earlier, not evidence completion.
3. Worker verifies/signs the inner Complete v2 or Sparse v3 Result. In the
   Production-inventory path it PUTs and readbacks exact Presentation and outer
   Result, verifies length/hash/generation, then commits the consumed binding,
   exact Result and optional execution receipt/catalog in the authority transaction.
4. APP Result admission verifies signature, current exchange and authority pair.
   `RemoteWorkerResultSigner::sign` calls the private candidate writer.
   `FilesystemResultDelivery::deliver` is separate local JSON delivery, not R2 success.
5. After separately authorized capture and material collection, a human operator
   invokes `run` in the existing CLI, then `finalize_candidate`, then
   `verify_loaded_bundle`, then local publication. Candidate-to-finalizer
   handoff for eleven roles is connected; the finalizer can derive the
   semantic role offline after successful verification of its inputs. There is
   no APP automatic invocation. Replay collection is an explicit offline
   operation with local mock/authority-handler tests only; the six independent
   external roles and any real Production replay response remain uncollected.
6. Only a successful ordinary strict independent verifier call permits local publication.
   New output is exclusive/private; artifact/report writes are create-only,
   synced and read back. The complete manifest is published last with atomic
   create-if-absent hard-link semantics. Existing output is never reused,
   overwritten or removed. Filesystems without the required operations fail
   closed. This is local filesystem handoff, not remote retention verification.
7. Later independent verification reads the finalized directory with the same
   externally approved roots/pins. A saved local report is not trusted instead
   of re-verification. Missing inputs or any partial failure never produce a
   successful return; failed new-output cleanup is explicitly reported.

Finalizer reads are capped at 32 MiB/file and 256 MiB cumulative input, before
read-all allocation, with a bounded read sentinel as well. This is not a
formal shared memory/resource issuer. Production Bundle schema is unchanged:
scope `tlsn-production-evidence`, schema 1, capture PASS, verification VERIFIED,
production provenance, but overall/Production/P0-05 statuses remain BLOCKED.
The 14 evidence requirements, semantic/device predicates, timestamps and trust
graph remain mandatory; proxy process provenance can remain UNVERIFIED.

### Required artifact / binding matrix

All 19 roles below are mandatory for the existing independent verifier.
Output stores them under `artifacts/<role>.bin`; descriptor length/SHA-256 and
production provenance apply to every role. External means separately acquired
real material, not values generated from a candidate declaration.

| Role | Generator / retained input | Representation and binding | Independent trust / verification | Current connection |
|---|---|---|---|---|
| `presentation` | APP prover; candidate `presentation.bin` | Exact raw Presentation bytes; candidate/session/request context in metadata | Notary publication, externally pinned Web PKI DER, observed DNS identity and transcript verification | `AVAILABLE_AND_CONNECTED`; real capture UNVERIFIED |
| `result` | Worker signer; candidate compact `result.json` | Contract-defined inner Result; V2/V3 binds exact Presentation and Production authority digest pair | Registry/root/signature checks and independent Result derivation | `AVAILABLE_AND_CONNECTED`; real Result UNVERIFIED |
| `result_registry` | Verified Runtime Config; candidate `runtime-result-registry.json` | Exact raw bytes from verified manifest input; candidate hash/length checked | Signed envelope and external evidence-root pin | `AVAILABLE_AND_CONNECTED`; real publication not checked |
| `result_registry_envelope` | Verified Runtime Config; candidate `runtime-result-registry-envelope.json` | Exact raw envelope bytes | Signature checked against external evidence-root ID/SPKI and exact registry digest | `AVAILABLE_AND_CONNECTED`; real root registration not checked |
| `notary_registry` | Approved Notary publication; supplied separately | Exact raw registry bytes; key ID must match Presentation Notary key | External byte pin and actual Notary signature | `EXTERNAL_INPUT_REQUIRED` |
| `health` | APP fetches Worker `/health` once during proxy initialization and validates it against independently configured identity/version/Result registry pins; exact body is kept in an immutable capture snapshot and candidate `worker-health.json` | Exact response body bytes, bounded to 1 MiB; candidate manifest records length/SHA-256; no reserialization | APP validation is not a signature; finalizer hands the bytes to the existing verifier, which cross-checks Result and external registry identities/hashes | `AVAILABLE_AND_CONNECTED` |
| `session` | Worker Session Authority; candidate `session.json` | Signed Session receipt binds user/device/nonce/session/binding/challenge/times | External Session registry/key and signature/context verification | `AVAILABLE_AND_CONNECTED`; real issuance UNVERIFIED |
| `authenticated_user` | Supabase authenticated-user service; no authoritative role file retained | Contract-defined user observation tied to Session/Result | Independently pinned canonical user | `EXTERNAL_INPUT_REQUIRED` |
| `device_identity` | WEB `user_devices`; local APP record is `UNVERIFIED` | Owner/key/non-revoked observation tied to user/device/session | Independent user/device/key pins plus proof/receipts | `EXTERNAL_INPUT_REQUIRED` |
| `device_authentication` | APP device signature and Worker Session issuance; candidate `device-authentication.json` | Captured request/acceptance projection bound to signed Session receipt | Device signature, external device key, and signed Session/context | `AVAILABLE_AND_CONNECTED`; not APP process authority |
| `possession_proof` | Registered device; candidate `possession-proof.json` | Framed message digest/signature bound to session/device/binding/challenge | External device-key pin and Ed25519 verification | `AVAILABLE_AND_CONNECTED` |
| `consume_receipt` | Worker Binding Authority; candidate `consume-receipt.json` | Signed receipt binds subject/session/binding/nonce/Presentation hash/use time | External Binding registry/key, signature and context | `AVAILABLE_AND_CONNECTED`; real issuance UNVERIFIED |
| `replay` | Explicit offline collector reads successful candidate proof and uses WEB's authenticated read-only observation mode; not an APP candidate artifact | Exact HTTP 409 body bytes, length and SHA-256, stored-row proof/context projection and consume-receipt Presentation ID | Rust verifier checks body/projection, exact proof digest, user/device/session/binding/challenge and Presentation linkage; observation remains unsigned | `SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED; REAL_OBSERVATION_NOT_CHECKED` |
| `session_authority_registry` | Approved Session authority publisher; raw file not in Runtime Config materials | Exact raw JSON registry bytes | Independent CLI byte pin and historical key validity | `EXTERNAL_INPUT_REQUIRED` |
| `binding_authority_registry` | Approved Binding authority publisher; raw file not in Runtime Config materials | Exact raw JSON registry bytes | Independent CLI byte pin and key/receipt verification | `EXTERNAL_INPUT_REQUIRED` |
| `capture_metadata` | APP `FilesystemPresentationArtifactSink`; candidate `metadata.json` | Exact canonical JSON bytes include Presentation hash, capture ID/profile and unverified proxy provenance | Existing predicates and trust graph; proxy process authority remains unverified | `AVAILABLE_AND_CONNECTED` |
| `semantic_verification` | Offline `finalize_candidate`; not an APP candidate artifact | Existing report contract derived from exact Presentation and Result facts produced by the shared independent verification core | Report generation follows successful independent checks; ordinary strict verification still requires all 19 roles before publication. Provenance/time fields are not execution authority or external time proof. | `AVAILABLE_AND_CONNECTED` |
| `trust_root` | Independently approved Web PKI owner; raw DER supplied separately | Exact DER bytes used as TLS trust anchor | External byte pin and actual Presentation chain verification | `EXTERNAL_INPUT_REQUIRED` |
| `subject` | Finalizer derives from strict candidate Result parsing | Hash projection of canonical user/device/session/member/binding | Existing verifier rechecks values against independently verified Result | `AVAILABLE_AND_CONNECTED`; not identity authority |

Origin Inventory and Target Approval are independently supplied raw CLI inputs,
not new manifest artifact roles. Both digests are mandatory together in
Production Result, and checked against these exact inputs and the hostname
actually observed from Presentation. Supplied target selection alone has no authority.
Manifest provenance/version/status/times and all graph/evidence relationships
are checked by the existing verifier, not supplied as bypass booleans.

### Exact outer Result, execution receipt and archive limits

`result` in the existing Bundle schema is the canonical **inner** signed Result,
not the outer HTTP response. The finalizer also checks raw outer JSON agrees
with captured inner Result/consume receipt/replay digest and parsed response;
preserves raw outer/header/receipt bytes; and checks local digest/length and
header encoding. These are consistency checks, **not an independent signature
verification or archive-authority proof for the outer response/execution receipt**.
The saved report retains the existing Bundle verifier's scope only.

The source execution-receipt signer is explicitly Canary-scoped and guarded by
`canaryVerifierExecution`; a Production receipt producer/verification contract
was not established. The existing candidate status is INCOMPLETE when receipt
bytes are missing, and this finalizer rejects it. It does not mint a Production
receipt, reinterpret a Canary receipt as Production, or treat local hashes as
independently authorized bytes. Resolving this code/contract gap requires the
responsible verifier/evidence authority, not a random key or relaxed assertion.

The existing [archive catalog](../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-catalog.mjs)
connects exact consumed binding/job/attempt/subject to object keys, versions,
lengths and hashes. The [archive HTTP handler](../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-http.mjs)
is read-only, OIDC/grant/policy constrained; it is not a full-Bundle upload API.
The [release collector](../../scripts/release-evidence-producer.mjs) and
[archive job](../../scripts/release-archive-job.mjs) require an independently
eligible main release/workflow context, not a local APP candidate. The existing
[delivery policy](../../scripts/evidence-delivery-policy.mjs) is a helper with
a trusted-verifier interface, not a connected APP collector. No new caller
claims its mock authorization is real authority.
Remote Bundle delivery, permanence/retention and an independently verifiable
full-Bundle delivery receipt remain UNVERIFIED / NOT_IMPLEMENTED where absent.
The finalizer does not claim `archive_success` or publication authorization.

## Worker / Session / WEB service contract

The audit inventoried tracked source across APP/Proxy, `fusou-auth`, Worker,
WEB routes/pages and SQL migrations, including source filenames for Edge
Functions. No matching tracked device-proof/tlsn-device-proof handler was found.
This is **NOT_IMPLEMENTED in tracked source**, not evidence that an unknown
external deployment does or does not run one.

* APP `AuthManager` fetches the configured
  `anonymous_sync_v2_challenge_endpoint` with `device_id`, then calls the
  Runtime-Config-pinned Worker's `/attestation/session` using its authenticated
  bearer and `{device_id, nonce, sig}`. It does not directly call a fictional
  TLSN device-auth URL. Nonce signing/registered-key handling stays unchanged.
* Worker validates bearer with Supabase `/auth/v1/user`, rejects anonymous
  subjects, then calls the configured device-auth endpoint without redirect
  following. Production config requires the allowlisted HTTPS path
  `/api/auth/anonymous-sync/v2/device-proof`. Success must be exactly
  `{authenticated:true, canonical_user_id:UUID, device_id:UUID}`, matching
  both bearer subject and requested device.
* Worker possession authentication requires the separately configured
  `/api/auth/anonymous-sync/v2/tlsn-device-proof` endpoint, the existing framed
  device/session/binding/challenge signature, and canonical replay digest.
  Success extends the auth response with `replay_digest_hex`. A matching
  previously recorded operation digest can support the existing authority's
  same-operation replay handling; it does not authorize an unknown operation.
* Error contracts remain 403 owner mismatch; 409 revoked, nonce already used
  or proof replayed as appropriate; 401 invalid/expired nonce/signature; 5xx,
  redirect or transport failure unavailable. No refresh fallback is added.
* Intended data/service responsibility is the WEB device-ownership service and
  its Supabase administrator, since WEB/SQL own `user_devices`,
  `user_member_map` and atomic nonce consumption. An appointed human endpoint
  owner, approved enrollment policy, implementation, deployed URL/version and
  credential configuration remain unregistered/NOT_CHECKED, not inferred.
* Existing WEB `/auth/anonymous-sync/v2` register/challenge/refresh/revoke and
  authenticated device listing/deletion are mounted in the real server.
  Registration resolves member/public/canonical mapping; the SQL registration
  RPC serializes/quota-limits it and rejects revoked rows. Ordinary initial
  registration is not itself a non-anonymous bearer-owner/enrollment proof.
  Refresh checks registered key/nonce/member mapping and returns a dataset
  token; it is not the Worker's required auth response. Device-signed revoke
  checks the same canonical owner; web deletion verifies bearer/ownership.
* Challenge freshness uses the existing signed challenge; nonce consumption has
  a database `(device_id, nonce)` uniqueness boundary and fails when the table
  is unavailable. Refresh can return its durably saved response for an identical
  retry. These contracts do not implement either missing TLSN proof API.
* Worker holds distinct Session and Binding authority signing APIs/keys/
  registries. Session receipt signs auth nonce and exact identity/binding/time;
  consume receipt signs exact Presentation identity and consumption. The
  independent verifier pins both registries byte-for-byte and both authority
  public keys; no private key is exported to the bundle.
* Binding authority transactions fence user/device/session/job/attempt/lease.
  Exact repeated commits can be idempotent only with matching stored bytes,
  receipt and catalog; stale/foreign attempts reject. Status reads retrieve the
  authoritative exact Result; `/verify/tlsn/retry` is explicitly disabled.
  This is not permission to resend an origin request.

The missing service contract must implement bearer-to-row owner checks,
revocation, registered public-key verification, challenge expiry and atomic
single consumption, with the exact existing response/error contracts and
separately approved enrollment rules. No endpoint, secret or owner was invented.

## Ingress, deadlines, single-use and cleanup

Browser request body collection occurs **before** the TLSN absolute exchange
deadline. In the default Hudsucker path, only a matching request with a ready
binding first acquires per-request capture admission and a slot from the
[TLSN ingress collector](../FUSOU-PROXY/proxy-https/src/request_ingress.rs).
Selection additionally requires one bounded Content-Length no greater than
the 128 KiB TLSN sent-data ceiling, and the complete serialized request has
that same 128 KiB ceiling. The ingress collector provides a separate 1 MiB
body cap, 10 s idle timeout, 30 s absolute completion timeout and eight
concurrent reservations. Declared lower bounds and each streamed chunk are
checked; progress does not reset completion. These limits apply to selected
TLSN capture, not to non-target or not-ready requests sent through the ordinary
proxy, and are not whole-process memory bounds.

If capture is unavailable, the target body has an unsupported/unbounded
Content-Length, another request owns admission, or TLSN ingress capacity is
unavailable, the untouched body follows the ordinary proxy path. Once selected
body collection starts, an overflow, timeout or read error may have consumed
the stream; the request then fails closed and is not retried upstream. Drop
discards the temporary buffer and releases local admission, but does not prove
external FD/job cleanup. The optional Rama path has its own selected-body
timeout and also routes requests that are not admitted to the ordinary proxy.
Ordinary request buffering/logging and remote service budgets are not bounded
by the TLSN collector.

The existing three mandatory exchange/cleanup/Notary inputs still have no
defaults. Their canonical-positive/range checks remain. The absolute exchange
deadline starts after a prepared binding is claimed and covers the origin
exchange and proof/Worker/Result pipeline; it does not cover background Runtime
Config, health or Session/Binding prewarm, which use their own bounded calls and
retry schedule. Cleanup uses its separate wait budget. Notary reads use
`take(max_bytes + 1)` before deserialize, not an unbounded attestation allocation.
Local tracked cleanup must complete before `ResultReady`; no cleanup-unknown
operation is promoted or its single-use state reopened. Remote jobs can continue
after local cancellation. Immutable stop reason, current-exchange admission,
non-overwriting store and single-use ownership prevent late data becoming a
new operation's successful Result; this is not remote-job cancellation proof.

Single-use means FUSOU does not resend after send intent:
normal completion has one logical request, pre-send rejection can have zero,
and ambiguous write failure leaves Game Server receipt **UNKNOWN**. No retry
can repair that uncertainty. Neither browser success nor a local callback
settlement establishes completed proof, durable archive, or Production acceptance.

## Historical local validation before this finalization audit

All Cargo commands used the actual checked-in manifests/locks with
`--locked --offline --target x86_64-unknown-linux-gnu`, Rust 1.98.1, a sanitized
environment/private HOME/CARGO_HOME/TMPDIR and separate APP/proxy targets.
Existing dependency caches were used without downloads; the MPZ checkout was
privately copied because its build script writes generated source data.

| Check | Result | Scope |
|---|---|---|
| APP `check --package app --features tlsn-production --lib --bins --jobs 2` | PASS, exit 0 | Actual APP graph; not standalone proxy substitution, release packaging or execution. |
| Proxy selected lifecycle/experimental/task/production/Result tests | 67 PASS, 0 failed/ignored, exit 0 | Lifecycle 7, experimental 15, production 22, real task 10, Result binding 8, signature/registry 5. Synthetic async/IO, actual shared spawn/accept helpers and local Session executor lifecycle without TLSN protocol execution. |
| APP selected preflight/manifest/manager/transport-guard tests | 55 PASS, 0 failed, 1 pre-existing ignored, exit 0 | Preflight 24 plus one ignored, manifest 19, manager 5, transport guard 7. Local/fake contracts and actual APP library test compilation; external roundtrip deliberately not invoked. No new skip was added. |
| Node pre-capture/temporary-file launcher tests | 34 PASS, 0 failed/skipped, exit 0 | Synthetic report/environment and safe temporary-file tests; not actual APP launcher CLI. |
| Four changed JavaScript files, `node --check` | PASS, exit 0 | Source and test files. |
| Exact changed Rust modules, `rustfmt --check` | PASS with their own editions | APP/proxy edition 2021; local TLSN Session edition 2024. Stable rustfmt reports unsupported upstream nightly-option warnings. |
| Ordinary proxy, no defaults plus `kc-api-epoch-20250627` | PASS, exit 0 | Non-TLSN feature behavior retained. |
| Scoped whitespace, reviewed/staged/committed comparisons and normal hook | PASS for the two implementation commits above | Static hook test-gap candidates are not coverage completeness or runtime evidence. |

Recorded invocations below use `ROOT` for the repository root and `GATE` for
the isolated local validation directory. The retained `run-cargo.sh` invokes
Cargo in the sanitized environment described above; these are not instructions
to run the real APP. Reconstruct the approved offline cache/runner before
repeating them.

```sh
sh "$GATE/run-cargo.sh" check --manifest-path "$ROOT/packages/FUSOU-APP/src-tauri/Cargo.toml" --package app --features tlsn-production --locked --offline --target x86_64-unknown-linux-gnu --lib --bins --jobs 2
sh "$GATE/run-cargo.sh" test --manifest-path "$ROOT/packages/FUSOU-PROXY/proxy-https/Cargo.toml" --features alpha15-tlsn --locked --offline --target x86_64-unknown-linux-gnu --target-dir "$GATE/target-proxy" --lib --jobs 2 -- exchange_lifecycle::tests experimental_tlsn::tests real_tlsn::task_tests production_tlsn::tests real_tlsn::tests::result_binding_tests real_tlsn::tests::result_signature_verifier
sh "$GATE/run-cargo.sh" test --manifest-path "$ROOT/packages/FUSOU-APP/src-tauri/Cargo.toml" --package app --features tlsn-production --locked --offline --target x86_64-unknown-linux-gnu --lib --jobs 2 -- tlsn_preflight::tests tlsn_runtime_config_manifest::tests tlsn_runtime_config_runtime::tests wrap_proxy::runtime_config_transport_gate_tests
sh "$GATE/run-cargo.sh" check --manifest-path "$ROOT/packages/FUSOU-PROXY/proxy-https/Cargo.toml" --no-default-features --features kc-api-epoch-20250627 --locked --offline --target x86_64-unknown-linux-gnu --target-dir "$GATE/target-proxy" --lib --jobs 2
sh "$GATE/run-cargo.sh" metadata --manifest-path "$ROOT/packages/FUSOU-APP/src-tauri/Cargo.toml" --features tlsn-production --locked --offline --filter-platform x86_64-unknown-linux-gnu --format-version 1
node --test "$ROOT/packages/FUSOU-APP/scripts/testplay-pre-capture-readiness.test.mjs" "$ROOT/packages/FUSOU-APP/scripts/testplay-verify.test.mjs"
node --check "$ROOT/packages/FUSOU-APP/scripts/testplay-pre-capture-readiness.mjs"
node --check "$ROOT/packages/FUSOU-APP/scripts/testplay-pre-capture-readiness.test.mjs"
node --check "$ROOT/packages/FUSOU-APP/scripts/testplay-verify.mjs"
node --check "$ROOT/packages/FUSOU-APP/scripts/testplay-verify.test.mjs"
```

Only the selected tests were run. Do not replace these with workspace/all-
package testing: compiling the `configs` test harness includes protected
configuration, and unrelated ignored roundtrip tests require separate authority.

Earlier failed attempts were not hidden: an APP method-placement syntax error,
test helper braces/imports, new fixture borrow errors, wrong workspace package
selection and missing mandatory epoch feature were corrected. A uniform
edition-2021 formatter check reported TLSN import ordering; the crate declares
edition 2024 and its matching check passes without rewriting upstream style.
The current appropriate commands pass. These failures did not justify assertion weakening,
new ignored tests, fake Production inputs or network dependency acquisition.
No protected configuration, real launcher/evidence verifier, external service,
privileged host operation, deployment or publication was used.

## Historical finalization audit validation

The new runner was isolated under the session's `evidence-finalization-gate`,
using Rust 1.98.1 GNU, `env -i`, private HOME/TMPDIR/CARGO_HOME, separate
APP/proxy/verifier targets, and committed lockfiles. Only existing local caches
were restored after an offline missing-dependency failure; MPZ was privately
copied. No dependencies were downloaded. No actual evidence, GUI APP,
Notary/game session, device registration or actual verifier CLI was executed.

| Suite / command scope | Current result |
|---|---|
| Actual APP `check --features tlsn-production --locked --offline --lib --bins` | PASS, exit 0; existing warnings remain |
| APP library preflight / manifest / runtime manager / wrapper gates | 55 PASS, 0 FAIL, 1 pre-existing ignored external-roundtrip test, exit 0 |
| Proxy combined selected suites, `alpha15-tlsn` | 78 PASS, 0 FAIL/ignored, exit 0: lifecycle 7, experimental 15, production 22, real-task 10, Result binding 8, signature/canonical export 6, ingress 5, request routing/body failure 4, candidate export 1 |
| Finalizer input/state/IO and relative-output parent sync | 13 PASS, 0 FAIL/ignored, exit 0; no fake finalization success or real positive-evidence run |
| Existing Bundle schema/acquisition/signature/receipt trust-edge tests | 24 PASS, 0 FAIL/ignored, exit 0; fixed synthetic vectors only |
| Existing CLI parsing / finalizer flags / closed FD gate | 5 PASS, 0 FAIL/ignored, exit 0; not actual evidence execution |
| Node APP helper/readiness 34 + delivery policy 5 + archive catalog 41 | 80 PASS, 0 FAIL/SKIP, exit 0; in-memory/temporary-file tests, not service/archive operations |
| Ordinary proxy `--no-default-features --features kc-api-epoch-20250627 --lib` | PASS, exit 0 |
| New Rust modules, edition-2021 formatter check | PASS, exit 0 |
| Required README/readiness/runbook local links | 95 existing targets checked, exit 0; four stale deployment/builder links corrected to current contracts, without inventing removed commands |

Full current invocations, with `ROOT` the repository and `GATE` the new isolated
directory, are below. The current runner's first argument selects the actual
working directory (`app`, `proxy` or `verifier`); it supplies the sanitized
environment described above. It is not the previous task's runner.

```sh
ROOT=/home/ogu-h/Documents/GitHub/FUSOU
GATE=/home/ogu-h/.copilot/session-state/641fd5f4-19dd-4ad5-a248-79cd863d59da/files/evidence-finalization-gate
sh "$GATE/run-cargo.sh" app check --features tlsn-production --locked --offline --lib --bins
sh "$GATE/run-cargo.sh" app test --features tlsn-production --locked --offline --lib -- tlsn_preflight::tests tlsn_runtime_config_manifest::tests tlsn_runtime_config_runtime::tests wrap_proxy::runtime_config_transport_gate_tests
sh "$GATE/run-cargo.sh" proxy test --locked --offline --features alpha15-tlsn --lib -- request_ingress::tests proxy_server_https::tests::ingress_ proxy_server_https::tests::uncollectable_tlsn_request_is_not_sent_or_forwarded_to_production real_tlsn::tests::candidate_bundle_preserves_exact_response_and_receipt_without_overwrite real_tlsn::tests::result_signature_verifier_export_bytes_are_canonical exchange_lifecycle::tests experimental_tlsn::tests real_tlsn::task_tests production_tlsn::tests real_tlsn::tests::result_binding_tests real_tlsn::tests::result_signature_verifier
sh "$GATE/run-cargo.sh" verifier test --locked --offline --lib evidence_bundle::finalization::tests
sh "$GATE/run-cargo.sh" verifier test --locked --offline --lib evidence_bundle::tests
sh "$GATE/run-cargo.sh" verifier test --locked --offline --lib -- evidence_bundle::finalization::tests evidence_bundle::tests
sh "$GATE/run-cargo.sh" verifier test --locked --offline --bin verify_fusou_tlsn_evidence
sh "$GATE/run-cargo.sh" verifier check --locked --offline --lib --bins
sh "$GATE/run-cargo.sh" proxy check --locked --offline --no-default-features --features kc-api-epoch-20250627 --lib
sh "$GATE/run-cargo.sh" proxy test --locked --offline --features alpha15-tlsn --lib request_ingress::tests
/home/ogu-h/.rustup/toolchains/1.98.1-x86_64-unknown-linux-gnu/bin/rustfmt --check --edition 2021 "$ROOT/packages/FUSOU-PROXY/proxy-https/src/request_ingress.rs" "$ROOT/packages/FUSOU-TLSN-VERIFIER/src/evidence_bundle/finalization.rs"
cd "$ROOT"
node --test scripts/evidence-delivery-policy.test.mjs scripts/release-archive-catalog.test.mjs packages/FUSOU-APP/scripts/testplay-pre-capture-readiness.test.mjs packages/FUSOU-APP/scripts/testplay-verify.test.mjs
```

Non-successful/intermediate commands were not hidden:

* The first isolated verifier checks exited 101 for missing `nix` in an empty
  private cache, then a misplaced registry link; existing caches/link correction
  resolved this offline.
* The initial finalizer run was 11 PASS / 1 FAIL because a new test expected
  the wrong existing structured rejection edge. It now asserts the exact
  `artifact_manifest` rejection and message; no verifier check was weakened.
* The first proxy attempts found a new `BytesMut` import and two test-body
  constructor mistakes, corrected using existing re-exports/`Full`.
* The attempted `synthetic-tlsn` test build also found a pre-existing ignored
  roundtrip test calling `.collect()` on an already-buffered `Bytes` response.
  That unrelated opt-in test was not changed or run. Validation uses the actual
  APP's `alpha15-tlsn` feature; the synthetic-feature build remains a known
  pre-existing failure, not a PASS.
* An initial Node invocation used two nonexistent `-test.mjs` filenames; Node
  selected only the two real root suites (46 PASS). The corrected existing
  `.test.mjs` inputs above ran all four files (80 PASS). The 46-run is not
  represented as APP helper validation.
* OIDC HTTP tests that generate fresh RSA keypairs were not run under this
  task's no-key-generation constraint. Existing catalog/delivery fake tests are
  not live OIDC, archive retention, or TLSN proof evidence.

## Human next operations (not performed here)

| What the responsible human supplies/approves | Where / why | Completion evidence |
|---|---|---|
| Exact local TLSN patch set, profile/testplay scope and stop conditions | Protocol/security/license/release review; settle applicable P0-01/P0-10 decisions without silently waiving them. | Named approval record covering current source, not an upstream revision string alone. |
| Public bootstrap tuple and authorized manifest signing/publication arrangement | Controlled APP release build plus Runtime Config signing/endpoint owners; establish independent roots, not self-reported candidate values. | Approved public pin provenance, matching compiled handoff, fresh signature/raw-artifact checks and explicit registration review. Do not paste private keys here. |
| Real canonical hostname, Inventory and Approval | Deployment operator and APP selected route; constrain the intended Game Server. | Signed manifest/security-set raw digest bindings, valid ordered approval subset; later observed Presentation identity match. |
| Exchange/cleanup milliseconds and maximum Notary bytes | APP operator's explicit local limits; bound this attempt without inventing formal shared resource policy. | Required preflight checks pass with recorded public operational settings; no fixture defaults. |
| Matching proof APIs and approved enrollment/ownership policy | WEB/device service and Supabase owners, then Worker/Session owners; implement both fixed proof paths and nonce/proof replay contracts before claiming CODE_READY. | Reviewed code/tests, appointed owner and deployment/API compatibility; refresh/revoke are not substitutes. |
| Actual service/deployment references, trusted registries, authenticated user/device | Worker/Notary/Session/device/storage operators; verify compatible services and ownership/revocation contract. | Separately authorized live connectivity/negative checks and approved version/provenance evidence; no secrets printed. |
| Clean approved candidate build and permission for actual gameplay | Release/gameplay operator; current audit did not run scripts that touch protected configuration. | Exact build/config reference match, runtime verified gates, human permission and scoped private capture output. |
| Production receipt contract and all 19-role real material | Verifier/evidence authority and collector owner; resolve incomplete candidate receipt status and source the actual owner/replay/semantic/capture observations. | Approved non-fabricated producers, schema-correct manifest/predicates and independent external pins; a local metadata flag cannot complete it. |
| Archive access, finalizer/delivery ownership and independent verifier inputs | Evidence/storage operator and independent reviewer; run the conditional finalizer/verification procedure in the [operator runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/production-evidence-operator-runbook.md). | Exact archive generation/readback, full artifact inventory, verified local bundle and separately established remote delivery/retention evidence, then human review. |

No human step above authorizes an operation in this task. A later explicit
instruction is required before real gameplay or service operations.

## Remaining guarantees

| Guarantee | Current state / reason |
|---|---|
| Executable identity | BLOCKED: no independent executable registration/admission is established by checking the APP. |
| Runtime dependency closure | UNVERIFIED: Cargo feature/source closure observed, not approved real ELF/loader/library closure. |
| Offline input integrity | BLOCKED for formal native provider; synthetic tests do not establish actual native input identity. Existing path-mode verification remains separate. |
| Actual attestation verification | UNVERIFIED, NOT EXECUTED. |
| Signer / trusted builder authorization | UNAPPROVED; no new signer/root authorization. |
| Provider bootstrap / registration | NOT_IMPLEMENTED; formal FD policy refusal unchanged. |
| authenticated | false; no actual user/device session verified in this work. |
| publication_authorized | false. |
| deployment | NOT_CHECKED. |
| Production acceptance | BLOCKED; successful local tests or eventual testplay are not acceptance. |

## Nonblocking capture follow-up validation

The local source follow-up was validated without launching the APP, contacting
Worker/Notary/Game Server services, or creating evidence:

| Check | Result | Scope |
|---|---|---|
| Proxy default library tests | 122 PASS, 0 FAIL, exit 0 | Existing Hudsucker lifecycle, request routing, ingress and Production boundary tests. |
| Proxy `rama-experimental` library tests | 155 PASS, 0 FAIL, exit 0 | Includes Rama route fallback and HTTP/1 loopback tests; not an actual Game Server connection. |
| APP `tlsn-production` library/binary check | PASS, exit 0 | APP Cargo graph type-checks; existing warnings remain. Not a GUI launch or package build. |
| APP `tlsn-production` Runtime Config transport-gate tests | 7 PASS, 0 FAIL, exit 0 | APP library/test compilation and local fake revalidation/binding/origin gates; not APP GUI launch or service readiness. |

The first optional-feature compile exposed mismatched `http`/Rama header types
and a test adapter error contract; those were corrected before the 155-test
pass. A separate APP test filter initially matched zero tests and is not
counted; the actual `runtime_config_transport_gate_tests` filter ran the
seven tests above. No CI run covers these uncommitted changes. No real TLSN
Presentation, external receipt, or Production acceptance was established by
these local checks.

## e7c0676 independent audit update

The audit started at `e7c0676849eaad672e63c79c96c9a3fd6750a1a8` on
`tlsn-first-testplay-candidate`; the local follow-up is uncommitted.

### APP-to-Result call chain

```text
wrap_proxy::build_production
  -> verified Runtime Config target/endpoint/profile
  -> RealAlpha15OriginTransportFactory::send_once
  -> real_tlsn::run_real_exchange
       -> Origin/Notary TCP connections
       -> alpha.15 Prover owns Origin TLS
       -> ProverOwnedTlsTransport sends once and reads a framed raw response
       -> transcript commitment and full disclosure in ProveConfig
       -> Notary attestation, Presentation serialization, one-use handoff
  -> PresentationVerifierBoundary
  -> RemoteWorkerVerificationBackend sends exact Presentation bytes
  -> Worker /verify/tlsn
       -> handleTlsnVerification and bound verification callback
       -> verifyPresentationToPreparedResult
       -> WASM verify_require_info_presentation
       -> Alpha15 AuthenticatedTranscript::verify_require_info
       -> parse_require_info_response_source / parse_framed_body
       -> unsigned Complete Result v2 and signing bytes
  -> Worker validates profile/binding, signs and returns the Result
  -> APP ResultSignatureVerifier verifies it; RemoteWorkerResultSigner
     persists the exact Result through the local delivery boundary
```

`run_real_exchange` and `build_presentation` both reveal the complete sent and
received transcript ranges. The Worker selects its parser from the endpoint
route, not from `productionInventoryMode`: `/verify/tlsn` is complete and
`/verify/tlsn/sparse` is sparse. `productionInventoryMode` is true only for the
production environment/role pair; it changes server-identity selection to the
observed Presentation identity matched against Inventory and Target Approval,
but does not choose the parser. Production also rejects the synthetic trust
root. The separate Worker sparse route remains available to other callers.

The baseline APP Runtime Config accepted sparse mode, but the APP Prover always
reveals the entire transcript. Sparse v3 Result construction rejects a fully
covered transcript, and the sparse response parser rejects Transfer-Encoding
because it does not implement an authenticated chunk-framing scan. Thus an
APP sparse profile was not a working alternative, even for Content-Length
responses. The APP Runtime Config, preflight, dependency builder, release
reference and build handoff now fail closed unless the mode is `complete` and
the endpoint is `/verify/tlsn`. The sparse parser and its chunked rejection
were not weakened. APP full disclosure was already the Prover's behavior; the
change prevents the configuration from misrepresenting it as sparse.

The normal WASM entry verifies the alpha.15 Presentation with the trusted
Notary key and calls `verify_require_info`; the sparse entry calls
`verify_require_info_sparse`. Synthetic-root WASM functions are used only by
non-Production test configurations. A native verifier test now exercises the
complete WASM wrapper logic on a local TLSN loopback Presentation; the Notary
key and root in that test are synthetic, not Production trust inputs.

### HTTP framing and evidence bytes

| Path | Accepted framing |
|---|---|
| APP complete Production route | One Content-Length, or exactly one `Transfer-Encoding: chunked` with no Content-Length |
| Generic Worker sparse parser | Content-Length only; any Transfer-Encoding remains rejected pending an authenticated sparse framing scan |

The supported complete chunked profile accepts 1–16 ASCII hexadecimal size
digits (either case), exact CRLF boundaries, multiple chunks and an exact
zero-chunk terminator. Chunk extensions, trailers, duplicate or comma-separated
Transfer-Encoding, Content-Length/Transfer-Encoding ambiguity, close-delimited
responses and other transfer codings reject. The limits remain unchanged:
16 MiB response transcript parser ceiling and 4 MiB Prover receive setting.
The actual Game Server response framing and size distribution remain
`UNKNOWN`.

HTTP Content-Length now uses the shared
`authenticity_core::http_framing::parse_http_content_length` byte parser in the
Verifier and Proxy. Surrounding SP/HTAB OWS is accepted; only ASCII digits are
accepted; `0`, `007` and ordinary positive values parse correctly; empty
values, signs, embedded whitespace, non-ASCII digits and overflow reject.
Duplicate Content-Length and Content-Length plus Transfer-Encoding remain
rejected. The separate canonical-UInt64 parser used by signed Result fields
remains canonical.

The shared response-forwarding parser keeps `raw_response_bytes` separate from
the transfer-decoded body. For chunked forwarding it removes
`Transfer-Encoding`/`Trailer` and inserts Content-Length for the decoded body.
The TLSN transcript and response digest use the original raw wire bytes; the
Worker verifier reads those authenticated transcript bytes from the
Presentation. The local WASM-wrapper test checks both the raw response digest
and exact serialized Presentation hash.

### Telemetry timing review

| Metric | Measurement boundary |
|---|---|
| Origin TCP connect | Origin `TcpStream::connect` |
| Notary TCP connect | Separate Notary `TcpStream::connect` interval |
| Origin TLS handshake | Prover Origin TLS `connect` |
| Request write | `write_all` plus `flush`, timed after request validation |
| Response read | Framed reads; response parsing/normalization is outside the interval |
| Transcript proof | `prover.prove` only |
| Notary attestation | Serialized request write through response read, deserialize and validation; TCP connect is separate |
| Presentation serialization/handoff | Presentation build/serialization through one-use handoff publication |
| Worker verification and signed Result response | End-to-end `verifier.verify` future, including Worker processing, returned signature verification and polling if queued |
| Worker Result signing | Worker `result_signing` diagnostic interval; recorded only when Worker benchmark timings are enabled |
| APP Result finalization/delivery | APP Result boundary after Worker signing; local candidate capture and filesystem delivery, not a local signature operation |

The outer proof timer is labelled as an overall proof-pipeline duration.
Metrics contain sizes, status, framing and elapsed time only; request/response
bodies, binding, session token, authentication material, keys and proof secrets
are not logged. Deadlines, cleanup, single-use state and no-retry behavior are
unchanged.

### Current local validation and evidence status

| Check | Result | Scope |
|---|---|---|
| Shared HTTP parser `cargo test --manifest-path packages/authenticity/authenticity-core/Cargo.toml --locked --offline` | **5 passed, 0 failed; exit 0** | Exercises HTTP Content-Length OWS, leading zeros, invalid bytes and overflow. |
| Verifier `cargo test --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml --locked --offline --lib` | **139 passed, 0 failed, 0 ignored; exit 0** | Includes parser/transport boundary tests and a local TLSN loopback Presentation through the complete WASM wrapper logic. Synthetic test evidence only. |
| Verifier `cargo check --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml --locked --offline --target wasm32-unknown-unknown --lib` | **exit 0**, one pre-existing `unused_mut` warning in finalization | Compiles the WASM target including `wasm.rs`; no packaged Worker artifact was generated. |
| Worker `pnpm exec tsc --noEmit --pretty false` | **exit 0** | Typecheck only; no Worker source API changed. |
| APP pre-capture/acceptance and APP handoff/Worker reference/endpoint-mapping Node suites | **46 passed, 0 failed; exit 0** | Synthetic/in-memory contract tests, not service connectivity or deployment validation. |
| `node --check` on the changed Worker handoff files | **exit 0** | Syntax only. |
| Rust formatting and scoped `git diff --check` | **exit 0** | Does not typecheck Proxy/APP crates. |
| Proxy `proxy-https` Cargo tests/check and APP Cargo tests | **NOT_RUN** | Their Cargo dependency graph embeds local configuration. They were not run to avoid a build/test path accessing protected local settings; Proxy wrapper call sites therefore lack full Cargo typecheck coverage here. |
| Hosted run [#89](https://github.com/tsukasa-u/FUSOU/actions/runs/41067098329) | **success** on baseline e7c0676: `node-contract-tests`, `rust-tlsn-preflight` | It built and provenance-checked the Worker WASM but had no Proxy crate check/test. It does not validate this local follow-up. |

No new Hosted CI run, Worker WASM artifact rebuild, service deployment, real
Notary session, Game Server connection or real Presentation/Result verification
was performed.
The commit-bound Worker `build-wasm.mjs` was not run because this follow-up is
uncommitted and the script requires a clean source SHA; no build gate was
bypassed. The wasm32 Cargo check and native WASM-wrapper test are the local
WASM-source validations reported above.

**Stage A code status:** the complete-profile source path and chunked parser
passed local synthetic/loopback verification; Proxy/APP crate typecheck remains
`NOT_CHECKED`. The APP's independent protocol-only signed Result path remains
`BLOCKED_CODE` because the existing Result service is identity-bound.
**External status:** Runtime Config pins, selected canonical target, Notary,
Worker deployment and signer registry remain `BLOCKED_EXTERNAL_INPUTS` /
`NOT_CHECKED`. Production acceptance and real-game testplay readiness remain
**BLOCKED**.

## Runtime Config Bootstrap trust boundary

The APP has exactly three TLSN Runtime Config `option_env!` inputs:

- `FUSOU_TLSN_RUNTIME_CONFIG_MANIFEST_URL`
- `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_KEY_ID`
- `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_PUBLIC_KEY_SPKI`

They are public Bootstrap data, not secrets. The URL is restricted to the
canonical HTTPS DNS endpoint `/tlsn/runtime-config/v2/manifest.json`; the
signer ID and canonical Ed25519 SPKI are validated. All three absent produces
`UNREGISTERED`; a partial set is rejected; a valid set reports
`EMBEDDED_UNVERIFIED`. The compiled APP report exposes those public values for
release comparison and never marks them as an independently approved trust
authority. The APP build handoff no longer passes Worker deployment inputs,
Notary keys, authority keys or Result Registry inputs into the APP build.

The Bootstrap key authenticates only the Runtime Config Manifest V2 envelope:
scope `fusou-tlsn-runtime-config-signing-root-v2`, Ed25519, and the
domain-separated `FUSOU-TLSN-RUNTIME-CONFIG-MANIFEST-V2` signing bytes. The
Manifest payload has a strict V2 schema and canonical envelope/payload
encoding, time bounds, epoch policy, digest-pinned Worker reference and
authority artifacts, plus the 15 Worker `compile_inputs`. The Manifest has no
field that can replace the APP's embedded Manifest signer. Its signer can
change signed operational values for the APP, including the APP-side Result
Registry root pin; that pin is a distinct Result Registry key/scope, but its
replacement is transitively authorized by the Manifest signer for APP-side
checks.

The Manifest signer can also change the APP-side Notary endpoint/verifying-key
inputs in its signed payload. The Worker selects its Notary key from its own
`TLSN_PRODUCTION_NOTARY_REGISTRY` and `TLSN_CANDIDATE_NOTARY_KEY_ID` bindings
and verifies the Presentation against that key. This repository does not add a
separate cryptographic Notary-registry root; the Worker deployment/control
plane is the trust source for those bindings.

The Worker does not consume APP Bootstrap values, APP worker-identity claims,
or APP-supplied inventory/result-root assertions as trust roots. It reads
Notary, Origin Inventory, Target Approval, and Result Registry inputs from its
own bindings/shipped artifacts. The APP's selected target and origin transport
policy now come from the verified Manifest Inventory/Target Approval rather
than a second APP-shipped inventory. Production Worker verification derives
the server identity from the actual Presentation and matches it against the
Worker's own Inventory and Approval. The Worker now verifies the Result Registry envelope,
exact registry bytes, root key ID/SPKI and Ed25519 signature from Worker-owned
bindings before production configuration is accepted. An APP preflight report
labels the Manifest digest/epoch as locally verified but keeps
`authority_status=UNVERIFIED`; a modified APP can alter that report or its
Bootstrap checks.

The APP's persisted epoch is an atomic local high-water mark and only an
auxiliary rollback defense. It is not a server freshness authority and is
modifiable with the client. The publisher now checks the signed current R2
manifest pointer, enforces nondecreasing exact-epoch bytes/strict advancement
and uses conditional CAS. The Manifest object uses `no-store`. Independent
recovery authority after loss of the server pointer is not registered, so
Production publishing remains blocked rather than trusting a client-local
epoch.

Runtime Config signer rotation, overlap and online revocation are not
implemented. The current APP accepts one embedded signer. Replacing it
requires an independently approved APP release with new Bootstrap pins; old
APP binaries do not automatically learn the new key or reject the old key.
A future overlap/online rotation requires a versioned schema and an explicitly
reviewed Bootstrap-root-signed signer registry or equivalent migration; no
new root hierarchy is introduced here.

The repository's Production signing registration still reports
`NOT_CONFIGURED` / `NOT_REGISTERED` for the signer provider, independent pin,
APP Bootstrap root and Manifest endpoint. No Production URL/key was supplied
or invented for this work, and no signer, R2 write, Worker deployment,
Notary session or Game Server connection was attempted.

### Local validation for this Bootstrap change

| Check | Result | Scope |
|---|---|---|
| Targeted APP/Worker Runtime Config and handoff Node suites (`node --test --test-reporter=tap` over the Bootstrap trust, Manifest/publisher, APP handoff/dotenvx, Worker reference/endpoint and APP pre-capture tests) | **92 passed, 0 failed, 0 skipped** | Synthetic public keys, fixtures and in-memory object store; no external service. |
| Worker device-proof and release-source/integration suites (`node --experimental-strip-types --test`) | **64 passed, 0 failed, 0 skipped** | Source closure and mocked release/client contracts; no deployment or Cloudflare API operation. |
| Worker TypeScript `pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run typecheck` | **PASS** | Includes Worker-owned Result Registry root/envelope verification. |
| `node --check` on changed JavaScript/MJS files | **PASS** | Syntax only. |
| `rustfmt --check` on changed Rust sources excluding `packages/configs/src/configs.rs` and `packages/FUSOU-APP/src-tauri/src/main.rs` | **PASS** | A full-file check reports pre-existing formatting differences outside this task's hunks in those two files; no APP typecheck was run. |
| Full APP/config Cargo tests/build | **NOT_RUN** | The dependency graph can compile embedded local configuration; protected local configuration was not opened or used for validation. |
| Hosted CI for this change | **NOT_CHECKED** | No push or workflow run. |

These are source/unit checks only. Bootstrap registration, Production signing,
Manifest publication, Worker binding values, external freshness/recovery
authority, and all live acceptance stages remain `BLOCKED_EXTERNAL_INPUTS` or
`NOT_CHECKED`; no readiness state is promoted by the local passes above.

### Independent audit follow-up at `3e9f361e430cb14f71ba92fa92c3e1147d1172da`

The independent source trace found that `ProductionTlsnDependencies::build_forwarder`
still reached `OriginTransportConfig::validate_for_experimental`, which checked
the target against a second Origin Inventory embedded by the `configs` crate.
Consequently, a target admitted by the freshly verified Runtime Config could
pass APP preflight but fail while constructing the production forwarder, and
the APP path retained a static inventory dependency.

The current working-tree fix makes the APP construct its Proxy policy from the
verified Manifest's exact `(server_identity, port)` targets. The Proxy validates
that pair and no longer consults `configs::get_tlsn_origin_inventory`; the
unused `configs` crate inventory API/embed was removed. The Worker keeps its
independent inventory, Target Approval and Notary checks. The APP's local
Manifest result remains an untrusted client-side decision, and the Manifest
signer still cannot replace the Worker's Result Registry root binding.

Publisher rollback checks the current signed pointer, requires monotonic epoch
advancement (or byte-identical same-epoch publication), and uses conditional
CAS. A fresh APP still starts with local epoch zero and has no independent
server-side latest-epoch pin. Its acceptance of an older signed Manifest is
constrained by the Manifest expiry and the 600-second Worker-reference age
limit, but is not globally excluded if an endpoint serves a still-current
older pointer. Pointer-loss recovery authority also remains unregistered.

Replay design options were compared without adding a new root or endpoint:

- `no-store`, short expiry and the existing 600-second Worker-reference age
  limit reduce ordinary cache-staleness exposure, but do not cryptographically
  prevent a server from returning an older still-valid Manifest.
- A fresh HTTPS latest-pointer query makes the endpoint/control plane the
  freshness authority; TLS and deployment integrity then become part of the
  guarantee.
- A nonce-bound latest-epoch response signed by the existing Bootstrap signer
  can prevent replay to a fresh APP without a new root hierarchy, but requires
  a versioned challenge protocol, an online signing/response authority, and
  separate availability and key-custody approval.

No option was implemented because the endpoint, signer service and authority
are not registered. Fresh-client replay protection remains **BLOCKED** pending
that design and external registration.

The existing cross-language Result Registry contract uses inclusive
`not_before` and `not_after` bounds: `not_before <= validation_time <=
not_after`; `not_after: null` is unbounded. Worker, APP Manifest, Proxy and
offline verifier implementations already use those comparisons. The boundary
is now tested at equality and immediately after expiry. This preserves current
behavior; changing to a half-open end would require coordinated producer,
Manifest, Worker, APP/Proxy and offline-verifier migration. A registry
rotation should account for the fact that adjacent inclusive windows may
overlap at a shared boundary.

| Independent audit check | Result | Scope |
|---|---|---|
| Runtime Config, APP handoff/pre-capture and R2 store Node suites | **105 passed, 0 failed, 0 skipped** | Includes synthetic root mismatch, Production/Canary root selection, missing root binding, signer lookup/status/validity-window checks, publisher rollback and APP Manifest-approved Origin policy source contract. |
| Worker TypeScript `pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run typecheck` | **PASS** | Checks Worker binding selection and Result Registry helper declarations. |
| Worker source-release closure `node --experimental-strip-types --test scripts/release-worker-source.test.mjs` | **11 passed, 0 failed** | Local source/recipe fixtures only; no deployment or API call. |
| `node --check` on the changed MJS sources | **PASS** | Syntax only. |
| `rustfmt --check` for `production_tlsn.rs`, `wrap_proxy.rs`, and `configs/src/lib.rs` | **PASS** | `configs/src/configs.rs` full-file formatting remains non-clean in unrelated existing sections; the changed removal hunk is formatted. |
| `git diff --check` on the explicit changed-path allowlist | **PASS** | No whitespace errors. |
| APP `tlsn-production` and Proxy `alpha15-tlsn` Cargo check/tests | **NOT_RUN** | Both paths depend on `configs`, whose compiled source contains `include_str!("../configs.toml")`; Cargo would read the protected configuration. The new Proxy Rust regression tests are present but unexecuted. No Cargo compile/test command was run. |
| Hosted CI | **NOT_CHECKED** | No workflow was dispatched. |

Readiness remains: Bootstrap source shape **VERIFIED** by source and synthetic
contract tests, but real Bootstrap values **NOT_REGISTERED**; APP Rust
Manifest execution **NOT_CHECKED**; Worker independent trust **VERIFIED** at
source/typecheck/synthetic-test level, but deployed binding values
**NOT_CHECKED**; Production external inputs and Stage A/B/C acceptance remain
**BLOCKED**. No real Worker, Notary, R2, Game Server or gameplay operation was
performed.

### Remaining boundary and Cargo verification (base `2ab34ff2`)

**APP/Proxy target policy:** The accepted Production inventory is an ordered
20-entry list of unique canonical hostnames, each on port 443. Target Approval
is a unique ordered hostname set. Thus the current Manifest contract rejects
the same hostname on multiple ports before APP selection; Worker parsing
applies the same constraint. The APP's `approved_target(hostname)` is
unambiguous under this invariant. Proxy policy construction now also rejects
duplicate hostnames and validates the exact approved `(identity, port)` pair.
Tests exercise the actual APP artifact validator, verified-target-to-Proxy
policy construction, Worker Inventory parser and Proxy policy validator.

**Result Registry time semantics:** Existing Registry producers and consumers
in JavaScript, APP Rust, Proxy Rust, Worker and offline Evidence verification
consistently treat both ends as inclusive: `not_before <= time <= not_after`;
`not_after: null` means no upper bound. This audit retains that version-1
contract rather than changing only one consumer to a half-open interval.
Fixed-time tests cover equality at each bound and just outside the end. A
rotation that gives adjacent keys a shared boundary may make both eligible at
that instant; the issuer should avoid unintended overlap.

**Fresh-APP replay:** A first-install APP has no persisted epoch and can accept
an older signed Manifest while its expiry and 600-second Worker-reference
freshness checks still pass if the endpoint serves it. Publisher monotonicity,
signed pointer verification, CAS and `no-store` reduce publisher/cache
rollback; they do not prove the latest epoch to a new client if the serving
endpoint itself replays an older valid object. A nonce-bound latest-epoch
response signed by the existing Bootstrap signer is the preferred future
option without a new root hierarchy, but it requires a versioned online
freshness protocol, signer/service availability and external approval.
No such protocol or new authority was introduced; fresh-client replay
protection remains **BLOCKED**.

**Cargo and local tests:** The APP check, targeted APP tests, Proxy feature
checks/tests and offline verifier boundary test were run `--locked --offline`.
The standalone `configs` crate test suite was not run; it includes the
pre-existing user roaming config fixture. The modified `justfile` was read to
confirm it contains cleanup/license recipes but no test recipe; no clean
recipe was executed. Existing edits to `justfile` and the roaming user config
were not staged or committed.

| Follow-up validation | Result | Scope |
|---|---|---|
| Runtime Config, APP handoff/pre-capture, publisher/R2 and trust Node suites | **107 passed, 0 failed, 0 skipped** | Includes actual Manifest/Worker parser/policy helper tests and fixed-time Registry boundary tests; synthetic data only. |
| Worker TypeScript typecheck | **PASS** | Current Worker bindings, selector and helper declarations. |
| Worker release source closure | **11 passed, 0 failed** | Local source/recipe fixtures. |
| `node --check` on changed MJS tests | **PASS** | Syntax only. |
| APP `tlsn-production` Cargo check (`--lib --bins`) | **PASS** | `--locked --offline`; 8 compiler warnings, no lockfile update. |
| APP Manifest/Runtime Config Rust tests | **25 passed, 0 failed** | `tlsn_runtime_config_manifest` and `tlsn_runtime_config_runtime` filters. |
| APP preflight Rust tests | **22 passed, 0 failed, 1 ignored** | `tlsn_preflight` filter; generated-config roundtrip remains ignored unless explicitly supplied. |
| Proxy `alpha15-tlsn` check and policy tests | **PASS; 4 passed** | `--locked --offline`; unique-host, approved-port and mismatch cases. |
| Proxy Result signature tests and inclusive boundary test | **7 passed, 0 failed** | `--locked --offline`. |
| Proxy ordinary non-TLSN check | **PASS** | `--locked --offline`; one existing dead-code warning. |
| Offline Result verifier boundary test | **1 passed, 0 failed** | Synthetic cross-language Result vector. |
| Rustfmt | **PASS** for modified APP/Proxy modules; **NOT CLEAN** for the full `evidence_bundle.rs` file due unrelated pre-existing formatting hunks; the new boundary-test hunk has no formatter diff. |
| `git diff --check` | **PASS** | Explicit changed-path allowlist. |
| Hosted CI at base SHA `2ab34ff2` | **PASS** | Run #92 (`41201483438`): `node-contract-tests` and `rust-tlsn-preflight` succeeded. It predates the follow-up changes. |
| GitHub check-runs at base SHA `2ab34ff2` | **PASS with caveat** | Five check-runs report success, including three `Workers Builds` statuses. The separate CodeFlow status is `success` but reports 191 errors and 5,368 warnings; it is not a test result. |
| Branch protection / required-check policy | **NOT_CHECKED** | GitHub API returned HTTP 401 for the protection endpoint. |

No Hosted CI run exists for the follow-up commit because it was not pushed.
No Production Worker Binding change, R2 write, deployment, Notary/Game Server
connection or gameplay was performed. Bootstrap registration, fresh-client
replay protection and Stage A/B/C acceptance remain **BLOCKED**.

## Journal and independent rollback-witness follow-up — 2026-11-08

The current reader/verifier contract now receives a fresh read nonce plus
environment, chain, issue operation, request digest/nonce, lease/fence and
clock context for Journal and witness reads. It rejects context replay,
wrong configured provider/chain/time/witness source, invalid head position or
predecessor, unauthenticated observation time, and append-time uncertainty
outside the signed Release delegation. The test-only signature fixture
exercises these checks through the issue core and real local SQLite-backed
Workers RPC.

The local Coordinator runtime suite passes 21/21. Domain typecheck passes.
These results do not establish an AWS/Cloudflare provider's
linearizability, trusted commit time, current-head response, account/restore
separation, or independent witness durability. The bounded DynamoDB
conditional-append prototype is a recommendation only; no provider, account,
time source, witness, trust pin or Production binding is approved or
registered. The detailed contract, source links, candidate comparison,
conformance matrix and approval decisions are in
[runtime-config-freshness-journal-witness-contract.md](./docs/runtime-config-freshness-journal-witness-contract.md).

Hosted run [#115](https://github.com/tsukasa-u/FUSOU/actions/runs/42484486660)
still refers only to baseline `8a87314a055f45d37f1ae5b0524561575ab9b7ea`.
Post-change Hosted CI is **NOT_CHECKED**. Production acceptance and
Stages A/B/C remain **BLOCKED**.

## Local SQLite Release ledger and binding-install prototypes — 2026-11-09

The existing issue Coordinator now has a local-only Release ledger prototype
in the same SQLite-backed DO. It durably records exact signed Release bytes,
operation ID/request binding, predecessor, position/generation, fencing state,
and per-operation results. R2 publication is outside the SQLite transaction:
the prototype records intent, performs conditional pointer and immutable
snapshot writes, verifies exact bytes/ETag, then rechecks operation, fence,
predecessor, and head before changing durable state.

`LEDGER_COMMITTED` means only that the Release entry and head committed in the
local DO transaction. It does not open Freshness issuance. `AVAILABLE` means
that this local prototype also completed exact R2 readback; it still does not
by itself install an independently verified current-state binding or satisfy
Production Journal/witness, trusted-clock, or key-custody requirements.
Unknown outcomes and quarantine retain the writer gate. Local
`localAppendObservedAt` is not an authenticated provider receipt.

The same Coordinator now has a separate local-only binding-install path.
Release evidence is independently verified without manufacturing an issue
lease; bootstrap and advance use a distinct install context. The install
transaction rechecks the still-`AVAILABLE` head and operation, exact Release
and R2 bindings, fences, restore epoch, expected old binding, and issue
blockers before installing. The normal issue reader still verifies its
issue-specific operation, lease and Coordinator snapshot before and after
signing, and only exact finalized response bytes are returned. Bootstrap
requires an explicit test-only initial Release checkpoint; absent or corrupt
current state is not automatic genesis, and old install results cannot roll
back a later advance.

Coordinator typecheck passes; the pinned Workers runtime suite passes 56/56.
It covers the earlier concurrent append/idempotency/Unknown/R2/restart cases
plus explicit bootstrap, advance, issue-core signing/finalization,
response-loss recovery, stale or mismatched proof/head/fence/restore/R2
evidence, retained blockers, and missing/corrupt-state refusal. All Release
keys, initial checkpoint authority, clock, witness, and fault injection are
test-only. These results are local model evidence, not proof of deployed
Cloudflare guarantees.

The RPC lifetime follow-up on 2026-11-09 reran the same 56 cases successfully
with no undisposed-stub warning. The direct Node-side Miniflare DO proxy
could not expose Workers' `Symbol.dispose`; R2-only cleanup and fixture-only
R2 reads did not resolve that ownership boundary. The test-only Worker now
owns each real DO RPC call/result, encodes its data and exact byte arrays,
and explicitly disposes the handles before returning data to Node. The
loopback harness uses Miniflare's Worker fetch API for this allowlisted test
transport; no Production endpoint, wire contract or verification gate changed.
All child logs are forwarded, and the supervisor fails the run if the RPC
warning recurs even when assertions pass.

**Hosted status at this historical prototype snapshot (2026-11-09, before the
subsequent push):** the candidate workflow had not run for that working tree;
run [#115](https://github.com/tsukasa-u/FUSOU/actions/runs/42484486660)
covered baseline `8a87314a055f45d37f1ae5b0524561575ab9b7ea` only. This is
superseded for the committed SHA by run #116 in the current-status section
above. Stage A/B/C and Production acceptance remain **BLOCKED**.

## APP Notary trust configuration follow-up

Hosted run [#125](https://github.com/tsukasa-u/FUSOU/actions/runs/44078508976)
passed all three jobs for its baseline `d4728204435e8da2ad44353b19555c2ca4426e80`;
it predates the changes in this follow-up. Hosted run
[#126](https://github.com/tsukasa-u/FUSOU/actions/runs/44124438248) is a
failure on baseline `9ef45dc9990527a1e71eda678fb1e9c1522f7c3d`: its Proxy
capture, health, existing 20-case, and six separate-process Notary checks
passed, but APP preflight and the Gateway-to-APP check failed because
`wrap_proxy.rs` still called the six-argument transport constructor with only
three arguments.

The constructor path now uses the verified alpha.15 K256 Notary verifying key,
the explicit Notary ID carried from the Production public manifest, the signed
Runtime Config environment, and the verified endpoint. Notary ID remains
distinct from signing-key ID and is never inferred from an endpoint or
acknowledgement. The Production public manifest contract now requires
`notary.notary_id` and binds it into the security-registry-set digest and
approved Runtime Config inputs. Older Production manifests without that field
are rejected; the changed approved-input inventory requires newly authorized
configuration rather than silently accepting an old delegation.

**Status for this follow-up**

- `SOURCE_IMPLEMENTED`: the APP constructor call and its shared source helper
  now pass all six required arguments; the Worker publisher, independent
  verifier, Runtime Config Domain, and test vectors validate the explicit
  Notary ID and environment binding.
- `LOCAL_TEST_VERIFIED`: Node v22.21.1 passed the candidate Worker reference
  and manifest vector-check step (103 tests, zero skipped), and the delegation
  vector generator check passed. Also passed: 12 APP pre-capture tests, six
  Runtime Config Domain artifact tests and its typecheck, 29 isolated
  APP-source harness tests plus one doctest, the existing Proxy/Notary 20
  cases, and six separate-process loopback Notary cases. The isolated harness
  compiles the production helper and invokes the real constructor.
- `HOSTED_CI_VERIFIED`: `NOT_CHECKED` after these changes. Run #126 remains
  the pre-fix failure and is not evidence for the updated source.
- `PRODUCTION_VERIFIED`: `NOT_VERIFIED`. No external Notary, Game Server,
  Worker, deployment, or production key was used.

The Worker package typecheck did not pass: its checked-in WASM declarations
are missing four exports required by current sources. No stale or ad hoc WASM
binding was substituted or regenerated. The complete APP Cargo build also
remains unverified. During local validation, an overly broad Node command
included `tlsn-runtime-config-freshness-test.mjs`, which unintentionally
started APP Cargo despite the local execution restriction; it failed with
`E0308` in a test's double-`Arc` construction. That test code was corrected,
and the isolated APP-source harness passed afterward; APP Cargo was not
rerun. This accidental attempt is not evidence of an APP build pass.

The changed call-path Rust files pass the pinned formatter check. The
large APP Runtime Config manifest source still has formatter differences in
unrelated existing sections, which were left untouched. Stage A/B/C and
Production acceptance remain **BLOCKED**.

## #127 APP fingerprint preflight follow-up

Hosted run [#127](https://github.com/tsukasa-u/FUSOU/actions/runs/44172007326)
used baseline `1a8ae0c4b8613df34761f58c9ee16b7803078e1a`. The earlier APP
constructor E0061 was no longer reported. The run nevertheless failed because
`canonical_fingerprint_encoding_is_order_independent_and_domain_separated`
had 22 passes, one failure, and one ignored test in preflight; the subsequent
health step was skipped. The failure compared the current schema version with
the same hard-coded version used by the baseline, so both canonical inputs
produced the reported digest
`rSc3uy_G1QxCaYKElagk6_nQ-1DTedv9o9e0wKODw_8`.

The test now derives a distinct representable schema value from the shared
contract version, handling `u8` overflow, while holding scope and both input
digests constant. Its separate scope case holds the current schema and both
digests constant and derives a different scope. Key-order equality and both
domain-separation assertions remain. Production hashing, shared schema/scope,
canonicalization, vectors, and Notary configuration contracts are unchanged.

**Verification after this change**

- `SOURCE_IMPLEMENTED`: only the preflight test assertions and this readiness
  record changed.
- `LOCAL_INDEPENDENT_CALCULATION_VERIFIED`: a standalone Python calculation
  reproduced the Hosted baseline digest, matched the shared combined vector,
  confirmed equal hashes for reordered JSON keys, and confirmed distinct
  results when only schema or only scope changed.
- `LOCAL_RUST_TEST`: `NOT_RUN`. The existing isolated APP harness replaces
  `tlsn_preflight` with a stub and does not compile this test; its passing
  results are not counted here. APP Cargo is prohibited for this verification.
- `HOSTED_CI_VERIFIED`: `NOT_CHECKED` after this fix.
- `PRODUCTION_VERIFIED`: `NOT_VERIFIED`. Stage A/B/C and Production
  acceptance remain **BLOCKED**.

## Initial Notary loopback binding — baseline Actions #132

Baseline branch: `tlsn-first-testplay-candidate`, HEAD
`62d52bf28952198e5244763ddb052153851e8e9c`. Actions
[#132](https://github.com/tsukasa-u/FUSOU/actions/runs/44626018477) completed
all three jobs successfully for that exact SHA. This is the pre-change baseline;
it does not validate the local follow-up below.

The normal Notary binary now validates its operator configuration before
signing-key/trust-anchor reads, ledger operations, or listener bind. The
`listen` value must be canonical IPv4 loopback `127.0.0.1:<non-zero-port>`,
and `public.endpoint` must be the exact same `host:port` string. The check is
shared by `init`, `serve`, and `export-public`. It does not change Runtime
Config's generic endpoint contract or the Notary wire/signing format.

### Local verification

| Check | Result | Scope |
|---|---|---|
| Rust toolchain | **VERIFIED** | `rustc` and `cargo` 1.98.1. |
| Normal Notary release build | **PASS** | `cargo +1.98.1 build --release --locked --offline --features operational-notary --bin fusou-notary`, with a fresh isolated `CARGO_TARGET_DIR`. |
| Loopback integration test discovery | **PASS** | `local_notary_interop -- --list` reported 11 tests. |
| Existing normal-binary Complete/restart regression | **PASS, 1/1** | `normal_binary_complete_and_restarts_using_the_same_ledger`; ordinary `fusou-notary` binary, canonical `export-public` JSON matching the approved signed endpoint, Complete capture, independent Presentation verification, one synthetic-origin request, exact finalized bytes after same-ledger restart, and zero origin requests when the Notary endpoint is unavailable. |
| Invalid configuration regression | **PASS, 1/1** | `normal_binary_rejects_invalid_loopback_settings_before_side_effects`; covers wildcard, non-loopback, IPv6, hostname, zero-port, endpoint host substitution, and port mismatch across `init`, `serve`, and `export-public`. Init created no ledger, export emitted no JSON, and serve left the existing ledger unchanged. |
| Rust formatting | **PASS** | `rustfmt +1.98.1 --edition 2021 --check` on the changed Rust source and integration-test module. |
| Candidate workflow selection | **VERIFIED** | The normal release step discovers and runs both exact normal-binary test names. |
| Workflow YAML and embedded shell | **PASS** | Parsed the candidate workflow and ran `bash -n` on the normal-Notary step. |
| Documentation links and diff check | **PASS** | Relative links in the changed runbook and this entry resolved; `git diff --check` passed with protected paths excluded. Changes remain unstaged. |

The release build and integration tests used `--locked --offline`; all Notary
and origin communication was loopback/synthetic. The invalid-configuration
test did not bind a non-loopback address. The [runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/notary-release-runbook.md)
marks `9444` as illustrative and requires the operator-selected port to match
in the signed APP config and approved registration before ledger initialization.
No production host, port, key, or ledger was selected or initialized. Windows,
macOS, mobile, and a separate-host authenticated/encrypted pre-grant transport
remain follow-up work.

| Acceptance | Status |
|---|---|
| Hosted CI after this change | **NOT_CHECKED** |
| Stage A/B/C | **BLOCKED** |
| Production acceptance | **BLOCKED** |

## Linux PAC transaction and shutdown — local verification

**HISTORICAL SNAPSHOT:** These local results were recorded for a worktree
based on `2d5cc0904769c69242a7c638020a1d1322b72fef`, during the
2026-11-21 JST validation session (session record began at 03:39 JST; exact
test completion time was not retained). The Hosted CI and desktop statuses
below describe that snapshot, not the current state. Current #140 evidence is
recorded at the top of this document.

The starting branch and HEAD were `tlsn-first-testplay-candidate` and
`2d5cc0904769c69242a7c638020a1d1322b72fef`. Existing changes outside this task
were preserved.

**SOURCE_IMPLEMENTED / LOCAL_TEST_VERIFIED:** Linux PAC apply now snapshots the
selected GNOME or KDE backend and exact prior values/presence before writing.
It reads settings back before recording success, rolls back only values still
owned by that attempt, and preserves later user changes. Cleanup restores the
saved values and verifies them; unconfirmed recovery state is retained. Normal
cleanup reads the mode and URL pair while state is still `active`. It persists
`removing` only when the current pair, including saved presence, matches both
FUSOU-applied values. An already-restored original pair completes without
settings writes; any other pair is preserved as an external change. A persisted
`removing` state resumes by restoring only keys still at their applied values,
then verifies the final original pair. Apply-failure rollback remains separate
from this post-apply ownership check.
Restart and Quit are serialized behind any apply operation and wait for the
cleanup process plus its termination/readback result. Cleanup failure cancels
shutdown/restart, leaves the APP running, and permits a retry; an unknown
process result fails closed. If the APP remains open after cleanup failure or
after confirmed PAC removal but a failed shutdown request, readiness marks the
PAC stage failed with `pac_cleanup_unconfirmed` or
`pac_application_removed`. Windows PAC behavior is unchanged.

At this snapshot, PAC application readiness meant only that the configured
settings were read back successfully. Readiness did not collect browser
evidence, so `browser_proxy_traffic` remained `not_checked`. Separately, the
#140 disposable-container observation at the top of this document recorded
system PAC retrieval and a browser request through FUSOU Proxy; that does not
change the readiness field. The local tests did not alter desktop settings or
contact services. The workflow already ran the GNOME/KDE mocked transaction
suite, and its APP-source Manifest harness included the PAC operation-gate
tests.

The PAC runner now uses the API present in the locked
`tauri-plugin-shell 2.5.0`: `set_process_group(true)` and consuming
`CommandChild::kill()`. It waits for the `Terminated` event and confirms the
process group is gone. Timeout, missing termination confirmation, or an
unconfirmed process-group stop is surfaced as an unknown outcome and latches
the operation gate, so another apply or successful Restart/Quit is blocked.
This does not add a recovery command for clearing that latch.

| Check | Result | Scope |
|---|---|---|
| Linux shell syntax | **PASS** | `bash -n` for the shared helper, apply/remove scripts, and mock suite. |
| Mocked GNOME/KDE PAC transactions | **PASS, 26/26** | The prior 18 cases remain; added the exact URL-reselected-as-original and already-original-pair cases, failed `removing`-state persistence with zero setting writes, and interrupted second-restore-write/retry coverage on both backends. |
| Candidate workflow selection | **VERIFIED** | The existing workflow invokes `scripts/test-pac-settings.sh`; the added cases run without a selector change. |
| Locked Tauri process API harness | **PASS, 3/3** | Rust 1.98.1 `cargo test --locked --offline --all-targets` in an isolated crate pinned to Tauri 2.12.3, `tauri-plugin-shell` 2.5.0, Tokio 1.53.2 and libc 0.2.190; compiled and exercised the production Linux PAC process module for normal exit, timeout/group stop, and unconfirmed termination. |
| APP-source Manifest harness | **PASS, 41/41** | Rust 1.98.1 `cargo test --locked --offline --all-targets` with isolated `CARGO_TARGET_DIR`: 40 unit tests plus 1 shared-vector integration test; includes gate serialization, failed cleanup, unknown-result, and readiness-not-ready-on-cleanup cases. |
| Readiness browser regression | **PASS, 1/1** | Dedicated Chromium readiness interaction command; existing refresh behavior remains intact. |
| Rust formatting | **PASS (focused)** | Rust 1.98.1 `rustfmt --check` passes for the changed PAC runner, native command, and module declaration; an APP-wide format check was not run. |
| Protected-path-excluded `git diff --check` | **PASS** | Both worktree and index whitespace checks passed while excluding the protected paths. |
| APP Cargo / APP-launching Node suite | **NOT_RUN** | Excluded by task scope; the native APP binary and startup wiring were not built. The exact production PAC process module was type-checked separately against the locked Tauri API. |
| Real GNOME/KDE desktop and APP Restart/Quit at this snapshot | **NOT_CHECKED** | No real desktop settings, PAC retrieval, browser route, or APP process was used then; later container-only observations are recorded at the top. |
| Hosted CI after this change at this snapshot | **NOT_CHECKED** | No Actions run had been started then; Actions #140 is the later hosted result recorded at the top. |
| Stage A/B/C and Production acceptance | **BLOCKED** | Real deployment, services, Notary, Game Server, gameplay, and production evidence remain unverified. |

## Candidate CI #135 — isolated readiness browser regression

Run [#135](https://github.com/tsukasa-u/FUSOU/actions/runs/44718041221/job/136226343474#step:7:1)
successfully installed Chromium in step 6. Step 7 selected one readiness story,
but Vite dependency scanning also reached an adjacent `FUSOU-TESTDATA` fixture
that was absent in CI and reported `ENOENT`. The log then showed React
resolution warnings, a Vite reload, and Storybook setup reporting
`Vitest failed to find the runner`; the browser regression ran zero tests. This
records the observed sequence without asserting a causal relationship beyond
the log.

The candidate workflow now keeps Chromium preparation and switches step 7 to
`vitest.readiness.config.ts`, which uses the existing Solid Vite plugin, Vitest,
the Playwright provider, and headless Chromium without loading Storybook addons,
preview, or stories. Its focused browser test renders the actual readiness
component, mocks only Tauri IPC, and verifies that the first response displays
`ready` and its confirmation time; while the second response is pending both
are cleared; and an IPC rejection displays
`tlsn_capture_readiness_query_failed`.

### Isolated local verification

| Check | Result | Scope |
|---|---|---|
| Clean source environment | **PASS** | Temporary source snapshot without existing `node_modules`, Vite cache, or adjacent `FUSOU-TESTDATA`; protected paths were excluded. |
| Runtime and install | **PASS** | Isolated Linux container with Node 22.16.0 and pnpm 10.14.0; `pnpm install --frozen-lockfile --ignore-scripts` passed and APP Playwright CLI reported `Version 1.58.2`. |
| Chromium preparation | **PASS** | `playwright install --with-deps chromium` completed inside the isolated container. |
| Dedicated readiness browser regression | **PASS, 1/1** | Workflow command `pnpm --dir packages/FUSOU-APP exec vitest run --config vitest.readiness.config.ts`; 1 test passed, 0 failed, 0 skipped in Chromium. |
| Hosted CI after this change | **NOT_CHECKED** | No Actions run was started. |
| Stage A/B/C and Production acceptance | **BLOCKED** | No real APP, service, Notary, Game Server, or Production evidence was exercised. |

The test does not use Storybook or require `FUSOU-TESTDATA`; no skip or
`continue-on-error` was introduced. Changes remain unstaged.

## Local APP TLSN capture-readiness diagnostic

Baseline Actions [#133](https://github.com/tsukasa-u/FUSOU/actions/runs/44636473582)
passed all three jobs at the exact pre-change SHA
`75ff8c7c6287629e8bb120742396137da4ae1a4d`. This is a historical baseline,
not Hosted CI verification of the diagnostic changes below.

The APP now has an on-demand, read-only capture-readiness snapshot on its Start
page and `/app` TLSN readiness tab. It reports Proxy listener, Runtime Config /
Freshness, Worker health, forwarder initialization, grant expiry/use/cleanup,
and active-capture state using fixed status values and diagnostic codes. It
does not refresh configuration, call Session/device-proof services, admit to
the Notary, or contact the origin. Notary connectivity, observed server
identity, evidence acquisition, and gameplay authorization remain separately
`not_checked`. The existing APP-start marker and static preflight retain their
prior meaning.

### Local verification

| Check | Result | Scope |
|---|---|---|
| Rust toolchain | **VERIFIED** | Rust/Cargo 1.98.1. |
| Proxy capture/lifecycle harness | **PASS, 38/38** | `cargo +1.98.1 test --locked --offline --lib` with isolated `CARGO_TARGET_DIR`; includes repeated expiry reads at `now >= expires_at_ms`, no grant release/repreparation, in-use expiry, active capture, and cleanup-unconfirmed status. |
| APP-source Manifest harness | **PASS, 34/34** | `cargo +1.98.1 test --locked --offline --all-targets` with isolated `CARGO_TARGET_DIR`; 33 unit tests plus 1 shared-vector integration test, including stage failures, forwarder pending, expired/in-use/cleanup readiness, and ten repeated reads with zero `capture_ready` checks, freshness, Worker-health, Session, device-proof, Notary-admission, or origin calls. |
| APP-source harness type-check | **PASS** | `cargo +1.98.1 check --locked --offline --lib` after adding only direct harness dependencies already present in the lock graph (`http` 1.5.0, `hyper` 1.12.0, `tracing` 0.1.44). No dependency versions or checksums changed. |
| APP frontend bundle | **PASS** | `corepack pnpm exec vite build --outDir /tmp/fusou-app-vite-check`; the Solid UI transformed and bundled without launching Tauri or the native APP. |
| APP frontend ESLint | **BLOCKED** | Both package lint and targeted ESLint stop before analysis with installed `minimatch` error `expand is not a function`; no dependency or unrelated tooling change was made. |
| Rust formatting | **PASS WITH EXISTING DRIFT** | Focused `rustfmt +1.98.1 --edition 2021 --config skip_children=true --check` passes for changed Proxy, APP readiness, and harness modules. A full-file check of the existing `cmd/tauri_cmd.rs` reports unrelated pre-existing formatting differences; those lines were not reformatted. |
| Candidate workflow selection | **VERIFIED** | The existing Proxy capture `--lib` harness and APP-source Manifest `--all-targets` harness include these tests; no workflow selector change was needed. |
| APP Cargo / launching Node suite | **NOT_RUN** | Excluded by task scope; the native Tauri command and startup wiring are not compiled by the isolated harness. |
| Hosted CI after this change | **NOT_CHECKED** | No Actions run was started. |
| Stage A/B/C and Production acceptance | **BLOCKED** | No real APP deployment, Worker/Session service, Notary, Game Server, gameplay, or Production Presentation/Result was exercised. |

The [operator runbook](../FUSOU-TLSN-VERIFICATION-WORKER/docs/production-evidence-operator-runbook.md)
describes the local panel, status interpretation, and the requirement to keep
gameplay disabled until readiness is `ready`. That status is only APP-side
preparation; it is not evidence of live Notary connectivity or Production
acceptance. Changes remain unstaged.

| Acceptance | Status |
|---|---|
| Hosted CI after this change | **NOT_CHECKED** |
| Stage A/B/C | **BLOCKED** |
| Production acceptance | **BLOCKED** |

## Empty-database initializer and fresh Session-flow rerun — 2026-11-22

This addendum supersedes the earlier migration limitation only for the
TLSN-specific initializer. Applying the unmodified migrations to an empty
database without the historical prelude still fails: after
`20251217040555_remote_schema.sql`, the first failure is in
[`20260518000000_user_devices_and_rotations.sql`](../FUSOU-WEB/supabase/migrations/20260518000000_user_devices_and_rotations.sql),
at `COMMENT ON COLUMN public.user_member_map.salt_version ...`, with SQLSTATE
`42P01` (`public.user_member_map` does not exist).

**EMPTY_DATABASE_INITIALIZATION_VERIFIED:** The
[`init:tlsn-testplay-supabase` initializer](../FUSOU-WEB/scripts/init-tlsn-testplay-supabase.mjs)
uses the minimal historical
[`user_member_map` prelude](../FUSOU-WEB/supabase/tlsn-testplay/legacy-user-member-map.sql)
grounded in
[`docs/sql/supabase/schema.sql`](../../docs/sql/supabase/schema.sql), then
applies all 25 original migrations in order without editing, skipping, or
filtering their SQL. Original migration digests were unchanged. The resulting
database's cutover UUID schema, device/proof-consumption tables, RPCs, and
permissions were checked. Re-running initialization against a populated
database was refused before writes. The initial empty-database baseline was
25 migration records, 0 Auth users, and 0 devices. This does not claim that
the raw migration sequence is standalone without its required historical
prelude.

**LOCAL_SESSION_FLOW_VERIFIED:** In that disposable project, the built WEB,
local Supabase Auth/PostgREST/PostgreSQL, the actual Verification Worker
entrypoint, and its SQLite-backed `TlsnBindingAuthorityDurableObject` ran
locally. The final flow used newly created non-anonymous Auth users, a
registered Ed25519 device, and a challenge from the built WEB. The Worker ran
with `TLSN_ENVIRONMENT=test`; no deployment role or `TLSN_TEST_*` auth/device/
binding override was set. All configured service URLs were loopback.

The Worker returned `401` without a bearer, `403` for another user's device,
`201` for Session issuance, and `409` for authentication-proof replay. Rejected
responses contained no Session ID, binding, receipt, or grant. Receipt and
grant signatures and claims were independently checked against the pinned
shared-vector Session Authority key; mutations and an unrelated key failed.
The existing `DurableObjectBindingAuthority.lookupBinding` found an active
stored record matching the response. The WEB accepted a possession proof
created from that Session with HTTP `200` and the expected
`replay_digest_hex`; replay returned `409`. Database counts were exactly one
authentication proof, one possession proof, and one nonce consumption for
the successful test device, unchanged after replay.

The initial end-to-end attempt used a custom global-fetch wrapper that did not
preserve the test harness's proxied outbound Authorization headers and
returned `401`. Removing that wrapper (the harness already uses Node's
`globalThis.fetch` for outbound requests) allowed the fixed loopback
endpoints to work. No product-code change was needed. Earlier diagnostic
attempts left only disposable fixture rows (Auth users, identity mappings, and
devices) in this project before
the final successful run; the successful assertions used distinct new
identities and were scoped to that device. The complete project volume was
removed afterward.

**LOCAL_TEST_VERIFIED:**

| Check | Result |
|---|---|
| WEB TypeScript check (`pnpm --dir packages/FUSOU-WEB exec tsc --noEmit --pretty false`) | **PASS** |
| WEB proof/anonymous-sync Vitest selectors (four candidate-CI files) | **PASS, 73/73**, 0 failed, 0 skipped |
| TLSN WEB build-profile regression | **PASS, 5/5**, 0 failed, 0 skipped |
| Worker TypeScript check | **PASS** |
| Worker proof-client and Session-grant tests | **PASS, 31/31**, 0 failed, 0 skipped |
| Real local Auth → Worker Session → DO lookup → WEB possession proof | **PASS**, HTTP and database results above |

The host did not have the PostgreSQL 16 `initdb` binary expected by the WEB
test helper. The same candidate selectors were therefore rerun with a
temporary isolated PostgreSQL 17.12 cluster inside the owned disposable
Supabase container; the helper used real `initdb`/`postgres`/`pg_ctl`/`psql`
and its temporary cluster was removed. No system PostgreSQL package or
service was installed. Tool versions: Node 22.21.1, pnpm 10.14.0, Supabase
CLI 3.2.0, PostgreSQL 17.12, Wrangler 4.135.0, and Vitest 4.1.11.

The disposable WEB/Supabase listeners were stopped; its four containers,
database volume, network, workdir, temporary credentials, `.dev.vars`, and
named Wrangler/Miniflare harness states were removed. Ports 58432, 37731, and
37161 were confirmed closed. Ignored WEB build output remains, without test
credentials. No Hosted CI, Cloudflare deployment, APP/Notary operation,
Presentation, `/verify/tlsn`, Production Result, or game-server communication
was run. Hosted CI remains **NOT_CHECKED**; Stage A/B/C and Production
acceptance remain **BLOCKED**.

## Production-role local Session flow — 2026-11-22

**LOCAL_PRODUCTION_ROLE_SESSION_FLOW_VERIFIED (local contract only):** At
HEAD `0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the actual Verification
Worker bundle ran with `TLSN_ENVIRONMENT=production` and
`TLSN_DEPLOYMENT_ROLE=production`. It used random Durable Object bindings and
the production auth mode (`supabase` / `external-endpoint`); no Canary,
Replay, fixed binding, or `TLSN_TEST_*` override was supplied. The health
response was HTTP `200`, `ok=true`, with
`security_identity.trust_contract_valid=true`.

The local-only trust setup used exact checked-in Origin Inventory and Target
Approval bytes, with SHA-256/base64url values
`oPGCXkdYTkTCfif4bmujVhtHP-vOSmF1CB8R6eo-XZ0` and
`LMq3_l4PVfOv1K3rKXVekG1N7VOOxn5rQBZRr-J7z78`. The Security Registry Set
digest was calculated by the existing `productionSecurityRegistrySetHash`
helper and matched:
`X3nb5x7UjNSbWWOpCy_Ax7IGSBCgCmrlI4vX_iyn0cE`. Temporary, separate Session
Authority, Binding Authority, and Result signer keys were used; the Result
registry envelope/root pin followed the existing bootstrap-trust test
pattern. The Notary registry used the existing public alpha.15 K256 fixture
[`tlsn-alpha15-clean-upstream-sparse-notary-verifying-key.bin`](./fixtures/tlsn-alpha15-clean-upstream-sparse-notary-verifying-key.bin)
with a local-only registry. This is not a real Notary key, registry, or
deployment trust record.

`tlsn-web.fusou.test` and `tlsn-auth.fusou.test` were mapped only to loopback.
Normal HTTP requests from the harness reached a loopback bridge, which invoked
the real Worker through Miniflare `dispatchFetch`; Worker outbound requests
used Miniflare's restricted `outboundService` and a temporary Node HTTPS
adapter. The adapter terminated TLS (not workerd), validated its task-local
CA with certificate verification enabled, and preserved request headers,
method, body, and upstream status. A client using an unrelated CA was
rejected before service ingress. No DNS, deployed Worker, real Supabase, or
game-server connection was used.

Two non-anonymous users signed in through the disposable Supabase Auth. The
built WEB issued the device challenge; the first authentication proof was
sent to the Worker:

| Check | Result |
|---|---|
| `/health` | **200**; production role, random binding, valid local trust contract |
| Invalid host allowlist / HTTP URL / Result registry root pin / Inventory digest | **503** for each invalid configuration |
| Missing bearer / other user's device / authentication proof replay | **401 / 403 / 409**; no Session material in rejection responses |
| Session issuance | **201** |
| Session receipt and context-grant signatures | **Verified** against the independently pinned local Session Authority key; mutations and an alternate key rejected |
| Durable Object lookup | **Matched** the issued Session and one SQLite-backed record |
| WEB possession proof / replay | **200 / 409**; returned replay digest `bd1ad519ad91eafaa18e59f7fd3ff6495a85ab767375a6436007fa0f3a4e0c7d` |
| Proof-consumption rows | Authentication **1**, possession **1**, nonce **1**; replay added no rows |

The Worker made 6 outbound requests through the TLS adapter (8 TLS ingress
requests total); three out-of-policy host/path/HTTP probes were rejected.
TLS negotiated `TLSv1.3`. These results establish only the local Worker/Auth/
WEB/DO contract. No Presentation, Notary interaction, `/verify/tlsn`,
Production Result execution, APP startup, or gameplay was performed.

**LOCAL_TEST_VERIFIED:**

| Check | Result |
|---|---|
| `pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run typecheck` | **PASS** |
| `node --experimental-strip-types --test packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/device-proof-client.test.mjs packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/session-context-grant-contract-test.mjs` | **PASS, 31/31**, 0 failed, 0 skipped, 0 cancelled |
| Session-only Production-role integration harness | **PASS**, all scenario assertions completed |

Versions: Node `v22.21.1`, pnpm `10.14.0`, Wrangler `4.135.0`, Miniflare
`5.20260918.0-alpha`, Supabase CLI `3.2.0`, PostgreSQL `17.12`.

The disposable Supabase containers, network and database volume were removed.
The task-local credentials, test users/devices, TLS CA and keys, SQLite/
Wrangler state, Worker bundle, and session-only integration harness were also
removed; loopback listeners were confirmed stopped. Existing ignored WEB build
output and unrelated worktree changes were preserved. No product-code or CI
change was made for this Production-role check.

Hosted CI remains **NOT_CHECKED**. Stage A/B/C and Production acceptance remain
**BLOCKED** pending real deployment, Notary, Presentation/Result, APP, and
gameplay evidence.

## Isolated APP capture-readiness attempt - 2026-11-23

**APP package build: VERIFIED (build-only). APP capture readiness: BLOCKED.**
The APP GUI was not started because a disposable local Supabase stack could
not be reached safely from the host while blocking container egress. This was
an isolated source/HOME/target build on the host OS, not a disposable desktop
runtime.

### Build inputs and result

The source snapshot was assembled from branch
`tlsn-first-testplay-candidate`, HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the allowed working-tree changes,
and the six untracked WEB profile files listed below. The protected
`packages/FUSOU-APP/src-tauri/roaming/user/configs.toml` and all tracked `.env`
files (`packages/FUSOU-APP/.env`, `packages/FUSOU-APP/src-tauri/.env`,
`packages/FUSOU-WEB/.env`, `packages/FUSOU-WORKFLOW/.env`,
`packages/fusou-auth/.env`, and `packages/fusou-compaction-trigger/.env`)
were excluded. The source-only snapshot digest is SHA-256
`dba211d59430cdb721aecc23a214102c5cb715177451f133b5712a0fda00a4f2`;
it covers 2,459 files, excluding `node_modules` and generated
`packages/FUSOU-APP/dist`.

The explicitly included untracked inputs were:

| File | SHA-256 |
|---|---|
| `packages/FUSOU-WEB/astro.config.tlsn-testplay.mjs` | `468ef3457d0649090e8b0d22f116e05f578f3042049d4e647e41d1b6760a7b1a` |
| `packages/FUSOU-WEB/scripts/build-tlsn-testplay.mjs` | `6f15e4810b035d2ff74047f4d1cb3ec7e0235a91c9dbab0ae94045767bb7218d` |
| `packages/FUSOU-WEB/scripts/init-tlsn-testplay-supabase.mjs` | `f8374f3378b9948af055c78fe0d6334c802828591e7bfcf474ccec55060877e2` |
| `packages/FUSOU-WEB/scripts/tlsn-testplay-build-profile.mjs` | `a97605f229def102bce7e2a634ab0a762765e1bf9c3ea8c08c69a63222c76069` |
| `packages/FUSOU-WEB/scripts/tlsn-testplay-build-profile.test.mjs` | `730f085e447ca6a28e44bed69bcce2ec52c6ddd84121a4dd642d8adbd50a75fb` |
| `packages/FUSOU-WEB/wrangler.tlsn-testplay.toml` | `90b86fb07f5d664ac25faae9e5b3df2edf14296996e48f1a561042e1bd2a5f53` |

Build-only public inputs were:

| Input | Value or status |
|---|---|
| Runtime Config Manifest URL | `https://runtime-config.fusou.test/tlsn/runtime-config/v2/manifest.json` |
| Runtime Config signer key ID | `local-capture-readiness-build-only` |
| Runtime Config signer SPKI SHA-256 | `4bc36ee1cb15503284bbbb6b8daa4910c58c7a27b074c0dfe7e3b824a2332907` |
| Supabase URL | `https://tlsn-auth.fusou.test` |
| Supabase publishable key | Synthetic `sb_publishable_...` value; not an Auth key and not usable for runtime |
| `FUSOU_APP_BUILD_SOURCE_SHA` | `0dd7a8e92d3ad90b7fc6a9865741c9273266534c` (metadata input only; the snapshot was dirty) |

The keypair was generated only for the build check; no private key was
persisted. The build ran with an empty Vite env directory, an isolated HOME
and `CARGO_TARGET_DIR`, `env -i` containing only the listed public inputs and
tool paths, and `CARGO_NET_OFFLINE=true`. Locked JavaScript dependencies were
installed offline: 1,364 packages added, 1,349 reused, 0 downloaded.

Commands:

Run from the isolated source snapshot root, with the sanitized environment
described above:

```sh
pnpm install --offline --frozen-lockfile --ignore-scripts --package-import-method=copy
pnpm --dir packages/FUSOU-APP exec vite build --mode production
pnpm --dir packages/FUSOU-APP exec tauri build \
  --target x86_64-unknown-linux-gnu \
  --features tlsn-production,custom-protocol \
  --bundles deb \
  --config src-tauri/tauri.verification-linux.conf.json \
  --no-sign --ci -- --locked
```

The Vite build and unsigned verification-only Debian package build succeeded.
The package was `fusou_0.5.0_amd64.deb`, SHA-256
`30c6a2cb92b64899399bfcec5786bf490f0ad1ae9a08977ef661ef8f438e2bcb`.
The package contained `resources/user/configs.toml` and did not contain the
protected roaming config. The compiled bootstrap report matched the expected
URL, key ID, and SPKI, with registration `EMBEDDED_UNVERIFIED` and authority
`UNVERIFIED`. The compiled public configuration report matched the expected
hash `B-fn0LsA-eZvbTzzMM06oEbBp4bY-GI5oIYdXw8kPq4`, also with authority
`UNVERIFIED`. These reports validate compile-time wiring only; no signed
Manifest or usable local Supabase key was provisioned. The build emitted
existing Rust warnings and a Tauri bundler warning about the missing
`__TAURI_BUNDLE_TYPE` marker.

Versions: Node `v22.21.1`, pnpm `10.14.0`, Vite `7.3.5`, Tauri CLI `2.9.4`,
Rust/Cargo `1.98.1`, Supabase CLI `3.2.0`, Docker `29.10.0`, PostgreSQL image
`17.12.0.000`. The local Node version differs from candidate CI's
`22.16.0`.

### Runtime block and status

The disposable initializer was attempted on a Docker `--internal` network.
Supabase CLI's startup health check requires host-published ports, but Docker
created no port mapping for that network. A bounded reproduction failed after
305.6 seconds with `HealthCheckTimeoutError` and `ECONNREFUSED` on its
127.0.0.1 database port; direct host access to the container IP worked.
Host `iptables` access was denied and non-interactive `sudo` was unavailable,
so no host firewall rule or non-internal network was used. The internal
network/health-timeout experiment was reverted; the initializer retains
offline npm CLI resolution. Its syntax check and offline Supabase CLI version
check passed.

| Check | Status |
|---|---|
| APP package and compiled configuration reports | **VERIFIED**, synthetic build inputs only |
| Runtime Config Manifest/artifacts/Freshness and high-water | **NOT_CHECKED** |
| Worker health, new Session, and Durable Object state | **NOT_CHECKED** in this attempt |
| WEB/Auth, device proof, and session grant | **NOT_CHECKED** in this attempt |
| APP GUI, Start, and `get_tlsn_capture_readiness` | **BLOCKED**; APP not launched |
| PAC setup/restore | **NOT_CHECKED**; APP did not touch PAC |
| Game DNS/TCP/HTTP, Notary, `/verify/tlsn`, Presentation | **NOT_CHECKED**; no APP runtime request was generated |
| Hosted CI | **NOT_CHECKED** |
| Stage A/B/C and Production acceptance | **BLOCKED** |

No APP GUI/proxy runtime, browser/WebView, CA installation, Auth session,
Worker, Gateway, WEB, or completed Supabase stack was started. The packaged
binary was invoked only for its two compiled-configuration reports. No game
target was resolved or contacted, and no Notary attempt or Presentation output
occurred.
This is not a measured end-to-end zero-traffic result because the APP runtime
never began. Task-owned diagnostic containers, networks, volumes, source
snapshot, build inputs, and package output were removed; pre-existing local
stacks and unrelated worktree changes were left untouched. No host firewall,
PAC, CA, or protected APP configuration was changed.

Hosted CI remains **NOT_CHECKED**. Stage A/B/C and Production acceptance
remain **BLOCKED** pending an egress-isolated local service path, real APP
readiness, and the remaining Notary/Presentation/Result and gameplay evidence.

## Internal Docker-only service connectivity — follow-up

**LOCAL_INTERNAL_SERVICE_VERIFIED:** This follow-up exercised the disposable
Supabase, dedicated WEB, Production-role Verification Worker, and Runtime
Config/Freshness services on one Docker internal network. It resolves the
earlier Supabase CLI startup failure recorded above: the internal network has
no published host ports, while the CLI expects loopback API/DB access. The
task-only initializer relay now provides that loopback path without switching
to a regular bridge, changing host firewall rules, or using
`--ignore-health-check`.

The run used Docker `29.10.0`, Supabase CLI `3.2.0`, PostgreSQL
`17.12.0.000`, Wrangler `4.135.0`, Node `22.21.1` on the host and `22.16.0`
in the service container, pnpm `10.14.0`, Miniflare `5.20261113.0-beta`, and
workerd `1.20261113.1`.

Commands from the repository root:

```sh
pnpm --dir packages/FUSOU-WEB run init:tlsn-testplay-supabase -- --internal-isolated
pnpm --dir packages/FUSOU-WEB run build:tlsn-testplay
pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY run typecheck
pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY run test:runtime
pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR run typecheck
pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR run test:runtime
```

The disposable network was `fusou-tlsn-testplay-supabase-wLio8e`; Docker
reported `internal=true` and IPv4 gateway mode `isolated`. Each task service
container was attached only to this network, and Docker had no effective
published service ports. The initializer's host-loopback TCP relay forwarded
only the CLI's API and DB connections to Supabase Kong (`kong:8000`) and
PostgreSQL (`db:5432`) through the internal network. The relay preflight
round-trip passed before the CLI started. Its temporary host listeners were
ports `43421` and `34509`; both were closed after cleanup.

The dedicated WEB build completed. The empty disposable DB applied all 25
original migration records after the initializer's historical precondition.
Internal Auth health returned HTTP 200, a real local Auth sign-in succeeded,
and an internal DB query succeeded. The Production-role Verification Worker
health endpoint returned HTTP 200 with `environment=production`,
`deployment_role=production`, `binding_mode=random`, Auth `supabase`, device
auth `external-endpoint`, and
`security_identity.trust_contract_valid=true`.

The Runtime Config service was reached as
`https://runtime-config.fusou.test`. The Manifest returned HTTP 200 (5,739
bytes; SHA-256 base64url
`AHCUazz7Xd7j6C1PT7xJIJ40MCwa45651jb0RLX6ZGg`) and matched the saved exact
bytes. All five artifacts also returned HTTP 200 and matched their saved exact
bytes and SHA-256 base64url digests:

| Artifact | Bytes | SHA-256 base64url |
|---|---:|---|
| `worker-reference` | 6,059 | `nmuLngUvrnMTWvD763MNrDew9efWARZYqyYl49RbXS8` |
| `origin-inventory` | 1,876 | `oPGCXkdYTkTCfif4bmujVhtHP-vOSmF1CB8R6eo-XZ0` |
| `target-approval` | 899 | `LMq3_l4PVfOv1K3rKXVekG1N7VOOxn5rQBZRr-J7z78` |
| `security-registry-set` | 408 | `_wC902u9WACSTPyER0A00g5H7359aq1ysI6p8HMQMgs` |
| `result-registry-envelope` | 673 | `2V_ojvyLaneNveeS_HBqzwPKbhEzZSCMRvKdyGXxt4` |

The existing verifier returned `MANIFEST_AND_SIGNED_PINS_VERIFIED`. The
Freshness POST returned HTTP 200; its signature and Manifest binding passed
verification, with latest epoch `2`. A local Node HTTPS edge validated the
test CA and hostname/SAN, and validated its HTTPS upstream to the local
Runtime Config service. TLS terminated at that adapter, not in workerd; the
adapter invoked the actual local Gateway Worker and did not provide a fixed
response.

Gateway typecheck passed and its runtime suite reported 12 PASS, 0 FAIL, 0
SKIP. Coordinator typecheck passed and its runtime suite reported 73 PASS, 0
FAIL, 0 SKIP.

### Boundaries and evidence status

An earlier local integration run in this work sequence observed
`POST /attestation/session` returning 201, WEB possession proof returning 200,
and proof replay returning 409. The actual Binding Authority DO binding was
used, but its stored record was not independently read in that run. The
pre-cleanup DB count snapshot for this follow-up showed one Auth user, zero
`user_devices`, one nonce-consumption row, zero TLSN proof-consumption rows,
and six rate-limit rows. Therefore those earlier API results are **OBSERVED**
history, not proof of durable device/proof rows in this follow-up DB; this
service check does not claim independent DO-state verification.

| Check | Status |
|---|---|
| Internal-only Docker topology and scoped initializer relay | **VERIFIED** |
| 25 migration records, local Auth health/sign-in, and DB query | **VERIFIED** |
| Production-role Worker health and trust contract | **VERIFIED** |
| Runtime Config Manifest, all five exact artifacts, and Freshness verification | **VERIFIED** |
| Session/proof API outcomes from the earlier local integration | **OBSERVED**; final DB snapshot did not corroborate proof-consumption persistence |
| APP build/GUI/Start and `get_tlsn_capture_readiness` | **NOT_CHECKED** in this service-only run; prior APP-start gate remains **BLOCKED** |
| Notary, Presentation, `/verify/tlsn`, Result, and game-server traffic | **NOT_CHECKED**; none was attempted |
| Hosted CI | **NOT_CHECKED** |
| Stage A/B/C and Production acceptance | **BLOCKED** |

No ordinary external network, regular bridge, host firewall rule, Cloudflare
service, real Supabase, game server, APP, Notary, Presentation, or
`/verify/tlsn` path was used. The task-owned containers, DB volume, network,
temporary credentials, CA/private keys, Miniflare state, and temporary
harnesses were removed. Root-owned runtime files were removed by a one-shot
cleanup container with networking disabled and only the task temp directory
mounted; no host permissions were changed. The task directory, Docker
containers/volume/network, and relay listeners were confirmed absent after
cleanup. The older `fusou-tlsn-testplay-supabase-yBcw5F` network and other
existing services were left untouched.

This follow-up verifies local service connectivity only. It does not advance
APP readiness, Hosted CI, Stage A/B/C, or Production acceptance.

## Explicit Verification Worker Queue execution — local implementation

**IMPLEMENTED; PARTIALLY VERIFIED LOCALLY:** On branch
`tlsn-first-testplay-candidate` at HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`, the Worker now selects Queue
execution only when Production environment and Production deployment role
explicitly set `TLSN_PRODUCTION_EXECUTION_MODE=queue`. An unset Production
mode continues to select Trigger; unknown values fail closed. Canary and
test-role mode selection remain separate. Queue mode with no
`TLSN_VERIFICATION_QUEUE` returns 503 before authentication, proof consumption,
or job creation. The health response reports the selected mode and Queue
binding availability.

The existing `/verify/tlsn` authentication, device proof, Session, binding,
and exact Presentation-to-R2/DO registration path is retained before sending
the schema-validated Queue message. The `queue()` consumer checks the current
Production role and trust digests, then compares the message's job, Session,
binding, owner, device, challenge, Presentation, input/output keys, and profile
against the Binding Authority record. It uses the existing completion path,
which reads the stored Presentation, performs WASM verification, signs and
persists the Result, reads the archive back, and commits the DO state. Queue
mode does not expose Trigger completion/input callbacks. A send exception is
treated as an unconfirmed outcome: the same job ID is returned with HTTP 503
`queue_enqueue_unconfirmed`; the DO is not failed, no replacement job is
created, and there is no Trigger/direct fallback.

At-least-once handling uses the existing DO lease and terminal state. A
consumed job is acknowledged only after authoritative Result readback; failed
or expired jobs are acknowledged; uncertain storage/authority outcomes retry.
An active `verifying` lease is not changed to failure by a duplicate: a first
delivery that observes another active execution is acknowledged, while a
redelivery (`attempts > 1`) waits for the lease. Focused policy tests cover
those dispositions and trust/DO mismatches. Local concurrent Queue delivery
was not exercised.

Queue producer/consumer wiring exists only in
`packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-worker-queue-test.mjs`,
which starts Miniflare Queue, R2, and the actual Worker entrypoint with
loopback-only outbound service access. The default Wrangler configuration and
current deployment contract were not changed; Production deployment still
requires Trigger. Any future switch must first drain existing Trigger jobs to
terminal states, then explicitly change the execution mode under a separately
approved deployment-contract change.

**CHECKS:** Verification Worker typecheck passed. The focused mode, Queue
policy, and Production Result contract suite passed **12/12**, with 0 failures
and 0 skips. Current-source WASM provenance passed for the exact HEAD using
the retained pinned Rust `1.98.1`, wasm-pack `0.15.1`, wasm-bindgen `0.2.128`,
and Binaryen `133` toolchain. `node --check` passed for both local Queue
scripts and both preserved local Trigger scripts. A disposable Miniflare
startup smoke returned Worker health HTTP 200 with `execution_mode=queue`;
it did not submit a Queue message or create a test job. The smoke was stopped
with its scheduled SIGINT; its process, listeners, and temporary directory
were confirmed absent.

| Queue verification | Status |
|---|---|
| Production default-to-Trigger, explicit Queue selection, and unknown-mode rejection | **VERIFIED** by focused tests |
| Runtime trust digest, role, DO identity, and lease disposition policies | **VERIFIED** by focused tests |
| Local Queue Worker/Miniflare startup and health reporting | **OBSERVED**; empty-config smoke only |
| Full test-role Auth → fresh Session → Complete Presentation → Queue → WASM → signed Result/R2/DO roundtrip | **NOT_CHECKED**; the earlier Trigger test does not establish Queue execution |
| Existing local Trigger end-to-end harness rerun | **NOT_CHECKED**; only its scripts' syntax and Trigger default selection were checked |
| Production Queue message delivery, binding/digest/job rejection, external callback rejection, and local-CA Presentation rejection | **NOT_CHECKED** |
| Actual duplicate/concurrent Queue delivery and same-job Result idempotency | **NOT_CHECKED**; only disposition policy tests ran |

## Local Queue runtime follow-up — 2026-11-24

**VERIFIED (local test role only):** The existing dirty/untracked worktree was
preserved on `tlsn-first-testplay-candidate` at HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`. The already initialized
internal-isolated Supabase and dedicated WEB were reused. The Queue runtime
used the actual Worker entrypoint, Miniflare Queue, R2, and
`TlsnBindingAuthorityDurableObject`; its outbound service wrapper allowed only
the configured loopback Supabase/Auth origins.

The normal release Notary binary used by the existing Rust fixture was
`notary-normal-target/release/fusou-notary`, SHA-256
`0d8ba4894bcec0d9f6980919b131f4f7ffd601d9e18f21a86eb50ffc6958f694`.
`operational::worker_session_grant_produces_independently_verified_complete_presentation`
passed **1/1** for each fresh Session used below. One initial fixture invocation
hit an existing output filename (`create_new`); it did not overwrite that
file. The fixture was rerun with a fresh Auth user/device/Session and unique
output paths and passed.

### Queue success, rejection, and uncertain send

For Session `97839b47-98af-4636-86d4-8b9170bc4a52`, job
`42dcf315-3b46-4b2f-b621-47665a9d5a23` returned HTTP 202 and status HTTP 200
with `verified=true`. The DO reached `consumed`; exact status Result bytes
matched R2, the independent inner signature and consume receipt checks passed,
and the Result's Presentation digest matched the fresh Complete Presentation.
Presentation SHA-256 (base64url) was
`oNlJhJ7kU-fPCfDtjtLiPlTNjjVR9Iz1ON2xTuT7DWU`; Result SHA-256 (base64url)
was `jYCFllm0GXjkro0HpLtqrVkSpbTMWFHm08OnD7LNpJM`. The Presentation input
was removed after commit, one attempt Result archive remained, and the Queue
backlog drained to zero.

While that job held an unexpired `verifying` DO lease, the harness invoked the
same real `queue()` handler through its local dispatcher and delivered
Production-shaped role/trust data, an invalid origin-policy message, and
job-ID, Session-ID, Presentation-digest, input-key, and binding-ID mismatches.
Each was acknowledged without changing the valid job's lease; the original
job subsequently reached `consumed`. A same-job duplicate was published while
the lease was active and after commit (both publish responses HTTP 202); the
consumer acknowledged replays and the Result bytes, object key, and R2 object
set remained unchanged. Miniflare's configured `maxBatchSize` is one, so this
is a controlled concurrent invocation of the actual consumer while the first
invocation held the lease, not evidence about Cloudflare Queue scheduling.
The messages were delivered to a **test-role** Worker; these results do not
establish Production runtime trust rejection.

The corruption case used a separate fresh user/device/Session and reached the
consumer: request HTTP 202, terminal status HTTP 200 with `verified=false`,
DO `failed`, Presentation input retained, and no signed Result archive.

The previously requested Trigger regression also passed with a fresh
Session/Presentation: HTTP 202 submission, HTTP 200 completion callback, and
HTTP 200 `verified=true` status. The Result was 2,645 bytes with SHA-256
(base64url) `ZXeYv5KRgS-C3QHwJRadU1rAbFNco_0lktmWihr06OI`; independent inner
signature, receipt, exact status/R2 bytes, and bindings were checked. Duplicate
submission returned HTTP 409, completion replay was idempotent, and the
committed Result did not change.

For the queue-send-unknown regression, a test-only
`TLSN_TEST_QUEUE_SEND_ACK_LOST_AFTER_ACCEPTANCE` switch was added. It is
effective only when `TLSN_ENVIRONMENT=test` and throws after the real local
Queue producer accepts the message; it does not alter Production behavior or
simulate a Cloudflare transport failure. With a distinct fresh Session,
`/verify/tlsn` returned HTTP 503 `queue_enqueue_unconfirmed` and job
`f5df611e-c6a2-4713-95a4-c12aa030aac6`. Replaying the same device proof
returned HTTP 409 `device_possession_replayed` and no new job ID. The local
Trigger executor state was unchanged. The accepted Queue message for the
returned ID was consumed and status reached HTTP 200 `verified=true`; DO was
`consumed`, exact Result/R2 bytes and signatures were checked, and duplicate
delivery remained idempotent. Presentation SHA-256 (base64url) was
`f_UOA_xQNzIdnyH4B9DUGlw25VZ3sgBRPcW6j5ZdDek`; Result SHA-256 (base64url)
was `hHOjqhWRx4mfUHhdOoxhIbhS8Gw9IpK5fNXHYLypVWo`.

### Production-mode boundary and remaining gaps

A separate local Wrangler Worker was started with
`TLSN_ENVIRONMENT=production`, `TLSN_DEPLOYMENT_ROLE=production`, and
`TLSN_PRODUCTION_EXECUTION_MODE=queue`, but deliberately had no Queue binding
or Production trust configuration. Health returned HTTP 503 while reporting
`execution_mode=queue` and `execution_binding_configured=false`.
Unauthenticated `POST /verify/tlsn` returned HTTP 503
`queue_unconfigured` before authentication/proof handling. A POST to
`/internal/tlsn/verification-complete` returned HTTP 404 `not_found`.
These verify local mode selection, missing-binding refusal, and callback
gating only; they do not prove a Production consumer run.

| Boundary | Status |
|---|---|
| Test-role Queue valid Result, R2/DO/signature checks, duplicate delivery | **VERIFIED** |
| Test-role corruption reaches WASM/terminal failure without a Result | **VERIFIED** |
| Accepted-then-unconfirmed Queue send returns the same job ID without Trigger fallback | **VERIFIED** with the test-only fault switch |
| Production mode with missing Queue binding and external Trigger callback refusal | **VERIFIED** locally; other Production configuration intentionally absent |
| Production Queue consumer role/origin/trust-digest/DO mismatch behavior | **NOT_CHECKED** in a Production runtime; test-role consumer/policy tests are not a substitute |
| Production rejection of the local-CA Presentation | **NOT_CHECKED**; no complete Production Queue/trust fixture was started |
| Hosted CI, formal execution receipt, and APP Result acceptance | **NOT_CHECKED** |
| Stage A/B/C and Production acceptance | **BLOCKED** |

**CHECKS:** Worker typecheck passed. The execution-mode, Queue-policy, and
Production Result contract tests passed **12/12**, with 0 failures and 0
skips. Current-source WASM provenance reported
`VERIFIED_LOCAL_CONSISTENCY` and source commit binding
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`. `node --check` passed for both
local Queue harnesses.

**ISOLATION AND CLEANUP:** Docker inspection confirmed the task network
`fusou-tlsn-testplay-supabase-c4KQZY` had `Internal=true` and
`bridge.gateway_mode_ipv4=isolated`; its containers were attached only to that
network. Inspection also showed Docker port bindings for DB `33493` and Kong
`43723` while the stack was running, so this run does not claim that Docker
created no host port mappings. The task's five Supabase/relay containers, its
DB volume, and its network were stopped and removed; the older
`fusou-tlsn-testplay-supabase-yBcw5F` network was left untouched. WEB, Queue,
and local Production Worker processes were stopped. Local checks confirmed
ports `19002`, `19003`, `8787`, `8788`, `8789`, `33493`, and `43723` closed,
and the private run directory containing temporary credentials, keys, CA,
R2/DO state, and artifacts was removed. No Cloudflare, Trigger.dev, game
server, `fusou.dev`, APP build, stage, commit, push, or Actions run occurred.

**REPEATABLE LOCAL COMMANDS:** Start the test-role harness with a private
`RUN_DIR` containing the existing local configuration. For the uncertain-send
case, set the test-only switch on the harness process:

```sh
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node --experimental-transform-types \
  packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-worker-queue-test.mjs serve

# Or, for the deterministic accepted-then-unconfirmed case:
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
FUSOU_LOCAL_QUEUE_SEND_ACK_LOST_AFTER_ACCEPTANCE=true \
  node --experimental-transform-types \
  packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-worker-queue-test.mjs serve

FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node --experimental-transform-types \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs prepare-user
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node --experimental-transform-types \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs issue-session
# Run the normal-Notary Rust fixture above with FUSOU_TEST_* inputs/outputs from the private run.
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
FUSOU_LOCAL_SESSION_FILE="$RUN_DIR/sessions/$SESSION_ID.json" \
FUSOU_LOCAL_PRESENTATION_FILE="$RUN_DIR/presentation-$SESSION_ID.bin" \
  node --experimental-transform-types \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-queue-test-client.mjs uncertain
```
| Cloudflare Queue/Worker deployment, formal execution receipt, accepted Evidence, APP Result receipt, Hosted CI | **NOT_CHECKED** |
| Production acceptance | **BLOCKED** |

The prior local Supabase/WEB/Trigger services and their task credentials were
already cleaned up, and no fresh Auth Session or Presentation was created for
this Queue run. No Cloudflare Queue, Trigger.dev, real Supabase, APP, Notary,
game server, or external endpoint was contacted. No Queue deployment settings
were enabled, and no files were staged, committed, or pushed. These local
implementation checks do not advance Stage A/B/C or Production acceptance.

## Local Production Queue rejection verification

**SCOPE:** This run verifies only the local Production-role Queue trust and
consumer boundaries. The checkout remained at `tlsn-first-testplay-candidate`,
HEAD `0dd7a8e92d3ad90b7fc6a9865741c9273266534c`; existing worktree changes
were preserved. No Worker production source, tracked Inventory/Approval, or
deployment configuration was changed for this test. The local-only
`local-production-queue-test.mjs` synchronization harness was corrected to
bridge its test barrier through the same loopback Node admin server, avoiding
cross-request Promise state in Workerd.

**ISOLATION:** The task-owned Supabase stack reports 25 migrations. Its Docker
network had `Internal=true` and `bridge.gateway_mode_ipv4=isolated`. DB and
Kong retained random port values in Docker `HostConfig.PortBindings`, but
their runtime `NetworkSettings.Ports` entries were `null`; `docker ps` showed
only container ports, not host-published ports. The task relay had no port
bindings. Local Auth/WEB/Worker traffic used the task-owned relays; no
Cloudflare, Trigger.dev, real Supabase, `fusou.dev`, or game endpoint was
contacted.

**PRODUCTION HEALTH:** `/health` returned HTTP 200 with
`execution_mode=queue`, `execution_binding_configured=true`, and
`trust_contract_valid=true`. The runtime values matched the local trust
summary:

| Trust input | SHA-256 (base64url) |
| --- | --- |
| Origin Inventory | `GxuuiqFckRvMhKRR5ersCTutAYG9VlgUtQDwZDu1jV8` |
| Target Approval artifact | `dX-LGwyMweYVozcyz3i6Yo0_RxyZZpaf-5XtgBFlMaY` |
| Security Registry Set | `KAmWECZnA_8BBDR7PYp0SLmMNS75vQPwgg-_afsYUgc` |

`TLSN_TRUST_ROOT_CERTIFICATE_DER` was absent (`production_trust_root_bound=false`).
The external `/internal/tlsn/verification-complete` callback returned HTTP 404
`not_found`.

**FRESH FIXTURE:** A new non-anonymous Supabase user and Ed25519 device were
registered, signed in, and used for Session
`06c42836-d97a-49e1-8735-6e29a8fa03df`. The normal release Notary was rebuilt
from the current proxy worktree with
`cargo build --locked --release --features operational-notary --bin fusou-notary`;
the binary had no fault-injection feature. Its SHA-256 was
`DYukiUvOwNn2mAkZsTH09__WAdnhjyGobrUP_GlY9pQ` (hex
`0d8ba4894bcec0d9f6980919b131f4f7ffd601d9e18f21a86eb50ffc6958f694`).
The existing Rust fixture
`operational::worker_session_grant_produces_independently_verified_complete_presentation`
passed 1/1 (13 filtered). It produced a 3,481-byte Complete Presentation for
`capture.fusou.internal`; independent verification with the local test CA
passed. The exact Presentation SHA-256 (base64url) was
`_-6WLUu6PoCdM3Tu-uOx4irw6ooexQx4uot8joHn7aw`.

**QUEUE MISMATCHES:** The authenticated `/verify/tlsn` request returned HTTP
202 and queued job `fc1b0cf9-d63e-4e17-8a43-1264f34178aa`. Thirteen
role/origin-policy/trust-digest/DO-binding mismatch variants were passed
through the actual Worker `queue()` handler while the valid job was
`processing`; each was acknowledged and the DO/R2 snapshot was unchanged.
While the valid job held an unexpired `verifying` lease, a separate job-ID
mismatch was also acknowledged without changing the lease, Result fields, or
R2 object set. The test-only barrier was released immediately after that
comparison.

The unmodified Queue message then reached the actual Queue consumer once.
The authenticated status endpoint returned HTTP 200,
`verified=false`, `status=not_verified`, and
`verification_failure_code=verifier_failed`. Secret-free Worker instrumentation
identified `failure_stage=wasm_verification`; no Result digest, consume
receipt, or success archive was created. The DO ended `failed`, and R2
contained only the original `presentation.bin` object (3,481 bytes, the exact
Presentation digest above); Queue backlog was zero. The harness event log
contained one actual Queue delivery and 13 controlled handler entries. The
test command reported all 13 processing mismatches and the active-lease
mismatch individually as acknowledged/unchanged. The stage was
`wasm_verification`; the surfaced error type was `unknown`, so a more specific
internal WASM failure subcode remains **UNKNOWN**.

Two earlier attempts did not reach WASM: the first used a Workerd
cross-request Promise barrier and the second kept barrier state in a host
closure that was not shared with the admin poller. Both were abandoned without
claiming a Production verification result or reusing their Session/job for
the successful run. A post-restart Session request using the previous device
was also rejected with `409 device_nonce_replayed`; a new user/device and
fresh Session were used for the successful run.

**CHECKS:** Worker typecheck passed. Execution-mode, Queue-policy, and
Production Result contract tests passed **12/12**, with 0 failures and 0
skips. The local-CA Rust Presentation fixture passed 1/1. Current-source WASM
provenance passed with source commit binding `VERIFIED` for
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`; the pinned tools were
`wasm-pack 0.15.1`, `wasm-bindgen 0.2.128`, `wasm-opt 133`, Rust 1.98.1, and
Clang 18.1.3. The existing WASM artifact was provenance-verified, not rebuilt.
The local Production Queue harness passed `node --check`.

**REPEATABLE COMMANDS:** After creating a task-owned run with
`pnpm --dir packages/FUSOU-WEB run init:tlsn-testplay-supabase --internal-isolated`
and applying the existing local Production trust fixture, use:

```sh
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs serve

FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs health
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs build-notary
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs callback-probe
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs prepare-user
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs issue-session
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs prepare-fixture
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs submit "$SESSION_ID"
JOB_ID="$(node -e 'const fs=require("node:fs"); process.stdout.write(JSON.parse(fs.readFileSync(process.argv.at(-1), "utf8")).job_id)' "$RUN_DIR/production-queue-job.json")"
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs mismatches "$JOB_ID" processing
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs mismatches "$JOB_ID" lease
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs status "$JOB_ID"
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" \
  node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs verify-logs "$JOB_ID"
```

**STATUS:** Local Production Queue mismatch rejection and local-CA
Presentation rejection through the WASM stage are **VERIFIED**. Hosted CI,
APP Result receipt, accepted Evidence, and formal execution receipt are
**NOT_CHECKED**.
Stage A/B/C and Production acceptance remain **BLOCKED**.

**CLEANUP:** After recording the measurements, the task-owned Supabase
containers and data volumes were stopped/deleted; the relay container and
internal network were removed. The WEB, Worker, and local relays stopped;
ports `8787`, `8788`, `9443`, `19004`, and the temporary DB/Kong ports were
confirmed closed. The private run directory, including credentials, CA,
keys, R2/DO state, logs, binaries, and temporary WASM toolchains, was removed.

## Production-default certificate-path rejection comparison — 2026-11-24

The earlier run's `UNKNOWN` WASM exception classification at the top of this
section is retained as its historical observation. This fresh run establishes
the failing call and fixed diagnostic for the new Presentation; it does not
identify a more specific cause such as an untrusted root versus certificate
expiry.

**SOURCE AND ISOLATION:** Branch `tlsn-first-testplay-candidate`, HEAD
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`. The disposable Supabase stack used
`--internal-isolated`; its Docker network was internal and the API/DB access
used only the initializer's loopback relay. No Production trust root was bound
to the Worker. No cloud Worker, Trigger.dev, game server, or external trigger
was contacted.

Production `/health` returned HTTP 200 with `execution_mode=queue`,
`execution_binding_configured=true`, and
`security_identity.trust_contract_valid=true`. The configured digests matched:

| Trust input | SHA-256 (base64url) |
| --- | --- |
| Origin Inventory | `GxuuiqFckRvMhKRR5ersCTutAYG9VlgUtQDwZDu1jV8` |
| Target Approval | `8iCUocKj0N_Q0xmHQq5_c938SfxigslnCX9pyyY-1c8` |
| Security Registry Set | `oK4HRxhQKLoaXuQe5SMDiuBKipk9VwTpP7B4gQMG0jc` |

The fixture used the normal `operational-notary` release binary, built from
the local `packages/FUSOU-PROXY/proxy-https` source; its SHA-256 (base64url)
was `DYukiUvOwNn2mAkZsTH09__WAdnhjyGobrUP_GlY9pQ`. The pinned Notary public
key SHA-256 was
`IMpo0iAm2eXVs8XXtO13f9WG9Vw_pvBCkz4wkpXToZ4`. A fresh non-anonymous local
Auth user and registered device received a new Worker Session (HTTP 201); the
Session receipt signature was verified.

The existing Rust test
`operational::worker_session_grant_produces_independently_verified_complete_presentation`
passed 1/1 and generated a Complete Presentation for
`capture.fusou.internal` from that Session. The exact Presentation was 3,481
bytes with SHA-256 (base64url)
`lpRvt3pRyfGJndj3AHEpqXS6EoPa2RUvH42NK79MyxA`.

**SAME-BYTE COMPARISON:**

| Verification path | Result |
| --- | --- |
| Independent Rust verification with the fixture CA and pinned Notary key | `PASS` |
| Current-source Worker WASM `inspect_alpha15_server_identity`, default trust store, no custom root | `REJECTED`; `exception_kind=wasm_string`; `diagnostic_code=certificate_path_invalid` |
| Presentation digest before/after direct WASM inspection | Identical: `lpRvt3pRyfGJndj3AHEpqXS6EoPa2RUvH42NK79MyxA` |

The fixed diagnostic was `failed to verify certificate path to provided
trust anchors`, corresponding to `ServerCertVerifierError::InvalidPath`.
The observed evidence establishes certificate-path rejection, not the
particular path-validation subcause.

**ACTUAL QUEUE RESULT:** One authenticated `POST /verify/tlsn` submitted those
exact bytes and returned HTTP 202 (`status=queued`). The real Queue consumer
received one actual Queue delivery. Fourteen controlled mismatch deliveries
(13 while the legitimate DO job was `processing`, one while its verification
lease was active) were acknowledged without changing the legitimate DO/R2
state. The held active lease was observed as `verifying` and preserved until
the barrier was released.

The real job then failed at `wasm_verification`. Sanitized Worker observations
identified the failing call as `inspect_alpha15_server_identity`, with
`wasm_string` and `certificate_path_invalid`. Authenticated status returned
HTTP 200 with `verified=false` and `status=not_verified`; the DO was `failed`
with `verification_failure_code=verifier_failed`. The result digest was null,
and no consume receipt or success archive was created. R2 contained only
`tlsn-verification/<job>/presentation.bin` (3,481 bytes) with the exact
Presentation digest above.

The first `verify-logs` attempt exposed that the pre-existing `serve` command
did not persist Worker stdout. The live stdout contained the actual Queue,
mismatch, and sanitized WASM events; an allowlisted, private event transcript
made from those observed records passed `verify-logs` with 1 actual delivery,
14 controlled deliveries, and the expected diagnostic. The local harness now
persists only allowlisted event fields and fixed diagnostic codes; it rejects
unknown event shapes and never writes raw error text, certificate data,
Presentation bytes, keys, proofs, or tokens to that log.

**VALIDATION:** Classification regression cases passed 5/5; Verification
Worker typecheck passed. Execution-mode tests passed 4/4, Queue-policy tests
passed 4/4, and Production Result contract tests passed 4/4. Current-source
WASM build/provenance had already passed earlier in this run with source
binding `VERIFIED` and the pinned toolchain (Rust 1.98.1, wasm-pack 0.15.1,
wasm-bindgen 0.2.128, wasm-opt 133, Clang 18.1.3). A later provenance
re-invocation was blocked because the ambient `PATH` did not contain
`wasm-bindgen`; no WASM source input or artifact changed after the successful
provenance check. The generated WASM SHA-256 (base64url) was
`RN0aIqOOlpQINFgJmNHsI7Ma0yxEbc8_erbfvMtSHnE`.

**REPEATABLE COMMANDS:** After the existing `--internal-isolated` setup,
temporary trust fixture configuration, and dedicated WEB/Worker startup, run:

```sh
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs health
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs prepare-user
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs issue-session
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs prepare-fixture
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs inspect-wasm
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs submit "$SESSION_ID"
JOB_ID="$(node -e 'const fs=require("node:fs"); process.stdout.write(JSON.parse(fs.readFileSync(process.argv.at(-1), "utf8")).job_id)' "$RUN_DIR/production-queue-job.json")"
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs mismatches "$JOB_ID" processing
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs mismatches "$JOB_ID" lease
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs status "$JOB_ID"
FUSOU_LOCAL_TEST_RUN_DIR="$RUN_DIR" node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs verify-logs "$JOB_ID"
```

**STATUS:** This fresh local Production-role certificate-path rejection is
**VERIFIED**. The earlier run's `UNKNOWN` remains accurate for that earlier
observation. Hosted CI, APP Result receipt, accepted Evidence, and formal
execution receipt are **NOT_CHECKED**. Stage A/B/C and Production acceptance
remain **BLOCKED**.

**CLEANUP:** The WEB, Worker, and relay processes stopped; loopback ports
`8787`, `8788`, `9443`, `19004`, `33925`, and `34213` were confirmed closed.
The task-owned Supabase containers and database volume were stopped/removed,
and only the verified task-owned relay container and internal network were
removed. The private run directory and generated WASM outputs are removed
after the recorded measurements.

## Remote Worker Queue-enqueue Uncertainty Recovery

**SCOPE:** Local Rust integration tests against a loopback HTTP Worker fixture.
No APP binary, live Worker, origin, cloud service, or game server was used.
The source state was branch `tlsn-first-testplay-candidate` at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`; pre-existing worktree changes and
untracked harnesses were preserved.

**IMPLEMENTATION:** `RemoteWorkerVerificationBackend` now polls the existing
status endpoint only when the initial response is HTTP 503 with
`verified=false`, the exact error `queue_enqueue_unconfirmed`, and a Worker
UUID v4 job ID. It uses the existing status request and Result acceptance
path. It does not resend `/verify/tlsn`, the Presentation, or device proof.
The existing HTTP 202 payload contract, synchronous success path, generic
503 mapping, Trigger error mapping, poll deadline, and cancellation behavior
remain unchanged.

**OBSERVED:** The recovery fixture returned `503 queue_enqueue_unconfirmed`,
then `202 processing`, then `200 verified=true` for the same job. The initial
POST count was 1 and status query count was 2. Both status requests carried
the same job ID, Session ID, binding digest, canonical user ID, and device ID;
they did not contain Presentation bytes or device proof. The test verifies
the initial device proof and accepts the signed Complete Result through the
existing signature, Presentation, transcript, Session, binding, target, and
device checks. The Result fixture pins both Production authority digests.
The registered exact Worker response bytes matched `result-exact.bin`
byte-for-byte. The candidate manifest remained
`INCOMPLETE_MISSING_EXECUTION_RECEIPT`; no formal execution receipt was
present or claimed. The archive fixture's `consume_receipt` value exists only
to exercise the existing candidate writer and is not asserted as a valid
receipt.

**REJECTIONS AND COMPATIBILITY:** `queue_unconfigured`, Trigger errors,
generic 503 responses, malformed/non-v4 job IDs, and a response with
`verified=true` did not start status polling. An initial POST timeout made
one POST and no status query. A changed job ID in an interim 202, terminal
`verified=false`, invalid inner signature, and Session binding mismatch
registered no Result. A status-poll timeout did not create a new job, resend
the capture, or fall back to Trigger. Existing ordinary 202-to-status and
synchronous 200 success paths both passed.

**VALIDATION:** The five new exact test selectors passed 5/5. The complete
`result_binding_tests` module passed 12/12, including both independent
Production digest pins, and the five existing capture/cancellation cleanup
selectors passed 5/5. Rust formatting and edited-file whitespace checks
passed. The workflow parsed as YAML, and all five new exact names were found
by Cargo's test listing. Compilation emitted the existing unused
`from_verified_alpha15_partial` warning in the verifier crate.

**REPEATABLE COMMANDS:** From the repository root, using Rust 1.98.1 and a
temporary `CARGO_TARGET_DIR` (choose a fresh path for a clean rebuild):

```sh
manifest=packages/FUSOU-PROXY/proxy-https/Cargo.toml
run_exact_test() {
  CARGO_TARGET_DIR=/tmp/fusou-proxy-queue-recovery-target \
  CARGO_NET_OFFLINE=true \
    cargo +1.98.1 test --locked --offline --lib --features synthetic-tlsn \
      --manifest-path "$manifest" "$1" -- --exact
}
run_exact_test real_tlsn::tests::queue_enqueue_unconfirmed_requires_exact_error_and_worker_uuid_v4
run_exact_test real_tlsn::tests::result_binding_tests::remote_backend_recovers_unconfirmed_queue_result_once_and_preserves_exact_candidate_bytes
run_exact_test real_tlsn::tests::result_binding_tests::remote_backend_preserves_accepted_202_and_synchronous_success
run_exact_test real_tlsn::tests::result_binding_tests::remote_backend_does_not_poll_other_503_responses_or_retry_initial_timeouts
run_exact_test real_tlsn::tests::result_binding_tests::remote_backend_rejects_mismatched_jobs_unverified_results_and_invalid_signatures_or_bindings
```

The five selectors are added to the existing Proxy test step in
`tlsn-testplay-candidate.yml`.

**STATUS:** This proves local Proxy recovery behavior only. APP Result
receipt, Hosted CI, formal execution receipt, and accepted Evidence are
**NOT_CHECKED**. Stage A/B/C and Production acceptance remain **BLOCKED**.

## Linux APP Queue-enqueue Recovery Attempt

**SCOPE AND OUTCOME:** One run used a task-only source snapshot and disposable
Linux GUI, D-Bus, HOME, local Runtime Config/Freshness, Supabase Auth/WEB, and
dummy HTTPS origin. No successful contact with a game server, public service,
Cloudflare, or Trigger.dev was observed. Isolated WEB startup emitted
`EAI_AGAIN workers.cloudflare.com` while Wrangler attempted to fetch the
`Request.cf` object, then fell back to its default placeholder. The APP was
built with Rust 1.98.1 and the
`tlsn-production` and `custom-protocol` features. Source snapshot SHA-256:
`ff4d701282f14ed1518e4583bf13714c9ba48d55c765d40dbb96becb50318e43`.
APP binary SHA-256:
`3b0e0b1ecc29e6b00c751b3d69ad000eef0416224689110771d87a93a09321ae`;
size: 91,726,904 bytes. The source state was
`tlsn-first-testplay-candidate` at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`; existing worktree changes were
preserved.

**OBSERVED:** The APP was started with Run Proxy Server enabled and Open
KanColle disabled. A readiness snapshot showed `Overall: ready`, and a fresh
Worker Session issuance returned HTTP 201 at `2026-11-24T07:21:35.215Z`.
That snapshot did not establish capture-time freshness. At the single capture
attempt (`2026-11-24T07:25:34Z`), APP revalidation failed with
`Worker reference is not fresh`. The APP logged that the TLSN origin request
was not sent and ordinary proxy fallback was used. The dummy origin observed
exactly one empty-body `POST /kcsapi/api_get_member/require_info`, returned
HTTP 200 with 83 response bytes, and the APP subsequently reported that the
response omitted `api_firstflag`. This parser issue was secondary; the
capture-time Worker-reference freshness failure stopped TLSN first.

No request reached the local `/verify/tlsn` or `/verify/tlsn/status` handler:
initial POST count 0, status count 0, and Result-generation count 0. No job ID,
Complete Presentation, Presentation digest/length, final status bytes,
`result-exact.bin`, or candidate was produced. Therefore this run does not
demonstrate `503 queue_enqueue_unconfirmed` recovery or APP Result receipt and
save. There is no candidate to label
`INCOMPLETE_MISSING_EXECUTION_RECEIPT`.

**REPEAT PROCEDURE:** Use a fresh isolated task environment and fresh user,
device, and Worker Session. Refresh the Worker reference immediately before
capture and verify its freshness at the actual capture-time revalidation
boundary; do not rely on a cached readiness panel. Configure the dummy origin
to return an APP-parser-compatible response including `api_firstflag`, then
make only the single permitted proxy request. Count the origin request and
the local result-handler requests independently. Continue to require one
initial POST, same-job status polling, exact Result-byte comparison, signature
and binding checks, and the candidate's missing-receipt state only if a
candidate is actually created.

**CLEANUP AND STATUS:** The APP exited, and PAC readback in the task-only
D-Bus session was mode `none` with an empty URL; host PAC, CA, and HOME were
untouched. Task containers, database volume, and both task networks were
removed; no task listener or host port mapping remained. The operator
reported that deletion of the task directory stopped on root-owned files.
The directory and earlier temporary output were left for the operator.
This attempt's APP Result receipt and candidate save are **BLOCKED**
at capture-time Runtime Config freshness. Hosted CI, formal execution
receipt, and accepted Evidence are **NOT_CHECKED**. Stage A/B/C and Production
acceptance remain **BLOCKED**.

## Linux APP local Result-recovery re-run — HOME11

**SCOPE:** This attempt used the existing disposable Linux APP, dedicated
desktop/D-Bus, local Runtime Config/Freshness, local Auth/WEB, local Notary,
and dummy HTTPS origin only. No game, public service, Cloudflare, or
Trigger.dev connection was used. Repository state remained on
`tlsn-first-testplay-candidate` at
`0dd7a8e92d3ad90b7fc6a9865741c9273266534c`; existing worktree changes were
preserved. The previously recorded APP binary SHA-256 for this build is
`5cd7a03fe1865b22d8e6a5987d2f502a2b618f95c22a7307529c1750c85fa29e`.

**OBSERVED — RUNTIME CONFIG AND SESSION:** The local Worker health response
was HTTP 200 with Production Queue mode, configured binding, and a valid trust
contract. The signed Manifest was issued at
`2026-11-24T13:26:21.986Z`; its exact-byte SHA-256 was
`bOuIqX6XgxqxklduoTB6G7ISMHzCdG23uW7ZU1kYtgw`. The APP's persisted accepted
Manifest digest matched. Run Proxy Server was enabled and Open KanColle was
disabled. APP start was clicked at `2026-11-24T13:27:24.722Z`; the new Worker
Session returned HTTP 201 at `2026-11-24T13:27:24.920Z` and had expiry
`2026-11-24T13:57:24.903Z`. The `Overall: ready` label itself was not
observed in the running APP UI and remains **NOT_CHECKED**.

**OBSERVED — SINGLE PROXY REQUEST:** Immediately before the one actual proxy
request, origin count and local Result-handler observation count were both
zero. The capture began at `2026-11-24T13:33:54.229Z`, 452.243 seconds after
the Worker reference observation, with 147.757 seconds remaining in its
600-second window (27.757 seconds beyond the required 120-second start
margin). One HTTP/1.1 POST to
`/kcsapi/api_get_member/require_info` through the APP proxy returned HTTP 200.
The dummy origin recorded exactly one request at
`2026-11-24T13:33:56.533Z`; its 329-byte response SHA-256 was
`3c68e7c9628377b355ac6582cba90ebe544cdb01713a0ea25a74dce943220127`.
The APP origin-send journal recorded one `send_intent` and
`outcome=response_received`.

**BLOCKED — TLSN CAPTURE AND RESULT:** The local Result handler observed zero
`/verify/tlsn` and zero status requests. No `503 queue_enqueue_unconfirmed`,
job ID, Presentation, Presentation digest/length, signed Result, final status
body, `result-exact.bin`, or candidate was produced. The HOME11 task-local APP
configuration had `capture_enabled=false`, an empty `capture_output_path`,
and `proxy.tlsn.candidate_capture_enabled=true`. The first two values disable
the optional raw client-wire capture hook. The TLSN forwarder and its
candidate output use separate settings. The correlated TLSN send-journal
entry reaches `response_received`, before the background proof starts.
The exact post-response stop is **UNKNOWN**. This run did not identify a
Notary, proof, deadline, cancellation, or artifact-write failure. A Settings-page “Load slot item data” action produced no
origin request; the single proxy POST above was the only origin request, and
it was not retried. There is no candidate to label
`INCOMPLETE_MISSING_EXECUTION_RECEIPT`.

**REPEAT PROCEDURE:** Use a new isolated HOME, user, device, Session, signed
Worker reference, and Manifest. Verify the resolved `proxy.tlsn.enabled`,
`proxy.tlsn.candidate_capture_enabled`, and an absolute, writable,
task-owned `proxy.tlsn.artifact_output_path`. Keep optional raw client-wire
capture off unless that separate output is part of the test. Start with Run
Proxy Server on and Open KanColle off. Read the live readiness panel and
check reference age, Session expiry, and the accepted Manifest digest
before sending one new request. After HTTP 200, keep the APP running and
observe the latest capture state until success or a named stop. Correlate
the APP log, Notary, send journal, and Worker requests before cleanup.
See the [operator procedure](../FUSOU-TLSN-VERIFICATION-WORKER/docs/production-evidence-operator-runbook.md#observing-the-app-after-the-origin-replies).
Wrangler child-process propagation of `CLOUDFLARE_CF_FETCH_ENABLED=false`
and its DNS-attempt status were **NOT_CHECKED** for HOME11.

**STATUS:** APP Result receipt and candidate save are **BLOCKED** following
the origin response. APP `Overall: ready` text is **NOT_CHECKED**. Hosted CI, formal execution receipt, and accepted Evidence
are **NOT_CHECKED**. Stage A/B/C and Production acceptance remain
**BLOCKED**.

**CLEANUP:** Sent SIGINT to the APP and confirmed it stopped. In the
isolated D-Bus session, PAC readback after shutdown was
`org.gnome.system.proxy mode='none'` and `autoconfig-url=''`. Removed this
attempt's APP desktop, origin, services, and GC58An Supabase containers,
network, and database volume. No listener for the task's local ports
remained. The older `cn2pPT` stack and prior root-owned
`/tmp/fusou-app-result-7zBsMq` directory were left untouched. Removed only
the current user-owned `/tmp/fusou-app-result-retry-9NfTeJ` directory.

## APP post-response capture diagnostics — 2026-11-25

The read-only APP readiness report now exposes `capture_execution_state` for
the current or most recent attempt in the running forwarder. The UI displays
this state independently from overall readiness and clears it on recheck
until the new snapshot arrives. The console reports the final state of a
completed post-response task. No request, grant, signing, or receipt behavior
changed. The local WEB harness explicitly disables Wrangler's online
`Request.cf` fetch in its child environment.

**CHECKS:** Rust 1.98.1, locked and offline. The Proxy capture harness passed
38/38, including the case where the origin HTTP response is preserved, a
proof failure stays observable after cleanup, and the verifier and Result
boundary are never called. The APP-source harness passed 44 unit tests and
one shared-vector test. The actual Proxy Result-binding suite passed 12/12,
including same-job recovery and exact candidate bytes. The separate-process
Notary Complete/Sparse loopback test passed 1/1 on its separate rerun in
17.41 seconds. Its initial run reached the existing 60-second deadline
during transport while a compile was running. The cause of that first
timeout was not determined.

The Chromium readiness regression passed 1/1. The Vite build with an empty
dotenv directory passed, and the isolated native APP
`cargo check --locked --offline --features tlsn-production,custom-protocol`
passed. The snapshot omitted the APP roaming configuration. A separate
no-network Wrangler smoke returned the local `Request.cf` default without a
fetch warning. The five local WASM diagnostic classification cases passed.

**OPEN:** This change has not been exercised in a new native APP GUI capture.
The HOME11 post-response stop remains **UNKNOWN**, and actual APP Result
receipt and candidate save remain **NOT_CHECKED**. Hosted CI, formal
execution receipt, and accepted Evidence remain **NOT_CHECKED**. Stage A/B/C
and Production acceptance remain **BLOCKED**.

## 2026-12-10 `require_info` Complete parser / Session-context optimization

The Complete `require_info` parser now borrows unescaped UTF-8 strings and
skips retaining opaque string values while still validating escapes, Unicode,
object-key uniqueness, HTTP framing, and the complete JSON body. On the same
169,994 B synthetic response (169,500 B JSON, 18 chunks), three 100-iteration
runs reduced median parse time from 5.58 ms to 2.70 ms (51.6%) and process
max-RSS median from 3,168 KiB to 3,112 KiB (1.8%). Seven focused Complete and
Sparse regressions passed.

A synthetic 1,024 B Session-bound Complete Presentation passed the separate
`verify_tlsn_require_info` CLI. Mismatched Session Authority key ID, canonical
device ID, and device challenge were each rejected; the CLI compares the
verified grant's device commitment and challenge to caller-supplied values,
matching the existing WASM path. The full-disclosure Presentation was 3,948 B;
the one-CPU command wall was 1.59 s and process max RSS 386,204 KiB. This small, same-process
Prover/Notary/origin run is not a full-size or role-separated memory result.
Same-Presentation gzip roundtrip and truncated-stream rejection were checked
only on this small artifact.

Prior full-size cap measurements show 10,420,380 KiB process max RSS with a
169,994 B receive cap versus 10,380,116 KiB with 256 KiB (0.39% lower); a
4 MiB trial stopped at 90 s without a memory result. The memory difference
does not justify receive-cap tuning; the APP's 4 MiB setting remains
unchanged. A 512 B experimental cap against a 1,024 B response stalled for
over 150 s and was stopped; no artifact was written, but fail-fast rejection
was not established. No new 169,994 B Complete Worker/R2 run was performed.
Worker isolate memory, same-run MPC-to-Worker wall, POST size, and per-item
R2 size remain unmeasured; the 200 MB per-process, 100 MB Worker, 120 s, and
38,514 B Complete-comparison goals remain unmet or unverified. Local
`wasm-bindgen` CLI and `wasm-opt` were unavailable, so no Worker result is
inferred from the CLI test.

**STATUS:** parser CPU reduction is accepted as a local implementation
optimization; no broad acceptance change is made. Complete v2, Sparse v3,
APP Complete-only behavior, product Sparse disablement, Stage A/B/C, and
Production acceptance remain unchanged. The [local plan](../../docs/implementation-plans/tlsn-sparse-proof-local-verification.md)
records the exact measurements and replay commands.

## 2026-12-11 Result-reference reader and verification closeout

**Normal Archive HTTP:** A fresh 169,994 B synthetic chunked response produced
a 177,139 B Session-bound Complete Presentation. Existing `/verify/tlsn`
returned 202/queued and the Queue consumer completed with terminal
200/verified. The actual Production Durable Object
`commitVerifiedResult` issued the catalog. The normal
`/internal/tlsn/archive-readback/v1` Worker route passed pinned RS256 OIDC,
read the actual local R2 objects, restored the signed Result from the
catalog-pinned Presentation, and returned the Presentation to a separate
`verify_tlsn_require_info` CLI. The exact 229,215 B Result, signature, consume
receipt, Session binding, and CLI all verified.

| Same capture and canonical bytes | Presentation | Result | Objects | Total R2 |
|---|---:|---:|---:|---:|
| Identity | 177,139 B | 229,215 B | 2 | 406,354 B |
| Gzip | 29,345 B | 42,003 B | 2 | 71,348 B |
| Queue Result-reference | 29,345 B | 1,400 B | 2 | 30,745 B |

The reference format is 40,603 B / 56.91% below the same-evidence gzip
baseline. Identity and gzip were measured in isolated same-capture R2
comparison buckets; Result-reference was measured on the actual Queue R2
capture. The Result Archive HTTP response was 308,332 B, with two R2 GETs;
two successful reads took 83.46 ms and 61.20 ms. Queue redelivery left
consumed state/catalog unchanged and R2 at two objects. Four OIDC negatives,
three Archive HTTP negatives, different-Session Presentation, changed
signature, and truncated gzip were rejected.

**Persistent Notary:** The 4 KiB BLAKE3 / batch-1 / 4 MiB trim profile
completed 10/10 full-size Sessions in one Notary process with one logical CPU,
no swap, and 200,000,000 B caps for both roles. Total time was 176.454 s;
exchange median 17.523 s (17.209–17.901 s). Prover peak was 165,416,960 B,
Notary peak 154,714,112 B, and final Notary idle memory 20,631,552 B. All
ten Session-specific Presentations passed independent CLI verification;
there was no restart, timeout, or OOM.

**WASM provenance:** The integration used current-source WASM digest
`qPLUILBzXKcV9BWPXIvWtDpgxdCawGRrC7f-uGCmzC0`, locally consistent with
wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, Rust 1.98.1, and Clang
18.1.3. The source tree was dirty, so clean-commit binding is
**UNVERIFIED**. The saved 806,556 B artifact matched its saved artifact
digest, but strict source verification rejected stale/substituted inputs
`verify_tlsn_require_info.rs` and `prover_transport.rs`; its saved wasm-opt
117 is not candidate CI's 133. The original `src/wasm` directory was restored
after testing.

**`verify-logs` and cleanup:** A separate synthetic negative reached the
actual Queue consumer: one delivery, 13 controlled dispatches, terminal
`not_verified` at `wasm_verification`, and no success Result/archive; only
the submitted Presentation remained. `verify-logs` passed with a safe
fallback diagnostic `unknown`; no specific WASM error subcode is claimed.
Three task-created synthetic Auth users were deleted. Auth Admin readback
confirmed all absent, and their device, mapping, nonce, proof, and pending
rows were zero.

The focused Worker archive/reference and coordinator R2 comparison tests
passed 8/8; both package type checks passed. The implementation plan contains
the reproduction commands and detailed timings. Product storage defaults,
existing archives, APP behavior, product Sparse enablement, Stage A/B/C, and
Production acceptance remain unchanged.

## 2026-12-12 Clean-commit WASM and Archive closeout

This is the latest closeout corresponding to the current-status summary at the
top of this file; earlier pre-clean-commit records remain historical. Commit
`ccad15d70d10f004c90cc21b6b9c8bb231f698b9` produced the clean-bound,
801,966 B Worker WASM with SHA-256/base64url
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY` using Rust 1.98.1,
wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, and Clang 18.1.3.
Worker startup and the actual DO catalog matched that commit/artifact.

The fixed canonical evidence was the 177,139 B Presentation
`oE3kA8Yxt-5wv3dqx9ZJrYMSGbmeDecHSuqnllKplTw` and 229,222 B signed Result
`WPifsnqPvUY-bM_uZ7JONNTfwaKHZeHcKpWNEaz80Q8` from a 169,994 B synthetic
response. Actual same-evidence R2 totals were 406,361 B identity, 7,527 B
full-Result gzip, 6,396 B gzip Presentation plus Result reference, and 6,378 B
raw-deflate Presentation plus reference. The actual Queue used the
gzip-plus-reference format. The normal Archive HTTP reader fetched the
catalog-pinned Presentation, reconstructed and verified the exact Result
signature and consume receipt, and returned the Presentation to an independent
CLI. It used two R2 GETs.

Raw loopback HTTP measured Presentation identity/gzip bodies of 238,898/6,947 B
(97.09% smaller) and Result bodies of 308,342/4,986 B (98.38% smaller).
Readback times were Presentation 83.90/48.13 ms and Result 317.21/218.35 ms.
Gzip expanded to the same canonical JSON bytes; `Content-Length`, `no-store`,
OIDC, grant, catalog, digest, and size checks remained enforced. Four OIDC
negative cases, three Archive HTTP negatives, storage corruption/substitution
cases, and Queue redelivery passed without changing the catalog or increasing
the two committed R2 objects. Focused Archive tests passed 9/9 and both
Worker/coordinator typechecks passed.

The dual-role memory result is the earlier separate 10/10 long-lived Notary
test under 200,000,000 B per role: Prover peak 165,416,960 B, Notary peak
154,714,112 B, exchange median 17.523 s. The new one-off fixture took
14.778 s with an explicit 200,000,000 B Notary cap but did not independently
cap or measure Prover memory. The previous `verify-logs` result used an older
WASM digest and was not rerun here. Full commands and the verified local
toolchain-cache path are in the clean-commit closeout above and in the
[implementation plan](../../docs/implementation-plans/tlsn-sparse-first-testplay-follow-up.md)
and [experiment rerun record](experiments/sparse-proof-study/README.md).

No product defaults, production settings, existing archives, Sparse
acceptance, or Stage A/B/C status changed.


## CI #167の固定Workerを専用環境へ配備 — 2026-12-17 JST

- [Hosted CI #167](https://github.com/tsukasa-u/FUSOU/actions/runs/49792700341) attempt 1は
  5/5ジョブ成功。Worker predeploy Artifact ID 17001035730、ZIP 495,064 B、
  SHA-256 `98c1828133624a51947bbb50961ad638dcbb6a26df7e9dd3399e8f6790918ebf`。
  GitHubのrun/workflow/job/step/Artifactメタデータと7ファイルを独立照合した。
  配備対象はWorker source `a109fd4c26ee83b2d4d9a231c4ccbbb867f859f6`、
  WASM 805,136 B / `jIgJtJbtIKg6ib5Ma9KII6XNQj350D589HNiG0lIrNs`。
  元のa109同一SHA CIのCargo失敗は履歴として維持する。CIの検証専用APPは配備対象外。
- a109 Worker、承認済みAPP `a69d9874b6cc06e0933b475abe4be8d8a4ae1c2d80df3985f60e2e969d5e307a`、
  署名済みリリースを照合したNotary `08e6c163f6c07e3b92ecf4b0aff1e8802c0b7fb531a6e4fc030f8271e379e789`
  のcompositionを署名した。composition SHA-256は
  `422f53237f8ecc5eaacdce784c689881b253b6a7d97fe13b38235882291339cc`。
- 専用Worker `fusou-tlsn-verification-production` のversion
  `aa3273f3-5f93-4d49-b532-389617710a9b` を実配備
  `b6bc4233-ce81-498a-8352-54ec0ff3fa56` として100%へ切り替えた。
  実versionのWASM bytesと既存バインディングを独立照合し、`/health` はHTTP 200、source a109、
  `trust_contract_valid=true`。戻し先versionは `27aa63dd-3cd3-45e3-b61c-326edbc359c1`。
  Manifest署名委任は新構成用generation 8。既存Notary台帳を再利用した。
- Runtime Config epoch 47を設置しFreshnessを確認。通常デスクトップ起動でepoch 48を発行し、
  専用4サービスのTLS、Authの事前検査・準備、APP／Notaryの実行時digestを確認した。
  初回は `Open App` をオフにしたため、画面の `Overall: ready` は観測していない。
  `END` は終了コード0で、試験Auth・端末は削除、profileとactive-runの不在を確認した。
  終了時にD-Busの警告が1件あった。利用者のゲーム開始 `START` は未入力。
- ブラウザー経路、候補保存、独立資料の収集と読戻しを候補ブランチへ移植。
  ローカル回帰252/252、ネットワーク分離した実ChromeのダミーHTTPS回帰1/1。
  保存済みの過去runで候補1件のSHA-256を再照合した。
  a109での実ゲームの `require_info`、R2読戻し、実データの独立検証は、利用者が開始する
  新しいrunで確認する。Stage A/B/CとProduction acceptanceは従来の判定を維持する。

### 再検査

候補チェックアウトからのNode回帰は252/252、独立検証器のCLI回帰は3/3、
Evidence Bundleライブラリ回帰は54/54、WEBでのproof照合の回帰は11/11。
専用環境のチェックアウトで隔離プロファイルを再生成し、4サービスの証明書と
隔離ネットワークを確認した後に削除した。署名委任の妥当性も読み取り専用で再確認した。

過去の実ゲームrun `9f1081a4-d279-4588-9145-b9d05b1b850c` の2オブジェクトを専用
R2から再取得した。Presentation 181,262 Bと外側Result 230,371 Bは保全済みbytesと完全に
一致。元のWorker版の公開鍵をCloudflareから再取得し、署名済みepoch 46と照合してから
別プロセスCLIで `SIGNATURE_AND_EXACT_BYTES_VERIFIED` を確認した。この読戻しは、
当時のcaptureの保全経路を再確認したもので、a109で新規にcaptureしたものではない。

## 端末からの実APP readinessと終了確認 — 2026-12-18 JST

- 前回の中断run `0c1927d3-0d08-45cf-acdf-a1af66f4bebd` は、対象プロセス・PAC適用記録・
  候補ファイルの不在を検証後、同じAuth／端末の削除を読み戻し、残留ソケットと
  プロファイルを片付けた。
- Manifest generation 9、Release／Freshness generation 8の委任に更新した。
  専用Signerはコード・委任外の結線が同一のversion
  `c55dd37f-1ead-44ca-add3-b18b774c962d` を100%配信。検証WorkerはCI #167で採用した
  a109のまま。通常デスクトップ起動でRuntime Config epoch 50を発行しFreshnessを確認した。
- 実APPでProxyとOpen Appをオン、Open KanColleをオフにして起動した。
  実APPのPIDに限定したprivate D-Busの読み取りで `STATUS` が
  `APP_READINESS_READBACK` を返し、`report.overall.status=ready`。
  Proxy／PAC／Runtime Config／Worker／Forwarder／候補保存がverified、
  Session grantとCurrent captureがreadyだった。画面キャプチャを使用していない。
- run `b0f04eb4-410e-498a-a17f-3249084cec8c` は09:32:48 JSTに `READY`、
  09:32:55 JSTに `END`。終了コード0、PAC復元、通常デスクトップのmode／URL digestの基線一致、
  同runのAuth／端末削除、profileとactive-run不在を確認。D-Bus警告が1件あった。
  origin journalの送信記録とブラウザー要求は0件。ゲーム開始・候補生成・今回のR2独立検証は未実施。
- `STATUS` は公開やゲーム開始と独立した読み取り操作。実WebKitの合成回帰は、同じPIDで
  新しい画面判定を続けて取得できることを確認した。
- 後続CI #168ではNode／Rust jobは成功。Proxy jobの別プロセスNotary試験がMPC設定中に
  30秒で時間切れとなった。失敗ジョブの再実行要求は連携の権限でHTTP 403だった。
  CI #167の採用成果物と、後続ランチャーへのCIを区別する。

## 署名委任の期限切れによる通常起動停止と自動更新 — 2026-12-19 JST

ユーザーのrun `09fea56d-0e3c-4c2e-8456-c7a1fabf8251` は、3委任の期限が
09:27 JSTに切れていたため、試験Auth作成前のManifest署名照合で停止した。
active-runは残っていない。a109の選択、WASM、Notary台帳に変更はない。

専用環境に所有者専用の自動更新設定を登録し、通常起動の署名preflightから参照する。
Manifest generation 10、Release／Freshness generation 9を署名し、新しい専用Signer version
`f5c65f4a-b025-4595-a854-8c615f8838a2` を配備・読戻しした。
委任期限は2026-12-20 15:15:48 JST。単独更新の再実行は `DELEGATIONS_CURRENT` で終了した。
変更後のコードでは、オフライン署名準備を専用ネットワーク名前空間で実行する。
再実行時の署名済み資料の読戻しをこの名前空間でも確認した。

同じ通常デスクトップコマンドを更新後の実行用worktreeから再実行した。
run `a062409f-7645-45ce-88eb-41e093340f39` は署名preflight
`DELEGATIONS_CURRENT`、専用Auth管理とdevice準備を通過した。
Runtime Config epoch 51を設置してFreshnessを確認し、15:19:48 JSTの端末`STATUS`は
`APP_READINESS_READBACK` / `ready`。READYからENDまでを通し、終了コード0、
PAC復元・通常デスクトップPAC基線一致・試験Auth削除・profile削除を確認した。
D-Bus終了警告は残るが、復元確認は成功。送信記録は0件であり、今回の実ゲームは未実施。
診断の`capture-events.jsonl`に画像を使わず得た判定が保存された。

ローカル回帰257/257（skip 0）。旧CI #169は全5ジョブ成功・completed/success。
今回の署名自動更新コードのHosted CIとは区別する。

## APP起動操作とreadiness確認をランチャーへ統合 — 2026-12-19 JST

ユーザーのrun `1b875aa8-4285-4d03-ac76-5042e0e1da7f` では、署名委任、Auth、
Runtime Config epoch 53の公開は成功した。APP画面でProxy起動が行われていなかったため
STATUSは `tlsn_readiness_view_unavailable`、READYは未適用PACの検査で停止した。
試験Auth、隔離profileは削除を確認。

ランチャーが同一APPのprivate accessibility busを使用してAuto Listenの選択を照合し、
ProxyとOpen Appをオン、Open KanColleをオフと読み戻してからAPP Startを入力する。
初回の自動Start試験（epoch 54）では内部health確認前の操作により、
APP readinessを取得できなかった。早いREADYに対し`READY_NOT_CONFIRMED`を返して
同じ起動で再試行できることを実測した。次にProxy／Open Appの操作が有効になるまで
待機する修正を加えたepoch 55の試験で、実APPの自動StartとSTATUS readyに成功した。
初回Session grantがpendingの間も最大30秒待つようにした。

最終run `da7ce09e-ad6a-49f0-8614-66b360abe21f` は通常の
`corepack pnpm tlsn:testplay:desktop`でepoch 56を設置し、15:38:56 JSTに
`APP_PROXY_START_REQUESTED`、15:39:00 JSTに自動readiness `ready`を記録した。
READYで判定とPACを再照合し、ENDは終了コード0。PAC復元、Auth／端末削除、
profile削除とactive-run記録不在を確認。D-Bus終了警告は残る。
ゲーム経路は開かず送信記録0件、候補0件。実ゲームのcaptureは未実施。
ローカルNode回帰257/257、実WebKitの遅延起動・対象不一致・同じAPPの最新判定回帰成功。

## DMMのHTTPSサブドメイン許可と拒否診断 — 2026-12-19 JST

ユーザーの実プレイrun `b1623fb0-93a5-4670-aa8b-5ee92dbad3cd` はブラウザー起動後に
終了した。候補0件、origin送信記録0件、PAC／Auth／profileのcleanup成功。
当時の保存記録にブラウザーHTTPS拒否イベントがなく、表示エラーの直接原因は確定していない。
従来はosapi.dmm.comを許可済みだったが、p.dmm.comと未列挙のDMMサブドメインを拒否していた。

ブラウザー内とホスト側HTTPSブローカーの両方に同じcanonical DNSホスト名の
判定を適用し、`*.dmm.com` の443番を許可する。既存の個別CDN／素材ホストは維持する。
類似した別ドメイン、別ポート、HTTP、開始前・終了後の通信、非公開IPへの解決は禁止のまま。
ゲーム対象は引き続き承認済みAPP Proxy／TLSN経路を使用する。
拒否のホスト名と固定理由を同runの診断に最大128件記録する。URLと認証情報は記録しない。

ローカルNode回帰257/257成功。外部通信を持たない隔離ネットワーク内の実Chrome回帰1/1成功。
ダミーのp.dmm.com、osapi.dmm.com、未列挙のassets.new.dmm.comから必要な素材を
取得し、対象外ホストと別ポートを遮断し、ゲーム対象はAPP Proxyへ渡した。
今回の修正で実DMMのログインやゲーム表示を再試験していない。


## 実require_infoのResult保存と独立資料収集の修正 — 2026-12-20 JST

実ゲームrun `2263e6b2-677d-484f-9d81-47400fac8989` でrequire_infoのorigin送信記録が1件、
response_receivedが1件、TLSN transcript proof、Notary attestation、Worker検証とResult配信を確認した。
Runtime Configはepoch 58、Workerは採用済みa109、version `aa3273f3-5f93-4d49-b532-389617710a9b`。
END後の候補1件（23ファイル）は保存されたが、独立資料収集が失敗し、Auth cleanup後にprofileが残った。

実際のAPP候補directoryはPresentationのSHA-256の小文字16進数を使う一方、consume receiptは同じdigestの
base64url表現を使う。既存の独立資料収集が文字列を直接比較していたため停止したことを、保存済み候補で再現した。
正本digestとの照合に修正し、独立資料保存先にも元候補directory名を使用する。receiptのcanonical IDは維持する。
実APPのdirectory形式と異なるdigestの拒否を回帰に追加し、固定診断ラベルも保存するようにした。
ローカルrelease回帰は260/260、skip 0。

今回の正本はR2からPresentation 183,246 BとResult 233,017 B（合計416,263 B）を取得し、
保存候補と全バイト一致した。TLSNで認証されたrequest/response transcriptは944 B／171,973 B。
当時の署名済みRuntime Config、承認済みtarget・Notary・Session Authority・Result鍵に基づき、
R2から取得したPresentationを独立Rust CLIで検証した。Resultの署名・内容、Session/consume receiptの署名、
Queue execution receiptの署名と正本結合も照合した。候補記録の公開device鍵でpossession署名を検証した。
Auth削除前の認証済みユーザー・権威ある登録device・HTTP 409 replayの独立観測は収集されていないため、
完全な独立Evidence bundleは未確定。候補記録のdevice鍵による署名照合を権威あるdevice読戻しとは扱わない。

診断の `independent-verification.json` に検証結果と未取得資料を保存した。PAC/Auth state不在、同runの
Auth cleanup receipt、元候補と保存台帳の一致を確認し、正規の `--cleanup-isolation` で終了済みprofileを削除。
削除後も候補の全バイトを保存台帳と照合し、active-run不在を確認した。次回の通常起動では修正済みの収集処理を使う。
この修正後の新規実ゲームrunによる生のAuth/device/replay資料取得は未実施。既存Workerの配備・採用WASM、
Stage/Production判定に変更はない。


## 実環境向けの最適化監査と候補実装 — 2026-12-20 JST

run `2263e6b2-677d-484f-9d81-47400fac8989` はa109のProduction Queueでidentity保存（R2正本ペア
416,263 B）。同じ実証拠でgzipペア54,971 B、gzip＋Result参照29,134 B、Brotli＋Result参照25,703 Bを
計測し、復元した全バイトとResult署名、独立CLI検証を照合した。origin requestはgzipを受理可能と
示していたがresponseにContent-Encodingはなくchunkedであった。

監査で次の試験専用経路を確認した。R2保存形式は `TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_FORMAT`、
gzip POSTは `/test/verify/tlsn-gzip`、require_infoの4 KiB commitmentはlocal-test featureとenvに依存していた。
MPCのhash workspace再利用はSDKに含まれるがbatch既定は無効、旧採用APP・Notary（c25系）は新方式を
含む成果物として確認されていない。新コードでは通常のProduction Queue選択とbounded gzip受付、
照合済みWorker healthに基づくAPP送信、同時採用するAPP/Notaryの4 KiB・batch 1、allocatorを実装した。
既存storage testはidentity・gzip・Brotli・Result参照・catalog readbackを引き続き検査する。
既存の合成Archive統合ハーネスはProductionの形式選択を使用するよう切り替えた。

旧稼働versionには `TLSN_ARCHIVE_TRANSPORT_POLICY` の登録がなく、実Archive HTTPの認可を確立するには
対象captureと独立OIDC workflowへの既存権限登録が必要。DOは現在も正本Resultを保持し、Queue入力の一時R2
objectはidentityで保存している。今回の保存量比較は確定R2 objectペアを対象とする。原本のorigin gzipは
ゲームサーバー応答に依存し、Sparse v3およびKeep-Aliveは今回の採用対象外。
実行時に歴史的な鍵・scopeに依存するResult-reference読戻しの継続性もリリース切替時に確認する必要がある。

新候補実装のローカルreleaseテスト263/263、archiveテスト10/10、旧固定WASMを参照したTypeScript検査成功。
このローカルWASMを新SHAのビルド済み成果物とは扱わない。新規native実機・Hosted CI・配備の状態は以降の
リリース実測を記録する。

### 新候補での実サイズ低メモリ試験とCIの修正

合成structured応答169,960 Bに対し、通常NotaryとProverの新しいnative実装（098dbe68でビルド、
その後の差分はリリース検査コード・文書）を使用した。合成Session・loopback TLS origin・別process Notaryを
使い、各cgroup 1 CPU、swap上限0、batchの環境変数未設定（新既定1）、MALLOC_TRIM_THRESHOLD_=4194304で測定。
10件直列は10/10独立検証、全体175.832秒、交換中央値17.3685秒、Prover peak 183,791,616 B、
Notary peak 162,500,608 B（各200,000,000 B制限）。同時受付pair再試行は初回1件と並行2件の計3件成功、
全体55.483秒、Notary peak 152,256,512 B、Prover合計peak 163,991,552 B（診断上限400,000,000 B）。
初回pairはハーネスへの件数引数3が仕様2と不一致で初回1件後に停止。新しいgrantと引数2で再試行した。
上流gzip応答16,196 Bは1件成功、全体4.816秒、Prover peak 110,587,904 B、Notary peak 105,246,720 B。
実ゲームの再試験値ではない。

実ゲームの既存署名済み証拠で、新しいProductionの選択と通常archive書込関数をローカルMiniflare R2へ実行した。
Brotli Presentation 24,272 B＋gzip Result参照1,431 B、2 objectのまま、正本の完全復元を確認。
保存済み実証拠に基づくcatalog adapterと独立CLIの検証結果を使用し、canonical取得3 GET、参照取得2 GET。
この試験では現行の実DO・OIDC認可・新WASMを使った実配備を主張しない。

CI #175はProxy/Rust job成功、Node jobは新規2モジュールをrelease source inventoryに登録していなかったため失敗。
inventoryを修正し、ソース・統合回帰38/38を確認した。歴史的a109の固定成果物検査は同一SHAの通常候補CIと
独立した明示的dispatchに変更した。a109の過去のCIおよび固定WASMは保持する。現行のsource inventoryは新規
モジュール2件を必須とし、既知の歴史的a109のみその時点のinventoryで確認する。

## require_info 実環境の圧縮保存切替 — 2026-12-22 JST

- 配備source `2910f3a813aa382739f4b14a52409d2189747230` の
  [Hosted CI #177](https://github.com/tsukasa-u/FUSOU/actions/runs/50555583540) attempt 1は
  completed / success、必須4ジョブ成功。Worker WASMは801,755 B、
  `_zAC1tmDnWncD-BYQvpGCBRTgiNA-LhNdvQP42HzMbw`。
  取得したWorker/Notary ZIPのGitHub metadata・実bytesを独立照合した。
  標準PreflightのWASM生成工程の照合先を実workflowのNode jobへ修正し、別jobへのすり替えを拒否する回帰を追加。
  release selector 301/301成功。これは配備済みWorkerのsourceを変更しない運用側の修正。
- Worker version `8fd02f96-7ccc-4526-852b-f2d12254fd97`、
  deployment `fb7c3fad-6600-48fd-9fbf-d939d58ceac5` を100%配備。
  旧版との差はsource、論理deployment ID、圧縮保存形式bindingの3項目。実4モジュールとWASMを照合。
  healthで `production_archive_format=brotli-result-reference`、
  `verification_request_encodings=[identity,gzip]` を読戻した。
- 既存実ゲーム証拠（run 2263e6b2-677d-484f-9d81-47400fac8989）では、CI #177 WASMが
  独立CLIと同一のunsigned Resultを導出。ローカルR2で同一証拠の416,263 Bを25,703 Bに削減
  （Brotli Presentation 24,272 B、Result参照1,431 B、93.8%減）。復元正本全bytes・署名・
  receipt・Session結合を確認。ローカルcatalog adapterを用いた比較であり、新しい実ゲームrunの実R2保存量ではない。
- 3署名委任を更新後、新構成用Manifest委任generation 12をBootstrap鍵で署名。
  Runtime Config migration operation `52918414-a362-4938-af4b-6fbaf6d0512a` は
  INSTALLED_AND_FRESHNESS_VERIFIED、epoch 59。statusもINSTALLED_READBACK_VERIFIED。
  正規launch.jsonを新設定へ変更し、通常refresh --check はCHECKED_NO_PUBLICATION。
  既存のAPP/Notary組み合わせを署名済みcompositionで維持。v2台帳は再初期化していない。
- 新専用APP（91,883,584 B / SHA-256 `8d24e8eff5c795684c3fa69886091d2e666247d27176184b71094fcee69d00c5`）
  はBootstrapと公開設定が従来と一致。CI Notary（23,272,104 B /
  `5e80c9e6ce06000959ca57c89abde6242440214a30287681d27c5a9172574e61`）は既存v2公開export一致。
  両現物を保護保管済み。Notary承認済み署名鍵はpinentry未解錠、notary/v0.1.2署名は未実施。
  新APPのgzip POST送信・低メモリMPCの同時採用はこの署名と既存台帳のhandover検査後。
- 新正規起動設定の専用4サービスTLS・隔離preflight成功、profile削除成功。
  専用Supabase projectはACTIVE_HEALTHYだが、保存済みPATのManagement API HTTP 401で
  Auth preflight失敗。Dashboardはサインイン画面。既存の保護ファイルへ有効な専用PATを更新後、
  通常起動コマンドを実行し、機械可読のAPP readiness確認、READY→END、PAC復元、Auth削除を検査する。
  今回の実APP、Overall: ready、新規実ゲーム通信、実R2保存量、実Archive OIDC認可は未観測。
  ゲームSTARTは利用者が行う。Stage A/B/C、Production acceptanceは更新しない。
- 計測・配備の実測は正規設定側の該当run diagnosticsへ保存。旧R2 objectは移行しない。
  Archive HTTP参照取得には既存の正規OIDC policyとcapture固有grantを使う。
  DOの全Result保持、入力staging、originがgzipを返すかは別課題。

## 通常起動・リリース切替の署名照合 — 2026-12-23 JST

- `operator-wrangler-v1` とv2の両方で、通常起動は試験Auth作成前に署名済みComposition、
  APP・Notaryの実SHA-256、Worker operator recordのsource・WASM・digest、実Worker稼働版を照合する。
  Runtime Configの準備・公開・再開と移行承認の本番入口も同じ検査を実施する。
  署名要求は証跡のdigestと証跡内部のsource・artifact digest、Notaryの署名済みタグ確認を照合してから署名する。
- `pnpm tlsn:runtime-config:select LAUNCH_CONFIG RUNTIME_CONFIG APP_BINARY NOTARY_BINARY` を追加。
  設置済みの構成digest、通常更新事前検査、実行ファイルと署名済み組み合わせを検証してから、
  3つの選択を単一の原子的launch.json置換で反映する。Linux flock・active-runでprofile生成/起動中の選択を拒否する。
  旧設定は所有者専用バックアップに残す。
- ローカルrelease selector 304/304。実配備Workerと現行組み合わせを新しい事前検査で照合し、
  Runtime Config --check成功。通常のpnpm選択コマンドでepoch 59と既存APP/Notaryを実読戻しした。
  初回のCLI循環importによる未完了を修正し、再実行成功。中断した一時ファイルは現行設定との全bytes一致後に除去した。
- 新Notary CI #177 ZIP 6,800,091 B、SHA-256
  `d9aeeeaef49c5cf296b292372b9614dbceee2c5822afe962279ee0e32976b666` を再取得・照合し、
  保護されたcandidate directoryに保存した。新APP・Notaryの実digestは照合済みだが、
  notary/v0.1.2は未署名、承認済みGPG鍵の解錠待ち。署名完了後に新しいCompositionを作成し一括選択する。
  現在の署名済み組み合わせは新Worker＋旧APP/Notary。APP起動とゲーム通信は未実施。

- Workerとnative成果物の同時移行用に `tlsn:runtime-config:select --prepare` を追加。
  候補launchは署名検証後のみ生成、正規launchは変更しない。通常起動では候補ファイルを受け付けない。
  実際の現行組み合わせで候補生成を確認。移行承認・直接公開・再開もprofile生成と排他。
  現行設定の実Runtime Config --prepareはSIGNED_NO_PUBLICATION、Notaryオフライン検査成功。
  新nativeを旧Compositionで一括選択する実負例も拒否し、launch.json全bytes一致を確認した。
- 専用SupabaseのAuth事前検査・署名委任・隔離preflightとprofile削除成功。
  新Notaryの署名は実際のpinentryを起動したがBad passphraseで失敗し、タグなし。
  保護された候補ディレクトリにCI ZIPとnative-selection-candidate.jsonを保持。新nativeの採用は保留。

## 新APP・Notary一括採用と署名鍵管理 — 2026-12-24 JST

- 旧署名鍵は解錠不可のため、新しい専用Ed25519タグ署名鍵を発行した。
  fingerprint `EB375C51812FFC13D2B38382D224A588D261A918`。
  旧タグ・旧鍵証跡を保持。パスフレーズはdotenvxで暗号化済み、
  復号鍵ファイルと分けて所有者専用の保護ディレクトリで管理する。
  既存Manifest承認鍵が署名した `.tlsn-testplay/notary-release-signer.json` に
  新公開鍵・前回の署名済みCompositionと採用証跡を結び付けた。
- CI #177 (run 50555583540, attempt 1) の全4 jobは成功。
  source `2910f3a813aa382739f4b14a52409d2189747230` の
  Notary ZIP（6,800,091 B、SHA-256
  `d9aeeeaef49c5cf296b292372b9614dbceee2c5822afe962279ee0e32976b666`）
  とGitHub artifact metadata、展開済み3ファイルを照合し、
  `notary/v0.1.2` を署名。署名・source・タグobjectを独立検証した。
- 採用済みNative: APP 91,883,584 B / SHA-256
  `8d24e8eff5c795684c3fa69886091d2e666247d27176184b71094fcee69d00c5`、
  Notary 23,272,104 B / SHA-256
  `5e80c9e6ce06000959ca57c89abde6242440214a30287681d27c5a9172574e61`。
  新Notary public exportと既存v2 scopeの一致を確認し、既存台帳を使う。
  Workerも上記sourceの採用済み稼働版。署名済みCompositionを生成し、
  正規launch.jsonのRuntime Config・APP・Notaryを専用CLIで一括選択済み。
  設置済みepoch 59の構成digestを維持する通常更新で、移行・台帳初期化は不要。
- 2026-12-24の再検査: Manifest/Release/Freshness委任をgeneration 13/11/11へ更新。
  署名済みCompositionと新native実現物・現行Worker配備一致、
  Runtime Config --prepare は `SIGNED_NO_PUBLICATION`（Notary offline preflight成功）。
  実PAT Auth事前検査は `TESTPLAY_MANAGEMENT_PREFLIGHT_PASSED`、
  ホスト隔離検査と専用4サービスの隔離TLS検査に成功し、検査用run
  `32699349-ce6d-4a76-90e6-65b3a998be08` は `TESTPLAY_PROFILE_REMOVED`。
- 専用タグ署名CLIをpnpm経路へ追加。署名済み鍵ポリシー、CIの実bytes、
  現行releaseと既存scope、タグとadoption recordの整合をチェックする。
  リリース関連ローカル回帰307/307、skip 0。
  通常起動はCI #182成功済みのランチャーを使用する。
- 起動前準備を確認済み。実APP起動、ゲーム向け通信、今回のrequire_info保存・読戻し、
  実ゲームでの時間・容量・メモリ、PAC復元は次の実試験で確認する。
  Stage A/B/C、Production acceptance判定は維持する。

## 2026-12-24 JST — 実ゲーム require_info と終了時の端末署名照合

run c62cfa11-c61a-4953-9441-ebe3ac1b0f3e、epoch 60。APP ready、origin 1件・200、
Notary attestation、Worker verified、Result受領を確認。要求観測から受領まで22.854秒、
うちtranscript proof 11.057秒。応答171,706 Bはchunked、Content-Encodingなし。
R2の確定2件はBrotli Presentation 24,636 BとResult参照1,425 B。展開・復元した
183,298 Bと232,661 Bはローカル正本と全バイト一致。別プロセスのa109 WASMで
Presentationを再検証し、Resultとconsume receiptの署名を照合した。
APP→Workerの実POST長、両processのpeak、DO・一時objectを含む全体量は未計測。

END後はPAC復元と試験Auth削除を確認。認証済みユーザー照会と端末照会はともにHTTP 200、
端末は1行。実APPの署名は標準Base64、旧収集側と従来fixtureはBase64URLのみで、
署名の形式エラーが診断許可リストから漏れていた。修正前の回帰で同じ例外を確認。
両形式を厳密に再符号化照合し、64 B・Ed25519署名検証を維持。保存済み端末公開鍵を使った
コピーで修正後にreplay観測直前まで通過。本人認証下の端末証跡と409観測は復元不能。
完全な独立検証は次回の実試験で確認する。元候補と保存台帳の照合後に終了済みprofileを削除し、
削除後の保存先を再照合。ローカルrelease回帰310/310、skip 0。

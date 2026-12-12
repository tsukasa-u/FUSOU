# 初回テストプレイ後のSparse実装と未完了要件

## 2026-12-12 同一証拠のArchive利用条件別再計測 — 最新結果

固定WASMはclean code commit
`c705fd5af2a1cd89991c69779cc3059486e26a2f`から生成した805,384 B artifact。
`source_commit_binding=VERIFIED`、SHA-256/base64url
`zA3fr5XiNQpTHHJzzGNiY4zm_X7t-8-6oly6eepA9WM`。Rust 1.98.1、
wasm-pack 0.15.1、wasm-bindgen 0.2.128、wasm-opt 133、Clang 18.1.3。
実Worker startupと各profileの実DO catalogがdigest/source SHAに一致した。
今回の変更はローカル計測用JavaScriptのみで、WASMを変更していない。

実Worker HTTPS listener、実Queue、DO catalog、RS256 OIDC、grant、実Worker
R2操作計測を使用。各profileで固定したPresentation・署名済みResult・catalogを、
canonical gzipと明示的Result-reference gzipで再利用した。3 profile × 3利用条件、
入力wire/gzip長はrepeated 169,966/1,246 B、structured 169,960/16,209 B、
lower-compressibility 170,012/24,732 B。
各方式6試行（初回1 + 暖機5）、開始方式を交互にしたpair順で合計108試行すべて成功。exact bytes、
署名、consume receipt、Session/device/challenge、各試行1回の独立CLIを確認した。
workerはtrial間に再起動せず、persistent HTTPS agentを方式ごとに使った。
Worker cold startは未計測。

| 利用条件 | profile | HTTP body bytes canonical → reference | R2 GET / physical bytes canonical → reference | 初回全体ms canonical / reference | 暖機median ms canonical / reference | 全試行max ms canonical / reference |
|---|---|---:|---:|---:|---:|---:|
| 両方取得 | repeated | 17,292 → 11,851 | 3 → 2 / 13,007 → 7,209 | 209.35 / 231.78 | 191.75 / 221.45 | 209.35 / 231.78 |
| 両方取得 | structured | 63,300–63,301 → 32,343 | 3 → 2 / 44,585 → 22,995 | 192.96 / 221.11 | 188.27 / 209.93 | 192.96 / 221.11 |
| 両方取得 | lower-compressibility | 83,481 → 41,900 | 3 → 2 / 62,337 → 31,872 | 194.67 / 219.12 | 193.90 / 212.65 | 197.47 / 221.14 |
| Result単独、Presentation保持 | repeated | 8,909 → 3,469 | 2 → 1 / 7,209 → 1,411 | 168.00 / 197.00 | 167.09 / 194.40 | 173.14 / 206.83 |
| Result単独、Presentation保持 | structured | 34,419 → 3,461 | 2 → 1 / 22,995 → 1,405 | 158.75 / 187.11 | 159.84 / 183.42 | 160.36 / 187.11 |
| Result単独、Presentation保持 | lower-compressibility | 45,048–45,049 → 3,468–3,469 | 2 → 1 / 31,872 → 1,407 | 157.46 / 186.17 | 160.74 / 183.95 | 162.46 / 186.51 |
| Result単独、Presentationなし | repeated | 17,292 → 11,852 | 3 → 2 / 13,007 → 7,209 | 262.80 / 218.13 | 264.26 / 226.33 | 268.19 / 231.37 |
| Result単独、Presentationなし | structured | 63,300–63,301 → 32,342–32,343 | 3 → 2 / 44,585 → 22,995 | 252.60 / 215.47 | 256.54 / 214.98 | 259.49 / 229.24 |
| Result単独、Presentationなし | lower-compressibility | 83,481–83,482 → 41,901–41,903 | 3 → 2 / 62,337 → 31,872 | 256.24 / 216.53 | 252.75 / 214.93 | 270.50 / 216.88 |

両方取得・Presentationなしのbody合計はPresentation + Result。Presentation保持条件は
Resultだけをtrial中に取得し、保持Presentationの事前取得・検証はtiming外。
各requestの個別gzip size、expanded bytes、HTTP、R2 GET/bytes/time、復元・署名/receipt・
CLIの時間は試行別JSONに保存した。全180応答はgzipだが`Content-Length` headerなしのため
一致判定はN/A。wire bytesはraw HTTPS bodyの実長で計測し、自動展開後の値を転送量に
代用していない。保持Presentationの事前取得・検証時間も別記録とし、Session/generation/
digest bindingが成功、異なるSession・世代・digest・bytesの4 variantが拒否された。

使い分けは利用条件依存。両方取得ではResult-referenceが31.46–49.81%の転送量と
1 GETを削減する一方、canonicalの暖機medianが19–30 ms速い。Presentation保持時も
referenceがResult転送量を61.1–92.3%減らし、1 GET少ないがcanonicalが23–29 ms速い。
Presentationなしではreferenceが31.45–49.81%少ない転送量、1 GET少なく、全体で
38–42 ms速い。従って最初の二条件は低latencyならcanonical、転送量/GET優先なら
明示reference、Presentationなしならreferenceが今回の測定候補。保存形式や製品既定値を
自動選択しない。

追加実装した最適化はtest harnessで、Result取得をPromise化し、独立CLIを非同期起動して
両方取得/Presentation保持のResult requestと重ねた。PresentationなしはCLI前に
Presentation取得が必要なため従来どおり直列。旧serial batchの同一証拠と比べ、
canonical warmed medianは両方取得で64.9–81.7 ms、保持条件で64.9–73.4 ms改善。
reference側の変化は小さく方向も不定で、Presentationなしの改善とは扱わない。
最新race-handling patch後に`node --check`とcoordinator runtime tests 76/76を通した。
これはローカルharness最適化で製品Workerの挙動変更ではない。
比較したserial baselineは
`/home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-0734`。
各profileのPresentation/Result/catalog digestは最終batchと一致した。

Queue redeliveryはlower-compressibility jobで再確認した。DO consumed stateと
catalog/result digest不変、R2 object count 6 → 6、backlog 0。Result署名・receipt・
独立CLIも再検証済み。missing-token、wrong-audience、unsupported representationは
証拠を返さず、R2 GET 0。truncated/corrupt gzipと展開上限超過も拒否した。
計測JSONはprivacy scanを通過した。

試行別JSONの永続先は
`/home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-overlap-v2`
(9 files)。profile/condition全件、evidence digest、候補SHA/WASM、trial数を検査する集計:

```sh
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/aggregate-archive-readback-use-cases.mjs \
  /home/ogu-h/.copilot/session-state/deee4366-638a-41b6-a511-a236be1903ab/files/archive-readback-use-cases-20261212-overlap-v2
```

既存Sessionを使って再測定する場合、同じDO catalogの`JOB_ID`/`ATTEMPT_ID`を
`configure-archive-readback`に渡し、profileごとのWorker再起動後に同じ条件を実行する。
計測JSONはprivate run directoryの外に保存する。

```sh
export FUSOU_LOCAL_TEST_RUN_DIR="$RUN"
export FUSOU_LOCAL_PRESENTATION_FILE="presentations/$PROFILE/presentation.bin"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  configure-archive-readback "$SESSION_ID" result-reference "$JOB_ID" "$ATTEMPT_ID"
# profileごとの設定を読み込むようWorkerを再起動してから実行
for CONDITION in both result-with-held-presentation result-without-presentation; do
  node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
    archive-readback "$SESSION_ID" "$CONDITION" "$PROFILE" 6 "$MEASUREMENTS/$PROFILE-$CONDITION.json"
done
```

この計測はlocalhostの性能・GET操作数であり、Hosted Cloudflare latencyや請求額ではない。
製品既定値、Sparse受付、Complete v2 / Sparse v3、APP、Stage A/B/C、
Production acceptanceは変更しない。以前の3-trial/handler-level記録は履歴として維持する。

## Historical 2026-12-12 clean-commit WASMとArchive保存・転送 (ccad15d)

専用のclean source commit
`ccad15d70d10f004c90cc21b6b9c8bb231f698b9`からWorker WASMを生成し、
`source_commit_binding=VERIFIED` を確認した。Build provenanceは
801,966 B、SHA-256/base64url
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY`。Rust 1.98.1、
wasm-pack 0.15.1、wasm-bindgen 0.2.128、wasm-opt 133、Clang 18.1.3を
使用し、起動Workerのdigestと一致した。実DO catalogのsource SHAも同じ
commitを示した。

169,994 B・18チャンクの合成応答から作った同一の
177,139 B Presentation (`oE3kA8Yxt-5wv3dqx9ZJrYMSGbmeDecHSuqnllKplTw`)と
229,222 B署名済みResult
(`WPifsnqPvUY-bM_uZ7JONNTfwaKHZeHcKpWNEaz80Q8`)を全比較で固定した。
Queueの `/verify/tlsn` は202を返し、実Queue consumer、実DO
`commitVerifiedResult`、RS256 OIDC Archive HTTP、R2読戻し、Result署名・
consume receipt・Session/device/challenge照合、別プロセス
`verify_tlsn_require_info` まで成功した。

| 同一証拠のR2形式 | Presentation | Result/reference | object数 | 実R2合計 |
|---|---:|---:|---:|---:|
| identity | 177,139 B | 229,222 B | 2 | 406,361 B |
| full Result gzip | 4,986 B | 2,541 B | 2 | 7,527 B |
| gzip Presentation + Result reference (実Queue) | 4,986 B | 1,410 B | 2 | 6,396 B |
| raw-deflate Presentation + Result reference (比較候補) | 4,968 B | 1,410 B | 2 | 6,378 B |

実Queueの参照形式は同じcatalogが固定したPresentationからResultのexact
bytesを復元し、署名とconsume receiptを再検証した。追加GETを含め2 GET。
full Result gzip比1,131 B (15.02%)減。raw-deflateはgzip+reference比18 B
(0.28%)だけの減少なのでローカル候補に留め、製品既定には採用しない。

通常Archive HTTPの同一証拠・同一認可でのbody実測:

| object | identity | gzip wire body | 削減率 | identity/gzip読戻し時間 |
|---|---:|---:|---:|---:|
| Presentation | 238,898 B | 6,947 B | 97.09% | 83.90 / 48.13 ms |
| Result | 308,342 B | 4,986 B | 98.38% | 317.21 / 218.35 ms |

圧縮bodyはraw loopback HTTPで取得しContent-Lengthと照合した。展開後は
canonical JSONと完全一致。no-store、OIDC、grant、catalog世代、digest、
応答上限を維持し、非圧縮を要求する既存クライアントにはidentityを返す。
4 OIDC負例・3 Archive HTTP負例、破損・切断gzip、署名差替え、Session不一致
を拒否した。Queue再配送はackされ、R2は2 objectのまま、catalogも不変。
Focused Archive tests 9/9、Worker/coordinator typecheck、provenance検証に成功。

メモリ値は混同しない。以前の長寿命Notary試験は4 KiB BLAKE3、batch 1、
`MALLOC_TRIM_THRESHOLD_=4194304`、1論理CPU、swapなし、両role各
200,000,000 B上限で10/10成功。Prover peak 165,416,960 B、Notary peak
154,714,112 B、交換中央値17.523秒。今回の単発fixtureは同じprofileで
Notary cap 200,000,000 B、交換14.778秒だが、Prover cap/peakの新規測定ではない。
固定WASMでの `verify-logs` 再実行結果と、3種類の同一証拠比較は後続節を参照。

再実行は[Readinessのclean-commit closeout](../../packages/FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md)
に、WASM build/provenanceと既存local Queue harnessのコマンドを記録した。
保存比較の前にPresentationを再生成せず、同じlocal Queue/DO/R2 stateを維持する。
製品既定値、Sparse受付、Production acceptance、Stage A/B/Cは変更しない。

再現時はclean code commitをcheckoutし、候補workflowのchecksum検証済みtoolchain
をPATHに設定する。

```sh
export FUSOU_RELEASE_SOURCE_SHA=ccad15d70d10f004c90cc21b6b9c8bb231f698b9
export FUSOU_RELEASE_ALLOW_WASM_BUILD=1
export RUSTUP_TOOLCHAIN=1.98.1 CARGO_NET_OFFLINE=true RUSTUP_AUTO_INSTALL=0
export CC_wasm32_unknown_unknown=clang-18
export PATH="$HOME/.cache/fusou-wasm-toolchain-20261212/wasm-pack-0.15.1/bin:$HOME/.cache/fusou-wasm-toolchain-20261212/binaryen-133/bin:$PATH"
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run build:wasm
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run verify:wasm-provenance

export FUSOU_LOCAL_TEST_RUN_DIR="$RUN"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs configure-archive-readback "$SESSION_ID" result-reference
# Keep the local Worker/Queue state persistent and point it at the private fixture Presentation.
FUSOU_TEST_MALLOC_TRIM_THRESHOLD=4194304 node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs prepare-fixture "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs submit "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs status "$JOB_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs archive-readback "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs archive-storage-comparison "$SESSION_ID"
node --experimental-strip-types packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs redeliver "$JOB_ID"
```

`$RUN`, `$SESSION_ID`, and `$JOB_ID` are private local test values. Keep the
same Session and Presentation for all storage comparisons; never regenerate
proof bytes between formats.

## Historical 2026-12-12 3種類の合成入力とResult-reference HTTP — handler-level

### 固定WASMでの `verify-logs`

WASM `nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY` (801,966 B) を読み込んだ
Workerで、容量比較とは別の合成負例jobを検査した。`verify-logs` は実Queue
delivery 1件、同じjobのcontrolled handler delivery 13件、WASM到達後の失敗を
認識した。`failure_stage=wasm_verification`、`failure_code=verifier_failed`、
診断 `certificate_path_invalid`、`exception_kind=wasm_string`。DOは
`not_verified`、成功archive object数0、Result未commit、Queue backlog 0。
このWASMはclean source commit `ccad15d70d10f004c90cc21b6b9c8bb231f698b9`
から生成した固定artifactで、起動Workerのdigestと一致する。今回のArchive
HTTP／test harness変更は未commitのJavaScriptであり、WASM provenanceが
この作業ツリー全体をclean commitへbindingしたとは扱わない。

### 同一証拠での3 profile比較

3種類ともHTTP/1.1 chunked、identity coding、18 chunks。目標169,994 Bから
構造を維持したまま最も近い実長を選び、埋め草は追加していない。各profileで
Presentationと署名済みResultを1組だけ生成し、以下の全方式で同じ正本を使った。
SHA-256はbase64url。member ID、認証値、応答本文は記録しない。

| profile | wire / gzip wire | 固定Presentation | 固定署名済みResult |
|---|---:|---|---|
| repeated | 169,966 / 1,246 B | 177,111 B · `n5GDAvRsowhyjV77q-6XfBeY4zNPs_EFUBx7TKL9TTA` | 229,178 B · `6TX1YofH9Sn-2Lagpw9l9xb7eNDKSVLCcMAUHWYGrig` |
| structured | 169,960 / 16,209 B | 177,106 B · `c1gT3qJiCZUw7Lq2-cbnO833ZbwLE7r0le-_0rI5skc` | 229,170 B · `xF3mmiR3xsah60jNvTsl7sGepzGj6lgznc-H0dujqDQ` |
| lower-compressibility | 170,012 / 24,732 B | 177,157 B · `keUXRJeckq5NLp6JLepzWnDzMAHCcLDpDrR2eEzSTsk` | 229,239 B · `xHXpsPhDkHj5Wv4JJGJxFk07O2ttEttMFYjxo7a1Cr8` |

| profile | R2 identity P+Result | full gzip P+Result | Queueのgzip P+reference | gzip比のR2削減 |
|---|---:|---:|---:|---:|
| repeated | 177,111 + 229,178 = 406,289 B | 5,791 + 3,975 = 9,766 B | 5,791 + 1,407 = 7,198 B | 2,568 B / 26.3% |
| structured | 177,106 + 229,170 = 406,276 B | 21,570 + 24,062 = 45,632 B | 21,570 + 1,402 = 22,972 B | 22,660 B / 49.7% |
| lower-compressibility | 177,157 + 229,239 = 406,396 B | 30,492 + 33,499 = 63,991 B | 30,492 + 1,404 = 31,896 B | 32,095 B / 50.2% |

全形式2 objectsで補助objectはない。identity/full-gzip値は同一正本を使った
隔離比較bucket、reference値はWorker Queueが実R2へ保存したobjectの実サイズ。
Result referenceは同じDO catalogが固定したPresentationからexact Resultを復元する。

Archive HTTPのbodyはraw loopbackで計測し、`Content-Length`と受信wire bodyを
一致確認した。Result-reference要求は明示opt-inで、既存canonical JSON応答と
identity/gzip negotiationを変更しない。

| profile | Presentation identity / gzip | canonical Result identity / gzip | reference identity / gzip | gzip pair: canonical → reference | R2 pair: GET / bytes |
|---|---:|---:|---:|---:|---:|
| repeated | 238,860 / 8,384 B | 308,283 / 8,916 B | 6,475 / 3,471 B | 17,300 → 11,855 B (31.47%) | 3 / 12,989 → 2 / 7,198 |
| structured | 238,854 / 28,877 B | 308,272 / 34,421 B | 6,475 / 3,466 B | 63,298 → 32,343 B (48.9%) | 3 / 44,542 → 2 / 22,972 |
| lower-compressibility | 238,922 / 38,432 B | 308,364 / 45,038–45,039 B | 6,475 / 3,470–3,471 B | 83,470–83,471 → 41,902–41,903 B (49.8%) | 3 / 62,388 → 2 / 31,896 |

Reference responseの展開後は全profile 6,475 B。後続のstrict regressionではgzip
wire 3,472 B、`Content-Length`一致。Resultだけをcanonical化する旧経路はPと
reference objectを取得する2 GET、先に同じcatalogのPresentationを得ている
reference経路はResult objectの1 GETで復元可能。上表のpairでは3 GETから2 GETへ
減り、別Session/cacheは使わない。

各profile 3回のreadbackを実施。初回と後続2回のwarm medianを分け、全3回のmedian/max
も記録した。時間はローカルloopback。reference totalにはreference応答、独立CLI、
Result復元を含む。Hosted/R2請求時間ではない。

| profile | 初回 canonical / reference total | warm median canonical / reference total | 3回 canonical median / max | 3回 reference total median / max |
|---|---:|---:|---:|---:|
| repeated | 261.66 / 204.81 ms | 249.97 / 197.64 ms | 253.19 / 261.66 ms | 198.77 / 204.81 ms |
| structured | 244.41 / 196.29 ms | 238.98 / 202.53 ms | 242.37 / 244.41 ms | 199.31 / 205.75 ms |
| lower-compressibility | 245.40 / 209.16 ms | 239.85 / 196.97 ms | 244.81 / 245.40 ms | 198.57 / 209.16 ms |

Result参照opt-inはResultだけの転送を6.5 KB identity / 約3.47 KB gzipに抑え、
Presentation gzipと組み合わせたpairでも31.47–49.8%削減した。保存量でも3入力
すべてgzip基準を下回ったので、このlocal候補は採用条件を満たす。保存表現を
自動選択したり、製品既定値を変えたりはしていない。

独立CLIはArchive HTTPから実際に取得したPresentationを検証し、Resultの全byte、
署名、consume receipt、Session/device/challenge結合も再検証した。OIDC負例5件、
Archive負例5件を拒否。追加したgzip-only Resultに対するreference要求は406で、
error field以外のbodyを返さない。Queue再配送は`ack`、DO/catalog不変、R2 object
数9→9、backlog 0。Result署名・receipt・CLIはすべて`VERIFIED`。

Focused結果は`archive-storage.test.mjs` 8/8、Worker `typecheck`、test harness
syntax checkが成功。WASM verifier本体は変更なし。詳細な実行順は
[実験README](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md)
に記録し、試験後の合成Auth/ローカル状態は削除した。

再実行の骨子は新しいprivate `$RUN`と新規の合成Auth/Sessionを使う。全profileの
同形responseは以下で生成される。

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

readback trialは同じSession/Presentationのまま3回繰り返す。各profileを比較する時も
新しいSessionを消費し直さず、別々の初回Queue evidenceを生成する。

## 2026-12-12 実Worker HTTPS listenerと固定WASMの詳細closeout

### Provenanceとnegative Queue job

clean source/code commit
`c705fd5af2a1cd89991c69779cc3059486e26a2f`のprovenanceは
`source_commit_binding=VERIFIED`、artifact 805,384 B、
`zA3fr5XiNQpTHHJzzGNiY4zm_X7t-8-6oly6eepA9WM`。toolchainはRust 1.98.1、
wasm-pack 0.15.1、wasm-bindgen 0.2.128、wasm-opt 133、Clang 18.1.3。
actual Worker startupと各Queue completion後のDO catalog source SHAが一致した。

別Session/jobをproduction-default trustで投入し、合成local-CAの証明書を
WASM `inspect_alpha15_server_identity` で拒否させた。`verify-logs`:
actual Queue delivery 1、同じjobのcontrolled handler delivery 13、
`failure_stage=wasm_verification`、`failure_code=verifier_failed`、
`exception_kind=wasm_string`、`diagnostic_code=certificate_path_invalid`。
DOはterminal `not_verified`、Result SHA/commitなし、成功archive object 0、
backlog 0。成功Result/catalogを作らない失敗経路を確認した。

### Actual HTTPS listenerの同一証拠比較

`repeated`、`structured`、`lower-compressibility`をそれぞれ新規Sessionで
一度だけ証明し、同じcanonical Presentation/Result/catalogに対する
canonical gzipと明示的なResult-reference gzipを3回交互に取得した。
計測は最初のPresentation要求直前からResult署名・receipt・Session結合と
独立CLI完了まで。raw HTTPS entity bodyは`Content-Length`と照合し、
R2操作数とbytesは実Worker routeのtest-only instrumentationから採取した。

| profile | input wire / gzip | canonical → reference HTTP pair | 削減 | R2 GET / physical bytes, canonical → reference | 3 trial total median, canonical → reference |
|---|---:|---:|---:|---:|---:|
| repeated | 169,966 / 1,246 B | 17,281 → 11,835 B | 31.50% | 3 → 2 / 12,994 → 7,199 B | 255.086 → 205.542 ms |
| structured | 169,960 / 16,209 B | 63,215 → 32,254 B | 48.98% | 3 → 2 / 44,547 → 22,976 B | 260.581 → 214.639 ms |
| lower-compressibility | 170,012 / 24,732 B | 83,438 → 41,863 B | 49.83% | 3 → 2 / 62,347 → 31,874 B | 257.420 → 219.664 ms |

全sampleでPresentation/署名済みResultのexact bytes、Result署名、
consume receipt、Session/device/challenge結合、別プロセスCLIを確認。
canonical/reference各方式で同じ回数のCLIを起動した。missing token、
wrong audience、unsupported representationはactual listenerで証拠なし、
R2 GET 0件。truncated/corrupt gzipと展開上限超過も拒否した。
repeatedのQueue redeliveryはackされ、catalog/Result digest不変、R2 object
数5→5。

追加した`archive-http.mjs`のencoding negotiation前倒しはunsupported
representationのR2 GETを1→0にし、406に証拠を含めない。既存のcanonical
identity/gzip応答、OIDC、grant、catalog世代/digest検査は維持した。
`archive-http-contract.mjs`は検査済みcatalogを戻し、test harnessの未定義値
比較を直した。Worker/coordinator `typecheck`と
`node --test packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-archive-storage-comparison.test.mjs`
が成功した。

記録されているのは各方式3 sampleのaggregate median。個別initial/warm
値とmaximumは保存済みcloseoutに残っていないため報告しない。再試験では
`archive-readback`のJSON全体をprivate run directoryに保存する。
これはhosted Cloudflare latencyや請求額の測定ではない。

### 再実行

provenance build:

```sh
export FUSOU_RELEASE_SOURCE_SHA=c705fd5af2a1cd89991c69779cc3059486e26a2f
export FUSOU_RELEASE_ALLOW_WASM_BUILD=1
export RUSTUP_TOOLCHAIN=1.98.1 CARGO_NET_OFFLINE=true RUSTUP_AUTO_INSTALL=0
export CC_wasm32_unknown_unknown=clang-18
export PATH="$HOME/.cache/fusou-wasm-toolchain-20261212/wasm-pack-0.15.1/bin:$HOME/.cache/fusou-wasm-toolchain-20261212/binaryen-133/bin:$PATH"
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run build:wasm
pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run verify:wasm-provenance
```

各positive profileではfresh synthetic Auth/device/Sessionを作り、
`configure-archive-readback "$SESSION_ID" result-reference`後にWorkerを再起動。
`FUSOU_TEST_ORIGIN_RESPONSE_INPUT=synthetic-inputs/response-$PROFILE.http`と
`FUSOU_LOCAL_PRESENTATION_FILE=profiles/$PROFILE/presentation.bin`を設定し、
`prepare-fixture`、`submit`、`status`、`archive-readback`を順に実行する。
`archive-readback`出力は
`tee "$RUN/archive-readback-$PROFILE.json"`で保存し、3 sampleのraw timingと
aggregate値を区別する。

negativeは別Session/jobを使い、`configure-archive-readback`を呼ばずに
production-default trustでlocal-CA rejectionを発生させる。`serve`を
`FUSOU_LOCAL_PRODUCTION_QUEUE_LEASE_BARRIER=true`で起動し、
`mismatches "$JOB_ID" processing`、`mismatches "$JOB_ID" lease`、
`status "$JOB_ID"`、`verify-logs "$JOB_ID"`を実行する。private run、
Auth credentials、JWT、Presentationはcommitしない。

## Historical 2026-12-12 pre-clean-commit 同一証拠のArchive保存・転送

169,994 B・18チャンクの合成 `require_info` から得た同一の
177,139 B Presentation と229,222 B署名済みResultを固定し、実Queue、
実DOの `commitVerifiedResult` catalog、RS256 OIDC、Archive readback、
R2読戻し、別プロセスCLIまで検証した。PresentationとResultのSHA-256
(base64url)はそれぞれ
`SZXeXfok8f83R6g15MMOS2w7LbSs6f_tG8IfIxJZOt8` と
`ULub2vzS0-KKlyyUONGdhn0NB6NWr-v9zNOLNKWb6_M`。生のmember IDは出力していない。

| 同一証拠の保存形式 | Presentation | Result / reference | R2 object数 | R2合計 |
|---|---:|---:|---:|---:|
| identity | 177,139 B | 229,222 B | 2 | 406,361 B |
| full Result gzip | 4,978 B | 2,541 B | 2 | 7,519 B |
| gzip Presentation + Result reference | 4,978 B | 1,411 B | 2 | 6,389 B |
| raw-deflate Presentation + Result reference | 4,960 B | 1,411 B | 2 | 6,371 B |

Result referenceは同じcatalogが固定するPresentationから、元のResultを
完全復元する。署名、consume receipt、Session/device/challenge結合、独立CLIを
確認した。Result読戻しは2 GET（full Result objectより1 GET追加）。raw-deflate
Presentationはgzipより18 B (0.28%)小さく、オブジェクト数・GET数を増やさない。
この差は小さいためローカル候補としてのみ採用し、製品既定値は変えない。

Archive HTTPの同じcanonical応答は、Presentation 238,898 B、
Result 308,342 B (identity) から、それぞれ6,941 B、4,981 B (gzip)へ減った
(97.09%、98.38%)。gzip bodyはraw loopback HTTP entityとして受信し、
`Content-Length`と受信bytesが一致した。identityは実Miniflare Worker route、
圧縮body計測は同じArchive handler・実local DO/R2 binding・通常OIDC verifierの
loopback adapterを使う。したがってTLS/packet overheadやCloudflare isolate
memoryの計測ではない。読戻し時間はPresentation 60.98/34.85 ms、
Result 264.20/195.58 ms (identity/gzip)。R2比較のprocess RSS sampleは
402,321,408 B before、390,721,536 B afterで、peakは未計測。Result-reference
構築とgzipは23.36 ms。raw-deflate/gzip PresentationのR2 PUTは11.99/12.97 ms、
GET+decodeは14.64/11.29 ms、独立CLIは約124 ms、署名・receipt・Session復元は約28–29 ms。

Result-referenceのraw-deflate候補はgzip Presentation+referenceより18 B少ない
一方、基準候補の再現は2回で一致した。Node processのbefore/after RSSは補助値で、
Worker isolate peakではない。R2全量変換やproduction profileの変更は行わない。
Queue再配送はackされ、catalogとR2 2 objectは不変。Focused archive testsは9/9、
Worker/coordinator typecheckは成功した。

4 KiB BLAKE3 / batch 1 / `MALLOC_TRIM_THRESHOLD_=4194304` の長寿命Notaryは、
1論理CPU・swapなし・Prover/Notary各200,000,000 Bで10/10件成功した。
peakはProver 165,416,960 B、Notary 154,714,112 B、交換時間中央値17.523 s。
別Sessionの `verify-logs` 負例もWASM段階で拒否、成功Resultなし
(`unknown` safe diagnostic)。

当該Queue runのWASM digestは
`nrNTIvnCikB_42oHGUiGbU8oF039BnpvuWmFXsZf8lY` (801,966 B)。
これから実装候補commitをcleanにし、そのcommitからWASMをbuildして
`source_commit_binding=VERIFIED` を確認する。dirty-treeでの旧整合性確認と、
保存済み旧artifactのwasm-opt 117は、候補CIのwasm-opt 133と区別する。

再実行はprivate synthetic run directoryと同じ永続DO/R2状態を使う:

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

ローカル合成試験だけを更新した。Complete v2 / Sparse v3、APPのComplete-only
preflight、Production settings、Stage A/B/C、Production acceptanceは変更しない。
追加の測定と最終provenanceは
[Readiness](../../packages/FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md)と
[experiment rerun record](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md)
に記録する。

## 2026-12-08 最適化結果と採用状態

後続の同一合成入力比較で、意味検証とNotary-signed transcriptへの結合まで行った最良の
ローカル候補はJoltです。MPC・証明・ローカルWorker応答の個別実測の和は約96.7秒、
POST 93,662 B、R2 93,896 Bで、gzip Complete POST 38,514 Bより大きく容量目標に届きません。
Groth16はPOST 1,956 B／R2 2,192 Bまで小型化しましたが、生成・変換が821.97秒です。
UltraHonkは実サイズ・2方向のhash-only proof 14,656 Bを生成しました。
生成99.276秒の報告を100.661秒で再現し、事前生成したVKを渡す試行は82.265秒でした。
HTTP/JSON、Presentation結合、Worker/R2はこの測定範囲外で、製品への採用は未確定です。
従って、容量38,514 B未満とMPC開始からWorker検証まで120秒以内を、同一保証で達成した方式はありません。

以下の2026-12-07時点のRISC Zero選択・作業順は履歴です。RISC Zero、Jolt、Groth16、
SP1、OpenVM、UltraHonkの詳細計測、失敗条件、再現コマンドは
[最新のローカル測定記録](tlsn-sparse-proof-local-verification.md)を正とします。
Complete v2／Sparse v3・APP・Production Workerの受理経路と正規設定は変更していません。

2026-12-07 JST。確認対象は候補worktree `FUSOU-migration-a6b0f528-20261203`、branch
`tlsn-first-testplay-migration-20261203`、HEAD `95a3c6a033f54d227aa2589649b719e829572c84` と
作業時に存在した未コミットの実装・資料。Hosted #157はこのコミットに対する成功記録。

## 案Bの試作結果 — 2026-12-07 JST

合成HTTPSによる実MPC試験で、送受信wire全体を開示せず生成した署名済みTLSN Presentationに、
小型入力の意味証明を結び付け、元wireとblinderを持たない別プロセスで照合した。
同サイズの過去の実ゲームを再実行した結果ではなく、Session／Worker／R2／本番Notaryは試験範囲外。

RISC Zero 3.1.0のCompositeとSuccinctは、小型入力でも現行JSONでの過去Complete送信量を超え、
可逆圧縮したCompleteと比べても送信・保存量を削減できなかった。
169,994 Bの実サイズ相当応答では、非開示の署名済みPresentationまで作成した。
証明候補の採否は[ローカル実測と再実行手順](tlsn-sparse-proof-local-verification.md)に記録した。
現時点は**意味証明の接続を実証、実用Sparse未達**。下の「次期Sparseの設計判断」は試作前の履歴。

[追加測定](tlsn-sparse-proof-local-verification.md#実応答の構造とcpu負荷の追加測定)では、
保存済み実応答のJSON検査だけで約800万cyclesを計測した。長い文字列が主な合成応答では
約124万cyclesだった。実応答では少数の種類のキーが数千回反復しているため、
次の比較ではこの構造を再現し、元bytesとの照合を維持する専用回路を試す。

[辞書照合とSHA-256回路の試作](tlsn-sparse-proof-local-verification.md#反復キーの辞書照合と小型sha-256証明の試作)で、
実構造に近い合成JSONの処理量を61.59%削減した。RISC Zeroの合成TLS文脈照合はexecutorで確認。
UltraHonkではSHA単体64ブロックで14,656 Bのproofを生成・検証した。
全サイズの生成可否を判定する次の比較はSHA-256単体2,673ブロック。

[実サイズのSHA単体比較](tlsn-sparse-proof-local-verification.md#実サイズ2673ブロックのsha-256証明を比較)を完了した。
SP1 CoreとCompressed、RISC Zero Compositeで同じ2,673ブロックの証明を生成・検証した。
SP1 Compressedは生成120.36秒・1,272,641 Bで秘匿段が別に必要。RISC Zero Compositeも
同じハッシュだけで268,382 Bだったため、現行APP／Workerの実装へ接続していない。

## 実サイズの試作正例と運用上の残課題 — 2026-12-07 JST

合成で実サイズ・実構造相当の意味証明まで生成できた。
ローカルworkerd＋R2で検証済みのPOST本文は1,956 B、検証入力・試験用署名Resultは
計2,192 B。CPUでは生成・変換の個別計測が合計821.97秒で、運用には生成方式の再評価が必要。
今後の比較でも既存TLSNコミットメントへの結び付き、元本文の非開示、独立検証を維持する。
本番Result v4へ進む際は、Session・端末proof・Notary受付・proof digestと固定検証器の
profile IDを署名とアーカイブへ結び付け、実行基盤の拒否・再送・後片付けを含めて再計測する。
[実測と未検証範囲](tlsn-sparse-proof-local-verification.md#実サイズの意味証明とローカルworker保存)

JoltのローカルCPUは同じ意味の合成証明を56.17秒で生成・独立検証し、
証明サイズは92,477 Bでした。gzip後の試験用POSTでも91,887 B。
OpenVMのCPUは意味証明のApp STARKだけで191.88秒でした。
現時点で、独立検証・小型化・過去のAPP試験の時間条件を同時に満たした方式はありません。
[比較の詳細](tlsn-sparse-proof-local-verification.md#同じtlsコミットメントを維持するjoltのcpu比較)

## Groth16形式の試作結果 — 2026-12-07 JST

合成の実サイズSHA witnessで、最終receipt 641 B、seal 256 Bを生成して独立検証した。
小型合成のTLSN意味証明は、同じseal形式で独立検証できた。Presentation・seal・
公開member IDの試験用JSONは1,954 B、gzip後は1,333 B。製品wireの変更はない。
実サイズSHAのローカルCPU経路だけで各段の実測合計134.10秒を要したため、
採用前に実サイズ・実構造相当の意味証明の生成時間を短縮し、TLSNからResultまで
一連で測る必要がある。Worker／Queue／DO／R2は未検証。
[実測と残りの判定条件](tlsn-sparse-proof-local-verification.md#groth16での小型化とcpu時間の実測)

## 次期Sparseの設計判断とローカル検証 — 2026-12-07 JST

**状態: 設計完了・Sparse動作未達。** 採用する設計方針は案B、すなわちNotary署名済みの元transcript全体commitmentに拘束した意味証明である。既存TLSN range proofだけで作れる有効Sparse証明は確認できず、追加証明の生成・Worker受付・保存・独立検証は未実装である。Complete v2とSparse v3のwire/schema/signing domainは変更せず、新しい意味証明は別のSparse v4 profileとResult署名domainでのみ扱う。

### 検証対象と開示契約

| 対象 | 独立検証する事実 | 元wire／証明で必要な情報 | 開示せずに扱える範囲と信頼根拠 |
|---|---|---|---|
| 要求のrouteとpeer | `POST /kcsapi/api_get_member/require_info`、HTTP/1.1、HostがPresentationから得たDNS identityと一致すること。Productionではそのidentityを独立したInventory／Target Approvalと照合する。 | 案BではNotary署名済み`Sent`全体commitmentと長さを開示し、証明回路が元要求を検査する。Host/routeの結果は公開する。 | 現行Complete parserはstart line、Host一意性、bindingを検査する。bodyの業務意味は検査しない。要求のSession contextはGame Serverヘッダーに追加せず、TLSN PresentationのSession Authority署名grantとNotary acceptanceで結ぶ。既存header-bound形式は履歴資料専用。 |
| 要求のframing | framing headerの一意性と曖昧さがないこと、Content-LengthとTLSN送信transcript長が一致し、bodyの欠損・余剰・後続バイトがないこと。v4は実測経路に合わせてContent-Lengthのみを受理し、Transfer-Encodingとの混在を拒否する。 | 元の全要求wireとNotary署名済み全体commitmentをZK witnessとして使う。Content-Length、header終端、body長はprivate bytesから再計算する。 | body値の意味は不要なら非開示にできる。ただし現行範囲開示のみでは、非開示header valueがCRLFや重複framing headerを含まないことを証明できない。Cookie等の値も開示せずに済ませるには回路内の構文検証が必要。 |
| 応答のHTTP framing | 元statusが期待するHTTP/1.1 200、identity coding、曖昧なContent-Length／chunkedの混在なし。chunkedの場合は各長さ行、data、CRLF、終端chunk、TLSN受信transcript末尾が一致し、trailer・extension・余剰bytesがないこと。 | Notary署名済み`Received`全体commitment、TLSN transcript長、実元wire bytesを証明器へ渡し、chunk mapをprivate witnessから再構成する。部分開示の範囲とAPP申告offsetは信頼しない。 | 現行Verifierは元wire上のchunk map・範囲検査を行うが、JSON全体の根拠が欠けると拒否する。gzip等のcontent codingは対象外。 |
| 応答の意味 | 正確な`svdata=` prefix、厳密JSON、重複するdecoded keyがないこと、`api_result`が一意なinteger `1`、`api_data.api_basic.api_member_id`が正しい階層の一意なcanonical positive integerであること。 | 元受信wire全体をparseし、全opaque値を含むJSON grammarと抽出値を回路で検証する。JSON escape後の同一key、欠落、型／階層、境界、後続データも回路で拒否する。 | 正しい結果IDだけを公開する。他のJSON値・POST body・credential-like header/body valueは開示しない。回路が証明できない条件は必ず拒否する。 |
| 共通の信頼と保存 | Notary署名、Web PKI・観測DNS、Inventory／Target Approval、grant・acceptance、Session・device・binding、Presentation、Result、receiptの正確な結び付きを保つ。 | Notary署名済みPresentation bytesとそのexact SHA-256、attestation ID、方向・range・algorithm・全transcript lengthを保持する。ZK journalにはPresentation digest、attestation ID、署名済み全体commitment、抽出IDを含める。 | Workerと別環境CLIは各自PresentationとZK receiptを検証し、proof journalの全public inputを同じPresentationから得た値と比較してからResult署名を受理する。未開示wireの生SHA-256を独立に再計算できたとは主張せず、TLSNのblinder付きNotary-signed commitmentとして扱う。 |

現在のComplete要求parserはroute、Host、bindingとHTTP framingを検証し、bodyを完全にframing decodeするが、bodyの業務意味は検証しない。62-byteの要求bodyを持つ939-byteの合成POSTを追加し、受理と切断拒否を確認した。値はテスト専用のform textとpaddingであり、実要求本文や認証情報をfixtureへ転記していない。

案Aは採用しない。`require_info`のJSON一意性・階層・opaque value境界を現行parserで確実に証明するには、応答全体を開示する必要がある。全要求・応答を開示するなら合成した実サイズ相当入力で170,933 bytes（要求939、応答169,994）となり、要求のCookieやbody等にcredentialがある場合も秘匿できない。全応答開示時にはComplete parserとfull-range Sparse parserがともに`16189463`を返すが、これはSparseの短縮ではない。隠れ値を含む19範囲・311-byteの現行候補は意味検証で拒否されており、有効な部分開示のサイズとは数えない。

### 案Bの最小設計と追加証明の選択

TLSNは同じAttestationへ全体commitmentと選択範囲commitmentを載せられる。`TranscriptCommitConfig`はSHA-256を指定でき、hashは`H(message || blinder)`である。Attestation `Body::hash_fields`はすべてのtranscript commitmentsをrootへ含め、Presentationの標準transcript proofは開示rangeのcommitmentだけを開けばよい。新規core regressionでは、全受信transcriptのSHA-256 commitmentを未開示のまま、対象rangeのBLAKE3 commitmentだけを開いて検証する経路を1/1で確認した。これはTLSN coreのcommitment/opening確認であり、署名済みPresentation・ZK relation・Notary／Worker統合を証明した試験ではない。

2026-12-07時点では`risc0-zkvm` 3.1.0 Composite receiptを最小prototype候補としていたが、
これは後続の実測でsupersededとなった。実サイズSHA-only Compositeは268,382 B、
semantic proofを含むGroth16は小型でもCPU個別計測の合計821.97秒で、目標を満たさない。
現在はJoltのfull-semantic/Worker/R2試験を容量の基準、Groth16をproof-sizeの基準、
UltraHonk nativeをhash-onlyの部分試作として保持する。いずれも両目標を同時に達成していない。
次の方式はこの時点で固定しない。まず元wire bytesとblinderからHTTP framing・JSON grammar・
対象IDまでを同じguest/circuitで検査し、公開入力をNotary署名済みPresentationから独立に
抽出する別process verifierを通す。その上で圧縮Complete 38,514 B未満かつMPC開始から
Worker検証まで120秒以内を同時に確認できなければ採用しない。

最小のguest statementは次のとおり。

1. witnessは元のsent/received HTTP wire bytesとTLSN commitment blinder。公開入力は固定domain/profile、Presentation SHA-256、Attestation ID、sent/received全体commitmentと方向・range・algorithm・長さ。
2. guestはそれぞれ`H(exact_wire_bytes || blinder)`を計算し、TLSN SHA-256 commitment値と一致させる。Commitment metadataが同じNotary署名済みPresentationにあり、方向rangeが`0..transcript_length`であることはWorker/CLIがPresentationから抽出して確認する。
3. guestは上記のHTTP・JSON契約を元wireから検査し、`member_id`をjournalへ出す。journalのPresentation digest・attestation ID・commitments・member IDがPresentationおよびResultの値と一つでも違えばWorker/CLIは拒否する。
4. Image IDはproof receiptやAPPから採用せず、署名済みprofile/Runtime Configまたは独立してpinしたverifier registryから取得する。Result v4は専用profile/signing domain、exact Presentation digest、ZK receipt SHA-256、Image ID/profile digest、member ID、Session/device/binding、Notary/Inventory/Approval参照を署名する。既存Sparse v3のResult・signatureは変更しない。v4のBundleではZK receiptを必須の新roleとして追加し、現行19-role contractはそのまま残す。

現行forkの`Body::transcript_commitments()`は`pub(crate)`のため、Verifierが署名済みPresentationから公開commitmentを安全に読むpublic read-only accessorが必要。これを追加するまではAPPが計算したcommitment/hash/IDをPresentationの根拠として受け付けない。proof witnessはAPP内の一時メモリに限り、Worker POST、候補、R2、通常ログへHTTP原本を保存しない。通常Sparse経路に全開示retryやgame POST再送を設けない。

### 比較結果・測定の範囲

| 測定 | 結果 | 範囲と制約 |
|---|---:|---|
| 合成要求 | 939 wire bytes、body 62 bytes | Complete parserの非空body正例・切断拒否。値は合成のみ。 |
| 合成応答／案A full reveal | 169,994 wire bytes、18 chunks、1 full range、169,994 disclosed bytes | Complete parserとfull-range Sparse parserのIDは`16189463`で一致。応答削減0%。 |
| 現行Sparse候補 | 19 ranges、311 bytes | JSON意味検証で拒否。Valid Presentation/Worker POST/Result/R2 bytesとは数えない。 |
| 過去の実ゲーム Complete archive | Presentation 181,262 B、outer Result 230,371 B | 保全済み実ゲームrunのR2 readback。今回の合成入力ではなく、Sparse比較値でもない。 |
| 過去のローカル Complete Notary試験 | 174,230-byte応答を2,370 msで取得、177,576-byte Presentationをその後約10.76 sで生成 | 小さい要求での別fixture。今回の169,994-byte/body付き入力とは同一条件でない。 |
| ブラウザー相当応答 | 実ゲームCompleteの過去runで3,899 ms | 新規ブラウザー試験ではない。今回の合成fixtureでのbrowser timingは未計測。 |
| Worker検証、Result、Sparse presentation、proof、R2、候補保存 | 未計測 | 意味証明と統合経路が未実装。RISC Zero proof size/timeは推定せず、次のprototypeで実測する。 |

追加Rust回帰は[Verifier parser tests](../../packages/FUSOU-TLSN-VERIFIER/src/lib.rs)と[TLSN core proof tests](../../packages/tlsn-alpha15-sparse/crates/core/src/transcript/proof.rs)。既存fixture、chunk境界をまたぐJSON key/数値、Content-Length／chunked混在、truncation、overflow、trailing bytes、duplicate/escaped keys、欠落、型／階層不一致の回帰も同じVerifier suite内で通過した。

したがって開示候補311 bytesを有効proofサイズとして報告せず、今回の入力でComplete対SparseのPresentation／POST／Result／保存量や3段階の時間比較を完了したとはしない。実測したのはparser出力とTLSN core selective-openingの性質までである。

### 残る実装順序と受入条件

1. **Full-semantic proof prototype:** forkのread-only commitment accessorを使い、exact TLSN `H(bytes || blinder)`とNotary署名済みfull sent/received commitmentを保つ。方式は固定せず、元wire bytesからHTTP framing・strict JSON・対象IDを同じguest/circuitで検査する。受入条件は同一Presentationの正常proofを別環境verifierで受理し、別Presentation・別Session・別commitment・改変wire・改変blinder・異なるIDを全て拒否すること。proof生成・VK setup・proof bytes・独立Worker/WASM検証を分けて計測し、圧縮Complete 38,514 B未満とMPC開始からWorker検証まで120秒以内を同一の統合runで達成しない限り採用しない。
2. **意味回路:** Rust strict parserと同じ制限・JSON escape/重複key/型/階層/末尾条件をguest内で再現し、Content-Length requestと18-chunk identity responseを含む正負vectorsを共有する。受入条件は全開示Completeと同じIDを出し、未知構文・重複・欠落・境界変更・chunk数/長さ超過をfail-closedにすること。
3. **v4 Worker/CLI/Result:** 新profile digestとResult v4 signing domain、proof artifact role、Worker POST validation、Result署名、別環境CLI検証を追加する。v2/v3との暗黙の互換・fallbackを禁止し、Resultとreceiptがexact Presentation、proof、grant/acceptance、Session/device/binding、Notary pin、Inventory/Approvalに結び付くこと。
4. **APP/Proxy preflightと通常保存経路:** 署名済みローカル設定、APP startup/preflight、Manifest、Proxy producer、Worker reference、APP build handoff、Notary preflightを同じprofile digest/Image IDへ合わせる。APPはorigin POSTを一度だけ行い、失敗時のComplete自動切替・POST retry・生HTTP保存がないことを確認する。
5. **Queue/DO/R2と候補の独立検証:** 通常相当の別process Notary、管理下HTTPS dummy、実WASM/Worker、local Queue/DO/R2で、PresentationとResultとproofのexact bytes/readback、候補保存、Auth削除前の独立資料採取、Auth cleanup後のreadback、別環境CLIの再検証まで一つのrunで確認する。CompleteとSparseで開示bytes/range数、Presentation、Worker POST、Result、R2 bytes、browser response、APP proof、Worker verifyを同条件測定し、大小を比較する。比較の採否閾値はproduction rollout前に承認し、現時点でStage A/B/CやProduction acceptanceを更新しない。

今回本番配備、Runtime Config公開、Notary台帳操作、実ゲーム接続、端末`START`は行っていない。既存Complete証拠、正規設定、承認、保存済み候補は保持し、変更は未stageで引き渡す。

## 実測と未実装の境界

| 対象 | 判定 | 根拠 |
|---|---|---|
| 実ゲームのComplete capture | 実測PASS | run `9f1081a4-d279-4588-9145-b9d05b1b850c`。ブラウザー応答、origin送信1回、Complete Presentation、APPの署名済みResult受領を確認。 |
| Complete候補の独立暗号検証とR2読戻し | 実測PASS | 同じホスト上でAPPとは別にビルドしたCLIで接続先、Web PKI、Notary署名、grant・acceptance、require_info、Result署名・bindingを検証。R2のPresentation 181,262 BとResult 230,371 Bが一致。 |
| 実ゲームの完全な19-role Bundle | 未最終化 | 当該runはAuth/端末削除済み。元の認証ユーザー、有効端末、対応するHTTP 409観測が未取得。後から追加されたEND採取は合成回帰まで。 |
| 実APPのSparse | 未接続 | APP起動・preflight・Runtime Configの署名契約と、Notary事前検査・Worker参照生成／build handoffがCompleteを前提とする。WorkerのSparse route、ProxyのSparse factory、Sparse Result v3とオフライン検証は別々に存在する。 |
| 実ゲームのSparse framingと意味検証 | framingはローカル実装、意味検証はfail-closed。実ゲームは未検証 | 元wire上のchunk mapと範囲計画を実装し、同サイズの合成応答で回帰した。非開示JSON値が正常な値だと結び付ける暗号証明は現行TLSN範囲開示にないため、Sparse候補は拒否する。 |

原本と同じ本文に計測用Content-Lengthを付けた場合、既存のRust範囲計画器は169,845 B中600 Bを12範囲で選んだ。
600 Bは開示平文の合計で、Presentation・HTTP・R2の実サイズではない。元のTLS証明へのオフセット変換やSparse証明の
生成には使っていない。参考として同じ既存Complete原本を可逆圧縮すると、R2の2本は411,633 Bから55,075 B、
再構成したWorker POST本文は242,105 Bから33,722 Bになり、展開後にバイト一致した。圧縮の配備・保存形式変更は未実施。

## 2026-12-07 ローカル実装結果：wire framingは検証、意味証明は拒否

[Rust Verifier](../../packages/FUSOU-TLSN-VERIFIER/src/lib.rs) に、HTTP/1.1 chunked応答の元wire範囲計画と
独立検証を追加した。論理body offsetから元のTLS wire offsetへのmapを作り、認証されたchunk長行・データ区切り・終端を
検査する。`Content-Length`との曖昧な混在、欠損・切断・過剰データ、未対応framing、chunk数／長さ上限超過、
chunk extension/trailerを拒否する。identity content codingのみが対象で、gzip等は未対応。キーや数値がchunk境界をまたぐ
合成例と、変更・欠落・重複・型／階層不一致などの拒否回帰を追加した。
[Proxyの既存Sparse capture path](../../packages/FUSOU-PROXY/proxy-https/src/real_tlsn.rs) は
`response.raw_response_bytes`をplannerへ渡し、返ったwire rangesをtranscript commitとrevealの両方に使う。
APP preflightは引き続きComplete-onlyで、このSparse producer pathは有効化していない。

ただし、APPが選んだ開示範囲だけでは、非開示バイトが構文境界を変えないことや、隠れた区間がちょうど一つの正常なJSON値で
あることを独立には証明できない。よってSparse parserはopaqueな未開示値・文字列内部を飛び越さず拒否し、
finalizationもResult署名前に拒否する。既存のComplete v2とResultのwire/schema/signing fieldsは変更していない。
一方、既存Sparse v3については未証明の隠れJSON値を含む候補を拒否するよう検証受理条件を意図的に厳格化した。
これは成功条件の新解釈ではない。Sparse v4は追加しておらず、実APPのSparse有効化も保留する。

追確認では、同じ実ゲームrunのexact Result digestと要求transcript digestに一致する要求を読み戻した。
実ゲーム要求の本文は62 B（要求全体は939 B）。現行のheaderless Sparse要求検証は非空の本文を拒否するため、
応答を安全に部分開示できても、この実ゲーム要求を処理できるSparse契約が別途必要。最初は認証済み要求の
本文とContent-Lengthを現行Complete契約に基づいて検証する構成を検討し、不要な要求データを送る場合の
プライバシー条件も評価する。テストに実データや資格情報を転記しない。

実ゲーム本文を含めず、既存fixtureと同形の合成応答で169,994 wire bytes・18 chunksを再現した。範囲計画は19範囲・
合計311 bytesを候補として報告したが、意味検証結果は **REJECTED**。311 bytesは範囲長の参考値にすぎず、
有効なPresentation、Worker POST、Result、R2サイズではない。元の実ゲーム応答との一致値や同じアカウントIDの独立検証を
達成したとは扱わない。

この暗号的不足のため、Sparseの署名済み設定、APP/Proxy有効化、Worker受付、Queue/DO/R2、別プロセスNotary、
HTTPS dummy、実WASM実行、Result/R2照合、応答・証明・Worker時間の比較は実施していない。
Sparse失敗時の全開示送信やゲームPOST再送も追加していない。通常Sparse経路でraw接続記録を保存しないことの
統合確認も未実施。APPはComplete-onlyのままで、正規設定・承認・保存済み候補は変更していない。

### 再実行と確認結果

worktree rootから次を実行する。

```sh
cargo +1.98.1 test --locked --offline --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml --lib --bin verify_fusou_tlsn_evidence
cargo +1.98.1 check --locked --offline --manifest-path packages/FUSOU-TLSN-VERIFIER/Cargo.toml --target wasm32-unknown-unknown --lib
cargo test --locked --offline --manifest-path packages/FUSOU-APP/src-tauri/Cargo.toml --features tlsn-production tlsn_preflight --lib
cargo +1.98.1 test --locked --offline --manifest-path packages/FUSOU-PROXY/proxy-https/Cargo.toml --features alpha15-tlsn --lib chunked_response_is_decoded_for_forwarding_and_kept_raw_for_evidence
(
  cd packages/FUSOU-TLSN-VERIFICATION-WORKER
  node --experimental-strip-types --test \
    scripts/production-result-contract.test.mjs \
    scripts/production-evidence-contract.test.mjs \
    scripts/queue-policy.test.mjs \
    scripts/first-testplay-profile.test.mjs
)
```

実行結果はVerifier lib 163/163、CLI 6/6、WASM target `cargo check` 成功、APP preflight 23 passed・1 ignored、
Proxyのraw-wire回帰1/1、Workerの関連Node回帰24/24。WASM artifact build、Worker POST、Notary統合、
Queue/DO/R2、性能計測は含まない。追加Rust回帰は候補workflowの既存
`cargo test --lib --bin verify_fusou_tlsn_evidence` 選択の対象であり、workflow自体は変更していない。
`rustfmt --check`は対象Rustファイル内の既存未整形箇所を報告したため全体整形せず、新規変更箇所のみ整形した。
Stage A/B/CとProduction acceptanceはローカル結果で更新しない。

- [現行readinessと実ゲーム・ローカルの観測](../../packages/FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md)
- [当初の最小構造開示設計](../operations/trusted-battle-and-telemetry-ingestion.md#53-transcript-range-selection-最小構造開示--wire-representation-要件)
- [固定の真正性・一回送信契約](../architecture/tlsn-data-authenticity-contract.md#scope-and-fixed-requirements)
- [Completeを明示した履歴](../../packages/FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md#http-framing-and-evidence-bytes)

## 実装順序と達成条件

以下の元のframing実装順序のうち、chunked wire mapとfail-closed回帰は実装済み。上記の実測で現行TLSN range disclosureだけではJSON意味検証を閉じられないことが確認できたため、新規Sparse有効化の前提は案BとResult v4であり、Sparse v3を有効化する手順とは解釈しない。

### 1. Sparseが保証する内容と入口を固定する

対象は元のHTTP/1.1 `POST /kcsapi/api_get_member/require_info` と一つの200応答。
Notary署名、実測したWeb PKI/DNS、Hostと承認ターゲット、grant/acceptance、Session・device・binding、
`api_result=1` と `api_data.api_basic.api_member_id` の型・階層・一意性を再検証する。
これらに必要な元のバイト範囲と、判定から独立して省略できる箇所を、リポジトリの契約とテストで明示する。
既存Complete v2、既存Sparse v3の署名対象を確認し、新しい解釈を入れる場合は明示したprofile/契約と拒否規則で区別する。
未開示全体の生SHA-256を独立で計算できた扱いにしない。Presentation exact digestとtrust・receiptのbindingは維持する。

### 2. 元のchunked wireに対する範囲計画と検証を対にする

[VerifierのHTTP/JSONパーサーと範囲計画器](../../packages/FUSOU-TLSN-VERIFIER/src/lib.rs)と
[認証済みtranscript adapter](../../packages/FUSOU-TLSN-VERIFIER/src/tlsn_alpha15.rs)を起点にする。
Content-Lengthとchunkedの各HTTP framingは署名された**元のバイト列**の上で判定する。chunkedでは
長さ行・CRLF・終端の認証済みバイトを順に走査し、本文の論理位置から元のTLSバイト範囲への写像を作る。
分割されたJSONトークンも写像で扱う。長さのオーバーフロー、個数・メモリ上限、欠損、二重framing、余剰バイトを拒否する。
実測に合わせてidentity codingから実装する。gzip等のcontent codingは独立した設計と実測まで従来どおり拒否する。
運用データは開示位置のローカル計測に限定し、テストには[既存のサニタイズ済み本文](../../packages/FUSOU-TLSN-VERIFIER/fixtures/require-info-response.http)
と同形の合成チャンクを使う。

### 3. 改変可能なAPPを想定して意味検証を閉じる

従来のSparseJsonCursorには未開示位置を飛ばす場合があった。今回の実装では、根拠のない未開示値・文字列内部を拒否する。APPの範囲計画器も範囲申告も信頼しない。
非開示区間を一値として扱える根拠を、独立検証器が元の認証済み構造または同じ証明に拘束された検証可能な証拠から得る。
根拠を構成できない入力は拒否し、値や区切りの位置をAPPの申告で補わない。
現行のTLSN範囲開示で保証を持てるframingは実装済み。隠れたJSON構造の意味検証には上記のNotary-signed commitment拘束ZK proofが必要と判明したため、proof prototypeを満たすまで本番のSparse経路は閉じたままにする。
回帰では選択範囲を独立検証器への未信頼入力として扱い、二重キー、エスケープ、欠落、型・階層、範囲の順序・重複・境界、
チャンク境界で分割されたトークン、不一致のSession・Result・receiptを検証する。
元の `Content-Length` 版とchunked版で、同じ有効な対象値を得ることも確認する。

### 4. 安全条件を通ったprofileだけをローカルで通す

[Proxyの実TLSN経路](../../packages/FUSOU-PROXY/proxy-https/src/real_tlsn.rs) の範囲選択から
[WorkerのSparse受付・署名・Queue](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/src/index.ts)、
[Result型](../../packages/FUSOU-TLSN-VERIFIER/src/sparse_result.rs) と
[独立Evidence検証](../../packages/FUSOU-TLSN-VERIFIER/src/evidence_bundle.rs) まで通す。
ローカル署名済み設定でmode、profile digest、Worker URL、Result型、rollout互換性を一致させる。
APPの [startup](../../packages/FUSOU-APP/src-tauri/src/wrap_proxy.rs)、
[preflight](../../packages/FUSOU-APP/src-tauri/src/tlsn_preflight.rs)、
[Manifest検証](../../packages/FUSOU-APP/src-tauri/src/tlsn_runtime_config_manifest.rs) に加え、
[Worker参照](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/app-worker-deployment-reference.mjs)、
[APP build handoff](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/app-build-handoff.mjs)、
[Notary preflight](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/notary-operational-preflight.mjs)と
[END後の資料採取](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-independent-evidence.mjs)
も照合する。Completeは現行運用・保存済み証拠用に残し、Sparse失敗による全開示やPOST再送を自動実行しない。
新規Sparseでは [ランチャーのraw capture必須条件](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-launch.mjs)
と候補保存を分け、意図した合成診断を除き生の接続記録を保存する経路へ入らないことを確認する。

### 5. 比較と運用開始条件

別プロセスの通常相当Notary、同じサイズ・分割のHTTPSダミー、実WASM、ローカルQueue／R2／DO相当を使用する。
同じfixtureでCompleteとSparseを比較し、APPからの送信が一回、Worker受領のexact Presentation、Result署名、
R2読戻し、候補保存、Auth削除前の資料採取、別プロセスのオフライン意味検証を確認する。
論理開示バイト、範囲数、各ファイルとPOST本文のバイト数、証明生成・Worker検証・応答返却の時間を同条件で分けて記録する。
短い合成応答だけでサイズ・性能を判定しない。既存の [候補CI](../../.github/workflows/tlsn-testplay-candidate.yml)
と同じ対象を確認し、不足する選択へ追加する。完了した工程と未実行工程は分けて記録する。
本番の設定変更・配備・ゲーム通信は、このローカル実装検証とは別の運用判断。
現時点でStage A/B/CとProduction acceptanceの状態は更新しない。

## 2026-12-11 ローカル統合結果の追記

Result参照保存は、合成169,994 B応答からの新しいComplete証拠で実DOの
`commitVerifiedResult` catalog、RS256 OIDC、通常のArchive HTTP、
R2読戻し、別プロセスの独立CLIまで通過した。R2総量は同一証拠で
identity 406,354 B、gzip 71,348 B、Result参照 30,745 B。署名済みResult
とconsume receiptをPresentationから完全復元し、Queue再配送でR2オブジェクト
数は2件のまま維持した。

4 MiB trimの長寿命Notaryは実サイズ10/10件、Prover/Notary各
200,000,000 B以下で完走。WASMはcurrent-sourceのdirty-tree整合性と実統合を
確認したが、clean commit bindingは未確認。`verify-logs` の合成WASM負例は
実Queue配送1件・controlled dispatch 13件、`wasm_verification`で安全に失敗し、
成功Resultを作らずに合格した。task-scoped Authユーザー3件と関連DB行は削除し、
不在を再読込で確認した。

測定表、制限、再実行手順は
[ローカル検証計画](./tlsn-sparse-proof-local-verification.md)、
[試作README](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md)、
[Readiness](../../packages/FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md) に追記した。
すべてローカル合成試験であり、製品既定値、Sparse受理、Stage A/B/C、
Production acceptanceは変更していない。

## Sparse以外の要件監査

調査根拠は上記worktree、[元のロードマップ](tlsn-data-authenticity-roadmap-2026-10-23.md)、
[Phase 0のP0-01〜17](tlsnotary-game-identity-attestation-v1-implementation-plan.md#17-phase-0-ゲート)、
[デバイス資料の来歴](../../packages/FUSOU-TLSN-VERIFIER/DEVICE-PROOF-MATERIAL-LINEAGE.md)、
[Evidence運用契約](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/docs/production-evidence-operator-runbook.md)、
[Notary運用契約](../../packages/FUSOU-TLSN-VERIFICATION-WORKER/docs/notary-release-runbook.md)。
過去文書の未設定記述は当時のスナップショットとして扱い、後続の実測を優先した。

| 項目 | 照合結果と残る確認 |
|---|---|
| P0-15 生のゲームデータの非永続化・診断 | 現ランチャーは候補保存とは別に `proxy.capture_enabled = true` を要求。Proxyは対象を含む完了接続のraw request/responseをprivateファイルに保存できる。通常ENDでprofileを消す一方、障害保持時はrawまで残り得る。Sparseの送信だけに切り替えても残る経路なので、通常の証明用設定はrawを書かない、明示診断は別に管理することを試験する。診断で必要な情報はサイズ・段階・定型エラーへ絞る。 |
| 19-role／Stage BとAuth cleanup | 実ゲームrunでは3資料未取得。11月26日はダミーoriginの実Linux APP・local Supabase／Queueで19-roleと独立offline verificationが成功。現行のEND採取は合成。新runでAuth `/user`、active device照合、同じproofのHTTP 409、cleanupの順と同じ版の実材料での最終化を測定する。 |
| Queue実行receiptとアーカイブ | 実ゲームreceiptの署名とexact bytes、R2のPresentation／Resultを照合済み。正式な独立Queue trust policy、別環境の再検証、失効／異なる稼働版・キーの採否までを同じrunで通していない。rollout時は署名元・稼働版・検証時刻の記録で分ける。 |
| Stage C、保管期限、障害時に残るデータ | R2の二原本は実測済み。whole-Bundleリモート配送・受領証・保持は現行契約で未実装。過去の読取では7日ルールは未完了multipartのみで成功物に期限なし。DOの別保管、失敗／孤立物、ローカルprofile及びBundleを含め保持・回収・復旧を別々に定義する。現在の保存物を一律削除する根拠にはしない。 |
| P0-04/06/07/08/14 応答実態・配送・性能・頻度 | 実ゲームでは元のchunkedと一回の送信・応答・遅延proof・配送を確認。応答分布、ログイン等で自然に発生する率、大きな応答・失敗時を含む1,000組のbaseline／MPC比較、P95と失敗率は該当結果を確認できず。1試行の成功から全体の遅延・容量を確定しない。 |
| P0-09 接続経路・Keep-Alive | 許可していない宛先の拒否や対象トンネルは個別観測あり。全デスクトップ・ブラウザー経路の継続保証とは別。ゲーム上流は対象要求の `Connection: close` で実測成功。上流持続のままの実サイズオンライン復号、同一上流を複数captureに使う運用は未確立。APP－ブラウザー側の接続とは別。 |
| P0-01/02/10 プロトコルとリリースの根拠 | pinned alpha.15、IDの16-byte抽出とローカルRust/Node vectors、WASM source binding・候補CIは根拠あり。HEADのHosted #157は今回の未コミット差分や実配備を含まない。正確なforkの独立security/licenseレビュー、Claim形式の規範決定、profileの言語間一致の正式承認は確認できず。旧文書の32-byte案を現在のSDK実測に優先しない。 |
| P0-03/16 時刻、ロールバック、鍵 | signed grant/acceptanceの時刻・有効窓と現行Freshness更新の記録あり。外部時刻の独立性や整合した旧状態への巻戻し検知、版をまたぐNotary台帳復旧、鍵の失効・切替演習の共通証拠は今回の成功runに含まれない。同一Linux・loopbackを継続し、既存台帳を使う。 |
| P0-11/12/13/17 DBとデータ利用 | 専用Supabaseの実非匿名Auth・所有端末・proofとローカルmigrationの記録あり。実ゲームの証明からIdentity Claim、Dataset Token、テレメトリーへの運用cutoverは今回の試験範囲外。ソースに古い登録・pending・refreshの経路が残る。既存データのcutover、旧経路の扱い、業務DBのバックアップ・復旧や本番受け入れをこのcaptureで確定しない。 |
| 初回Linuxと将来の拡張 | 同一Linux／単一Notaryは採用済みの試験範囲。Windows、macOS、モバイル、別ホストNotaryのpeer認証・暗号化は後続。FD ABI／privileged native provider／TPM等は既存判断で初回テストから切り離した。 |

確認した回帰は、候補保存・独立資料採取・Replay collectorのNodeテスト31/31、skip 0。
最初は実行環境が127.0.0.1のbindを拒否したため、同じ対象をローカル待受けが可能な実行で再確認した。
照合範囲は実験用TLSNの設計・コード・CI・保存済み観測。実ゲーム再接続、公開サービスとR2設定の変更、パッケージビルド、Hosted CIは行っていない。

# 初回TLSNテストプレイのクラウド設定

初回Complete captureに向け、専用クラウド環境から同一LinuxホストのAPPとNotaryまでを設定する手順です。配備済みの構成と未確認事項は[readinessの最新記録](../../FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md)にあります。

## 既存リソースと接続先

| 用途 | 名前・接続先 | 設定方針 |
| --- | --- | --- |
| WEB・端末proof | `fusou-tlsn-testplay-web`、`https://tlsn-web.fusou.dev` | 専用Supabaseへの既存配備を使う。 |
| 検証 | `fusou-tlsn-verification-production`、`https://tlsn-verify.fusou.dev` | 選択済みWorkerのCustom Domain。[専用設定例](../wrangler.first-testplay.example.toml)はwiring-onlyであり、配備証拠には使わない。 |
| 非同期検証 | Queue `fusou-tlsn-verification-production` | 同じ検証Workerをproducerとconsumerに設定。 |
| 検証アーカイブ | R2 `fusou-tlsn-verification-production` | 検証Workerの `TLSN_PRESENTATIONS`。バケットは非公開。 |
| 設定配信 | `fusou-tlsn-runtime-config-freshness-gateway`、`https://tlsn-config.fusou.dev` | 専用HTTPSホストへの割り当てと、epoch 2の署名付き応答を実測済み。 |
| 設定の署名と初期化 | `fusou-tlsn-runtime-config-freshness-signer` | 配備済み。GatewayからService Bindingで接続。外部ルートなし。 |
| 設定の台帳と配布データ | Signerの `FRESHNESS_ISSUE_COORDINATOR` とR2 `fusou-tlsn-runtime-config-first-testplay` | 配備済み。名前付きDOのIDとR2を初回登録に照合。 |
| Notary | `127.0.0.1:<承認済み非ゼロポート>` | 実APPと同じLinuxホスト。承認済み `fusou-notary` と永続台帳を使う。 |

通常サイトの `fusou.dev/*` と `s.fusou.dev/*` は既存ルートです。追加する公開先は専用ホストごとに割り当てます。非公開の `fusou-tlsn-session-testplay` は試験用として扱い、承認資料や運用用設定の入手元には使いません。

## 1. 発行前に固定する承認情報

[初回リリース承認票](first-testplay-release-approval.md)に、候補ホスト名、信頼ルート、採用する運用プロファイルと未承認事項をまとめています。

初回はFUSOU開発者一人で運用します。使うGitコミット（タグから選ぶ場合はその完全SHA）を選び、実プレイの開始を明示します。接続先にはAPPで実際に選択されたconfigのホスト名を使います。準備中はゲームの自動起動をオフにします。

1. 選択されたSHAを基準に、CI、APP・Notary・Worker/WASMのビルド記録と有効な配備を照合します。論理deployment ID、専用HTTPSホストやポートは設定側で確定し、DNS・既存ルートとの競合を確認します。Manifest URLのパスは `/tlsn/runtime-config/v2/manifest.json`。検証オリジンは `/health`、`/attestation/session`、`/verify/tlsn` を同じホストで扱います。
2. APPのBootstrapルート公開鍵IDとEd25519 SPKI、Manifest・Release Record・Freshnessの用途別委任、およびSession・Binding・Result・Notaryの公開情報は、同一運用者の鍵と配備の記録から取得します。Manifest URL、鍵ID・SPKI、署名、用途、期限、scopeの一致は機械的に確認します。
3. 発行は選択したリリースの信頼契約に従います。`cloudflare-operator-v1` の[運用上の前提](../../FUSOU-TLSN-VERIFIER/docs/runtime-config-freshness-contract-revision-proposal.md)を実運用で初めて採用する場合は、同じ運用者のリリース記録にその範囲を明記します。

リリースで信頼する公開値とdigestは、検査対象の配布物とは別に同じ運用者の管理下で保存します。別の承認組織との連絡は不要です。鍵と管理capabilityは管理下の保管先から対象WorkerのSecretsへ渡します。Wrangler設定、ログ、APP埋め込み値に秘密鍵を記載しません。Runtime Configの[発行登録ガード](../scripts/tlsn-runtime-config-production-registration.mjs)は、リリース記録と実際の登録がそろうまで閉じておきます。

## 2. Verification Workerを組み立てる

[専用設定例](../wrangler.first-testplay.example.toml)はwiring-onlyのroot設定です。通常の `wrangler.toml` や `--env production` に切り替えると別設定が選ばれるため、実配備には選択済みWorker、Cloudflare account、production bindings、専用domainを固定した追跡済み設定を用意し、`--config` で明示します。例にはQueueのproducer/consumer、R2、DO、version metadata、専用WEBへの二つのproof URLが入っています。1バッチ1件は初回試験用の設定です。例や過去のdry-runは実配備設定の証拠になりません。

公開前に、次を専用設定またはSecretsに補います。正確な型と追加項目は[検証Workerの `Bindings`](../src/index.ts)および[実配備の照合契約](production-evidence-operator-runbook.md#approved-release--active-deployment--app-handoff)に従います。

| 設定 | 入力元 |
| --- | --- |
| `TLSN_PRODUCTION_DEPLOYMENT_ID`、`TLSN_GIT_COMMIT_SHA` | 承認済み配備記録。論理IDはCloudflareのversion IDと別。 |
| `TLSN_CANDIDATE_SUPABASE_URL`、`TLSN_CANDIDATE_SUPABASE_PUBLISHABLE_KEY`、`TLSN_CANDIDATE_SUPABASE_ALLOWED_HOSTS` | 専用WEBの配備記録と同じSupabaseプロジェクト。許可リストはそのAuthホスト。 |
| `TLSN_PRODUCTION_ORIGIN_INVENTORY_SHA256`、`TLSN_PRODUCTION_TARGET_APPROVAL_ARTIFACT_SHA256` | ビルドに含める承認済みInventoryとTarget Approvalのexact bytes。環境全体を単一ホストに置換する設定や試験用CAを足さない。 |
| `TLSN_CANDIDATE_VERIFIER_KEY_ID`、`TLSN_CANDIDATE_NOTARY_KEY_ID`、`TLSN_PRODUCTION_NOTARY_ID`、`TLSN_PRODUCTION_NOTARY_REGISTRY`、`TLSN_SECURITY_REGISTRY_SET_SHA256` | 承認済み公開マニフェストとNotaryの登録情報。Notary IDと鍵IDは別。 |
| `TLSN_PRODUCTION_SESSION_AUTHORITY_*`、`TLSN_PRODUCTION_BINDING_AUTHORITY_*`、`TLSN_PRODUCTION_RESULT_*` | 各用途の鍵ID・公開鍵・登録情報と、署名用Secrets。Result Registry envelopeと独立に承認したルートも照合する。 |

リポジトリrootで以下を実行すると、既存のWASMを使って設定例をローカルでバンドルできます。この予行演習に通っても、配備版WASMの出自や運用鍵が検証されたわけではありません。

```bash
setup_dir=$(mktemp -d)
worker_dir="$PWD/packages/FUSOU-TLSN-VERIFICATION-WORKER"
sed "s|^main = \"src/index.ts\"$|main = \"$worker_dir/src/index.ts\"|" \
  "$worker_dir/wrangler.first-testplay.example.toml" > "$setup_dir/verify.toml"
WRANGLER_LOG_PATH="$setup_dir/wrangler.log" WRANGLER_SEND_METRICS=false \
  npx --no-install wrangler deploy --dry-run \
  --config "$setup_dir/verify.toml" --outdir "$setup_dir/verify-bundle"
```

本配備用には、[候補ワークフロー](../../../.github/workflows/tlsn-testplay-candidate.yml)と同じ固定ツールでWASMを生成します。`FUSOU_RELEASE_SOURCE_SHA` に承認済みSHAを渡し、対象ソースと一致することを確認してから `build:wasm`、`verify:wasm-provenance`、型検査、契約テストを通します。承認済み設定で再度dry-runしてから、専用Workerだけを配備します。公開先を付ける場合はそのWorkerの `routes` に承認済み1ホストの `custom_domain = true` を指定し、`workers_dev = false`、`preview_urls = false` を維持します。CloudflareはCustom DomainにDNSとTLS証明書を割り当てます。[CloudflareのCustom Domains設定](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

`wrangler deployments list` と `wrangler versions view` で単一のバージョンが100%稼働し、想定のDO・R2・Queueだけに接続することを確認します。`/health` でProductionロール、random binding、trust contract有効、発行予定の公開情報との一致を確認します。

### 配備ワークフローとWranglerの証跡

[Worker reference取得スクリプト](../scripts/capture-app-worker-reference.mjs)には独立に承認した公開マニフェスト、配備証跡、既定の環境入力とCloudflare管理APIの読み取り権限を渡します。配備証跡は配備方法に応じて片方を指定します。

- 配備ワークフローで実行した場合は、従来どおり `TLSN_PROVENANCE_REPORT_PATH` にそのワークフローのprovenanceファイルを指定します。
- Wranglerで配備した場合は、`TLSN_OPERATOR_DEPLOYMENT_RECORD_PATH` に [operator-wrangler-v1の記録](../scripts/app-worker-operator-context.mjs)を、`TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256` に同じ運用者が別途固定した記録のexact-byte SHA-256をunpadded base64urlで指定します。記録には選択済みGit SHA・repository、同一SHAで成功した候補CIのrun ID・attempt・workflow path、Cloudflare account・Worker名・実deployment ID・active version ID・論理deployment ID、Verifier鍵ID、ビルド時のWASM digest、承認済み公開マニフェストのexact-byte digestを入れます。候補CIのrunはソースの検証結果として記録し、Wranglerの配備はCloudflareの配備記録で照合します。WASM digestは配備時に使ったビルド出力の記録です。

両経路とも `TLSN_PUBLIC_MANIFEST_PATH` に公開マニフェスト、`TLSN_APP_WORKER_REFERENCE_PATH` に新規の出力先を指定します。取得時にCloudflare側の有効バージョン・公開binding・専用ドメインとWorkerの対応を検査します。一致した場合に生成したreferenceのexact bytesとdigestを初回Manifestの入力にします。Manifest更新を準備するときも、署名前に同じ配備証跡でCloudflareの現行設定を再照合します。

### 候補の配備前ゲート

通常のv1候補では、製品SHAとHosted CIの `head_sha` を一致させます。クリーンな候補checkoutで次を実行します。

```bash
corepack pnpm tlsn:testplay:candidate-preflight \
  --product-root /absolute/path/to/clean-candidate \
  --product-sha "$PRODUCT_SHA"
```

このコマンドは製品checkoutだけでなく検証コードcheckoutのSHAとclean状態も固定し、ProxyとVerifierのlockfile・Cargo metadata・`fetch --locked`、Worker import closure、Node回帰を独立して実行します。失敗があっても残りの検査結果を集めます。GitHub Actionsから同じSHAの最新attempt、必須job、Worker WASM artifactのAPI metadata/digest/実bytesを読み戻し、artifactのWASMとprovenanceを候補checkoutから再検証します。`TLSN_GITHUB_READ_TOKEN` は保護された環境変数からだけ読み、引数・出力には含めません。Worker WASMとLinux APPは別成果物として記録し、このコマンドはAPP artifactとNotary evidenceを独立検証しないためfull product releaseをreadyにしません。preflightがBlockedなら次に直す検査名を使い、SHAの選び直しや別SHAのCI転用をしません。

固定 `a109` を別の検証revisionで調べる `operator-wrangler-v2` は例外的なWorker-only経路です。Hosted `workflow_dispatch` の専用入力は環境変数経由で形式検査し、選択済み製品SHAとは別に検証revisionを固定します。production設定パス、SHA-256、Git blob、account、Worker/domain、binding inventoryを検証reportに結び、実設定を `wrangler deploy --dry-run --config ... --env production` に渡します。operator recordの独立承認digestはこのconfig identityも含めます。配備先のpin/configが欠けていても、transportの診断だけを目的にしたdispatchはBLOCKED reportを生成・読戻しできますが、独立受理器はWorker predeploy証跡として拒否します。v2のWorker証跡だけでAPP build handoffやRuntime Configの公開を承認することはできません。Runtime Configの切替では追加の署名済みリリース構成が必要です。切替とローカル再現の一連の手順は[リリース切替と再現手順](testplay-release-verification.md)を参照してください。Proxy Cargoが失敗する場合もFAILのまま残し、Worker-only結果をAPP/Notaryを含むfull releaseの合格に転用しません。

固定a109の検証では、公式リポジトリの `tlsn-first-testplay-candidate` へpushすると専用ジョブを実行します。`wrangler.fixed-testplay.toml` は検証revisionのtracked fileとして照合し、entrypointには固定a109のソースを使います。ジョブが行うのは配備用bundleのdry-runと証跡の保存・読戻しです。独立受理器はGitHub APIのrun・attempt・push eventとArtifactを照合し、設定を同じ検証revisionから取得します。既存の `workflow_dispatch` も引き続き使用できます。


専用ドメインを既存の稼働版に追加するときは、対象名のDNSレコードとCustom Domainの有無、Worker Routesの競合を管理APIで確認します。割り当て後は公開HTTPSの証明書、`/health` の選択SHAと版ID、Session・検証APIの認証なし拒否も照合します。既存の参照ファイルを使う場合も、Manifest発行時には新しい観測で期限条件を満たします。

## 3. Runtime ConfigとFreshnessを初期化する

1. [Signerの設定例](../../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/wrangler.private-signer.example.toml)を元に、既存Worker名・SQLite migration・`RELEASE_LEDGER_R2` の接続先を維持します。承認済みManifest URLを `TLSN_RUNTIME_CONFIG_MANIFEST_URL` と `FRESHNESS_MANIFEST_URL` の両方に設定し、`FRESHNESS_COORDINATOR_NAME`、`RELEASE_LEDGER_CHAIN_ID`、公開ピン、用途別の委任を設定します。既存namespace内の実DO IDは初回承認に使うため、名前と一緒に照合します。
2. Manifest V3にWorker reference、Origin Inventory、Target Approval、Security Registry Set、Result Registry envelopeの5種類をexact-byte digestで結び付けます。承認された発行経路でManifestと初回Release Recordを生成し、別経路の公開ピンで検証します。最初のReleaseは既存状態からの更新と区別し、[Genesis契約](../../FUSOU-TLSN-VERIFIER/docs/runtime-config-freshness-contract-revision-proposal.md#74-one-time-fixed-approval-cloudflareoperator-genesis--local-implementation)に沿って、承認済みのR2アーティファクト、Manifest snapshotとpointerを整え、Recordのpointer ETagとexact bytesを読み戻します。
3. 固定承認 `FRESHNESS_GENESIS_APPROVAL_JSON` は対象DO・chain・restore epoch・承認された資料のdigestを固定します。承認済みの管理経路から非公開Signerの `POST /__private/admin/genesis` を呼びます。`x-fusou-genesis-capability` は管理Secretsから取得します。要求JSONの3フィールドは `manifest_bytes_base64url`、`record_bytes_base64url`、`release_delegation_bytes_base64url` です。成功はledger確定・R2 readback・`AVAILABLE`・current-state installまで確認します。応答を失った場合は同じoperationの照会または同じbytesによる回復を使います。別operationの作成やR2の手動上書きで未確定状態を解消しません。
4. [Gatewayの設定例](../../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-GATEWAY/wrangler.private-signer.example.toml)に同じManifest URLを入れ、`TLSN_FRESHNESS_SIGNER` を配備済みSignerに設定します。承認済みCustom DomainはGatewayに割り当てます。HTTPSからManifestとdigest指定の参照資料を取得し、署名・サイズ・exact bytesと、`POST /tlsn/runtime-config/v2/freshness/v1` の署名付き応答を検証します。

初回専用のManifest署名準備では、[独立承認用公開鍵](../scripts/tlsn-runtime-config-production-registration.mjs)を署名ツールに固定します。承認鍵はAPPのBootstrap rootとManifest子鍵から分けて保管します。署名前に、固定した選択SHAとURL、Bootstrap公開鍵、Manifest委任のexact-byte digest、承認対象設定のdigestを含む承認記録と、そのEd25519署名を照合します。承認用の公開値は署名を依頼する側から受け取りません。

署名準備の入口は `prepareTlsnRuntimeConfigReleaseUpdate` です。初回分はepoch 1とし、通常の入力に `initialManifestSigningApproval` として `approvalBytes` と `signatureBytes` を渡します。Workerの現行バージョンと専用ルートを再取得し、更新したWorker reference・5資料・有効なManifest委任を使います。この入口が返した資料を初回登録用に確認します。R2への公開やDO初期化は別手順です。

初回登録の運用入口は [genesis-operator.mjs](../../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/genesis-operator.mjs) です。リポジトリ固定版のWranglerから既存Signerへ非公開Service Bindingで接続します。R2への資料の配置とexact readbackは上記の承認済み手順で先に行います。CLI自体は署名やR2書き込みを行いません。

`GENESIS_DIR` に `genesis-approval.json`、`manifest.json`、`release-record.json`、`release-delegation.json` の元のbytesを置きます。`GENESIS_APPROVED_SHA256` には、同一運用者がパッケージとは別にリリース記録へ固定した `genesis-approval.json` のSHA-256（unpadded base64url）を指定します。設定済みのWrangler認証と `CLOUDFLARE_ACCOUNT_ID` を使い、`FUSOU_GENESIS_CAPABILITY_FILE` に運用者がアクセスを制限したファイルを指定します。ファイルの内容はcapability一行です。

```bash
genesis_cli=packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/genesis-operator.mjs
node --experimental-strip-types "$genesis_cli" prepare "$GENESIS_DIR" "$GENESIS_APPROVED_SHA256"
node --experimental-strip-types "$genesis_cli" status "$GENESIS_DIR" "$GENESIS_APPROVED_SHA256"
# 次のコマンドは承認済み資料を登録するときだけ実行する。
node --experimental-strip-types "$genesis_cli" apply "$GENESIS_DIR" "$GENESIS_APPROVED_SHA256"
```

`prepare` はオフラインで承認ファイルと3資料のdigestを照合し、確定前から同じoperation IDを表示します。署名とR2・Coordinatorの実状態はSigner側が検証します。`status` は承認ファイルだけで同じIDを読み取り専用照会できます。`apply` は同じbytesを1回送信します。`INSTALLED` は `AVAILABLE` とinstall確定を伴う場合にのみ成功扱いです。`RESULT_UNKNOWN` や接続切断などの `RESULT_UNCONFIRMED` では、まず同じ資料の `status` を使います。`NOT_FOUND` だけで未実行を確定したり、自動で再POSTしたりしません。

`status` のシェル終了コードは `INSTALLED` 以外で1です。初回の `NOT_FOUND` は終了コードとJSONを合わせて読み、操作ID・R2の内容・固定承認を照合したうえで初回の `apply` に進みます。

Gatewayは公開前に、非公開Service BindingでManifest・snapshot・5資料と署名付きFreshnessを確認します。初回環境ではGenesisが `INSTALLED` になり、7件のGETが成功しました。Freshnessは署名権の確保後に `RESULT_UNKNOWN` となり、台帳に発行停止状態が保持されています。専用ドメインの割り当てはこの状態を解決し、非公開経路で署名付き応答を再検証してから行います。[実環境の確認記録](../../FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md#initial-runtime-config-installed-privately-freshness-blocked--2026-11-27)

### 未確定のFreshnessを復旧する

まず台帳を読み取り専用で照会します。確定済み応答があれば、同一操作の保存済みバイト列を通常経路で照合します。応答本体・長さ・digestがすべて欠けている場合は、署名の有無を判定できません。

隔離環境で検証した `retireCloudflareOperatorUnknownIssue` は、専用の回復承認鍵で署名した承認を使います。Coordinator ID、chain、restore epoch、操作ID、リクエストdigest、旧fence、設置済み状態のdigestを照合し、承認・旧操作の拒否・fence更新を一括で記録します。元のnonceは使用済みのままです。同じ承認を再送すると既存の記録を返します。

復旧後の旧Releaseでは新規Freshness発行が停止したままです。現行Worker情報を取り直し、署名済みの後続Releaseを登録してから、新しいnonceでFreshnessを検証します。実環境での実行には、復旧コードを含む選択SHAの検証、専用承認鍵の公開ピン、非公開管理経路が必要です。[現在の検証記録](../../FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md#signed-retirement-of-an-unconfirmed-freshness-issue--2026-11-27)

非公開Signerの `POST /__private/admin/issue-retirement` は、正規JSONの `approval_base64url` と `signature_base64url` を受け取ります。管理capabilityは `x-fusou-issue-recovery-capability` に渡します。結果が不明な場合は、同じcapabilityで `GET /__private/admin/issue-retirement/<operation-id>/<approval-sha256>` を使って記録を読みます。復旧鍵のIDとSPKIは `FRESHNESS_ISSUE_RECOVERY_KEY_ID` と `FRESHNESS_ISSUE_RECOVERY_PUBLIC_KEY_SPKI` に固定し、capabilityはSignerの専用Secretに登録します。

後続Manifestの用意には `prepareTlsnRuntimeConfigReleaseUpdate` の `successorManifestSigningApproval` を使います。承認署名は初回と別の署名ドメインで、旧Manifest digest・旧epoch・連続する新epochを固定します。署名前にWorkerの現行版とルートを再照合します。確認済みのManifestと5資料を非公開のRelease更新へ渡し、先に採番したoperation IDを使って `INSTALLED` を照会します。

旧Manifestが期限切れの場合も、確定済みの前版はRelease Recordの署名に含まれる `authorized_at` で検証し、後続版の照合に使います。新しいManifestの登録と現在のFreshness発行では、その時点で有効な資料が必要です。登録が拒否された場合は、同じoperation IDで状態を確認してください。[実環境の復旧記録](../../FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md#live-freshness-retirement-completed-successor-admission-rejected--2026-11-27)

2026-11-27の実測では、epoch 2を登録してから専用HTTPSホストで署名と配布資料を検証しました。APPのWorker観測情報の有効枠は10分です。プレイの準備時に観測が古ければ、現行Releaseのepochとdigestを起点に、最新のWorker観測を含む後続Manifestで更新します。[epoch 2の検証記録](../../FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md#dedicated-runtime-config-epoch-2-verified-over-https--2026-11-27)

#### プレイ直前にpnpmで更新する

ルートで `pnpm tlsn:runtime-config:refresh "$OPERATOR_CONFIG" --launch-config "$LAUNCH_CONFIG" --apply` を実行します。`LAUNCH_CONFIG` は正規の `launch.json` への絶対パスです。署名済みRelease Compositionを起動対象の実ファイルと照合します。`OPERATOR_CONFIG` は、ローカルのテストプレイ運用設定 `config.json` へのパスです。設定には専用Workerの配備記録と承認digest、独立したBootstrapピン、既存の署名委任、公開資料、運用者が保管する鍵と管理capabilityのファイルパス、更新状態を保存するディレクトリを指定します。現在の設定を初めて準備するときは、公開HTTPSと署名を確認した登録済みReleaseのepoch、Manifest digest、operation IDを `state/current.json` に記録します。コマンドは接続先のゲーム設定を読みません。

```sh
pnpm tlsn:runtime-config:refresh "$OPERATOR_CONFIG" --launch-config "$LAUNCH_CONFIG" --check
pnpm tlsn:runtime-config:refresh "$OPERATOR_CONFIG" --launch-config "$LAUNCH_CONFIG" --apply
```

`--check` は公開Manifestの既存digestと専用Workerの現行配備、有効な署名委任を照合します。モード省略時も同じです。`--prepare` は公開せずにローカル署名まで確認します。`--apply` は状態を記録してから後続Manifestを一度登録し、同じIDの照会、公開Manifestの照合、署名付きFreshness確認まで行います。`workerReferenceUntil` はUTCで出ます。委任の期限が切れた場合は承認済みの委任を更新する必要があります。Bootstrapルートの秘密鍵を日常の更新コマンドには渡しません。

結果が分からない場合は `--status` で同じoperation IDを照会します。`--status` は読み取り専用です。`--resume` はまず同じIDを照会し、Coordinatorが `NOT_FOUND` と確認した場合に限って、保存済みの同じ要求bytesを再送します。処理中・結果不明・競合の状態では新しいIDを作らず、状態を保持して原因を確認してください。公開Manifestのexact bytes、digest、署名、epoch、新構成digestの読戻しが一致してから `current.json` を更新します。Freshnessを確認していない結果は、設置済みとプレイ準備完了を分けて扱います。

#### 2026-12-05の実測: generation 4の有効化と一コマンド試験

専用Signerのversion 6と7は、Cloudflareのversion別モジュール取得
（`include=modules,sourcemaps`）で実際のモジュールの名前・型・バイト列が一致しました。
他のbindingとランタイム設定も照合し、変更が承認済みRelease／Freshness委任の2つだけと
確認してから、既存のversion 7を100%有効化しました。3委任の期限は 2026-12-06 01:12:41.809 JSTです。
ETagが異なる場合は、承認済み旧版と候補版のexact module bytesと関連設定を直接照合してください。
正規Runtime Configの `--check` を通し、公開は通常ランチャーの中で行いました。

使い捨てprofileはホストと隔離コントローラーで共通の `/tmp/fusou-tp-*` を使います。
APP用のDocumentsは隔離HOMEに作成し、APPがTOMLの書式を書き直しても設定値を照合します。
APPのローカルCAは、承認済み専用サービスCAをコピーした書き込み可能な隔離ストアに登録します。
Debian系のCA更新用設定とフック領域も隔離し、ホストのCAは変更しません。

通常コマンドでepoch 19を更新し、APP画面で `Overall: ready` を確認後、`READY` → `END` を
実行しました。PACの元のmodeとURL digestへの復元、APP／Notary停止、試験Auth・端末の削除を
読戻し済みです。終了時の単発D-Bus警告と検証範囲は [readiness記録](../../FUSOU-TLSN-VERIFIER/FIRST-TESTPLAY-READINESS.md) を参照してください。

#### 履歴: 2026-12-05のSigner更新保留

以下は同日先行試験の記録です。モジュール直接照合後の有効化結果は前節にあります。

現行の `--status` はepoch `14`、operation `a2ff9cc9-51b6-46a0-859e-c86ff25c2017`、
`INSTALLED_READBACK_VERIFIED`、Worker reference期限 `2026-12-03T10:02:07.867Z` を返しました。
`--check` は `delegation is not active at signer time` で失敗しています。generation 3の
Manifest／Release／Freshness委任は `2026-12-04T03:23:00.523Z` に失効しています。
generation 4の署名候補はオフライン検証済みですが、Signer version 6
(`89a72000-6e03-48aa-8003-cdb4a56e148e`) が100% activeのままです。

Signer version 7 (`650155da-6adc-47df-818b-2aa344868752`) はアップロードされていますが、
配信していません。version 6の`script.etag`
`fbaafc316f444787444abe7a1519d94058828dc542cbc233dcf77b9c7234eb91` に対し、version 7の
readbackは `5aa7038a784f0f62102285f25d586f150ede2bfbd65a041a671ba45a983f3d46` です。upload入力の
ローカルmodule digestはactiveの記録と一致しますが、script ETagを同一と確認できず、
version 7は承認済みの同一sourceと扱えません。別rootからの再bundleも既存module digestを
再現しなかったため、ETag差異の原因は未解決です。`wrangler versions deploy`、新しい
Runtime Configの `--apply`、同一generationの再uploadは行わず、まず同じoperationの記録と
Cloudflare readbackを照合し、既存active ETagを再現するbuild/upload経路を確定します。
`signer-upload-4edd7f42-1925-4020-bba9-9de7ac34e8bb.json` はCloudflare readbackに合わせて
`UPLOAD_READBACK_BLOCKED` に更新済みです。version 7のID／ETagとactive version 6のID／100%
traffic／ETagをowner-onlyで記録しています。同じgenerationの再uploadや `--resume` を行わず、
ETag一致する承認済みbuildを確定してから次の操作へ進みます。

Auth管理のread-only事前検査もprofile生成前に実行すると
`No generated testplay profile; run the isolation preflight first` で止まります。短命Authへ
進む前に、隔離profile生成、管理preflight、profile削除を次の順で行えます。これは診断専用で、
Auth user/device/mappingやRuntime Configを作成しません。

```sh
LAUNCH_JSON=/absolute/path/to/FUSOU/.tlsn-testplay/launch.json
TESTPLAY_ENV=/absolute/path/to/FUSOU/.tlsn-testplay/.env

corepack pnpm tlsn:testplay "$LAUNCH_JSON" --prepare-isolation
corepack pnpm exec dotenvx run -f "$TESTPLAY_ENV" -- \
  node packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.mjs \
  --preflight --launch-config "$LAUNCH_JSON"
corepack pnpm tlsn:testplay "$LAUNCH_JSON" --cleanup-isolation
```

2026-12-05の実測ではこの順序で隔離preflightと専用projectの
`TESTPLAY_MANAGEMENT_PREFLIGHT_PASSED` が成功し、同じrun IDのprofileを削除しました。
これらのread-only検査が成功しても、Signerの `--check` が成功するまでは通常の一コマンド
起動を行いません。Signer更新後は `--status` と `--check` を再確認し、条件が揃ったときだけ
dotenvxから通常の `corepack pnpm tlsn:testplay` を一度実行します。Auth準備やRuntime Configの
`--apply`を別CLIで重ねないでください。

### 初回テストプレイscopeの明示的な構成移行

通常のrefreshは構成digestの変更を拒否します。Notary ID、登録表、Security Registry Setなどを移す場合は、明示的な移行承認を使います。実移行の前提は、専用Workerとv2登録の承認・配備、およびManifest・Release・Freshnessの3委任が有効であることです。元の `.tlsn-testplay/launch.json` はv1のまま保ち、v2の準備済みscopeは実環境の承認・配備が済むまで適用しません。

移行コマンドはリポジトリルートで実行します。既定の起点は `.tlsn-testplay/launch.json` です。別の起点を使う場合は、元の設定をコピーせず `--launch-config` にその絶対パスを渡します。コマンドはlaunch設定からRuntime Config設定、選択Notaryバイナリと同じディレクトリの `new-scope-proposal.json`、その `preparedV2Scope`、Notary登録・公開export・Session Authority registry・Runtime Config trustをたどります。パスは各参照元ファイルのディレクトリ基準で解決されます。移行前に、v2の承認済み構成digest・配備記録・資料・署名委任を指すRuntime Config運用設定を用意し、`preparedV2Scope.runtimeConfigPath` に参照を置きます。`operatorConfigPath` は `export-public` で使うv2 Notary専用設定です。移行CLIの全モードは `runtimeConfigPath` で指定された設定を使い、`launch.json` の現行設定と同じReleaseの `stateDirectory` およびBootstrap起点を要求します。

```sh
LAUNCH_JSON=/absolute/path/to/FUSOU/.tlsn-testplay/launch.json

pnpm tlsn:runtime-config:migration --approve --launch-config "$LAUNCH_JSON"
pnpm tlsn:runtime-config:migration --prepare --launch-config "$LAUNCH_JSON"
pnpm tlsn:runtime-config:migration --apply --launch-config "$LAUNCH_JSON"
```

`--approve` はCoordinatorが旧operationを `INSTALLED` と確認し、署名済み旧Manifestのexact bytes・epoch・構成digestを照合した後、実際の次epochとv2構成digestを算出します。固定済みManifest承認鍵、Bootstrap pin、Manifest URL、採用source、委任を検証し、既存の `manifestSigningApprovalBytes` / `manifestSigningApprovalMessage` 形式で署名します。承認署名が結び付けるのは旧epoch・旧Manifest digest・旧構成digest、次epoch・新構成digest、新Manifest委任digest、および固定承認authorityです。承認ファイルは既存state directory配下のGit除外領域へowner-onlyで保存され、`MIGRATION_APPROVAL_CREATED` とdigest/pathを返します。任意digestを受け取る汎用署名コマンドではなく、通常の `--prepare` / `--apply` が承認を自動生成することもありません。

移行に必要なv2 registryの独立承認digest、記録済みroot approval、Worker deploymentが揃わない場合、承認生成・prepare・applyはfail closedします。ローカルに準備済みのproposalやregistryだけでは実運用承認になりません。実環境では、これらの記録・配備を確定してから3委任を更新してください。Manifest委任は更新CLIの入力、ReleaseとFreshness委任は専用Signerの入力です。承認前に短命なManifest候補を作ったり公開したりしません。

`--prepare` は明示承認を検証し、候補Manifestと5つのpublication artifactを作成します。同じexact bytesを、候補scopeのNotary公開export、独立承認済み登録digest、Session Authority registry、Runtime Config trustおよび最新Worker referenceとともに既存のNotary operational preflightへ渡します。成功は `SIGNED_NO_PUBLICATION` で、Coordinator送信・公開・`current.json` 更新はありません。署名済み候補bundleは承認digestで識別され、owner-only・Git除外のstate directoryへ保存されます。Notary preflightは成功フラグを保存して信頼するのではなく、`--apply` 時にも保存bundleの署名、digest、期限、旧Release、Worker referenceと全Notary入力を再検証します。

`--apply` はbundleを再生成せず、そのexact Manifest/artifact bytesを送信します。保存済みoperation IDと要求digestを先に記録してから既存Signer/Coordinatorへ送ります。即時設置とreadback、Freshnessまで成功すれば `INSTALLED_AND_FRESHNESS_VERIFIED` です。準備後にWorker referenceまたはManifestが期限切れなら送信せず、bundleと状態を保持して再準備を要求します。

結果が不明な場合は、同じlaunch設定を使って次を実行します。

```sh
pnpm tlsn:runtime-config:migration --status --launch-config "$LAUNCH_JSON"
pnpm tlsn:runtime-config:migration --resume --launch-config "$LAUNCH_JSON"
```

`--status` は保存済みoperationを読み取り専用で照会します。`INSTALLED_READBACK_VERIFIED` はCoordinatorと公開Manifestの照合結果であり、ローカルcurrent-stateを更新しません。`--resume` も先に同じoperationを照会し、`INSTALLED` なら保存済み署名・承認・exact bytesと公開readbackを履歴として検証してからcurrent-stateを確定します。期限切れ候補であっても設置済みの履歴検証は可能ですが、その結果は `INSTALLED_NO_FRESHNESS_VERIFIED` であり、Freshnessやプレイ準備完了を意味しません。

`NOT_FOUND` だけが同じoperation ID・同じ要求bytesの再送を許します。再送前に保存候補の現在有効性、Worker reference、Notary preflightを再検証します。期限切れなら送信せずpending状態を保全し、診断を出します。応答timeout、処理中、結果不明、競合、R2欠落は `NOT_FOUND` と同一視せず、別operationも作りません。期限切れの `NOT_FOUND` を自動破棄・置換する経路はありません。既存Coordinatorの操作状態を承認済み手順で解決してから、新しい承認・候補を作ります。

候補CIの既存workflowは `first-testplay-refresh.test.mjs`、`first-testplay-launch.test.mjs`、`first-testplay-game-egress.test.mjs`、Manifest契約・Notary preflightおよびCoordinator runtime testsを実行します。実反映は、専用Workerとv2登録の確定 → Manifest/Release/Freshnessの3委任更新 → 明示承認生成 → 次epoch候補のprepareとNotary offline preflight → 同じbundleのapplyと既存Coordinatorへの後続Release → exact readback/Freshness確認 → v2 Notary台帳の承認済み一度限りの `init` → ゲーム通信なしの実APP試験、の順です。

## 4. 同一LinuxホストでAPPとNotaryを確認する

### 一回のpnpm実行で起動する

候補worktreeを含む同一Git worktree群から起動する場合、引数なしの通常コマンドは
Git common-dirから正規チェックアウトの `.tlsn-testplay/launch.json` を解決します。
絶対パス引数または `FUSOU_TESTPLAY_LAUNCH_CONFIG` があればそちらを優先します。
設定・秘密値を別worktreeへコピーしません。

通常コマンド一回で、短命profile生成、namespace egress検査、固定4専用サービスの
CA/SNI/TLS検証、GUI/interactive terminalの確認、Auth `--ensure`（pendingなら同じ
identityの `--resume`）、Runtime Config `--status` と保留Releaseの再開、通常の
`--apply`、APP起動、PAC復元確認後のAuth/端末削除を順に実行します。
隔離/TLS/GUI検査が失敗した場合はAuthやRuntime Configに進みません。PAC復元が未確認の
場合はAuthを削除せず、回復用profileと対象記録を保持します。

```sh
corepack pnpm tlsn:testplay
```

独立診断では次を使えます。`--prepare-isolation` はAuth/Runtime Configを使わない
事前確認で、実試験の前に使った場合はそのprofileを片付けてから通常コマンドを実行します。
`--cleanup-isolation` はPAC/Auth/session状態がなく、実行・回復中でない場合だけ削除します。

```sh
LAUNCH_JSON=/absolute/path/to/FUSOU/.tlsn-testplay/launch.json
corepack pnpm tlsn:testplay "$LAUNCH_JSON" --prepare-isolation
corepack pnpm tlsn:testplay "$LAUNCH_JSON" --cleanup-isolation
corepack pnpm tlsn:testplay "$LAUNCH_JSON"
```

`--check` は既存のAuth session/deviceを読み、Runtime Config候補とNotaryを検査する個別診断です。
通常コマンドはこれを挟まず、statusで保留operationを解決してから同じv2 scopeの通常更新を
実行します。

### 署名委任の自動更新

専用環境の運用用Runtime Config設定に、所有者専用ファイルとして次の管理情報を登録します。

```json
{
  "signingDelegationRenewal": {
    "enabled": true,
    "bootstrapRootKey": "<承認済みBootstrap root秘密鍵への相対パス>",
    "signerDeploymentRecord": "<専用Signerの承認済み配備記録への相対パス>"
  }
}
```

相対パスは運用用Runtime Config設定を基準に解決します。鍵と実設定はGit管理外の保護領域に置きます。
通常起動は試験Authを作る前に3つのroot署名済み委任を照合します。いずれかの残り有効期間が
15分以内なら、同じ構成digest・同じ用途別鍵で後続の委任を生成します。
秘密鍵を読む署名処理は外部ネットワークのない名前空間で行います。

専用Signerの稼働版と公開委任を照合し、Release／Freshnessの委任だけを変更した新バージョンを作ります。
コード・他の結線・実行設定の一致を確認してから100%有効化し、読み戻した新しい版を記録します。
Manifest委任と次の配備記録は、その読戻し後に運用設定へ反映します。
同じ委任を引き続き使える場合は署名Workerへの管理通信は発生しません。

単独で更新を実行する入口もあります。

```sh
corepack pnpm tlsn:runtime-config:renew-delegations "$RUNTIME_CONFIG_JSON"
```

完了状態は `DELEGATIONS_RENEWED` または `DELEGATIONS_CURRENT` です。
更新が中断された場合は同じコマンドを再実行し、保存済み後続委任と専用Signerの最新・稼働版を照合します。
未承認の他バージョンが見つかった場合や、署名済み後続委任の期限も切れたまま設置結果が不明な場合は
追加の署名・配備を拒否し、記録を保持します。
委任の契約上限とRuntime Config自体の期限は従来のままです。
Auth CLIの個別 `--prepare`／`--resume`／`--cleanup` は調査・復旧用です。
リモート処理の応答が不明な場合、別ユーザー・端末を作らず、同じprofileの保護済みpending
記録から `--resume` します。

起動直後のAPPネットワークは専用サービスの固定allowlistに限られ、
承認対象への名前解決・接続経路は閉じています。ランチャーがAPPの初期画面から
**Auto Listen** の選択、**Run Proxy Server** と **Open App** がオン、
**Open KanColle** がオフであることを確認して、APP画面の **Start** を操作します。
自動で起動できなければ端末の `APP` で再試行できます。
`APP_PROXY_START_REQUESTED` はAPPの起動操作が行われた状態です。
ランチャーは続けて最大30秒、readinessを再取得して待機します。端末の `STATUS` で再取得できます。
APPが画面表示にも使うTLSN readinessを、
同じAPPのPIDに限定したprivate D-Busのアクセシビリティ経路で再取得し、JSONを1行返します。
`APP_READINESS_READBACK` の `report.overall.status` が `ready` なら `READY` に進みます。
`READY` の際はAPPから判定を再取得し、PAC状態と併せて確認します。準備中に入力した場合は
`READY_NOT_CONFIRMED` を表示して待機し、同じ起動中に再試行できます。
`pending` などの場合は段階別の `status` と `code` を参照し、必要に応じて `STATUS` を再実行します。
`APP_READINESS_UNAVAILABLE` は取得失敗です。Ubuntuでは `python3-gi`、`gir1.2-atspi-2.0`、
`at-spi2-core` と `libatk-adaptor` が必要です。既存画面の **TLSN readiness** も同じ判定を表示します。
`STATUS` は、試験開始やゲーム宛て通信を行いません。取得結果は同runの
`diagnostics/<runId>/capture-events.jsonl` に `app_readiness_status` として残ります。

`READY` 後もゲーム向け経路は閉じたままです。ランチャーは起動時と開始直前に
APP設定、署名済みInventory／Target Approvalとの対象一致、Runtime Configの
ManifestとWorker参照の期限、専用PAC状態を再照合します。一致しない場合や
期限切れの場合は `START` を受け付けず、経路を開きません。利用者が端末で
`START` と入力した場合に限り、承認済み対象だけを名前解決し、APP Proxy経由の
接続を許可します。別のホストを指定する入力や任意宛先の中継はありません。

端末で `START` を入力すると、システムにインストールされたChrome／Chromiumを
隔離network namespaceで起動し、ゲーム入口を表示します。対象ゲームサーバーは
APP Proxyを通り、ログインとページ表示に用いる `*.dmm.com`（DMMのサブドメイン）、
`cdnjs.cloudflare.com`、`w00g.kancolle-server.com` は専用のHTTPSトンネルを通ります。
ブラウザー経路はHTTPSの443番に限定し、対象外の接続は名前解決の前に拒否されます。
ブラウザーからの直接接続や通常のDNSは許可されません。ログインとゲーム操作は利用者が行います。
拒否時は `capture-events.jsonl` の `testplay_browser_https_denied` にホスト名と
拒否理由を保存します。URLやクエリ、認証情報を保存しません。

`START` 前に隔離ブラウザー経路だけを試す場合は、LinuxでChrome／Chromium、
Xvfb、OpenSSL、`ip`、`nft`、`certutil`（Ubuntuでは `libnss3-tools`）を用意し、
外部経路のないnetwork namespaceでローカルのダミー試験を実行できます。

```sh
unshare --map-root-user --net -- bash -c 'ip link set lo up && corepack pnpm tlsn:testplay:test-browser'
```

専用の `certutil` を使う場合は、所有者専用の実行ファイルの絶対パスを
`FUSOU_TESTPLAY_TEST_CERTUTIL` に指定します。この試験は隔離環境内のHTTPSサーバーだけを使用します。

終了するには端末で `END` と入力します。APPのQuit、期限切れ、Ctrl+C、
途中のEOF・取消・失敗でも、ゲーム向け経路を閉じてからプロセスを終了し、
専用PAC状態の復元を確認します。非対話実行では公開前に停止します。

`require_info` の試験では、画面の応答とAPPのResult完了を確認してから
`END` を入力します。ランチャーは同じrun IDで候補を保存し、完了候補に対応する
認証ユーザー、端末、既存proofのWEB側のreplay拒否を記録してから試験Authと端末を
削除します。WEB側の照合は同じproofを扱い、ゲームへのリクエストは送りません。
保存先は正規起動設定に隣接する `evidence/<runId>/`、秘匿値を除いた診断は
`diagnostics/<runId>/summary.json` です。保存先をprofile削除前後に読み戻し、
送出用の重複Resultも完全一致した場合だけ受け付けます。
異常終了後の復旧は同じrun IDで `pnpm tlsn:testplay "$LAUNCH_JSON" --resume-evidence`
を使用します。保存に失敗した場合は候補元を保持します。

暗号検証とR2照合は
[Evidence運用手順](production-evidence-operator-runbook.md#6-archive-retrieval-and-ordered-evidence-checks)
の手順で、当該runの承認済み公開資料と署名済み実行receiptを使用します。
R2から取得した `presentation.bin` と外側の正確なResultを保全候補と照合し、
別プロセスの検証CLIで署名・Session・端末・対象データの結合を確認します。
候補が0件の場合は独立検証が未実施です。


`--check` は事前照合専用です。Runtime Configの公開、Notary・APP起動、
ゲーム向け通信許可は行いません。ローカル入力の不足時は通常起動も公開前に停止します。
更新結果が不明な場合は、従来どおり `tlsn:runtime-config:refresh` の
`--status` と `--resume` で確認・再開します。

初回だけ、ルートの[設定例](../../../tlsn-testplay.example.json)を使って運用者専用の
起動設定を用意し、承認済みの値とパスを指定します。

```sh
install -d -m 700 .tlsn-testplay
test -e .tlsn-testplay/launch.json ||
  install -m 600 tlsn-testplay.example.json .tlsn-testplay/launch.json
pnpm tlsn:testplay "$PWD/.tlsn-testplay/launch.json" --prepare-isolation
```

設定例はGitで共有されます。実設定を置く `.tlsn-testplay/` はGitの対象外です。
実設定には承認済みのdigestと保管済み資料へのパスを記入し、
鍵・Auth資格情報は管理下の保管先で扱います。相対パスは起動設定ファイルを基準に解決します。

- Notaryは[リリース・台帳手順](notary-release-runbook.md)に従って、
  一度だけ承認・初期化します。ランチャーは既存台帳を開きます。
  `approvalDirectory` に独立入力の `runtime-config-trust.json` と
  `notary-registration.json` を置きます。
- `networkIsolation.serviceCaBundlePath` と `serviceCaBundleSha256` は、
  承認済み専用サービスCA bundleの保管先とexact-byte SHA-256です。CA bundleが
  欠落・不一致ならprofile作成を停止します。通常ファイルであること、symlinkで
  ないこと、group/otherから書き込めないことも検証します。ホストCA storeやresolverで
  代用しません。CAの検証が通る前にprofileやactive-run記録を作成しません。
- 2026-12-04の専用4サービス検査では、GlobalSign公式配布のRoot R1 DER
  (`https://secure.globalsign.net/cacert/Root-R1.crt`) をPEM化して管理領域へ配置しました。
  証明書DERのSHA-256は
  `ebd41040e4bb3ec742c9e381d31ef2a41a48b6685c96e7cef3c1df6cd4331c99`、
  canonical configのCA PEM exact-byte SHA-256は
  `df68841998b7fd098a9517fe971e97890be0fc93bbe1b2a1ef63ebdea3111c80`、
  証明書期限は2028-01-28です。これは今回の管理領域に作成した採用入力であり、
  過去の承認済みファイルと同一だとは扱いません。Root fingerprint、配布元、正確な
  bytes digest、実際のSNI/hostname検証を更新のたびに照合します。
- `--prepare-isolation` は `/tmp/fusou-tp-*` に毎回新しい0700 profileを作り、
  `home`、XDG、APP設定、PAC state、socket領域、hosts/NSS/resolver、nftables policy、
  egress検査物、CA overlayを生成します。起動設定に残す `.runtime/active-run.json`
  は今回のprofile pathとdigestだけを0600で保持します。旧 `app.profileDirectory`、
  `networkIsolation.namespaceDirectory`、`trustOverlayDirectory` は使いません。
- Auth準備CLIは `--prepare-isolation` と同じ `.runtime/active-run.json` が指すprofileを
  解決します。消えた旧profileの `app.profileDirectory` を先に `lstat` しません。
  新profileの作成・egress preflightが成功してからAuth準備へ進み、`--resume` と
  `--cleanup` もそのrunのprofileだけを対象にします。
- APP設定はcanonical `packages/configs/configs.toml` から生成し、Target Approval内の
  server entryをAuto Listenへ設定します。TLSNとcaptureを有効にし、専用WEB Auth、
  blank browser URL、専用出力先、upload/autostart/通常保存無効を検証します。
  Auth session・端末鍵は生成profile内の `xdg-data/fusou` に0600で作ります。
- 実行にはLinuxの `ss`、`dbus-run-session`、`dbus-update-activation-environment`、
  GUIセッションが必要です。専用HOME/XDG/private D-Busはランチャーが設定します。
  生成preflightはnetwork namespace内でstatic hosts、`hosts: files`、DNSなし、
  default routeなし、nftablesを読み戻し、タスク内dummy名とdummy TCP宛先の拒否を
  検査します。ゲーム対象のresolverは呼び出しません。APP開始前に到達できるのは
  専用サービスと必要なloopbackだけです。対象経路の開始には別途明示的な `START`
  が必要です。ゲーム通信を行わない試験では、画面の `Overall: ready` 後に端末で
  `READY`、続けて `END` を入力し、`START` は入力しません。

### XvfbとPTYで実行する場合

通常のshell実行はPTYではありません。使い捨てGUIを使う場合は、Xvfb/private D-Busの
内側で `script` が作るPTYを使い、子プロセス内で `test -t 0 && test -t 1` を確認します。
FIFOは起動後の入力にのみ使い、コマンド開始前の入力注入には使いません。

```sh
umask 077
RUN_DIR=$(mktemp -d /tmp/fusou-testplay-gui.XXXXXX)
mkdir -m 700 "$RUN_DIR/runtime"
mkfifo "$RUN_DIR/input"

xvfb-run -a env XDG_RUNTIME_DIR="$RUN_DIR/runtime" dbus-run-session -- \
  script -qefc 'cd /absolute/path/to/candidate-worktree && corepack pnpm tlsn:testplay' \
  "$RUN_DIR/typescript.log" < "$RUN_DIR/input" > "$RUN_DIR/runner.log" 2>&1 &

# 起動後、別shellでFIFO writerを開いてPTYの入力待ちを解除する。
exec 3>"$RUN_DIR/input"
# 画面とログを確認してから、必要なオペレータ入力だけを送る。
# printf 'READY\n' > "$RUN_DIR/input"
# printf 'END\n' > "$RUN_DIR/input"
```

`runner.log` と `typescript.log` は秘密を含む可能性があるため、0700の実行領域内だけで
扱います。画面の実測前に `READY` を送りません。Xvfb内でテスト用windowの表示・読取・
クリックまで成功した場合も、実APP画面の確認とは区別します。通常の `DISPLAY` /
Waylandやhost D-Busへ切り替えて代用しません。

**前回の鍵ダイアログ記録:** 以前のAuth `--ensure`は `org.freedesktop.secrets` を起動し、
host GNOME login keyringの解錠ダイアログを表示しました。パスワードは入力せず
キャンセルしています。Auth管理CLIは現在、保存済みSupabase CLI loginやkeyringへ
fallbackせず、下記の明示的なscoped PAT fileだけを使います。資格情報が未設定・不正なら
CLIを起動する前に停止します。

### Dedicated Supabase管理資格情報とpreflight

固定projectは `fusou-tlsn-testplay` (`yakmlupdjpgsbxfopjja`) です。既存の承認済み
secret storeにある**このprojectだけを対象にしたscoped PAT**のowner-only regular fileを
`FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE` に絶対パスで指定します。ファイルは実行ユーザー
所有、group/otherアクセスなし（通常はmode `0600`）、symlink不可です。ファイル内容は
`sbp_fc` で始まるscoped tokenでなければなりません。token値を環境変数、引数、JSON、
ログ、Gitへ置かず、必要なら設定には保管先の**パス参照だけ**を記録します。

PAT作成時はDashboardで対象projectをこのrefだけに限定し、以下の最小権限を付けます。
公式のscope一覧は[Supabase Personal Access Tokens](https://supabase.com/docs/guides/platform/personal-access-tokens)、
[API key read endpoint](https://supabase.com/docs/reference/api/v1-get-project-api-keys)、
[database query endpoint](https://supabase.com/docs/reference/api/v1-run-a-query)を参照します。

- `projects api-keys --reveal`: API keys read と API key secrets read
  (`api_gateway_keys_read` と `api_gateway_keys_secret_read`)。固定版CLIが要求した場合に限り
  `projects_read`もread-onlyで付与します。
- read-onlyの `db query`: Database read (`database_read`)
- cleanupの固定mapping `DELETE`: Database write (`database_write`)

通常の `corepack pnpm tlsn:testplay` は隔離準備・専用サービス検査の後に管理preflightを
実行してからAuth準備へ進みます。preflightは固定refに対するCLI 3.2.0のAPI-key revealと、
後片付けと同じ通常の `db query` 経路を使います。DB側のSQLは固定の権限確認 `SELECT` のみで、
事前検査ではDELETEなどの書き込みを行いません。検査対象はcleanup対象テーブルの存在、`public` schema usage、
`member_id_mapping` のSELECT/DELETE、service-roleのSELECT/UPDATE/DELETEとRLS bypassを
確認します。ユーザー行は読みません。preflight結果は固定project refとpass/failだけ
です。Auth `--ensure` と `--cleanup` も個別実行時にpreflightを通るため、一コマンドでは
read-only確認を起動前とAuth書込み直前に行います。credential失敗時はAuth操作へ進まず、
起動前preflightで止まった場合は今回生成profileだけを削除します。

管理tokenはAuth管理ヘルパーのSupabase CLI子プロセスにだけ `SUPABASE_ACCESS_TOKEN` として
渡します。service-role keyは管理ヘルパー内でのみ利用し、APP・Notary・relay・browserの
環境には渡しません。APPの専用4サービス許可リストは変更しません。Supabase scoped PATの
全project scopeをCLIから列挙するAPIは使っていないため、作成時のproject-only scopeは
secret-storeの承認記録とDashboardで照合してください。すべての実CLI呼出しはコード内の
固定refだけを指定します。

手動でread-only権限だけ先に診断する場合は、隔離profile生成後（APP起動前）のみ実行します。
この操作もAuth/DBを書き込みません。

```sh
LAUNCH_JSON=/absolute/path/to/FUSOU/.tlsn-testplay/launch.json
FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE=/absolute/path/to/managed/supabase-access-token \
  node packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.mjs \
    --preflight --launch-config "$LAUNCH_JSON"
```

credentialの参照を設定した後は通常起動を一度実行します。別CLIでAuthを重複作成したり、
Runtime Configを先行公開したりしません。

```sh
FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE=/absolute/path/to/managed/supabase-access-token \
  corepack pnpm tlsn:testplay
```

preflightに失敗した場合は同じcredentialを差し替えたり別Authを作ったりせず、エラーを
確認してください。`--ensure`後に失敗状態が不明なら既存の同一profile記録を確認し、
同じ対象に `--resume` または `--cleanup` を使います。`--cleanup`もPAC復元確認後に実行し、
専用project上で対象のAuth/device/mappingだけを読み戻して削除します。

別の設定を使うときは `pnpm tlsn:testplay /abs/path/launch.json` で明示するか、
`FUSOU_TESTPLAY_LAUNCH_CONFIG` にそのパスを指定できます。

### 次の作業でNotary設定を参照する

元のチェックアウトにある `.tlsn-testplay/launch.json` を起点にします。
別worktreeから実行するときも、このファイルの絶対パスを渡します。
台帳パス、scope、登録表を作業ごとに入力し直さず、ランチャーと同じ順序でたどります。

| 起点 | 参照する値 |
| --- | --- |
| `notary.config` | Notary設定の `ledger_directory` と `public`。Notary ID、environment、Session Authority鍵IDと公開鍵、endpointはここから取得します。 |
| `notary.approvalDirectory` と `notary.sessionRegistry` | `notary-registration.json`、`runtime-config-trust.json`、Session Authority registry。登録表は `notary.registrationSha256` と照合します。 |
| `notary.binary` と `notary.binarySha256` | 採用済みの実行ファイル。初回テストプレイの採用記録 `adoption-record.json` は実行ファイルと同じディレクトリにあります。 |

採用記録からタグ署名者のfingerprintと管理下のGnuPGホームを参照します。
GnuPGホームはリリース署名時に使う鍵の保管先です。ランチャーやNotaryの通常起動には
不要です。Gitで共有する手順書や設定例に鍵を格納せず、保管先はGit対象外の採用記録から参照します。

台帳が存在する場合は、配置・引き継ぎ記録と照合して同じ台帳を使用します。
欠落時は、採用記録にある初回利用の承認または正規台帳の引き継ぎ記録を確認します。
欠落だけから初回利用を推定せず、通常起動で `init` を実行しません。
初回に確定した根拠と台帳を、以後の作業で引き継ぎます。

### 手動で個別確認する

APPのビルド入力には承認済みの公開値3つを設定します。`SIGNER` を含む変数名ですが、V3の起点はBootstrapルートの公開情報です。

| APPビルド入力 | 内容 |
| --- | --- |
| `FUSOU_TLSN_RUNTIME_CONFIG_MANIFEST_URL` | 承認済みの完全なManifest URL。 |
| `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_KEY_ID` | Bootstrapルート鍵ID。 |
| `FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_PUBLIC_KEY_SPKI` | BootstrapルートのEd25519公開鍵SPKI。 |

検証APPの `--tlsn-compiled-bootstrap` を承認値と比較します。[Notaryリリース手順](notary-release-runbook.md)に従い、承認済みバイナリと `127.0.0.1:<port>` の設定で `export-public` を実行します。`notary-operational-preflight.mjs SNAPSHOT_DIR APPROVAL_DIR APPROVED_REGISTRATION_SHA256` には、署名済みsnapshot、その5資料、独立trust入力、承認済み登録表と別経路で承認したdigest、公開export、Session Authority registryを渡します。出力が成功しても稼働状態は別途確認します。

ゲーム自動起動を無効にして、実APPがManifestとFreshness、Verification Workerのhealth、認可済み端末の署名付きSessionを検証できることを確認します。この段階の試験先はFUSOUのサービスです。ゲーム用Proxyの起動まで進める場合は、APPに設定した対象が署名済みTarget Approvalと一致する必要があります。初回の実ゲーム通信は対象ホストとプレイ範囲を別途確認した後に行います。[APPと各サービスの検証境界](production-evidence-operator-runbook.md#complete-app-path-and-the-first-authorized-capture)

開始画面で番号付きサーバーを選んだ場合は `[app.connect_kc_server.server_list]` の該当値を使います。`Auto Listen` では `[app.connect_kc_server]` の `kc_server_name` を使います。APPは署名済みManifestに束縛されたOrigin InventoryとTarget Approvalを照合し、有効な選択先だけをTLSN Proxyに設定します。実通信後、Verification WorkerはNotary署名とWeb PKIを検証したPresentationから接続先のidentityを取得し、同じ承認資料と照合します。

### `END` 後の候補保存とprofile cleanup

使い捨てプロファイルでは `proxy.capture_enabled = false` にして、通常プロキシの
クライアント側raw録画を生成しません。TLSN候補を保存する
`proxy.tlsn.candidate_capture_enabled = true` は必須です。保存されるPresentationは
TLSNが認証したorigin通信に由来し、raw録画の有無はResult・端末資料・HTTP 409の
独立検証条件に影響しません。通常プロファイルのraw録画設定は従来どおりです。


通常の `pnpm tlsn:testplay` は、APP runtime/controllerの終了後にPAC stateの不在を確認し、
専用Auth/device/mappingを削除・読戻しします。その後、profileを消す前に
`tlsn-artifacts/<presentation.identifier()>` のAPP writer形式の候補だけを保存し、
各ファイルを長さとSHA-256で読み戻します。最終保存先は正規launch設定の隣にある
Git対象外の `.tlsn-testplay/evidence/<runId>/` です。保存root/run/capture directoryはmode
`0700`、ファイルは `0600` で、同じrun IDの保存結果を上書きしません。

候補の `candidate-manifest.json` は元のbytesのまま保存します。隣の
`preservation-manifest.json` はコピーのbytes/digestと不完全箇所を示す保存台帳であり、
Evidence検証・署名・承認を付与しません。receiptがない候補も `PRESERVED_UNVERIFIED` のまま
保持し、候補自身の `candidate_status` と不足ファイルを記録します。`session.json` はAPP writerの
候補資料であり、APP保存済みAuth session `fusou-auth-session.json` とは別です。後者、device秘密鍵、
CA秘密鍵、profile全体、未知のファイルはコピーしません。captureがない場合はevidence directoryを
作成せずに従来どおりcleanupします。

保存処理が失敗した場合も、PAC復元確認済みならAuth cleanupを実施します。profile削除は行わず、
candidate sourceとAuth cleanup receiptを残します。Auth cleanupの結果が不明なら同じprofile/identityを
使い、別ユーザー・端末を作りません。保存失敗または中断後は、まずAuth cleanup receiptとPAC stateを
同じrun IDで確認します。

```sh
LAUNCH_JSON=/home/ogu-h/Documents/GitHub/FUSOU/.tlsn-testplay/launch.json
corepack pnpm tlsn:testplay "$LAUNCH_JSON" --resume-evidence
```

`--resume-evidence` は `ended` 状態、同run IDのAuth cleanup confirmation、PAC state不在、Auth資格情報の
profile内不在を確認してから保存を再開し、同じbytesの既存ファイルを照合します。最終
`preservation-manifest.json` がない部分保存は完了扱いしません。Auth cleanup receiptがない場合は、
まず既存の管理環境で同じ対象に `node packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.mjs
--cleanup --launch-config "$LAUNCH_JSON"` を実行して読戻しを完了し、続けて上記resumeコマンドを実行します。
`running` / `recovery_required`、またはPAC stateが残る場合はresumeを拒否します。PAC復元を先に回復し、
復元確認まではprivate D-Bus/profileを保持してください。

APPの候補directory名はPresentation正本のSHA-256の小文字16進数、署名済みconsume receiptの
Presentation IDは同じdigestのbase64url表現です。独立資料は候補directory名と対応する保存先に置き、
receiptのIDは署名された表現を保持します。独立資料の収集と読戻しでは両者を正本digestと照合します。
既存のbase64url名の候補も同じ照合を通ります。

独立資料の収集に失敗した後、試験Authが既に削除されている場合は、当時の認証済みユーザー照会、
登録deviceの権威ある読戻し、同一認証によるreplay拒否の観測を再作成できません。
この場合は保存された候補と元候補の一致、署名、R2正本の読戻し、可能な独立検証を行い、
取得できなかった資料を診断に明記してください。完全な独立Evidence bundleの確定は保留します。
同じrunのAuth cleanup receiptとPAC復元を確認し、候補が既に安全に保存されている場合は
`--cleanup-isolation` で終了済みprofileを削除できます。削除後にも保存先を読み戻してください。
次回の通常起動で新しいrunの独立資料をAuth削除前に収集します。

`link(.partial, 確定先)` 後に中断した同run IDの再開では、対象runの既知の名前に一致する`.partial`だけを
回復候補にします。候補artifactは元候補・確定先・一時ファイルがすべてowner-only通常ファイルで、
長さとSHA-256が一致するときだけ`.partial`を除去します。保存台帳は既存bytesを保持したままrun ID、
記載された候補・ファイル一覧と現在の候補元との対応を照合し、台帳確定先と`.partial`のbytesが一致
するときだけ一時台帳を除去します。保存時刻を含む台帳を再生成しません。再開時は保存先をprofile削除前に
読み戻し検証し、削除後にも再度読み戻します。確定先がない、digestや長さが異なる、symlinkまたは未知の
一時ファイルがある場合は失敗し、曖昧なファイルを削除・上書きせずprofileと候補元を残します。

保存後は[Production Evidence運用手順](production-evidence-operator-runbook.md)
を参照し、候補の完全性・独立検証を別段階で行います。保存成功はVerified Evidence、Stage A/B/C、
Production acceptanceを意味しません。

### END 後の独立資料収集エラーの確認

端末に表示された Testplay summary のパスを使う。同じrunを再利用すると
diagnostics/<runId>/retry-*/summary.json に記録される場合がある。
commandOutcome、independentEvidence、independentEvidenceFailure、authCleanup、
pacRecovery、profileCleanupを確認する。lastFailureReasonは通信キャプチャ用で、
終了処理の失敗時にもnullになり得る。独立資料の失敗時は同じディレクトリの
capture-events.jsonl の independent_evidence_failed にも段階と固定診断を保存する。
device_identity_read は照会、device_identity_validate は登録鍵・所有者・署名の検査、
device_identity_save は端末資料保存。未知のエラーでは段階と固定の未分類ラベルを残す。
認証値・生レスポンス・未検査の子プロセス出力は保存しない。

### 実プレイの性能記録

summary.json の processPeakRssBytes.prover は Prover が動作する APP プロセス、
notary は Notary プロセスの Linux VmHWM をバイトで示す。実行ファイルの照合後から
停止前まで読み取る。子プロセスと cgroup 全体の使用量は対象外。null は未取得を示す。
workerVerificationPosts は Worker の応答を受信できた検証 POST ごとに、圧縮後の
リクエスト本文バイト数、gzip または identity、応答 HTTP ステータスを記録する。
HTTP ヘッダーや TLS の通信量は含まない。POST 計測には計測対応 APP の成果物を採用する。
END 後、independentEvidenceMaterials の registeredDeviceCount と replayHttp409Count
で、読戻しまで検証した端末資料とリプレイ拒否の件数を確認する。

summary.json の stageRss には APPプロセスの Linux VmRSS をバイトで記録する。
app_ready は READY 確認時の待機時スナップショット、before_exchange は交換直前。
mpc_configuration、transcript_proof、worker_post、candidate_save の各行には
開始・終了のRSSと25 ms間隔のサンプルを含む観測ピークがある。worker_post はJSONの
直列化・圧縮からPOST応答ヘッダーまで、candidate_save はAPP内の候補ファイル保存。
END後のランチャーによる候補コピーはAPPの計測範囲外。RSSはプロセス全体の値で、
25 msより短い変動が記録されないことがある。計測対応APPを採用してから起動する。

合成比較はリポジトリのルートで下記を実行する。Cargoの固定依存関係を準備してから実行する。
大きな合成応答のLoopback Notary試験、Worker POSTのloopback試験、候補ファイル保存の
試験は別プロセスで実行し、JSONLのscenarioで区別する。応答の署名検証と正本の照合も
既存のテストで行う。APPのGUI待機時に相当する計測値は実プレイのapp_readyで確認する。

```sh
node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-synthetic-rss.mjs --release > /tmp/fusou-synthetic-rss.jsonl
```

### APP待機時とMPCのRSS内訳

stageRss の app_before_start、app_game_route_ready、app_browser_ready で
READYと最初の交換の間を追う。rssBreakdown は開始・観測ピーク・終了の各時点における
VmRSS、RssAnon、RssFile、RssShmemの値。匿名RSSはヒープやスタックを含むため、
APPとMPCの個別割り当て量の合計としては扱わない。ブラウザーは別プロセスなので
そのRSSはAPP PIDの記録に含まれない。基準となるbefore_exchangeと、
mpc_configurationの終了およびtranscript_proofの開始を並べて読む。

専用APPのLinux glibc設定は trim threshold 0、arena上限2。確保済みのプロトコル状態や
コミット範囲を変更せず、解放済みメモリの保持を抑える。比較用の合成試験は次のように
同じソースと入力で実施し、Notary側のアロケータ設定は両方式で固定する。

```sh
taskset -c 0 node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-synthetic-rss.mjs --release --compare-allocator > /tmp/fusou-allocator-comparison.jsonl
```

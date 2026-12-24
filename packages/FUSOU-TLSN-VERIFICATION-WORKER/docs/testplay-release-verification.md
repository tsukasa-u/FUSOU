# TLSNのリリース切替と再現手順

## 1. リポジトリだけで切替を検証する

候補ブランチの検証対象commitをcleanなcheckoutで開きます。GitHub Actionsと同じNode 22.16.0を使い、pnpmはリポジトリの `packageManager` に従います。次のコマンドは合成データとテスト鍵を使います。Cloudflare、Supabase、ゲームのアカウントや資格情報は不要です。

```sh
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm tlsn:release:test
corepack pnpm tlsn:egress:test
corepack pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR test:runtime
```

1本目のテストは候補CIも同じスクリプトを使います。旧Workerから別SHAのWorkerへ切り替え、次epochを設置した後に通常更新を検査します。公開前に止まるpreview、古い承認や古い配備の再利用、偽の署名者、WorkerとAPP・Notaryの差し替え、通信結果不明時の同一operationの復旧も検査します。CoordinatorのテストはローカルのWorkerランタイム、DO、R2の挙動を検査します。Rust・WASMの成果物検証は候補CIの別ジョブにあります。

結果を共有するときは、候補commit、CIのrunとattempt、検査環境、コマンド、結果を記録します。合成試験、専用環境、実ゲーム、製品の受入はそれぞれの結果を記録します。

## 2. 切替前に採用する成果物を確定する

- Workerのsource SHA、WASMのdigestとprovenance、CIのrunとattempt、配備設定のGit blobを照合します。普通の候補では同一sourceのCIを使います。旧版a109を保存した検証では、Worker専用証跡として選択したa109と検証側commitをそれぞれ記録します。
- APPとNotaryは各source SHA、実行ファイルのSHA-256、試験・配布の証跡を個別に照合します。既存成果物を再利用する場合は同じbytesを指定し、その組み合わせでAPP BootstrapとNotaryの登録・公開設定が適合することを検査します。実機側の保管先はGit除外の正規 `launch.json` で参照します。
- 専用環境に設定を反映する前に、ドメイン、account、Queue、DO、R2、公開Verification Manifest、現在のWorker versionと戻し先を照合します。配備後のWorker参照はCloudflareの管理APIで稼働版を確認して取得します。 `--preview` もこの稼働版の読戻しを行うため、配備前のdry-runと役割が異なります。

通常の `operator-wrangler-v1` とWorker専用の `operator-wrangler-v2` のどちらでも、照合済みAPP・Notaryの証跡と配備記録を承認鍵で束ねます。次の形のレビュー済みJSONを所有者専用ファイルに作ります。各 `evidence_sha256` は、承認者が照合した正本の証跡ファイルのSHA-256です。合成テストでは一時鍵を生成し、実機で承認された証跡を代用しません。

```json
{
  "schema_version": 1,
  "scope": "fusou-testplay-release-composition-v1",
  "authority_key_id": "<固定された承認鍵ID>",
  "manifest_url": "<固定された専用Manifest URL>",
  "worker": {
    "source_sha": "<Worker source SHA>",
    "wasm_sha256": "<SHA-256 base64url>",
    "operator_record_sha256": "<配備記録のSHA-256 base64url>"
  },
  "app": {
    "source_sha": "<APP source SHA>",
    "binary_sha256": "<SHA-256 hex>",
    "evidence_sha256": "<SHA-256 hex>"
  },
  "notary": {
    "source_sha": "<Notary source SHA>",
    "binary_sha256": "<SHA-256 hex>",
    "evidence_sha256": "<SHA-256 hex>"
  }
}
```

承認者は専用環境の固定承認鍵で署名します。コマンドは指定された配備記録と証跡ファイルを読み、レビュー済みJSONのdigestと照合します。出力ファイルを候補Runtime Configの `releaseComposition` に指定します。

```sh
corepack pnpm tlsn:runtime-config:composition --sign \
  "$reviewed_release" "$offline_approval_key" "$operator_record" \
  "$app_evidence" "$notary_evidence" "$signed_release"
```

切替処理は、署名に束ねられたWorkerと配備記録、`launch.json` のAPP・Notaryのピン、現物のSHA-256を照合します。Worker証跡の生成には公開鍵側の照合が必要です。 `operator-wrangler-v2` の独立GitHub検証では、Actions・Contentsを読み取れる `TLSN_GITHUB_READ_TOKEN` を既存の保護された経路から渡します。公開リポジトリでは、認証済み経路でダウンロードした元のZIPを候補設定の `candidateArtifactArchive` に、operator record採取時は `--artifact-zip` に指定できます。どちらの場合も、GitHubのrun・job・設定blob・Artifact digestを公開APIから読み直し、ZIPと照合します。

### require_infoの最適化を採用するリリース

専用のProduction Queueでは `TLSN_PRODUCTION_ARCHIVE_FORMAT=brotli-result-reference` を明示登録する。
完全なPresentationはBrotli q6、Resultはrange-reference gzipで保存する。未設定は従来のidentity、
停止・比較用には `identity`、`gzip`、`result-reference`、`deflate-raw-result-reference` が選べる。
この設定と合成試験用の旧overrideの同時指定、対象外の実行mode、未知の値は拒否する。既存の非圧縮objectの
世代・digest・長さを変更しない。新しい保存形式は同じcanonical bytesを復元してからDOを確定する。
Workerの `/health` の `production_archive_format` と稼働versionを読戻す。gzip POST受付は通常の認証後の
入口で展開前後の上限を検査し、同じPresentation・device proof・Session検証に渡す。APPは照合済みhealthが
`verification_request_encodings` にgzipを含む場合に限り元のJSONを圧縮し、縮小した場合のみ送信する。
結果不明のPOSTを別encodingで再送しない。

低メモリMPCではAPPがrequire_infoの全wireを4 KiB単位のBLAKE3 commitmentで扱い、ProverとNotaryの
hash batch既定値を1にする。全範囲の認証・開示とCompleteのResult契約は引き継ぐ。両peerの実行順序が
変わるため、旧APPまたは旧Notaryと新しいpeerを混在させない。CIのテスト済みNotary artifactは同一SHA、
run/attempt、digest・サイズを読戻し、署名付きNotary新規リリースと独立した配置承認を行う。
APPは専用Bootstrapを含む既存の承認済みビルド手順を使う。CIのverification-only APPを自動で採用しない。
試験用ランチャーはAPP・Notaryのallocatorに測定済み `MALLOC_TRIM_THRESHOLD_=4194304` を設定する。
MPCを採用したリリースで実サイズ、両processの200 MB制限、10件直列および受付2件の待ち行列を再確認する。
実機採用の後は `require_info` を利用者が1件取得し、canonical Result、Receipt、復元Presentationについて
独立検証する。Archive HTTPには既存のOIDC policyとcaptureごとのgrant登録が必要である。独立検証では取得時の
信頼資料を保持し、将来の鍵やscope変更時も保存済みrecordを復元できることを確認する。

### 署名済みの組み合わせを一括選択する

通常起動は試験Authを作る前に、署名済みComposition、選択中のAPP・Notaryの実ファイル、固定したWorker operator recordと現行配備を照合します。署名が欠落したり、構成・ハッシュ・稼働版が一致しなければ停止します。更新の承認・署名・公開・再開も同じ組み合わせを検証します。読取り専用のstatus/previewは診断に使用できます。

候補Notaryの署名済みタグとCI成果物、APPの公開設定と実成果物を確認し、上の署名手順で候補ConfigにCompositionを登録します。署名要求のsourceとdigestが証跡内の記録と一致し、Notaryタグの検証記録があることを署名コマンドが検査します。Notaryタグ署名は [専用署名鍵とdotenvxの手順](./notary-release-runbook.md#dedicated-testplay-release-signer-managed-by-dotenvx) に従い、署名済みの鍵ポリシーとCIの実Artifactを照合する専用CLIで行います。通常起動にタグ署名鍵の解錠は不要です。

Workerとnative成果物を同時に更新する場合、設置前に同じコマンドへ `--prepare` を付けます。署名・現物照合済みの候補launchファイルを生成し、正規launch.jsonは変更しません。生成結果の `candidateLaunchPath` を次節の移行コマンドの `--launch-config` に、候補Runtime Configを `--runtime-config` に指定します。この候補ファイルは通常の試験起動には使用できません。

新しいRuntime Configの設置確認後、次のコマンドを使用して採用する3項目を一度に切り替えます。既存設定の個別のパスやハッシュを手入力して変更する必要はありません。

```sh
corepack pnpm tlsn:runtime-config:select \
  "$launch_config" "$candidate_config" "$approved_app_binary" "$approved_notary_binary"
```

切替は既存台帳と状態ディレクトリを維持し、終了していない試験runがあれば拒否します。新しい選択内容を同じディレクトリの一時ファイルで検査し、設置済みRuntime ConfigとWorkerの事前検査が通った後に `launch.json` を原子的に置換します。旧設定は同じディレクトリの所有者専用バックアップに残します。プロファイル生成と切替の排他はLinux flockで行います。運用者が直接行う署名承認・移行・再開も同じ排他を取得し、実行中の試験runがあれば拒否します。

## 3. 専用環境で次epochを準備して適用する

[クラウド設定手順](first-testplay-cloud-setup.md)に沿って専用環境と正規設定を用意します。候補Runtime Configは、現行版と同じ承認済みBootstrap起点とCoordinator状態ディレクトリを参照します。まず `--preview` を使って署名や公開を伴わずに次epochの構成digestを取得し、候補設定の `approvedConfigurationSha256` に記録します。

```sh
corepack pnpm tlsn:runtime-config:refresh "$candidate_config" --preview

corepack pnpm tlsn:runtime-config:migration --approve \
  --launch-config "$launch_config" --runtime-config "$candidate_config"
corepack pnpm tlsn:runtime-config:migration --prepare \
  --launch-config "$launch_config" --runtime-config "$candidate_config"
```

`--approve` は設置済みの旧Manifestと構成、次epoch、新しいWorkerと構成、Bootstrap起点、Manifest委任を署名で束ねます。 `--prepare` はNotaryのオフライン事前検査を行い、公開前の候補bytesを保存します。署名・成果物・配備の確認が揃った段階で、同じ候補設定を指定して一度だけ `--apply` を実行します。

```sh
corepack pnpm tlsn:runtime-config:migration --apply \
  --launch-config "$launch_config" --runtime-config "$candidate_config"
corepack pnpm tlsn:runtime-config:migration --status \
  --launch-config "$launch_config" --runtime-config "$candidate_config"
```

設置とFreshnessを確認し、上の `tlsn:runtime-config:select` で正規の `launch.json` を切り替えます。移行時に作った候補launchではなく、正規launch.jsonを選択コマンドの第1引数に指定します。結果が不明なときは同じ設定で `--status`、必要に応じて同じoperationの `--resume` を実行します。Worker側の版を戻す場合も、設置済みManifestの状態を読み戻し、戻し先の稼働版を指す新しい署名済み移行と次epochで整合させます。

## 4. 実機でテストプレイを確認する

正規のゲーム対象は設定と署名済みInventoryから取得します。Linuxデスクトップ、Xephyr、xauth、専用Supabase、承認済みCA、egress brokerとrelayについて、[専用環境の前提](first-testplay-cloud-setup.md)を確認します。brokerとrelayのソースは `scripts/testplay-egress/` にあります。既存の承認済みhelperを使うか、新しい環境では下の手順でビルドしたhelperを確認し、正規 `launch.json` に各パスと実測SHA-256を登録します。brokerと同じディレクトリの `allowed-egress` は所有者専用にします。既存のピンを更新する際は、新しい現物の採用をリリース記録に含めます。

```sh
corepack pnpm tlsn:egress:test --namespace

helper_source=packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/testplay-egress
install -d -m 700 "$helper_install_dir" "$helper_install_dir/allowed-egress"
install -m 400 "$helper_source/allowed-egress.mjs" "$helper_install_dir/allowed-egress.mjs"
rustc +1.98.1 --edition 2024 -O "$helper_source/relay-app-net.rs" \
  -o "$helper_install_dir/relay-app-net"
chmod 500 "$helper_install_dir/relay-app-net"
sha256sum "$helper_install_dir/allowed-egress.mjs" "$helper_install_dir/relay-app-net"
```

`--namespace` はLinuxのユーザー・ネットワーク名前空間を使い、外部DNSや実サービスへ接続せずに固定4経路をダミーサービスへ接続します。

```sh
corepack pnpm tlsn:testplay:desktop --check-host
corepack pnpm tlsn:testplay:desktop "$launch_config"
```

実APPのStartで `Overall: ready` を観測し、端末の `READY` は画面確認後に送ります。利用者が実ゲーム試験を開始するときだけ端末の `START` を使います。一件の `require_info` について署名・保存・読み戻し・独立CLI検証を照合します。 `END` 後はPAC、試験Auth／端末、保存した証跡を確認します。実際に実行したAPPとNotaryのdigest、稼働Workerの版、Runtime Configのepoch、後片付け結果を記録してから製品の受入に進みます。

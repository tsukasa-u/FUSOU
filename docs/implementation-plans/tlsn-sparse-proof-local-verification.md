# Sparseの意味証明と容量の実測

2026-12-07 JST。候補worktree `FUSOU-migration-a6b0f528-20261203` の
`95a3c6a033f54d227aa2589649b719e829572c84` と作業開始時の未コミットの
chunked／fail-closed変更を一時コピーに反映した。実ゲーム、実APP、配備は対象外。
[試作ソースと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md)

## 公開情報で検証できること

939 B（本文62 B）の合成POSTと、1,024 Bのchunked応答を合成HTTPSサーバーと交換した。
アプリケーションデータは一切開示せず、実行中のMPCから得た送受信の全体SHA-256コミットメントを、
合成Notary鍵による同じ署名済みPresentationに載せた。全体コミットメントはそれぞれ
元wire全域と16 Bのblinderから成り、署名済み方向・範囲・アルゴリズム・長さも検証側で照合した。

固定したRISC-Vプログラムは、非公開の要求・応答とblinderから双方のコミットメントを再計算し、
HTTP framing、JSONのキーの一意性と型、抽出したIDを検査した。journalに出したHTTP Hostを、
証明書と署名から独立に検証したDNS名と照合した。期待するImage IDはローカルに固定した。
公開側の別プロセスはPresentation、合成CAとNotary公開鍵pin、固定済みプログラム、receiptを使い、
要求・応答本文やblinderを読まなかった。正例のComposite／Succinct receiptはいずれも実際に証明を
生成して検証した。別のMPC接続の有効なPresentation、改変したPresentation、journal、Image ID、
個別の公開値の不一致を拒否した。guest実行では、合成要求切断、最終チャンク切断、重複キーも拒否した。

このguestは意図的に狭いHTTP／JSONを扱う。エスケープは拒否しており、リリース時に共有する完全な
意味検証器は未実装。試験のNotary署名処理・TLSN verifierは同じ試験プロセス内で動かした。
実運用のNotaryプロセス、署名付きSession grant、Result署名、WorkerやR2への受理、別マシンでの検証は未実施。

## 小型応答での容量と速度

測定機はRyzen 7 7700、x86-64 Linux。RISC Zero 3.1.0のローカルCPU、Dev Mode無効。
各方式は単発で測定し、P95やサーバー実配備の値には使わない。

| 対象 | Composite | Succinct |
|---|---:|---:|
| receipt単体 | 269,656 B | 224,644 B |
| Presentation＋receipt | 270,826 B | 225,814 B |
| Presentationとreceiptだけをbase64urlで載せる最小JSON | 361,146 B | 301,130 B |
| 最小JSONのgzip | 240,809 B | 227,018 B |
| 上記2ファイルを各gzipして保存する場合の合計 | 237,586 B | 222,766 B |
| 生成時間（CPU上の実行時間、wall clock） | 53.02 s | 95.34 s |
| 生成プロセスのピークRSS | 4,826,904 KiB | 4,826,524 KiB |
| ネイティブreceipt検証の再実行 | 15.7 ms | 12.5 ms |
| Node上のWASMで固定receiptのみ検証 | 26.56 ms | 19.36 ms |

最小JSONにSession・端末proof・Resultは含めない。WASM値は固定receiptでのマイクロベンチマーク。
Workerに必要なTLS検証・本文の取り込み・端末proof等の検査、Worker実行時のCPU／RSSは含めない。

過去の実ゲームCompleteはWorker POST本文242,105 B、R2二原本411,633 B。
同じ原本の可逆圧縮はPOST 33,722 B、R2計55,075 Bで、展開後に原本一致を確認した。
小型応答の時点で両方式は現行JSONの送信量を超えた。圧縮後に比較してもどちらの送信・保存も
可逆圧縮したCompleteより大きい。圧縮Completeは容量の比較対照にすぎず、Workerへのデータ開示範囲は減らない。
R2で未圧縮Completeより小さく見える値にもResultやreceiptに付随する保存を含めていない。

## 実サイズと停止位置

- 本文付き939 B要求と169,994 B・18チャンクの実サイズ相当合成応答のMPCは、
  SHA-256方式を単独再実行して、応答取得0.282 s、コミットメント生成20.080 s、
  ピークRSS 10,414,628 KiB、非開示の署名済みPresentation 1,169 Bまで到達した。
  並行負荷下や短い制限の一部試行では早い段階またはコミットメント生成中に期限に達した。
  BLAKE3比較は応答取得0.399 s、コミットメント生成22.761 s、8,445,016 KiB、
  Presentation 1,170 Bだった。別ハッシュによるRISC Zero意味証明は未実施。
- 実サイズ合成データのguest実行は、`Vec<u8>` の従来入力で28,061,011 cycles／29区間。
  検査ロジックを維持してパディング付きraw入力にすると2,424,477 cycles／4区間となった
  （約91%減）。未署名の比較fixtureで測った実行区間数であり、receiptではない。
- 未署名の実サイズfixtureに対するComposite生成は、従来入力が210 s、raw入力版が185 sでタイムアウト。
  raw入力版のピークRSSは9,606,060 KiB。fixtureの実行自体は成功しており、タイムアウトは証明生成段階。
- 実MPCから得た署名済みSHA-256 Presentationと同じ実サイズ入力でも、raw入力版の
  Composite生成を単独実行した。guest実行は完了したが、証明生成は120 sで期限終了
  （終了コード124、実測120.47 s、ピークRSS 9,606,524 KiB）。receiptは生成されず、
  実サイズの独立receipt検証までは到達していない。120 sはこの実験で打ち切った時点であり、
  生成完了時間の計測値ではない。

## 設計判断

Notaryが同じTLS通信から署名したコミットメントへ、独立に検証できる意味証明を結び付ける方針は
ローカルで成立した。RISC Zero 3.1.0のCompositeとSuccinctは、今回のCPUと運用上の容量目標に対する
採用候補から外す。小型の実測だけで送信量の条件を満たさず、実サイズでの生成にも負荷があるため。
これらの結論で既存Complete v2、既存Sparse v3の拒否条件、採用済み設定、Notary台帳を変更しない。
実用Sparse、Stage A/B/C、Production acceptanceのいずれも今回は昇格しない。

次に比較する小型証明には、(1) 元のTLSと結び付いた検証を維持し、(2) 同じ収集条件で送信・保管の
総bytesとブラウザー応答、証明生成、Worker検証の時間・メモリを測り、(3) 認証済みframingと
本文の意味の検査を正規パーサー契約に揃える、という条件を引き継ぐ。
Groth16への変更は別の検証方式とtrusted setupを伴う。公式試験イメージの公開manifestまでは確認した。
既存ローカルimageはなく、約2.47 GB分のレイヤーを取得／実行していない。
現行のGroth16経路でも上流の証明生成が必要で、今回のCPU計測で問題になった処理を短縮できるかは未測定。

## 実応答の構造とCPU負荷の追加測定

2026-12-07 JST。同じ試作環境を使い、過去に独立検証したComplete 1件を
ローカルで読み直した。保存済みPresentationのdigest、同じrunの公開Notary pinとWeb PKIを照合し、
全域が開示されていることを確認してからchunkedを復元した。
実ゲームやR2へ再接続せず、新しい平文ファイルや個別のキー・値・IDの出力は作成していない。
JSON検査だけを測るプログラムには、検証済み本文をローカルの匿名pipeで渡し、
文法の合否とサイクル数だけを記録した。ファイルへの本文リダイレクトは拒否することを確認した。

| 計測対象 | 結果 |
|---|---:|
| 実応答wire、復元後JSON | 169,994 B、169,500 B |
| オブジェクト、配列 | 2,332、52 |
| キーの出現、異なるキー | 9,532、81 |
| デコード後のキーの合計 | 97,159 B |
| 多い16種類のキーの累計 | 96,238 B（キー全体の99.05%） |
| 数値 | 10,989 |
| 文字列値、最大長、合計 | 5個、6 B、10 B |
| JSON中のバックスラッシュ | 2 B |

前回の実サイズ相当fixtureは長い文字列1個を主に含み、wire長だけが近かった。
生の文字列を複製せず、全JSONを走査してデコード後のキーの重複を検査する試作で、
実応答のJSON検査は **8,002,058 cycles**、同じ試作で長い文字列の合成入力は
約124万 cyclesだった。JSONだけで約6.5倍。実応答の数値やキーが多い形状の方が重かった。
実応答の8,002,058 cyclesには、TLS証明、chunk framing検査、ハッシュ、receipt生成は入っていない。
現行Complete parserとの完全な同値性や他のrunの分布は未確認。

元の語彙に限った同サイズ合成入力では、測定を加えた基準は2,432,625 cycles／4区間、
借用文字列を使う版は2,005,909 cycles／3区間だった。後者はエスケープを拒否する試験用。
同じ合成TLSの署名済みPresentationと結び付く入力で、後者のComposite生成を
330秒まで試したが、終了コード124で停止した（実測330.68秒、ピークRSS 9,614,664 KiB）。
receiptは作成されなかったため、これを生成完了時間として扱わない。
比較用のストリーミング版は、文字列値を保持しないままエスケープを処理する。
ネイティブ4/4でエスケープしたキーの同一視、隠れた重複、型・階層、末尾の余剰、
不正UTF-8を検査した。実応答ではJSON検査の受理を確認した。
[試作ソースと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/followup/README.md)

この測定では、RISC ZeroのCPU上の生成負荷は、receiptの後段圧縮だけでは解消しない。
Groth16は比較対象として残すが、同じ上流証明が必要で、実際の圧縮処理・新しいFUSOU証明・
trusted setupの採否は未確認。[公式の生成構成](https://dev.risczero.com/api/2.0.0/recursion)
[公式の圧縮手順](https://dev.risczero.com/api/3.0/blockchain-integration/shrink-wrapping)

次の最小比較は、元のTLSN SHA-256コミットメントを変えず、反復キーを検査しやすくした
専用回路での比較とする。文字列入力が長いfixtureに加え、合成値で数値約11,000個・小さい
オブジェクト約2,300個・現行と同程度のキー反復を再現する。キーの候補番号は証明器からの
ヒントとしてのみ扱う。公開された辞書の一意性と、元の位置・元のバイト列・文字列のデコード結果が
その番号に対応することを検証し、同じオブジェクトでの重複と未知キーの処理を試験する。
フレーミング、opaque値の文法、型と階層、末尾も従来どおり検証する。
辞書方式で実際に速くなることは未測定。SHA-256 commitmentを維持できる小型回路候補として
Noir/Barretenbergは一次資料まで確認した。全サイズ回路の生成と検証は未実施。
[NoirのSHA-256 compression](https://noir-lang.org/docs/libraries/standard_library/cryptographic_primitives/hashes)
[AztecのUltraHonk検証手順](https://docs.aztec.network/developers/docs/tutorials/contract_tutorials/recursive_verification)

QuickSilverを使ってNotaryがその場で意味を検査し署名する案は、
Notaryで意味検査する専用回路が前提になる。現行TLSNはコミットメントの対話的検査を提供するが、
この意味述語は既製機能ではない。第三者が検査結果をNotaryの署名だけで受け入れる構成では、
今回の独立した意味証明とは保証が変わるため、採用条件に含めていない。
[TLSNotaryの対話型証明と用途](https://tlsnotary.org/docs/faq/)

## 反復キーの辞書照合と小型SHA-256証明の試作

2026-12-07 JST。前節の実応答の集計に基づき、169,500 B・2,332オブジェクト・52配列・
9,532キー・10,989数値・5文字列値を合成した。実ゲームの値やキー名は転記していない。
合成キーは反復16種類と予備の個別キーで、キーの総bytesは98,820、反復16種類は98,312 bytes。
実応答のキーbytes分布やエスケープ数を完全に再現したfixtureではない。

### 正規JSON検査と辞書版

候補worktreeのComplete parserのJSON部だけを実験crateへ抽出し、同じ入力に対する基準とした。
前回のserde試作には必須キーのエスケープ表記や根の末尾空白を許す違いがあった。
正規の契約では対象キーのエスケープ表記と末尾の余剰bytesを拒否する。
今回の比較はその条件、深さ・文字列長、opaque値の数値を含む構文を元実装から保持した。
プロトタイプの完全な形式証明や、HTTPヘッダーに関する正規parserとの全入力同値性は未確認。

| 同じ合成JSONのguest実行 | 元パーサー | 辞書版 |
|---|---:|---:|
| JSON検査のcycles | 10,185,799 | 3,912,527 |
| 入出力を含む実行区間 | 11 | 5 |

文字列辞書の番号は秘密witness内の非信頼ヒントで、各番号は元bytesと閉じ引用符が一致した場合に限り受理する。
未知キーとエスケープは元のデコーダーで検査し、辞書に同じデコード結果があれば同じ番号に正規化する。
オブジェクトごとの重複管理は辞書番号のbit集合と、辞書外のデコード済みキーを使う。
入力のヒント9,532 BはAPP側の試作入力で、送信やR2の容量には含めていない。
ネイティブ5/5で、正常fixtureの同一ID、番号不正、引用符境界、ヒント過不足、
エスケープと通常表記を混ぜた重複、辞書外キー、構文・型・階層・末尾を確認した。

同じ合成JSONをchunkedにして、939-byte非空POST／169,994-byte・18-chunk応答を実MPCで交換した。
公開に回す署名済みPresentationは1,171 Bで、非公開のHTTP bytesは載せていない。
4 MiB上限での最初の試行はMPC準備中に90秒で停止。試験の受信上限を合成応答長に合わせ、
単独で再実行したときは応答到達0.301秒、コミットメント生成27.066秒だった。
辞書版のHTTP framing・JSON・双方のSHA-256を含むguest実行は4,695,339 cycles／6区間。
別プロセスがPresentationから抽出した8項目と実行結果が一致し、辞書番号の改変、
公開側Presentation digestの不一致は拒否した。ここはexecutorの照合で、完成したZK receiptの生成ではない。
Worker POST、署名付きResult、R2入出力は未実装・未測定。
[ソースと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/README.md)

### Noir/BarretenbergのSHA単体証明

公式互換性表のNoir 1.0.0-beta.20／Barretenberg 5.0.0-nightly.20260324を固定。
旧チュートリアルの組み合わせは1ブロックでも `Length is too large` になり、計測には使用していない。
最終試験はNode 22.21.1、ローカルのWASM backendを1 thread、UltraHonkのZK設定で使用。
公開の検証パラメータを一時領域に取得した。ハッシュ初期状態からprivateのブロック列を処理し、
Node cryptoが別に計算したdigestを公開値として検証する。各正例の検証は通り、公開digestを改変すると拒否した。
[公式の版対応表](https://github.com/AztecProtocol/aztec-packages/blob/next/barretenberg/bbup/bb-versions.json)
[公式のSHA-256 compression仕様](https://noir-lang.org/docs/libraries/standard_library/cryptographic_primitives/hashes)

| SHA-256圧縮ブロック | 回路のゲート数 | proof本体 | 生成 | 固定VKで検証 |
|---:|---:|---:|---:|---:|
| 1 | 36,000 | 14,656 B | 3.57秒 | 23.8 ms |
| 16 | 66,385 | 14,656 B | 9.66秒 | 17.0 ms |
| 64 | 257,053 | 14,656 B | 24.65秒 | 17.5 ms |

公開digestは別途8フィールド。VKは3,680 Bで、計測前に対象回路から固定した。
表の検証は証明と固定VKの照合だけで、公開パラメータ準備・VK生成・Worker起動は含まない。
SHAパディングはホストが作り、このマイクロベンチマークはパディングやHTTP構文を回路内で証明していない。
実応答全体のproofサイズや時間を測った値ではない。

同じ送受信の `SHA-256(wire || 16-byte blinder)` にはSHA規定のパディングを含めて要求16、
応答2,657ブロックが必要。16〜64ブロックの増加率をこのまま延ばすと、ハッシュ部分だけで約1,060万ゲートとなる。
これはこの回路とバックエンドの規模の概算で、全サイズの実測値や下限ではない。
BLAKE3の既製APIも同版で64・256・1,024 Bまでは回路化できたが、4,096 Bは1,024 B上限により拒否された。
複数チャンクを、単に個別のハッシュへ置換するとNotaryが認証した全体BLAKE3と同じ主張にならない。
木とルートの結合を証明する専用実装の性能は未測定。

### 2026-12-08 再計測: UltraHonk single-thread baseline

固定依存を隔離した一時ディレクトリへ `npm ci --ignore-scripts` で導入し、
Node 22.21.1、Noir 1.0.0-beta.20、Barretenberg 5.0.0-nightly.20260324で
64-blockの既存SHA回路を再実行した。`PROVE=1 node sha-study.mjs 64` の
証明生成は21.528秒、proof 14,656 B、VK生成5.510秒、暗号検証20.5 ms、
回路生成と全処理を含むwallは31.21秒、最大RSSは1,529,636 KiBだった。
257,053 gates・dyadic 262,144で、公開digestを改変した試験も拒否した。
npm依存導入は7秒で、回路・鍵・proofの再利用可能な成果物をリポジトリには置いていない。

これは従来の64-block測定（24.65秒）を、今回の隔離環境で再確認した値である。
実サイズの一方向wireでもなく、HTTP/JSON・Presentation・別プロセス検証を含まない。
`prlimit --as=12 GiB` と25.7 GiBを付けた2回は、proof開始前のWASM module
instantiationで仮想アドレス空間の確保に失敗した（最大RSSは約80〜100 MiB）。
以後は`systemd-run --user --scope -p MemoryMax=12G`と90秒timeoutで
物理メモリとwallを制限した。続けて同じ64-block回路を`BACKEND=WasmWorker THREADS=8`
で測ると、proof生成5.638秒、VK生成2.065秒、検証122.0 ms、wall 11.04秒、
最大RSS 1,591,860 KiBだった。proofは同じ14,656 Bで、改変digestを拒否した。
single-threadの再測定に対しproof生成は73.8%短縮したが、小型回路の結果であり、
実サイズや2方向回路の比例性能は示さない。16 workersではproof 5.367秒、
VK 1.948秒、verify 122.8 ms、wall 10.81秒、最大RSS 1,647,416 KiBだった。
8 workers比でwall短縮は0.23秒にとどまり、RSSとCPU消費が増えたため、次の比較は
8 workersを使う。939/169,994-byteの二方向SHA回路を同じ12 GiB・120秒上限で
ふるい分ける。hash-onlyなので、通過しても意味検証候補としては未採用である。

Pinned `@aztec/bb.js`の明示的な`NativeUnixSocket` backendも小型回路で実行できた。
64 blocks・`THREADS=8`はproof 14,656 B、生成5.003秒、VK 0.808秒、検証5.38 ms、
wall 6.71秒、最大RSS 536,848 KiBだった。8-worker WASMよりproofは11.3%、
全wallは39.2%短く、RSSも小さく、改変digestを拒否した。
package subpath制限のためbinary pathを直接表示する補助コマンドは失敗したが、
fallbackを許さないNativeUnixSocket指定でproofまで成功し、native実体の使用を確認した。

同じ合成fixture形状を再生成する`fullwire-sha-study.mjs`も追加した。
939-byte要求、169,994-byte/18-chunk応答、方向別16-byte合成blinderから
計2,673 SHA-256 compression blocksを作り、8-worker・12 GiB cap・120秒timeoutで試した。
最初は圧縮されたNoir bytecodeをACIR size APIへ渡す試作側の誤りで停止したため、
既存benchmarkと同じgunzip処理へ修正して再実行した。修正後はNoir compileを通過したが、
Barretenberg WASMのACIR sizing中に`RuntimeError: unreachable`で20.57秒後に停止
（最大RSS 4,281,152 KiB）。gate count・proof・verifyは得られず、方式の合否を証明できなかった。
同じ2,673-block circuitをWASMで継続試行しない。小型回路の高速化はフルサイズに外挿せず、
次はNative backendの固定実行環境が利用できるか確認する。フルwire hashだけでも
このバックエンドでは停止しており、HTTP/JSON・Presentation結合を追加する段階に至っていない。
NativeUnixSocket・16 threadsの同じ試作は、`noir_wasm`の`compile`を120秒で完了せず
timeout終了した（最大RSS 4,918,376 KiB、proof生成・gate countなし）。
これはnative proverの速度測定ではなく、回路コンパイルが試験枠を使い切った結果である。
小型64-blockではnativeが有効だが、今回の固定版Node compilerで2,673-block circuitを
コンパイルできる証拠は得られなかった。コンパイラーや同じ回路を無制限に再実行しない。
別途、公式Nargo 1.0.0-beta.20 Linux x86-64 asset（17,940,472 B、
SHA-256 `a9ef4dbec118c691ad4a96edbfa8f9cd54b3f7954273f54de115726b696d8469`）を検証して
一時環境に導入した。`nargo compile --package fullwire_sha256`は同じ回路を0.66秒、
最大RSS 134,096 KiBでコンパイルし、625,282 Bのtarget JSONを生成した。
Node WASM compilerのtimeoutとは別の結果なので、次はこの固定Nargo outputを使って
witness生成・Native proof・独立検証までを同じ12 GiB・120秒枠で試す。

同じNargo target JSONを使ったproof試行では、native Barretenbergから
`Generated proof for circuit with 16 public inputs and 458 fields`まで進んだが、
120秒timeoutで後続処理を終了した。最大RSS 4,918,532 KiB。proof bytes・VK・
検証時間はログ前に停止したため未取得で、hash-onlyを含む経路全体が120秒内に
完了したとは扱わない。次の診断は各工程の時刻を出し、暗号検証まで一度だけ完了させる。

公式Nargo 1.0.0-beta.20で生成した同じtargetを使い、工程を分離して180秒上限で完走した。
合成939/169,994-byte wire、18 chunks、合計2,673 blocksのSHA-only回路は10,620,684 gates。
NativeUnixSocket・16 threadsの測定はcircuit sizing 12.953秒、witness 0.584秒、
proof生成99.276秒（14,656 B）、VK生成40.003秒（3,680 B）、暗号検証13.4 ms。
一時セットアップを含むwallは153.95秒、最大RSS 4,918,016 KiBだった。
同一processの検証は正例を受理し、公開digest改変を拒否した。
proof 14,656 Bは38,514 Bの圧縮Complete比較値より小さいが、これは2方向SHAのみで、
Notary Presentationとの結合、HTTP/JSON意味検証、別process／Worker、POST、Result、
R2保存を含まない。これらを満たす候補の容量・時間として数えない。
VK生成40.003秒と回路size確認はprofileごとの前処理に分離できるが、
proof生成だけで99.276秒を要し、今回の小型試作に意味検証を追加したend-to-end値は未達。
同じfull-size circuitを8 threadsでも測定すると、proof生成110.346秒、VK 44.912秒、
verify 16.0 ms、wall 169.86秒、最大RSS 4,918,284 KiBで、proofは同じ14,656 Bだった。
16 threadsに比べ生成は11.1%遅く、RSSは同等。以後の試作設定には16 threadsを使う。

### 採否

反復キーの最適化は有効。現行RISC Zero経路にそのまま足した場合の独立receiptと
今回のUltraHonkの実サイズ証明はいずれも未達。
次の比較は、既存のTLSNと同じSHA-256を維持し、SHA専用回路／命令を持つ別バックエンドで
両方向合計2,673ブロックの**ハッシュ単体を先に実測**する。
この境界で生成時間を満たさなければ、HTTP/JSON・Worker・Resultを接続する作業には進まない。
新しいコミットメント方式を検討する場合もNotary側の認証、元wireとの関係、既存proofとの分離から設計する。
今回のNoirの小型proofをSparse v4の成果物としては採用しない。

### 2026-12-08 第三者再計測と固定VKの比較

公式Nargoアーカイブを再取得して記録済みSHA-256に一致することを確認し、
Node 22.21.1・固定Barretenberg・NativeUnixSocket・16 threadsで
fullwire-sha-study.mjsを再実行した。10,620,684 gates、proof 14,656 B、
生成100.661秒、VK生成40.917秒、検証16.5 ms、全体155.90秒、
ピークRSS 4,916,952 KiB。正例は同一processで受理し公開digest改変を拒否。
元の99.276秒の報告と同じ桁で、120秒timeoutは試験枠の確認用。
VK生成も含む完走を再現するにはREADMEの診断用180秒を使う。

比較用の同じ回路・入力・ZK設定で、VK 3,680 Bを別プロセスで事前生成
（40.448秒）し、generateProofが通常渡す空VKを、低レベルcircuitProveの
verificationKeyへ渡す既知のVKに置き換えた。proofは14,656 Bのまま、
生成82.265秒、実行wall 83.93秒（VK生成を除外）。
元の回路ファイルのSHA-256は
be9cb54c540afcabfa9ef5ded77cc0c1f49c4bc0bb6d373ac846e2dd98171d40。
VKはb00364dbe1121a27e39cb8d0488fc9f9a9b67cb206cf6dc3c457a2f9e68a8。
witnessを受け取らない別プロセスは、固定したVKと合成wireから事前生成した公開digest
（16 field／512 B）で受理し、digestを変更すると拒否した。検証は61.1 ms。
比較は各1回。Noir/Barretenbergの記録済みバージョンを用い、製品に昇格させていない。

この回路はJoltの意味検証に使った入力とは長さ・チャンク数のみが同じで、JSONの中身は異なる。
回路が制約するのはホストが用意したSHA圧縮ブロックから公開digestに到達することと、
ブロックの個数。正規SHA padding、元wireの長さとの一致、HTTP/JSON、
署名済みPresentationとの結合は未検証。証明の14,656 Bに公開入力や
Presentationは含まない。別のKeep-Alive MPC試験36.31秒に今回のhash-only証明時間を
足した参考値は118.58秒で、同じrunの性能や意味検証・Worker込みの合格を示さない。
[固定版の空VKを使うprove経路](https://raw.githubusercontent.com/AztecProtocol/aztec-packages/v5.0.0-nightly.20260324/barretenberg/ts/src/barretenberg/backend.ts)

## 実サイズ2,673ブロックのSHA-256証明を比較

2026-12-07 JST。Ryzen 7 7700（8コア／16スレッド）でローカルCPUだけを使用。
実ゲームの値を含まない939 Bと169,994 Bの合成wireに16-byte blinderを方向別に追加した。
双方のゲストでSHA-256の標準パディングを行い、方向ごとに元の長さとdigestを公開する。
バイト列とblinderの合成規則を共通にして、公開出力72 Bが別のSHA-256実装および
二方式間で完全一致することを確認した。TLS署名・HTTP・JSON・Result・Workerはこの測定に含めない。

### 同一入力の実測

| ローカルCPUで実行 | ゲスト実行 | 証明生成 | コマンド全体 | ピークRSS | 証明の直列化サイズ |
|---|---:|---:|---:|---:|---:|
| SP1 6.10.0 Core | 60 ms | 67.40秒 | 94.33秒 | 13,343,272 KiB | 2,835,775 B |
| RISC Zero 3.1.0 Composite | 約20 ms | 区間分離なし | 67.30秒 | 4,790,728 KiB | 268,382 B |

SP1はCPU初期化24.45秒、ELFの鍵準備2.20秒。生成設定はRayon 12 threads・Core worker 2、
Core queue 2。RISC ZeroもRayon 12 threadsでDev Modeとリモートproverを無効化。
ゲスト実行と証明生成は個別の単発計測で、同一条件のP95は未測定。
SP1では `SHA_EXTEND` と `SHA_COMPRESS` が各2,673回で、実行命令数1,476,084。
55/56-byteのパディング境界相当を含む2方向では合計3ブロックで、合成小型の33ブロックも
native digestと一致した。RISC Zeroは実サイズで207,664 user cycles、1区間。
異なるVMの命令数とサイクル数を速度比には換算していない。

両証明は、元のwitnessを持たない別プロセスに証明と期待公開値を入力して受理し、digestを1 bit変えると暗号検証で拒否した。
SP1 Light検証は検証処理88 ms、ELFからの鍵準備等を含む別プロセス全体2.65秒、
ピーク606,968 KiB。RISC Zeroのreceipt検証は約16.3 ms。
どちらも既存Workerの実行時間やメモリを示さない。
サイズは生のproof packageで、JSON化、Notary Presentation、結果署名、保存付随データを含まない。
[試作ソースと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/sha-backends/README.md)

### SP1圧縮とプライバシー

SHA専用命令の作業配列を各ブロックで初期化せず、1方向につき一度確保した。
専用命令が後半の48語を毎回全部上書きすることを固定ソースで確認した。
両commitmentと専用命令の回数を維持したまま、SP1のゲスト実行命令数は
1,476,084から1,022,223（約30.7%減）、実行は50 msとなった。

この最適化版で2,673ブロックをCompressedモードで生成した。初期化24.94秒、鍵準備2.21秒、
証明生成120.36秒、コマンド全体147.92秒、ピーク16,017,908 KiB。証明の直列化サイズは
1,272,641 B。別プロセスのLight検証は36 msで、Core／RISC Zeroと同じ72 Bを確認し、
digest改変は拒否した。圧縮段だけの時間は測っていない。

公式セキュリティモデルではSP1の個々のSTARKにゼロ知識性がなく、Core／Compressedは
実ゲームの本文を扱う公開証明として採用しない。Groth16／PLONKは別の秘匿段であり、
時間・メモリ・セットアップの評価が必要。
SDK 6.10.0の回路ID v6.1.0に対応する公開Groth16アーカイブを1-byte範囲取得し、
総長6,211,807,514 Bを確認した。全体の取得・展開、Docker／ネイティブのwrap実行、
Groth16の証明生成は未実施。試験に用いたCoreとCompressedの入力は合成のみ。
[SP1公式セキュリティモデル](https://docs.succinct.xyz/docs/sp1/security/security-model)
[SP1公式の証明形式](https://docs.succinct.xyz/docs/sp1/generating-proofs/proof-types)
[SP1公式ハードウェア条件](https://docs.succinct.xyz/docs/sp1/getting-started/hardware-requirements)

### 採否と次の比較条件

過去の環境では `FUSOU_TLSN_EXCHANGE_TIMEOUT_MS=120000` がURL一致から
Proof・Worker検証・Result配送までの同じ絶対期限。前回の同サイズ相当の合成MPCでは
コミットメント生成だけで約27秒を要した。MPCとSHA単体を独立に測った値を足して
統合時間の実測にはしない。現行CPUで残りのHTTP／JSON／秘匿段／配信用処理までを
収めた方式は確認できていない。RISC Zero Compositeのサイズも圧縮Complete比較値
（POST 33,722 B、R2 55,075 B）を、証明だけですでに上回る。

既存APPにどちらのproofも組み込まない。次はハッシュ・JSONの両方を含めた
生成方式を比較する前に、公開可能な最終形式までを実サイズSHAだけで量る。
SP1を再評価する場合はCoreだけで採否を決めず、プライバシーを満たす
wrapの全経路を同じCPUか採用対象のGPUで測る。別のCPU方式も、証明形式の
秘匿性と公開に必要な最小サイズを先に確認する。

SP1 SDK 6.10.0と回路ID v6.1.0、公式ゲスト用Rust `succinct-1.96.0-64bit-v3`、
ホストRust/Cargo 1.98.1、Protobuf 33.4を使用。コンパイラとProtobufのチェックサム、
offline buildと入力・verifyの入口は試作READMEに記録した。実ゲームへの接続・配備・設定変更はなし。

## Groth16での小型化とCPU時間の実測

2026-12-07 JST。同じRyzen 7 7700で、前節の939 Bの要求と169,994 Bの応答を
対象にしたRISC Zero SHA証明を最後まで小型化した。合成wireとblinderだけを使い、
実ゲームへの接続は行っていない。

| 同一の実サイズSHA証明 | コマンド実時間 | 出力サイズ |
|---|---:|---:|
| SHA → Composite（前節） | 67.30 秒 | 268,382 B |
| Composite → Succinct | 11.57 秒 | 223,370 B |
| Succinct → Groth16 | 55.23 秒 | 641 B |
| Groth16から検証に必要なsealだけを抽出 | 未計測 | 256 B |

前3段の個別計測の和は134.10秒。同一の元proofを使ったが、APPでの一連の経過時間や
繰り返しのP95ではない。HTTP／JSONの意味検証、TLSNのMPC、Worker、Resultは
この134.10秒に含まれない。過去のAPP試験で使った120秒を、同CPUではSHAと
Groth16の経路だけで超えている。最終段のDocker実行は13.18秒で、残りの約42秒は
SDK側の再帰証明と入出力等を含む。Dockerメモリはサンプルで最大7.49 GiB。
同段のホスト側ピークRSSは1,441,012 KiBで、Dockerの値とは別に計測した。

両方の試験で、RISC Zero SDK 3.1.0と `risc0-groth16` 3.0.6を固定した。使用した
コンテナは改訂済みセットアップ `v2026-10-20.1` に対応する公式linux/amd64イメージの
exact digest `sha256:49093ed164b82aca9305dd80e4a6eb996bd443201ac7bd50b52909b2761ef583`。
初回取得は265.56秒、manifest上の圧縮レイヤー合計は2,465,553,712 Bで、
いずれも1証明あたりの値から除外した。変換時は `--network none`、非root、
読み取り専用のコンテナrootと専用の一時ステージで実行した。イメージへ渡したのは
再帰証明由来の変換入力。元のHTTP本文やblinderはホストで処理した。
検証パラメータfingerprintは
`e71e6620a834f4d8dc1998476b865a9a6437a14474f9442cf8664f9ec22a5eee`。
この試験は上記のバージョンと公開セットアップを信頼して検証した。
[RISC Zeroのwrapガイド](https://dev.risczero.com/api/3.0/blockchain-integration/shrink-wrapping)
[セットアップ改訂に関する公式告知](https://github.com/risc0/risc0/security/advisories/GHSA-g6qg-9j8p-7j87)

### 独立検証と送信形式

- 実サイズSHAの標準receiptは72 Bの公開値を含む641 B。元wireを持たない別プロセスが、
  固定Image IDと別実装で計算した公開値を使って約3.2 msで検証した。Image ID、
  journal、seal、検証パラメータの変更をそれぞれ拒否した。
- 同じ標準receiptを専用WASMに埋め込んだNode 22.21.1の試験も成功し、改変journalを
  拒否した。モジュールは1,772,807 B、検証後の線形メモリは2,031,616 B。
  3回の実行で初回verify 20〜36 ms、各warm 5回の中央値9〜20 ms。
  このモジュール計測はCloudflare Worker本体のサイズやCPU時間を含まない。
- 939 BのPOSTと1,024 Bの合成応答を扱った既存の実MPC意味証明も同じセットアップで
  変換した。約54.63秒で1,915 Bの標準receipt（公開journal 709 B）。
  別プロセスで約3.0 msで検証し、上記と同じ4個の改変を拒否した。
  同じ接続の1,170 BのTLSN Presentationとの合計は3,085 B。
  2ファイルをbase64url JSON化すると4,146 B、gzipでは2,524 B。
- 固定Image ID、検証器のパラメータ、独立に組み立てた公開journalを使い、256 Bのseal
  から標準SDKのreceiptを再構成して検証できた。実サイズSHAと小型意味証明の両方で
  成功した。小型意味証明では、公開member IDの変更、別の有効なSHA専用sealの差替えを拒否した。
  小型fixtureで `presentation`、`seal`、`member_id` のみを送る試験用JSONは
  1,954 B、gzipでは1,333 B。公開journalの残りの値は、受信側が検証した
  Presentationと固定profileから再構成する前提。Session／device proof・Resultは
  サイズに含めていない。この試験用JSONは製品のPOSTスキーマではない。

### 判断と検証の残り

小型の秘匿proofと独立照合は成立した。将来のWorker送信でSDKのreceipt全体や
HTTP本文を含める必要はない。実サイズで成立したのはSHAの結び付きまで。
実サイズの構造を持つ応答で正しいJSON・対象キーの一意性・必要な値を同時に証明し、
同じ署名済みTLSN Presentationで外部検証する試験は未達。
次の性能比較では、元のwire→コミットメント→意味証明→最終sealまでを一度に計測する。
過去の圧縮Complete POST 33,722 B、R2 55,075 Bと比較する際は、
新しい正例をWorkerで受け、署名済みResultと独立検証用にすべて残すbytesを計上する。
ゲストの高速化と合わせて、再帰変換の時間も測定対象にする。

保存した試作ソースからRust 1.98.1のnative／WASMをそれぞれlocked、offlineで再ビルドし、
正例・改変拒否・送信サイズを再確認した。
実APP、WorkerのPOST、Queue／DO／R2、Result、accepted Evidenceは未検証。
Complete v2／Sparse v3、Stage A/B/C、Production acceptanceは変更していない。
[試作ソースと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/groth16-wrap/README.md)

## 実サイズの意味証明とローカルWorker保存

2026-12-07 JST。実HTTP応答の集計を再現した合成169,500 BのJSONを、
939 BのPOSTと169,994 B・18チャンクの応答で交換した試験を使用。
別プロセスが、同じMPC接続のNotary署名付き1,171 B Presentationから、
両方向の全領域SHA-256コミットメント、TLSで認証済みのDNS名と長さを確認した。
公開データにHTTP本文やblinderを含めていない。
固定guestは元wireからframing・JSON構文・対象キーの一意性・member IDを確認する。
JSONは現在のComplete parser由来の構文・意味規則。HTTP部は既存の試作用の制限付き実装で、
Production契約全体の同値性を確認したものではない。

| 同じ合成入力 | サイズ | CPU wall clock |
|---|---:|---:|
| Composite生成 | 1,676,474 B | 654.44 秒 |
| Composite → Succinct | 224,632 B | 110.02 秒 |
| Succinct → Groth16 | 1,903 B（公開journal 703 B） | 57.51 秒 |
| sealのみ | 256 B | 上記から抽出 |

個別実行の合計は821.97秒。実行から証明生成を含む3段の合計で、前回のMPCや
今回のWorker処理は含まない。CPU／RISC Zero／trusted setupは前節と同じ。
Composite生成のピークRSSは9,624,772 KiB。wrapはDocker内14.12秒、
サンプルしたコンテナメモリの最大7.51 GiB。
最終receiptの独立ネイティブ検証は3.18 msで、別Image ID、journal・seal・
公開検証パラメータの改変を拒否した。

### ローカルworkerdとR2

専用試作endpointで、受信したJSONのPresentation・seal・member IDを
単一のWASM moduleで検証した。WASMは固定CAとNotary公開鍵を照合し、
元のHTTP本文を受け取らず、署名済み情報だけから公開journalを組み直す。
HTTP 200の試験用署名Resultは受信した正規JSONのSHA-256を含む。
Nodeから一時R2の2ファイルを読み戻し、exact bytes、Ed25519署名、
TLSN Presentation＋意味証明の再検証に成功した。
member ID・Presentation・sealの改変、別の有効なsealへの差し替え、
JSONの重複フィールド、入力上限超過の計6件を拒否し、R2には1件も書き込まなかった。

| 合成試験の容量 | bytes |
|---|---:|
| Worker POST本文 | 1,956 |
| 同じPOST本文のgzip比較（送信には未使用） | 1,338 |
| R2に保存した検証入力 | 1,956 |
| R2に保存した試験用署名Result | 236 |
| R2 2オブジェクトの実測合計 | 2,192 |

Node 22.21.1、Miniflare 5.20260918.0-alpha、workerd compatibility date
2026-09-25。初回の完全な正例は約29.51 ms、相対パス構成からWASMを再ビルドした
再実行は約22.15 ms。先行した拒否ケースの後に測ったローカル処理時間。
WASM実体はビルド構成により2,378,346 Bまたは2,379,383 Bで、毎回のPOSTやR2保存に
含めない。本番のSession、grant、DO／Queue、Consume Receipt、Result v4、
オフライン受理用の本番trust snapshotは試験していない。
過去の圧縮Complete POST 33,722 B／R2 55,075 Bは参照値。試験用Resultと
本番Resultは契約が異なるため、今回の値を本番の請求量として推計しない。

### 高速化の採否

辞書キー＋1〜3桁の非負整数の組を元bytesに照合する処理をまとめた。
キー全文・閉じ引用符・コロン・数値構文・直後の区切りを確認する。
通常経路と同じ深さ制限と重複集合を使い、早道の条件を満たさない値は正規パーサーに渡す。
ネイティブ差分テスト5/5。0から1099までを2種類の区切りで比較し、
短い整数と他の数値構文、重複・エスケープ、誤ったキー番号、深さ制限も確認した。
同じ公開値でguest executeが4,695,339 cycles／6区間から3,109,336 cycles／4区間に下がった
（33.8%減）。この版の暗号証明の生成時間は、executorの測定値から換算しない。

容量と独立検証は、合成の実サイズ入力で成立した。現在のCPU経路の生成時間は
従来の実APP試験の120秒に収まらず、通常運用への有効化は保留する。
同じSHA-256への結び付きと本文の非公開を維持した生成方式を比較する。
APPへの接続、既存Complete v2／Sparse v3、Stage A/B/C・Production acceptanceは変更なし。
[試作コードと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/structured/README.md)

## 同じTLSコミットメントを維持するJoltのCPU比較

Jolt `1b8767289fccc58eb34fc0787c06077e80158817`、Rust 1.99.1、
CPU x86-64の `ci` profile、Rayon 12、SDK `zk` featureを使用。
原文とblinderを `UntrustedAdvice` に置き、外部へ送らずハッシュを証明した。
実サイズの意味証明では辞書＋短い整数を使うパーサーでHTTP framing、JSON構文・キーの一意性・
member IDを検査した。検証側の期待値は、別プロセスが署名済みTLSN Presentationと
合成fixtureから確定した値を使用。プログラムと検証器の設定を固定した。
原文やblinderを読まない別プロセスで証明を受理し、SHA単体ではdigestの改変、
意味証明ではmember IDとPresentation digestの改変をそれぞれ拒否した。

| 合成ベンチ | 準備込みwall | prover | proof | gzip proof | ネイティブverify | ピークRSS |
|---|---:|---:|---:|---:|---:|---:|
| 同一SHA-256入力 | 42.73 秒 | 33.20 秒 | 91,941 B | 89,841 B | 129.56 ms | 1,576,552 KiB |
| 実サイズの意味証明 | 56.17 秒 | 48.62 秒 | 92,477 B | 90,389 B | 132.31 ms | 2,534,108 KiB |

準備はゲストのロード・検証器の初期化を含み、ホストcrateのビルドは含まない。
SHA単体はローカルDory設定の初回生成、意味証明は同じ設定キャッシュを使った測定。
実サイズの意味証明の合成Presentationとのバイナリ小計は93,648 B、
試験用のbase64url JSONは124,918 B、gzipでも91,887 B。
既測の圧縮Complete POST 33,722 Bより大きい。
Joltの結果はCPU生成時間を短縮できる根拠。本文を出さない小型のWorker／R2運用形式には
まだ届いていない。WorkerとAPPにこの形式は接続していない。上流のalpha指定も継続。
[固定ソース](https://github.com/a16z/jolt/tree/1b8767289fccc58eb34fc0787c06077e80158817)
[試作コードと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/README.md)

## OpenVMとコミットメント方式を変える候補

### OpenVM v2.1.0

公式のLinux CPU CLI（`05f3b73`）とnightly-2026-02-28を使用。
同じ合成入力を新しいguestで実行し、固定した元wireと両方向の長さ・SHA-256から
別実装で計算した公開digestと一致した。構造付き入力の公開digestにはmember ID、
Presentation digestとAttestation IDも含めた。別プロセスのアプリケーションproof
検証は実行ファイルの固定commitで成功し、別のcommitを拒否した。
CLIには期待する公開出力digestの指定がないため、公開出力一致はexecutorで照合した。

| 合成ベンチ | App STARK生成 | App STARKサイズ | ピークRSS |
|---|---:|---:|---:|
| 実サイズSHA単体 | 38.55 秒 | 616,129 B | 7,628,464 KiB |
| 実サイズの意味証明 | 191.88 秒 | 4,033,405 B | 7,357,708 KiB |

意味証明の初回は仮想メモリ18,500,000 KiBの試験上限で4 GiBの追加確保に失敗
（46.97秒、receipt未生成）。segmentationの上限を7 GiBから2 GiBへ下げて再実行し、
上表の成功を得た。環境の物理メモリ枯渇と同じ扱いにはしない。
App STARKを配信できる秘匿形式とは扱わない。
最終Halo2の公開proving key単体はHTTPS rangeの応答で10,216,476,562 B、
k=24の公開SRS単体は2,147,483,908 Bと確認した。
現CPUの意味証明が小型化の前に120秒を超えたため、proving keyの途中取得を停止し、
自分の一時ファイルを削除した。Halo2生成時間・最終サイズ・Worker検証は未測定。
[公式OpenVM v2.1.0](https://github.com/openvm-org/openvm/releases/tag/v2.1.0)
[公式Proof生成手順](https://docs.openvm.dev/book/writing-apps/generating-proofs/)
[試作コードと再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/openvm-cpu/README.md)

### Artemis・LegoSNARKの適用境界

著者の公開実装 `03895a1f2c7943f1c2058da36f7b43141e30df88` を確認し、
固定依存でcommitmentライブラリの6テストに成功した。
全サイズのwireを31 Bずつ詰める場合に相当する5,515要素（1要素のmask込み）の
乱数ベクトルで、公開実装のIPAを測定した。5回の中央値はcommit 7.03 ms、
open 102.89 ms、verify 12.09 ms、opening 928 B。これは外部commitmentの1部品で、
JSON意味証明、TLSN、Notary署名、Workerの処理を含まない。

著者のTLSNotary向け比較は、元データに対する別形式の外部commitmentが
すでに存在することを前提にする。FUSOUがpinしているalpha.15のMPCで発行できる
証明はSHA-256、該当feature付きBLAKE3／Keccak-256のコミットメント。
実装では `prove_plaintext`／`verify_plaintext` が元TLSの認証済み参照を確定し、
`transcript_internal/commit/hash.rs` はその3方式以外を拒否する。
application側で新しいcommitmentを作って現行Notary署名と並べても、
双方が同じ非開示wireを表すことは確定できない。

この方式の次の試作には、1回のMPCで認証した秘密の送受信bytesを、
情報を公開せず新commitmentに結び付ける手段が必要。
方向・範囲・長さ・packの規則・パラメータ・profileを署名対象に含め、
境界・順序・別接続・正しいハッシュと間違った外部commitmentの組み合わせを拒否する。
その成功後に、既存の厳密なHTTP／JSON述語を独立証明し、固定したworker verifierで
Session・Notary受付・証明・Resultを1つの信頼契約に結ぶ。
著者のBarretenberg Artemisの行はコスト見積もり、LegoSNARKは回路別setupが必要で、
著者のProveKit instantiationにも未証明の仮定がある。今回採用できる実装は確認できていない。
[論文 v3](https://arxiv.org/abs/2409.12055v3)
[著者の検証範囲・ソース](https://github.com/pps-lab/artemis/tree/03895a1f2c7943f1c2058da36f7b43141e30df88/tlsn-bench)

## Joltの新規MPC接続・Worker・R2での再検証

2026-12-08 JST。939 Bの要求と169,994 Bの応答を送る合成接続を新規に2回確立し、
それぞれの署名付きPresentationに対する意味証明を生成した。受信上限は1回目を
fixtureの長さ、2回目をあらかじめ定めた256 KiBとした。プログラムは前節のJoltの
構造化guest、SDKのzk feature、同じLinux／Ryzen 7 7700。検証設定はwitnessを
読み込まない別コマンドで再生成し、以前の設定とexact bytesを照合した。固定設定の
SHA-256は 22c2fc515019692e5a45d10576886da8d5ffb1c92e766c05ad49a19747deff2f。

専用Workerが長さ付きバイナリPOSTから、アプリケーションデータを開示していない
Presentation、proof、主張したmember IDだけを受領する。Notary署名・CA・TLSのDNS名と、
両方向について正確に1個のSHA-256全範囲コミットメントを独立に検証し、その値・長さ・
Presentation digest・Attestation IDからJoltの公開文を組み立てる。JSON検査と元wireの
ハッシュの一致が成立したときだけ、入力digestに結び付く試験用署名Resultを作る。

| 項目 | 受信上限 169,994 B | 受信上限 256 KiB |
| --- | ---: | ---: |
| MPC実行のwall | 41.89 秒 | 20.34 秒 |
| MPCプロセスのピークRSS | 10,420,380 KiB | 10,380,116 KiB |
| Jolt準備＋証明のwall | 63.17 秒 | 56.99 秒 |
| JoltプロセスのピークRSS | 2,534,240 KiB | 2,534,440 KiB |
| バイナリPOST | 93,663 B | 93,664 B |
| 同じPOSTをgzipした比較値 | 91,322 B | 91,323 B |
| R2検証入力＋試験用署名Result | 93,897 B | 93,898 B |
| 正例POSTの応答wall、各4回 | 587〜627 ms | 594〜632 ms |

256 KiBの表の箇所別計測を足すと約78.0秒。既存試験で使った120秒の内側に入る
合成結果は得られた。APPの実測や運用上の保証ではない。実APPは現在4 MiBの受信上限で
MPCを構成する。4 MiBを使用した過去の合成試行は90秒の別制限で停止しており、
上の時間を現行経路に当てはめられない。今回の2つのMPC時間の差から受信上限と速度の
因果関係を推定しない。256 KiBで別に繰り返した合成MPCは20.31秒だった。

proofは両方92,477 B、検証設定は1回の配備に固定する1,088,981 B。R2に1回分として
入るのは表の2原本だけ。Workerは同一programの別接続の有効proof、member ID改変、
Presentation改変、proof改変、余剰bytes、上限超過を拒否し、その時点でR2は空。
同じ正例の再実行でも保存オブジェクトは2件で、読み戻した入力のexact bytes、
入力digest、署名、証明をWorker外で再照合した。この重複試験はQueue leaseや
Session消費の検証を含まない。公開設定を一度だけ読み込む版のJolt WASMは
4,400,854 B、TLSN確認のWASMは717,205 B、検証後のJolt線形メモリは30,408,704 B。
計測はローカルMiniflareのwall timeで、Cloudflare上のCPUやコストは未計測。
[Cloudflare WorkersのCPU・メモリ上限](https://developers.cloudflare.com/workers/platform/limits/)

### 同一合成wireでの容量比較

256 KiBの別再試行で、同じ元wireの全開示Presentationも同一Attestationから組み立て、
認証済みの両方向bytesを読み戻して一致を確認した。これを既存の形式に合わせた
presentation_base64フィールドだけのJSONにすると229,733 B、gzipは38,514 B。
全開示Presentation単体は172,280 B、gzipは24,650 B。これらは合成fixtureの
比較値で、Productionの端末証明やResultは含まない。JoltのバイナリPOSTは非圧縮の
比較より59.2%小さく、gzip同士では2.37倍。過去の実ゲームComplete圧縮POST
33,722 B、R2の2原本55,075 Bという別の参照値も引き続き下回らない。
圧縮Completeの本文開示範囲は変わらない。

92,477 Bの内訳はDoryの開示証明39,573 B、BlindFoldのclaims 24,400 B、
主コミットメント16,644 B、stages 11,449 Bなど。DoryのGT要素は計135個だった。
仮に各要素を384 Bから192 Bに符号化し、他のフィールドを維持してもproofだけで
66,557 B。これは要素数からの概算で、torus符号化の実装や合格結果ではない。
したがって、現在のproofにgzipを加えたりDoryの要素表現だけを替えたりする方法を、
圧縮Completeより小さくする解決策には採らない。
[固定したJoltソース](https://github.com/a16z/jolt/tree/1b8767289fccc58eb34fc0787c06077e80158817)
[Doryの証明構成](https://jolt.a16zcrypto.com/how/dory.html)

### HTTP境界の回帰と修正後の再検証

試作guestは以前、正規Verifierが拒否する129ヘッダーと、試作独自の16 KiBの
上限を終端CRLF込みで越える入力を受理していた。両方向のヘッダーを128件までに
制限し、16 KiBの長さに終端を含めた。同じ3回帰は修正前3件失敗、修正後3/3成功。
これは試作の修正で、gzip、chunked要求、正規パーサーが許すHTTPヘッダーの全入力を
扱う証明になったわけではない。

修正したguestの設定をwitnessなしで再生成してから、前節の256 KiB接続の
署名済みPresentationとwitnessを使い再証明した。準備＋証明は64.61秒、
proofは92,477 B。ローカルWorkerのPOSTは93,664 B、R2は93,898 B、
各4回の正例応答wallは616〜644 ms。旧guestの証明を含む6件は保存前に拒否した。
R2から読み戻した両原本を外部から再検証した。元のMPCと修正後の生成・Workerの
個別計測を足した値は約85.6秒。修正後の固定guest設定のSHA-256は
6f9d28b5d9b3f6f5cfa8da60af5b357bd318a82d9d4595db3b64332afe54b133。

### OriginのKeep-Alive

ブラウザーとProxyの接続再利用と、証明用TLS接続の終了は別の区間。
既存Proxyは証明用の上流要求にだけ Connection: close を付ける。
originがヘッダーを尊重せず、完全なchunked応答を送ったあとも接続を維持する
合成試験で、既定の遅延復号では平文が先に到達しなかった。5秒でoriginが待機を
打ち切って接続を落とした後、APP側のtransportの読み取りが進んだ。
HTTP framing自体はlengthまたは終端チャンクで完了を検出できる。
[A/Bテストの再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/README.md#keep-the-synthetic-origin-open)

1,024 Bの応答をオンライン復号すると、originの切断前に平文を受け取れた。
ただし切断処理は別に停止した。試作ログで、ローカルstream終了は到達し、
TLS close_notifyの暗号化はキューに入ったが、送信側のTLS bytesは出ていなかった。
終了通知をキューに入れた直後にMPC側を進めると、クライアント始動で相手が
切断を認識し、同じ1 KiBケースはMPC・認証済みwire・署名済みPresentationまで成功。
originは新しい要求を受信せず、合成HTTP応答が送られたのは1回。

169,994 B応答のオンライン復号は、既存stream上限10,240ではMPC前処理が
TooManyStreamsで停止した。これは要求の送信前。ローカルのコピーの両参加者に
32,768 streamsと8 GiBの論理受信windowを設定し、オンライン192 KiB・24 records、
応答全体の上限256 KiBで再試行したところ、originが接続を維持したままHTTP応答を
読み終え、自分からTLSを閉じられた。応答取得は11.220秒、MPC全体は36.31秒、
ピークRSSは14,431,020 KiB。上限を拡げた専用試験の値で、現行Notaryが許可する
MPC条件でも配備値でもない。大きな設定をそのまま採用する判断はしていない。

同じKeep-Alive接続の署名を別プロセスが検証し、HTTP境界修正後の固定guestで
Jolt proofを生成した。準備込み59.77秒、92,477 B。ローカルWorkerへ
93,662 Bを送信し、応答wallは606〜644 ms、R2の2原本は計93,896 Bだった。
別の有効な証明を含む6件を保存前に拒否。正例の読み戻しと独立検証も成功した。
MPC・proof・最初のWorker正例の個別計測の和は約96.7秒。
実APPの絶対期限内に通ること、長時間連続実行の容量と遅延は未確認。

### 採用判断

Jolt経路は元データを送らず、時間内の独立照合を目指すローカル実装候補として残す。
強い小型化ではGroth16の合成結果が2,192 Bを達成し、同CPUの生成は821.97秒だった。
両方の条件を満たすProduction経路は未確定。Joltの固定revは上流でalphaであり、本番の
受理経路へ接続しない。試作のHTTP実装は正規Verifierより狭い機能を選んでいるため、
全入力で意味検証が一致するかも確認が必要。
256 KiBの上限は独立試験の値で、現行4 MiBを置き換えてよいことは確認していない。
受信上限を新profileに設定する場合は、越えた要求を同じoriginに再送せず、ゲーム応答と
候補状態の扱いを明示して検証する。今後の実用の合格には、共有HTTP／JSON検証の一致、
信頼するproof実装の版、連続したワークロードでの生成時間・メモリ、Session・Queue・
Result・R2の契約、既存上限を含めた運用条件の実測が必要。

守るべき保証は、Notaryが署名した元TLSトランスクリプトへの結び付き、JSONの一意性、
秘密のwire bytesの非開示、第三者の独立再検証。別のコミットメントを選ぶ場合もこの
保証を継承する。現行Complete v2／Sparse v3、APP、正式Result、Stage A/B/C、
Production acceptanceは今回更新していない。
[Worker試作ソース・再実行手順](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/README.md)

## UltraHonk固定VKの合成require_info profile試作 — 2026-12-08

既存のJolt合成TLSN fixture（要求939 B、応答169,994 B、18 chunks、非空POST、
JSON本文169,500 B、合成member ID `12345678`）を使い、固定テンプレートprofileの
Noir circuitを試作した。要求・応答のwireとHTTP/JSON構造はテンプレート定数として回路に
埋め込み、応答の8桁IDとTLSN blinderだけをprivate witnessにする。SHA-256のcanonical
paddingも回路生成時に固定し、外部padding witnessは取らない。元wireとIDを別に受け取る
方式ではないが、これは当該合成template以外を一般JSONとして検査するprofileではない。

比較した最初の回路は元wireをprivate入力にし、42,732個のword比較でテンプレートを固定した。
Noir compileは3.14秒、最大RSS 543,008 KiBで完了したが、`MemoryMax=11G`、
swapなしの固定VK準備はsystemd cgroupの`oom-kill`で失敗し、VKは生成されなかった。
原因を切り分けるため、固定wireをsource内定数としてSHAに直接入れる方式に変更した。
改訂回路はsource 668,643 B、private wire 0 B、private blinder 32 B、ID digits 8 B。
Nargo compileは0.52秒・最大RSS 167,984 KiB。ACIR gate sizingは10,548,832 gates、
12.762秒で完了したが、その後の固定VK生成も`MemoryMax=11G`で`oom-kill`になった。
gate sizing後にVK生成を開始したログを確認しており、proof／witness／別プロセス検証／
Worker／R2は未実施。OOM時の正確なピークRSSは取得できていない。

同じ改訂回路を8 threads、`MemoryMax=15G`、swapなし、360秒timeoutで再実行すると、
gate sizing 12.718秒、固定VK生成35.006秒、VK 3,680 Bで完了した。VK SHA-256は
`f67b8dee1e7b6c6c20b0c94fa1642f41fff3a1bfc42785ac4054da24f3aa3440`で、
この値をprover／verifier双方のローカルpinに設定した。`/usr/bin/time -v`の最大RSS
88,948 KiBはNode親プロセスだけを示し、NativeUnixSocket backendのピーク値とは
みなさない。systemd scope終了後に`MemoryPeak`が保持されず、正確なkeygen peak RSSは未測定。
同じ署名Presentationからのpositive witnessと、ID／ID digits／要求長／要求wire・commitment／
blinder／chunk framing／重複target key／不正JSON root／status改変の9件をNoir executionで
確認し、全改変を拒否した。witness positive＋negative計測は0.74秒、最大RSS335,956 KiB。
これはproof生成・独立検証を含まない。

最初の全proof試行は16 threads、`MemoryMax=15G`、swapなし、240秒timeoutで
systemd cgroupの`oom-kill`となり、proof／public-input artifactは生成されなかった。
このrunには段階ログがなく、witness後のどこで停止したかは特定できない。positive witnessは
単独runで成功済みなので、次は段階ログを有効にして8 threads・16 GiB上限で一度再試行し、
証明生成と実測ピークを切り分ける。

段階ログを加えた8-thread／16-GiB runは成功した。固定鍵を使うproof生成は69.482秒、
positive witness生成は224.96 ms、proofは14,656 B、public inputは1,024 B。
別の署名済みPresentation（同一request／response wire、異なるblinder、両方向commitment、
Presentation digest、Attestation ID）でも再実行し、proof生成70.896秒、同じ14,656 Bだった。
両方を固定鍵・署名済みPresentationを使う別Node processで検証し、positive verifyは
61.447 ms／60.974 ms、異なる接続のproofを現在のPresentationに付け替えた検証も拒否した。
Nodeの`Wasm` backendでも別process verify 25.177 ms／24.397 msとなり、改変member、
commitment、proofと他接続proofを拒否した。WASM verifierのprocess全体は2.18／2.50秒、
最大RSSは593,640／595,860 KiBだった（これはCloudflare Worker内の実測ではない）。

proof中にsystemd cgroupの`MemoryPeak`を読み、両runで約13.57 GiB（16 GiB cap）を観測した。
scope終了後はpeakが保持されないため、これは実行中のsampleで、終了時の厳密なpeakとは
断定しない。`/usr/bin/time -v`が出すNode親processのRSS（約236 MiB）はnative backendを
含まない。両runともproof・public-input・Presentationの合計は16,850 Bだが、これは
POST packetでもR2 totalでもなく、Result／metadata／envelopeを含まない。
この計測は保存済みfixtureからproof開始で、MPC／Notary・Worker POST・Result署名・R2を
含まないため、120秒の製品acceptanceを満たしたとは判定しない。

再実行の入口は`dictionary/fixture.py`で合成本文を生成し、
`dictionary/noir/build-jolt-profile-circuit.mjs BODY_JSON CIRCUIT_DIR`で回路を生成、
`nargo compile --package require_info_profile`でcompileする。
固定版Node/Noir/Barretenbergと署名済み合成Presentationを用意した後、
`jolt-profile-study.mjs prepare`を実行する。直近は
`systemd-run --user --scope -p MemoryMax=11G -p MemorySwapMax=0 -- /usr/bin/time -v timeout -k 5s 360s ... prepare`
で11 GiB OOMを再現し、15 GiB／8 threadsでは成功した。固定鍵を用いた
`jolt-profile-study.mjs prove`は16 threads／15 GiBでOOMになり、段階ログ付きの8 threads／
16 GiBで2回完了した。次は別接続proof拒否とWASM verifierを維持したまま、局所Worker／R2
試験へ進める。ただしこのprofileは正規JSON parserではないため、Worker測定を製品候補の
acceptanceに読み替えない。一般化によりgate・時間・メモリ目標を超える場合は超過量を記録し、
改良可能な制約を一つずつ試す。同条件の11 GiB準備や16 threads／15 GiB proofは繰り返さない。

#### 保存済みfixtureのローカル Workerd/R2 再検証

Node 22.21.1、Wrangler 4.135.0が解決するMiniflare 5.20260918.0-alpha、
compatibility date `2026-09-25`で、前節の合成TLSN Presentationと固定VK proofを
ローカルWorker/R2へ通した。これはproofを再生成せず、MPCも含まない再検証runである。
Worker POSTは16,863 B（proof 14,656 B、public inputs 1,024 B、Presentation 1,170 B）。
実際のPOSTにはgzipを使わず、13,077 Bは比較用の圧縮値に留めた。合成Complete gzip
38,514 Bより21,651 B（56.2%）小さい。

R2のevidence inputは16,863 B、試験用署名Resultは265 B、evidence合計17,128 B。
別R2 bucketの固定CRSは71,303,296 Bで、この試験環境に存在する全R2 objectの合計は
71,320,424 B。CRSはshared verifier setupであり、per-evidence bytesとは分けて計上した。
Resultの`member_id` claimとinput digestを署名し、Result署名・input exact bytesをreadback後に
確認した。別processがR2から戻したPresentation／proofを再検証し、6件（Presentation、
proof、public input、別接続の有効proof、trailing bytes、上限超過）をR2書込前に拒否した。
原wire・blinderの送信量はともに0 B。Worker responseはcold 549.4 ms、warm 27.8–30.0 ms、
WASM verifyはcold 507 ms、warm 14–15 ms、別process verifyは24.7 msだった。

最初のWorkerd再実行は、staging directoryの古いWorker copyをbundleしていたため
Resultの`member_id` assertionで失敗した。runnerを変更し、実行時に現在のWorker・codec・
prover・fixture-builder sourceをstaging directoryへコピーするようにして再実行し、上記を確認した。
proof生成69.482／70.896秒は以前の別process runの値であり、このWorker runと足して
MPC-start-to-Workerの合格時間とは扱わない。

#### paired-stream MPCからの一括run試行

既存の合成MPC executableで939 B request、169,994 B／18-chunk responseを生成した。
一度目はbrowser相当応答278 ms、commitment生成41.066秒、Presentation 1,169 Bまで成功したが、
一時trust adapterのcompileが`PresentationOutput::transcript_commitments`未実装で停止した。
二度目はdisposable TLSN source copyにaccessorを追加してMPCを再実行し、request／response長は同じ、
browser相当応答273 ms、commitment生成19.623秒、MPC executable wall 20.577秒、
Presentation 1,171 Bとなった。続くadapter compileはTLSN crateの`deny(missing_docs)`により、
追加accessorのdoc comment不足で停止した。各MPC出力はprivateな一時fixtureだけに置き、
proof生成とWorker/R2へは進んでいない。`/usr/bin/time -v`の失敗command最大RSSは
10,447,380 KiB、wallは33.50秒。これらはMPC-to-Workerの測定値ではない。

再開時はdisposable source copyのaccessorに短いdoc commentを付け、fresh paired-stream MPCから
auth module build、proof generation、Worker/R2、別process archive verificationまでを同じrunで計測する。
auth buildを含むwall、MPCのbrowser相当応答・commitment、proof生成、Worker検証を別々に記録する。

このprofileはJSON parserを回路に実装せず、固定された合成response templateと一意なID位置を使う
限定試験であり、一般JSON responseの証明ではない。固定template以外の未対象フィールドを許すには、
構文・重複キー・階層を制約する一般化が必要。直後の固定trust計測ではローカル比較目安を満たしたが、
Complete v2／Sparse v3・APP・正式Worker受理経路・Stage A/B/C・Production acceptanceは変更していない。

#### 固定合成TLS identityを再利用したMPC→Worker/R2計測

2026-12-08 JST。直前の一括試行ではrunごとに合成TLS identityとWorker auth WASMをbuildしていた。
`sparse_mpc_study provision IDENTITY_DIR`を追加し、合成root／server certificate／private keyを
一度だけ生成する経路を試作した。directoryはmode `0700`、DERファイルは`0600`であることを確認し、
固定rootからのauth WASM build（13.61秒、最大RSS 537,624 KiB）は各timed runより前に実施した。
以後は同じ合成CAと固定VKを使い、各runでfresh paired-stream MPCとPresentationを生成した。
TLS identity、wire、blinderはprivateな一時fixtureだけに置き、Worker POST、R2、測定ログへ出していない。

同じ入力は要求939 B（非空POST body）、応答169,994 B／18 chunks、合成JSON本文169,500 B、
合成ID `12345678`。Noir 1.0.0-beta.20、Barretenberg 5.0.0-nightly.20260324、
Node 22.21.1、NativeUnixSocket、fixed VK 3,680 B（既存SHA-256 pin）、同じsynthetic TLS identity、
同じNargo targetとCRSを使用した。時間は各fresh MPC開始からWorker/R2試験・別process検証完了までの
一つのwall-clock計測で、adapter/VKの準備は含めない。

| fresh end-to-end run | threads | browser相当応答 | MPC commitment | Noir proof生成 | 合計wall | cgroup peak |
|---|---:|---:|---:|---:|---:|---:|
| trial-c | 12 | 299 ms | 20.584 s | 66.950 s | 93.33 s | 17,173,114,880 B |
| trial-d | 8 | 262 ms | 20.001 s | 68.161 s | 94.12 s | 16,183,328,768 B |
| trial-e | 8 | 未到達 | `commit prep`待機で240秒timeout | 未実施 | 240秒timeout | 未取得 |

trial-c/dはWorker正例POST、固定VK検証、6件の保存前拒否、Result署名とexact R2 readback、
R2から戻した資料の別process再検証まで完了した。trial-eはMPCの`before commit prep`から先へ進まず、
CPU time 0秒のまま240秒timeoutとなり、Presentation／proof／Worker artifactは作られなかった。
同じ8-thread条件のこの再試行は失敗として記録し、成功値だけで反復安定性を主張しない。
失敗後に残留するsparse MPC／Barretenberg／Workerd processは見つからず、停止原因は未特定。
performance tableから除外した途中のharness試行では、trial-aはMPC後のinline JS quoting error、
trial-bはrepository sourceから直接Node実行したため`@noir-lang/noir_js`を解決できず停止した。
Node modulesを持つstaging rootからscriptを実行するよう直し、trial-bは分割実行で完了したが、
そのwallは一つの連続したMPC-start計測ではない。統合値はtrial-c/dだけから採る。

thread候補を同じsigned inputで個別測定したところ、8 threadsのproof生成は68.510 s、
12 threadsは65.334 s、16 threadsは63.461 sだった。proofは全て14,656 B。
16-thread proof-only peakは17,165,750,272 B、12-thread proof-only peakは16,201,867,264 B。
16 threadsは比較的速いが16 GiB capに近く、full Worker runもないため候補から外す。
12-thread end-to-endは最速だったがpeak 17,173,114,880 Bで16 GiB capまで約6.4 MiBしかなく、
headroomを重視して8 threadsを暫定推奨とする。8-thread成功runのpeakは16,183,328,768 B
（capより約0.93 GiB低い）が、同条件のtrial-e timeoutにより安定した完了率は未確認。

trial-c/dのWorker POSTはともに16,864 B（Presentation 1,171 B、proof 14,656 B、
public inputs 1,024 B、packet metadata 13 B）。圧縮Completeの38,514 Bより21,650 B（56.2%）少ない。
gzip比較値は13,076–13,079 Bだが、実POSTでは圧縮していない。R2 evidence inputは16,864 B、
test-only signed Resultは265 B、evidence合計17,129 B。shared fixed CRS 71,303,296 Bを含めた
この試験の全R2 objectは71,320,425 Bで、evidenceとshared verifier setupを分けて計上した。
通常経路のraw-wire／blinder POSTはともに0 B。6件のnegative requestはR2 stateを変えず、
正例の署名済みResultとinput exact bytesを読み戻した。

trial-cのWorker dispatchはcold 596.9 ms、後続30.6–30.7 ms、WASM verifyはcold 539 ms、
warm 15 ms、別process verify 25.8 ms。trial-dはcold 817.1 ms、後続44.2–54.9 ms、
WASM verify cold 543 ms／warm 14–15 ms、別process verify 25.0 ms。これらのWorker値はローカル
Workerd/R2試験であり、Cloudflare配備性能の主張ではない。完了した2 runはPOST容量と120秒wall目安を
満たすが、同条件のtimeoutがあるためrepeatability／P95は未確定とする。

再現時はREADMEのdisposable TLSN copy／`--locked --offline` build手順の後、次の順で実施する。
`sparse_mpc_study provision IDENTITY_DIR`とauth adapter buildは一度だけtiming外で行い、
各runで同じidentity directoryを4番目の引数として渡す。freshな出力JSONからPresentationだけを
private fileへ抽出し、同じ`SIGNED_JSON`／`BODY_JSON`／`AUTH_MODULE_DIR`／`NARGO_PROGRAM`／
`CRS_PATH`で`jolt-profile-study.mjs prove`（`THREADS=8`）を実行する。最後に
`run-noir-profile-workerd.mjs MODULES WRANGLER_PACKAGE_JSON ARTIFACT_DIR PRESENTATION OTHER_PROOF`
を呼び、上記のR2 readbackと独立検証を確認する。出力JSONは元wireとblinderを含むため、
`umask 077`のprivate scratch以外へ置かない。identity provisioningと固定trust adapter buildの
13.61秒はper-proof latencyに足さないが、別途記録しておく。

各fresh runの主要コマンドは次のとおり（`WORKER_ROOT`はpinned `node_modules`を解決できる
private staging directory、`IDENTITY_DIR`は一度だけprovisionしたdirectory）。

```sh
mkdir -m 700 "$RUN" "$RUN/artifact"
"$MPC_BINARY" "$RUN/signed.json" 169994 "$BODY_JSON" "$IDENTITY_DIR"
SIGNED_JSON="$RUN/signed.json" PRESENTATION_PATH="$RUN/presentation.bin" \
  node --input-type=module -e 'import fs from "node:fs"; const x=JSON.parse(fs.readFileSync(process.env.SIGNED_JSON,"utf8")); fs.writeFileSync(process.env.PRESENTATION_PATH,Buffer.from(x.presentation),{mode:0o600});'
cp "$WORKER_ROOT/trusted-vk.bin" "$RUN/artifact/trusted-vk.bin"
SIGNED_JSON="$RUN/signed.json" BODY_JSON="$BODY_JSON" ARTIFACT_DIR="$RUN/artifact" \
  AUTH_MODULE_DIR="$WORKER_ROOT" NARGO_PROGRAM="$NARGO_PROGRAM" CRS_PATH="$CRS_PATH" \
  BACKEND=NativeUnixSocket THREADS=8 node "$WORKER_ROOT/jolt-profile-study.mjs" prove
CRS_PATH="$CRS_PATH" node "$RUNNER" "$WORKER_ROOT" "$WRANGLER_PACKAGE_JSON" \
  "$RUN/artifact" "$RUN/presentation.bin" "$OTHER_PROOF"
```

この計測ではMPC executableと上記コマンド列全体を同じ`/usr/bin/time -v`／16 GiB cgroup内で実行し、
cgroup内の`memory.peak`も採取する。proof入力の`signed.json`と本文fixtureはprivate witnessであり、
Worker runnerにはPresentation・proof・public inputsだけを渡す。

この計測でPOSTの容量目安と、完了したローカルrunの120秒wall目安は達成した。ただし証明回路は
合成template専用で、一般JSONの構文・重複キー・階層を検査する製品profileではない。APP／正式Worker経路、
Queue／DO、候補保存、Auth削除前の資料採取、Stage A/B/C、Production acceptanceへ接続しておらず、
Sparseの有効化・既存v2/v3の意味変更・本番能力の主張は行わない。

## ツールチェーンの根拠

- [RISC Zero v3.1.0](https://github.com/risc0/risc0/releases/tag/v3.1.0)
  Linux x86-64 `cargo-risczero`／`r0vm` 同梱アーカイブ
  SHA-256 `415ca205d4408f5d768b9e4d623f2aac6b869329a6cf965f0c57a88a6dbb5871`
- [RISC Zero Rust r0.1.97.0](https://github.com/risc0/rust/releases/tag/r0.1.97.0)
  Linux x86-64 toolchainアーカイブ
  SHA-256 `100b597d605b706bec94e1d32bfaaf5851df8d75173f986d4b56a3e90916be53`
- [RISC Zeroの証明形式](https://dev.risczero.com/proof-system/)。
  [Workers実行上限](https://developers.cloudflare.com/workers/platform/limits/)の適用プランと
  実際のCPU・メモリ消費はCloudflare上の個別試験が必要。

## 2026-12-08 1-thread計測と可変JSONパーサー回帰

固定テンプレートUltraHonk回路を、合成939 B POST・169,994 B／18-chunk応答、
非空body・ID `12345678`、既存の署名済みPresentationと固定VKで1-thread実行した。
Node 22.21.1、Barretenberg `5.0.0-nightly.20260324` NativeUnixSocket、
`THREADS=1`、`taskset -c 0`、16 GiB cgroup／swapなし。witnessは710.0 ms、
proof生成は297,861.9 ms、proofは14,656 Bだったが、NativeUnixSocket、
WASM、ローカルWorkerの独立検証がすべて拒否した。従ってproof／POST／R2の有効な
容量としては数えない。cgroup CPU使用量は297.972 s、memory peakは
16,448,327,680 B（約15.32 GiB、16 GiB上限未満）、OOMカウンターは0。
`/usr/bin/time`のNode親process RSSは244,464 KiBで、Native backendを表さない。
この生成時間は同じtemplateの8-thread proof 68.161 sの約4.37倍であり、かつ無効proof。

この失敗を再発見しやすくするため、`jolt-profile-study.mjs prove`はartifact書込み前に
生成proofを固定VK／公開入力で同一process検証するよう変更した。`selfVerifyMs`を個別に
出力し、検証がfalseなら失敗しproof/public-input bytesを保存しない。変更後は
`node --check`を通した。失敗した既存trialはこのguard追加前の実行なので、その14,656 Bを
有効proofに読み替えない。

Nativeの問題を分離するため同じtemplateをWASM backend／1 threadで試した。positive witness
は668.0 msで作成できたが、proof開始から23.72 sでWASM `RuntimeError: unreachable`となり、
proof artifactなしで終了した。`/usr/bin/time`の最大RSSは3,756,224 KiB。OOM killではなく
backend trapで、別の設定で同じ試行を繰り返さない。

Worker／R2だけは、既に別の8-thread runで作られ、独立検証済みのproofを同じsynthetic
Presentationと合わせ、Worker processをCPU 0へ固定し、WASM verifierの`THREADS=1`で計測した。
単独runのwall 4.48 s、cgroup peak 2,265,735,168 B（約2.11 GiB、OOMなし）、
Node親RSS 1,029,148 KiB。Worker POST 16,864 B、evidence R2 17,129 B、
shared CRSを含む全R2 object 71,320,425 B。Result署名・exact readback・別process検証は成功し、
6件の拒否でR2は不変。proof verificationはcold 38 ms、warm 15–26 ms、別process検証35.8 ms。
これは1-thread proof生成runとは別の有効proofを使ったWorker測定であり、合算して
1-thread end-to-end成功とは扱わない。shared CRS 71,303,296 Bとevidence bytesも別計上する。

可変入力については、既存のJolt structured guestを変数wire／HTTP framing／JSON parser候補として
使い、辞書最適化parserとVerifier由来parserの合成native regressionを追加した。合成JSONの
member IDを1桁、9桁、16桁へ変え、`api_result`等のキー順、無関係な4,096-byte stringを変更した
正例を両parserが受理。string／負数／小数／先頭ゼロ／17桁値、誤階層、同一キーと
`\u0069`による同値キー重複は拒否し、合計7 tests pass。これはparser単体の合成回帰で、
この新規変形に対するTLSN MPC／proof／Worker統合試験ではない。

再現コマンド（`$TRIAL`はprivate temporary directory）:

```sh
python3 dictionary/fixture.py "$TRIAL/fixtures"
python3 dictionary/derive_parser.py "$VERIFIER_LIB" "$TRIAL/baseline/src/parser.rs" baseline "$TRIAL/fixtures/keys.rs"
python3 dictionary/derive_parser.py "$VERIFIER_LIB" "$TRIAL/dictionary/src/parser.rs" dictionary "$TRIAL/fixtures/keys.rs"
cp dictionary/native_tests.rs "$TRIAL/dictionary/native_tests.rs"
rustc +1.98.1 --edition=2021 --test "$TRIAL/dictionary/native_tests.rs" -o "$TRIAL/tests"
"$TRIAL/tests"
```

固定fixtureのJolt structured proofは、保存済みの署名済みPresentationを使う1-thread試験まで完了した。
準備35.313秒、proof 359.082秒、trace 16,777,216、proof 92,477 B、ピーク2,675,970,048 B。
別process検証と、同じproofのWorker/R2検証・署名Resultのexact readbackは成功したが、
POST 93,663 B／R2 evidence 93,897 Bで、120秒と圧縮Complete 38,514 Bの両目安に届かない。
このproofは新規MPCと同一の通しrunではない。

### 2026-12-08 9桁ID・変形JSONの署名済みfixture（MPC/Jolt完了、Worker/R2 pending）

既存の合成JSON生成器を基に、対象IDを`987654321`へ変更し、root keyを並べ替え、
batch key順を反転し、未知の`profile_padding`文字列96 Bを加えた本文を生成した。
本文は169,618 B、JSON hintは9,533 B、本文SHA-256は
`381ee83b87faddc220754e60222fcab9fb988dd3a18ca3fc61e723c3439a62b7`。
要求は非空62 B bodyを含む939 B、HTTP/1.1応答はchunked 169,994 B・18 chunksのまま。
実ゲーム本文、Cookie、credentialは使用していない。

| 工程 | 結果 |
|---|---:|
| Rust build準備 | disposable copy、Rust 1.99.1、`--release -j 1 --locked --offline`、3分01秒 |
| 合成応答到着 | 645 ms |
| TLSN prove／commitment・Presentation完了 | 77.240秒 |
| MPC command全体 | wall 78.61秒、user CPU 71.30秒、system CPU 7.29秒 |
| Presentation | 1,170 B、SHA-256 `c46e32185e8ac6592b08a17922b947633d07b39ffc9fda4b161ad222dae7043e` |
| 最大RSS | `/usr/bin/time`: 10,300,576 KiB |
| cgroup peak／上限 | 10,556,633,088 B／16 GiB、CPU quota 100%・CPU 0、OOM 0 |
| 独立確認 | Notary署名、host、full sent/received SHA-256 commitmentsと各wire長を検査 |

`systemd-run --user --scope`で1 CPU・16 GiB・swapなしの上限を適用した。
MPC exampleのTokio runtimeは4 worker threadsだが、cgroup CPU quotaとaffinityで実CPUは1個に制限。
準備・compile時間はrun時間に含めない。Presentation到着後のTLSN prove/commitmentは単独計測できたが、
MPC commit-prep内部の細かなwallは記録していない。private `signed.json` (575,476 B)と
`bound.input` (180,564 B)はmode-0700の`/tmp`だけに置き、Worker/R2へ送らない。

生成した現在のVerifier parserでは既存Rust regression 7/7 passし、実際の169,618 B本文と
9,533 B hintsからIDを抽出する追加native harnessも成功。初回suite実行は変形fixtureを
baselineの固定IDテストにも渡したため、baseline専用assertionが失敗した。正規fixtureでsuiteを
再実行して7/7となり、変形fixtureは別のexact-body harnessで確認した。
`pack_bound.py`は可変hint count、元chunk framing、`svdata=`とのexact body一致を検査し、
独立Presentation inspectorは長さ・接続先・Notary署名済みcommitmentを検証した。
異なるsynthetic connectionのJolt proofは、対応する固定setupで独立検証できた (141.745 ms)。

### 変形fixtureのJolt proofと固定setup境界

旧dictionary guest parserで、保存済み変形Presentationに対するJolt proofが成功した。
Pinned Jolt `1b8767289fccc58eb34fc0787c06077e80158817`、Rust 1.99.1、
`RAYON_NUM_THREADS=1`、CPU 0 affinity、CPU quota 100%、16 GiB／swapなしで実行した。
guest compileと通常CLIのpreprocessingはproof工程から分離して記録する。

| 工程 | 結果 |
|---|---:|
| guest build（今回のfixed-setup CLIとsetup tool） | 22.36秒、最大RSS 509,752 KiB |
| 独立fixed preprocessing生成 | 19.27秒、prover preprocessing 2,662,707 B、verifier 1,089,350 B、最大RSS 102,112 KiB |
| proof準備 | 19.501秒 |
| Jolt proof生成 | 356.512秒 |
| MPC後からproof完了まで | 376.02秒（通常CLIのprepare＋prove wall） |
| Jolt trace／proof | 16,777,216 steps／92,477 B |
| proof process peak | `/usr/bin/time`: 2,487,472 KiB、cgroup: 2,588,884,992 B |
| cgroup/OOM | 16 GiB cap、swap 0、OOM 0 |
| 別process verifier | 135.211 ms、最大RSS 18,376 KiB、witnessなし、改変ID・Presentationを拒否 |

このproofの通常CLIが保存したverifier configのSHA-256は
`b5db6a461a2ece0bbd7ccd5228ce63c8bb3d8650724eff244992af9904c93d3e`。
これはproof開始前に別実行した`setup-check.bin`と一致し、今回追加したsetup toolを
Jolt workspace rootから動かして再生成したfixed verifier/prover preprocessingともexact一致した。
最初のsetup tool呼出しはJolt workspace外から実行し、workspaceを見つけられず即時失敗した。
Jolt rootへ移動して再実行し、19.27秒で成功した。private prover preprocessingはmode-0700
一時ディレクトリに置き、Workerへ送信しない。

一方、既存Worker modulesのverifier pinは`6f9d28...`で、今回のguest用`b5db6a...`とは異なる。
そのため、このproofは独立Jolt verifierで通ったがWorker/R2の正例にはまだ使っていない。
proof envelope候補は17 B header＋Presentation 1,170 B＋proof 92,477 B＝93,664 Bだが、
Workerへまだ送信しておらず、POST/R2容量の実測値として数えない。次は同じb5db固定setupを
使う別接続proofを作り、Worker modulesへb5dbの独立setupをpinしたうえで、保存前拒否、
正例保存、Result署名、R2 exact-byte readback、別process archive検証を行う。

現在の変形fixture proofは更新前にbuildしたguestを使っている。opaque stringを全文蓄積せず
検査する新parser候補はnative 8/8 passだが、Jolt proof時間・容量への効果はまだ未計測。
別接続proofのあと、同じprivate input・固定setupで更新parser guestを1 CPU／16 GiBで比較する。
達成前の結果は引き続き分割測定であり、120秒／38,514 B目安の合格やAPP有効化として扱わない。
既存Complete v2／Sparse v3・APP受理経路・Production設定は変更しない。

固定setupでの別接続proof初回は、Jolt guest用flattened witnessではなく`fixtures/bound.input`を
渡したため、binary length headerをHTTP requestとして解釈してUTF-8 errorで拒否された。
wall 12.81秒、最大RSS 102,096 KiB、proof出力なし。原因を入力container形式と特定し、
正しい`prover/witness.bin`を指定したrunを同じCPU／memory上限で開始した。
再現時は`jolt-cpu/workerd/run-limited.sh`を`systemd-run --user --scope`の内側で呼び、
`cgroup.txt`、`time.txt`、stdout/stderrを個別に保存する。`bound.input`にはwire、
blinder、hintsを含むためprivateなmode-0700領域から出さない。

### Dictionary guestのopaque string scan最適化（proof比較待ち）

Jolt guestで無関係な文字列値をデコード・確保するコストを減らすため、
`dictionary/derive_parser.py`の生成parserを変更し、`skip_value`から文字列値全体を
蓄積せずに走査する候補を追加した。UTF-8、JSON escapeとsurrogate pair、
ソース／decoded文字列長、JSON構造は検査し、object keyのdecodeとduplicate-key追跡は維持する。
`native_tests.rs`はraw UTF-8の正例とoverlong／truncated／不正leading byteを加えて8/8 pass。
更新parserで実際の169,618 B bodyと9,533 B hintsから9桁IDを抽出するharnessもpassした。

これはparser regressionであり、Jolt proofのgate数・時間・RSS・proof bytesの改善とは数えていない。
現在の変形fixture proofは更新前にbuildしたguestを使って実行中なので、その結果は旧parserの
baselineとして扱う。完了後、同じprivate `bound.input`から更新parserでguestをbuildし、1 CPU／
16 GiB条件でproofを再測定する。guest programが変われば検証setupも別物として新規にpinし、
Worker接続前に別process verifyとsetup digest照合を行う。

### Fixed-setup別接続proofの計測ランチャー再試行

2026-12-08。別接続proofの固定setup再試行は、`run-limited.sh`のBash parse error
(line 34、unmatched quote/EOF、exit 2)でproof subprocess起動前に停止した。新しいproofは
生成されていない。resource helperに`timeout_seconds`を`command.txt`へ記録する行を追加し、
`bash -n`と10秒上限の`/bin/true` smoke testで構文・metadata出力を確認した。

同じ1 CPU／16 GiB／swapなし上限での固定setup retryは完了したが、選んだ
`variable-run/prover-jolt/witness.bin`は現在のPresentationと同じ接続の入力だったため、
別接続proofとは扱わない。`prove-fixed`はproof前に準備したprover preprocessingを読み、
導出したverifier bytesと`b5db6a...`のpin一致を検査した。

| 工程 | 結果 |
|---|---:|
| fixed setup照合／guest compile | 4.917秒／0.426秒 |
| proof生成／trace | 349.526秒／16,777,216 steps |
| proof／wall | 92,477 B／354.87秒 |
| 最大RSS／cgroup peak | 2,490,132 KiB／2,538,774,528 B |
| cgroup/OOM | 16 GiB、swap 0、OOM 0 |

proof SHA-256は`7f4cf569...`。同じPresentationのfixed-setup再現としては有効だが、
別process検証では136.697 ms、最大RSS 18,360 KiBで受理され、IDとPresentationの改変を拒否した。
Worker/R2正例は未確認。`keep-online/fixtures/signed.presentation`は
現在のPresentationとbyte-distinctで、両方のwire長は939／169,994 B。次はその別接続の
flattened `keep-online/prover/witness.bin`を同じb5db setupで証明し、固定verifier検証後に
Workerの`OTHER_VALID_PROOF`へ渡す。別接続proofは現在1 CPU／16 GiB／swapなしで実行中、
logsは`other-connection-fixed-proof-run/`に、成果物は
`other-connection-fixed-proof.bin`に保存する。同じ接続のproofを別接続拒否試験として数えない。
このKeep-Alive fixtureのmember IDは現在のvariable-runとは異なるため、Workerが拒否しても
接続bindingだけを分離して測ったことにはならない。Presentation差替え拒否とID拒否は別々に
実行するが、同一IDの別接続proofによる直交した回帰は追加で必要。

Keep-Alive別接続のfixed-setup proofは生成・独立検証とも成功。Presentationは1,168 Bで
現在の1,170 B Presentationと異なり、両方のNotary pinは同一、synthetic CA rootは別。

| 工程 | 結果 |
|---|---:|
| fixed setup照合／guest compile | 4.940秒／0.423秒 |
| proof生成／trace | 361.697秒／16,777,216 steps |
| proof／wall | 92,477 B／367.07秒 |
| 最大RSS／cgroup peak | 2,546,800 KiB／2,597,388,288 B |
| cgroup/OOM | 16 GiB、swap 0、OOM 0 |
| 別process verifier | 138.124 ms、最大RSS 18,404 KiB、changed ID/Presentation拒否 |

最初に主fixtureのone-root auth WASMで検証したところ、別rootを信頼しないため
`verified_statement`はNoneを返した。Keep-Alive専用の固定root／同じNotary pinで再検証し、
署名済みPresentationから独立に組み立てた128 B statementとexpectedがexact一致した。
従って別接続proof自体は固定Jolt setupで有効、かつ専用synthetic trustで認証済みだが、
主Workerのone-root trust profileには入らない。Workerの`OTHER_VALID_PROOF`拒否試験は
主Presentationに異なるstatementのproofを渡すものとして扱い、同一ID・同一CAでの
接続binding単独試験とは主張しない。

### Fixed-setup Jolt local Worker／R2結果

2026-12-08。主variable-runの1,170 B signed Presentationと、同じ接続でproof前固定setupに
一致させた92,477 B proofを、固定b5db verifierのlocal Miniflare Workerへ送信。
別接続Keep-Alive proofは異なるPresentation・member IDを持ち、同じ固定Jolt setupで
独立検証済み、専用synthetic CAでPresentation署名も検証済み。

| 測定 | 結果 |
|---|---:|
| POST packet | 93,664 B (17 B header + 1,170 B Presentation + 92,477 B proof) |
| gzip比較（送信には未使用） | 91,319 B |
| R2 input／signed Result／合計 | 93,664 B／234 B／93,898 B |
| 同fixture圧縮Complete比較 | 38,514 B基準より55,150 B超過、2.43倍 |
| Worker response | 713.133 / 599.670 / 602.448 / 591.044 ms、中央値601.059 ms |
| process wall／最大RSS／cgroup peak | 5.47秒／216,124 KiB／357,117,952 B |
| OOM／拒否 | OOM 0、6件拒否後のR2 object 0 |

拒否6件はmember ID変更、Presentation変更、proof変更、別接続proof、余剰byte、上限超過。
正例後はR2のexact input／Result bytes、試験用Ed25519署名、Presentation＋Jolt proofを
別processで再検証した。通常経路のPOSTとR2にはwire bytes／blinderを含めない。
Node 22.21.1、Miniflare 5.20260918.0-alpha、Wrangler 4.135.0、1 CPU cgroupで実行。
結果署名鍵はrun内生成の試験鍵であり、Production Result署名・Cloudflare本番R2・
Queue／DO／候補保存を代替しない。別接続拒否はmember IDとsynthetic CAも異なるため、
同一ID・同一CAによる接続binding単独の回帰は依然必要。容量目安は未達。

### Opaque-string scan Jolt guest candidate

`jolt-cpu/workerd/opaque-string-scan.patch`はJolt guestの非対象JSON文字列値を、
全文`String`へコピーせずUTF-8・escape/surrogate・制御byte・source/decoded長を検査する
変更。object keyのdecode、duplicate-key、JSON構造は維持。初回patchファイルのhunk countは
誤りで`git apply --check`がcorrupt patchを返したため修正し、固定Jolt checkoutで
`git apply --check`と適用後の`git diff --check`をpassした。

guestとsetupは同じ1 CPU／16 GiB／swapなしで新規生成した。既存b5db setupは再利用せず、
新verifier SHA-256は`90ab2ac5...`。

| 工程 | 結果 |
|---|---:|
| fixed setup生成 wall／CPU | 43.35秒／35.18秒 |
| peak RSS／cgroup peak | 402,580 KiB／923,754,496 B |
| prover preprocessing／verifier bytes | 2,666,212 B／1,092,846 B |
| cgroup/OOM | 16 GiB、swap 0、OOM 0 |

現在、同じprimary variable-runのflattened witness／expectedで`prove-fixed`を実行中。
1 CPU／16 GiB／swapなし、timeout 480秒。出力・trace・ピーク値を取得後、同じ条件の
旧parser fixed proof (349.526秒、92,477 B、16,777,216 steps)と比較する。proof時間・容量の
改善として数えるのは同じ入力で検証に成功した結果のみ。
実行中の`ps`標本ではprover processのOS thread数は2、`RAYON_NUM_THREADS=1`、affinity CPU 0、
CPU quota 100%。よって今回の「1 thread」は厳密な単一OS threadではなく1 logical CPU上限として
記録し、MPC harnessの4 Tokio worker threadsとも区別する。

## 2026-12-08 Jolt 1 logical CPU opaque-string scan 比較

Jolt guestの非対象JSON文字列全体をString化しない`opaque-string-scan.patch`を適用した
変数入力profileを、旧parserのprimary fixtureと同じflattened witness／expectedで測定した。
fixtureは939 Bの合成非空POST、169,994 B・18 chunksの合成応答で、対象外文字列も含む。
Jolt source commit `1b8767289fccc58eb34fc0787c06077e80158817`、Rust 1.99.1、
CPU affinity 0、CPU quota 100%、`RAYON_NUM_THREADS=1`、16 GiB、swap 0、
proof timeout 480秒。OS thread標本は2本のため「1 thread」は1 logical CPU上限を意味する。
fixtureは実ゲーム由来ではない。raw wireとblinderはローカルprover入力のままで、
Worker POST／R2へ含めていない。

| 工程・値 | 測定 |
|---|---:|
| 変更guestのfixed setup生成 wall／CPU | 43.35秒／35.18秒 |
| setup peak RSS／cgroup peak、OOM | 402,580 KiB／923,754,496 B、0 |
| setup verifier bytes／SHA-256 | 1,092,846 B／`90ab2ac593a91052434940bcfe46b1b6ba748b30073edccbda9e6e619f23f339` |
| proof準備のsetup照合／compile | 4.940秒／18.177秒 |
| proof内部計測／command wall | 353.973秒／377.09秒 |
| proof bytes／trace length | 92,477 B／16,777,216 |
| proof user／system CPU、peak RSS | 369.18秒／7.80秒、2,489,240 KiB |
| proof cgroup peak／OOM | 2,890,657,792 B／0 |
| 独立verifier処理／process wall | 137.090 ms／0.65秒 |
| verifier peak RSS／cgroup peak、OOM | 18,380 KiB／12,869,632 B、0 |

同一primary fixtureの旧parser fixed proofは349.526秒、92,477 B、16,777,216 steps、
peak RSS 2,490,132 KiB、cgroup peak 2,538,774,528 Bだった。変更parserは4.447秒
(1.27%)遅く、proof bytesとtraceを減らさず、RSSはほぼ同じ、cgroup peakは増加した。
変更版proof SHA-256は`c92a518760169ee1913b15b34dd46c13b6b9c2cc53c54399bfccbd6db75ea2bc`。
独立の固定verifierは正例を受理し、member IDとPresentationの改変を拒否した。
期待値SHA-256は`1b1090b9d37712d32fd97a381ecea9182647399664f1b4db9f64999cd17e3093`、
Presentation SHA-256は`c46e32185e8ac6592b08a17922b947633d07b39ffc9fda4b161ad222dae7043e`。
proof比較の試行数は1/1完了、timeout／失敗はなし。性能候補としての再試行は行わない。

変更guest用の固定verifierをMiniflare 5.20260918.0-alpha／Wrangler 4.135.0の
ローカルWorker/R2へ接続した。Node 22.21.1、同じ1 logical CPU制限で、正例の保存後に
R2 input／Resultをexact bytesで読み戻し、ephemeral Ed25519 Result署名とarchiveを別processで
再検証した。改変member ID／Presentation／proof、旧parser setupで生成した別接続proof、
余剰byte、上限超過の6件は保存前に拒否。別接続proofはsetupも異なるため、
同一setupの接続binding単独試験としては数えない。

| Worker／archive指標 | 測定 |
|---|---:|
| proof／POST | 92,477 B／93,664 B |
| POST gzip（比較のみ、非送信） | 91,328 B |
| R2 input／signed Result／total | 93,664 B／234 B／93,898 B |
| Worker応答時間4回／中央値 | 730.513、602.194、617.848、608.502 ms／613.175 ms |
| Node wall／peak RSS／cgroup peak、OOM | 5.41秒／231,568 KiB／297,607,168 B、0 |
| 保存前拒否／archive独立検証 | 6件／成功 |

POSTは同じfixtureのgzip Complete 38,514 Bより55,150 B大きい。圧縮は送信していない。
このWorker試験は保存済みPresentationを使い、MPC開始からWorkerまでの統合時間ではない。
同じvariable fixtureの別1 logical CPU MPC runはresponse到着645 ms、TLSN prove/commitment
77.240秒、wall 78.61秒、cgroup peak 10,556,633,088 Bだったが、proof／Workerとrunをまたいで加算しない。
また今回のparser variantは同じproof traceと容量を維持したため不採用。SHA-only Jolt結果でも
proofが約92 KBになる既測結果と合わせ、JSON object allocationの削減だけでは支配的な
SHA commitment pathを短縮できない。次はhash pathのJolt instruction／trace内訳を測り、
省メモリで同じSHA-256 semanticsを保つ実装候補、または別backendの1-CPU proofを比較する。

再実行は`packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/README.md`
の「Opaque-string scan proof comparison」節を参照。測定出力は
`/tmp/fusou-jolt-fresh.wsDfgj/variable-run/fixed-setup/parser-optimized/`にあり、
`primary-proof-run/command.txt`、`time.txt`、`cgroup.txt`、`stdout.txt`にproof工程の記録、
`verify-run/`と`worker-r2-run/`に独立検証／Worker工程の記録がある。

## 2026-12-08 Jolt max_trace_length 4M bounded trial

16M traceでの約354秒を下げられるか確認するため、同じ変更parser・primary witness・expectedを使い、
Jolt guestの`max_trace_length`だけを4,194,304にしたsetupとproofを試した。合成入力、commitment、
意味検証、固定setup、1 logical CPU、16 GiB、swap 0は前項と同じ。最初のsetup起動はJolt workspace
外のcwdから実行したため、`jolt build`がworkspaceを見つけられずexit 101で即時停止した
(wall 0.00秒、CPU 0.01秒未満、RSS 3,548 KiB)。これはbuild failureではなく起動cwdの誤り。
Jolt rootから再実行したsetupは成功した。

| 工程・値 | 測定 |
|---|---:|
| corrected setup wall／CPU | 38.83秒／34.57秒 user + 4.23秒 system |
| setup peak RSS／cgroup peak、OOM | 404,036 KiB／545,255,424 B、0 |
| verifier bytes／SHA-256 | 1,092,846 B／`90ab2ac593a91052434940bcfe46b1b6ba748b30073edccbda9e6e619f23f339` |
| prover preprocessing | 2,666,212 B |
| `prove-fixed` timeout／終了 | 240秒／timeout exit 124、proof fileなし |
| process CPU user／system、peak RSS | 233.25秒／6.75秒、2,365,616 KiB |
| proof cgroup peak／OOM | 2,763,841,536 B／0 |

stdout／stderrは空のままtimeoutとなったため、`prove-fixed`内部でguest executionとproof provingの
どちらまで進んだかは観測できない。proof fileが作られず、Worker／R2／独立proof verificationは
未実施。4M capはシリアライズされたverifier SHA／サイズを変えなかったため新しいtrust keyを
作らず、制限した実行profileで有効proofを得たとも主張しない。480秒への単純延長・同条件再試行は
行わず、次に進める場合は`prove-fixed`へ段階ログを加えて実際のtrace長とproof stageを先に測る。

## 2026-12-08 1-CPU backend comparison

### Jolt native host code generation

The next Jolt trial rebuilt only the host prover with
`CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS='-C target-cpu=native'`.
It reused the structured guest, flattened primary witness and expected output,
and the exact `parser-optimized` fixed setup. The fixture remained synthetic:
939-byte non-empty request, 169,994-byte response, 18 chunks. Jolt commit was
`1b8767289fccc58eb34fc0787c06077e80158817`; Rust was 1.99.1. The build took
242.73 s wall (230.71 s user, 11.66 s system), peak RSS 1,053,484 KiB,
cgroup peak 1,601,519,616 B, OOM zero. This is a one-time tool build, not
included in per-proof timing.

Proof settings were CPU 0 affinity, 100% CPU quota, `RAYON_NUM_THREADS=1`,
16 GiB, no swap, timeout 480 s. The program reported one OS thread at proof
start and two at completion, so this is a one-logical-CPU result rather than
a single-thread claim.

| Measurement | Native-codegen result |
|---|---:|
| Fixed setup check / guest compile | 5.215 s / 1.129 s |
| Guest execution / executed rows | 1.150 s / 8,801,956 |
| Padded trace length | 16,777,216 |
| Dory / complete proof phase | 354.674 s / 355.869 s |
| Serialized proof | 92,477 B |
| Process wall / user / system | 362.22 s / 357.04 s / 5.09 s |
| Process peak RSS / cgroup peak / OOM | 2,488,760 KiB / 2,539,008,000 B / 0 |
| Separate fixed verifier | 149.854 ms; changed ID and Presentation rejected |
| Verifier process wall / peak RSS / cgroup peak | 0.76 s / 18,244 KiB / 13,029,376 B |

The generic-codegen proof with the same input and setup took 353.053 s in
Dory and 354.205 s overall, also producing 92,477 B. Native code generation
was 1.664 s (0.47%) slower for proof generation. Process peak RSS was
essentially unchanged. Its lower cgroup peak is recorded but does not amount
to a time or capacity improvement. The earlier old-parser fixed-setup proof,
349.526 s with the same proof size and trace, remains the fastest completed
Jolt proof.

The same-profile Worker/R2 trial already recorded POST 93,664 B and total
R2 input plus signed Result 93,898 B. The native proof itself was not sent
through Worker/R2 again, and no new full MPC-to-Worker run was done. The
compressed-Complete reference is 38,514 B, leaving a 55,150 B POST excess.
The 355.869 s proof phase alone is 235.869 s over the 120 s comparison target.
Native code generation is therefore rejected as a proving optimization.

Reproduction command for the native host build:

```sh
CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS='-C target-cpu=native' \
  cargo +1.99.1 build --locked --offline --profile ci -p sha2-chain \
    --features jolt-sdk/zk --bin sha2-chain
```

Run the existing fixed-setup command from the Jolt workspace with
`FUSOU_JOLT_PHASE_TIMING=1` and a new output path. Raw witness, expected bytes,
blinders and wire data remain local; they are not included in the logs or
Worker/R2. Build and proof logs are in
`packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/profile-runs/native-host-build/run/`
and `.../profile-runs/structured-proof-native/`.

### UltraHonk full-size one-CPU trial

The existing Presentation-bound SHA study script was run on the same
synthetic 939-byte request and 169,994-byte response. The host verified the
signed Presentation and checked the request and response commitments before
constructing 16 request and 2,657 response SHA blocks using the 16-byte
direction blinders. The source and temporary copy had matching SHA-256 before
execution. Tool versions were Node 22.21.1, Nargo 1.0.0-beta.20, and
Barretenberg 5.0.0-nightly.20260324. It used the pre-generated fixed VK with
SHA-256
`b00364dbe1121a27e39cb8d0488fc9f9a9b67cb206cf6dc6b83c457a2f9e68a8`.

The run used `THREADS=1`, CPU 0 affinity, 100% CPU quota, 16 GiB, no swap and
a 240 s timeout. It exited 124 with no proof artifact; only the fixed VK was
present afterward. Thus proof size, independent verification, Worker POST and
R2 size are not available for this run. Cgroup CPU usage was 239.214 s
(223.786 s user, 15.428 s system); cgroup memory peak was 16,504,963,072 B
(about 15.37 GiB of 16 GiB), OOM zero. One process sample observed 11 Node
threads and one Barretenberg thread under the one-CPU quota.

`/usr/bin/time` saw only the direct Node/timeout process (1.17 CPU seconds,
285,864 KiB RSS); the native Unix-socket backend is a detached child. Cgroup
values are the complete run metrics; detached-backend peak RSS cannot be
separated from the cgroup peak. No stage log was emitted, so the exact internal
step at timeout is unknown. The backend outlived Node's timeout; it was
terminated explicitly and confirmed stopped. For a future bounded run, use a
unique named `systemd-run --scope` unit, then call
`systemctl --user kill --kill-whom=all <unit>.scope` after the helper exits.

This circuit only proves a fixed-size SHA block computation. The script
reports `httpJsonSemantics: false` and
`canonicalPaddingConstrainedInCircuit: false`, and does not prove
`api_data.api_basic.api_member_id` extraction. The existing 14,656-byte
hash-only result is from a different completed run; it is not a proof size for
this one-CPU attempt and cannot be counted as a valid Sparse POST/R2 result.
Do not repeat this full-size run unchanged. Further UltraHonk work first needs
stage instrumentation, lower circuit/memory cost, in-circuit canonical
length/padding constraints and the required HTTP/JSON semantics, followed by
fixed-key verification and a Worker/R2 trial.
The exact argv and stdout/stderr, `/usr/bin/time` and cgroup snapshots are
under `packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/profile-runs/ultrahonk-presentation-1cpu/run/`.

### Current decision and next comparison

The best completed semantic proof remains the Jolt fixed-setup profile; it
does not meet either target. No one-CPU MPC-to-Worker integrated measurement
was made because the proof stage alone is about three times the 120 s limit.
This follow-up produced one completed native-codegen Jolt proof (1/1, separate
verifier accepted) and no completed UltraHonk proof (0/1, timeout). No third
same-condition proof attempt was made: neither candidate met the criteria
needed for a repeatability campaign.
Do not combine separate MPC, proof and Worker times into an end-to-end result.
The next useful work is a measured reduction of the Jolt SHA/guest trace or a
small UltraHonk circuit experiment with stage-level cgroup/process monitoring;
do not rerun the unchanged native-codegen or full-size UltraHonk trials.
APP remains Complete-only, and Complete v2, Sparse v3, production settings,
Stage A/B/C and Production acceptance remain unchanged.

## 2026-12-08 Jolt decoded-buffer preallocation trace trial

### Scope and input

Tested one small change to the structured Jolt guest: `decode_response` now
allocates its decoded chunk buffer with `Vec::with_capacity(body.len())`.
The fixed-setup trace harness also compares the guest's serialized output with
the expected output and prints `output_match=true` before reporting trace
metrics. The check is an exact tuple comparison; it does not treat a matching
trace length as evidence of correct output.

Both runs used the same synthetic 939 B non-empty POST, 169,994 B response,
18 chunks, 169,618 B JSON body, and 9-digit member ID. No real-game response,
credentials, raw wire, or blinder is included in this record. The local input
identifiers were witness SHA-256
`7f57c9ce7c57735718ebfea80cf433ba127e4c10c0f1243253695a4484260778` and
expected-output SHA-256
`1b1090b9d37712d32fd97a381ecea9182647399664f1b4db9f64999cd17e3093`.
The source was tested with Jolt commit
`1b8767289fccc58eb34fc0787c06077e80158817` and Rust 1.99.1.

### Reproduction

Prepare the same private structured-fixture inputs and disposable Jolt
checkout described in the [Jolt workerd study](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/README.md).
For the baseline, use `Vec::new()` at the decoded-buffer allocation; for the
candidate, use the repository's `Vec::with_capacity(body.len())`. Copy the
current `fixed-setup-main.rs` into the disposable checkout and build the
`sha2-chain` binary with the pinned locked/offline toolchain. Do not copy
fixture bytes into the repository.

From the Jolt workspace, with `GUEST`, `WITNESS`, and `EXPECTED` pointing to
the private test artifacts:

```sh
timeout 120 /usr/bin/time -v taskset -c 0 env \
  RAYON_NUM_THREADS=1 CARGO_HOME="$CARGO_HOME" RUSTUP_HOME="$RUSTUP_HOME" \
  CARGO_TARGET_DIR="$CARGO_TARGET_DIR" CARGO_NET_OFFLINE=true \
  JOLT_PATH="$CARGO_TARGET_DIR/ci/jolt" LOCALAPPDATA="$LOCALAPPDATA" \
  "$CARGO_TARGET_DIR/ci/sha2-chain" trace \
  "$GUEST" "$WITNESS" "$EXPECTED"
```

`taskset` limits execution to logical CPU 0; `RAYON_NUM_THREADS=1` is also
set. This establishes a one-logical-CPU affinity limit, not a single-OS-thread
claim: OS thread count was not sampled in these trace runs. The command emits
only trace summary fields and the expected-output comparison, not the witness
bytes. `/usr/bin/time -v` supplies process peak RSS. The current VS Code
cgroup has no per-run memory cap (`memory.max=max`) and its `memory.peak`
includes unrelated processes, so that scope-wide value is not attributable to
these trials; per-run cgroup peak and OOM counters are unavailable.

### Result

| Metric | Baseline | Preallocation candidate |
|---|---:|---:|
| Output comparison | matched | matched |
| Executed trace rows | 8,801,956 | 8,801,092 |
| Padded trace rows | 16,777,216 | 16,777,216 |
| Guest compile | 1.078 s | 0.445 s |
| Execution and trace | 1.120 s | 1.114 s |
| Instruction scan | 0.132 s | 0.131 s |
| Trace command wall | 2.36 s | 1.72 s |
| Process peak RSS | 1,390,096 KiB | 1,389,872 KiB |

The candidate saved 864 rows (0.00982%). It remains 412,484 rows above the
8,388,608-row boundary; 413,348 rows would have had to be removed from the
baseline. The measured response still requires 2,673 SHA-256 blocks over
170,965 committed bytes. Dominant instruction counts remain arithmetic and
SHA-related (`ADD`, `ADDI`, `XOR`, `VirtualROTRIW`, and `AND`); the allocation
change did not remove meaningful guest work. The small compile/wall differences
are not proof-time measurements and are not treated as a proving speedup.

The parser native regression suite passed 8/8, the Jolt
`fusou_wire_contract` suite passed 3/3, and a synthetic response with a
mutated terminal chunk was rejected. Trace output equality passed for both
valid traces. No new setup, proof, separate verifier, Worker POST, or R2
measurement was made for this candidate because the padded trace did not
change. Do not assign the prior 349.526 s / 92,477 B proof or 93,664 B POST
to this guest change.

### Decision and next step

Reject preallocation as a proving optimization; retain it only as a harmless
allocation choice. Do not spend time generating a new fixed setup or Dory
proof for this candidate. The existing best semantic Jolt result still misses
both goals (proof 349.526 s and Worker POST 93,664 B against 120 s and 38,514
B). The measured OpenVM semantic profile (191.88 s, 4,033,405 B) and Groth16
profile (proof 1,956 B, R2 total 2,192 B, generation 821.97 s) also miss at
least one goal; the one-CPU
UltraHonk full-size run timed out without a proof. These are prior results,
not measurements of the preallocation candidate.

The next experiment must be a materially different guest/proving-path change,
or a backend change justified by the existing `dictionary/noir`,
`sha-backends`, and `groth16-wrap` measurements. Do not repeat this allocation
change or run a fixed setup unless a trace change first removes at least
413,348 rows and changes the padded trace boundary. Product Sparse remains
disabled; Complete v2, Sparse v3, APP Complete-only preflight, Stage A/B/C and
Production acceptance are unchanged.

## 2026-12-08 Jolt batched ASCII scanner trace trial

### Candidate

To target the per-byte JSON scanning work, a disposable parser variant changed
the opaque-string scanner to find the next quote, backslash, control byte or
non-ASCII byte with slice `iter().position()`, then advance the ASCII run in
one update. Existing escape decoding, UTF-8 validation, string limits, JSON
grammar, target-key parsing and duplicate-key tracking were left intact. The
exact source delta is retained as
[`batched-ascii-scan.patch`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/batched-ascii-scan.patch);
it is deliberately not applied to the default `derive_parser.py`.

The same native parser regression suite passed 8/8, including raw UTF-8,
escape, malformed-number, wrong-type, hierarchy and duplicate-key cases.
The first Jolt guest compile failed because generated parser source used
`std::*` in the `no_std` guest (exit 101, 19.22 s, 449,968 KiB peak RSS).
Applying the established `jolt-cpu/prepare.py` conversion (`std::str` and
`std::result` to `core`, `std::borrow` and `std::collections` to `alloc`, plus
the `alloc` imports) fixed that setup issue. A separate pinned Jolt worktree
then built the trace harness in 34.58 s; this is build/setup time, not
per-proof time.

### Same-fixture result

The run used the same private witness and expected output as the prior trace:
939 B request, 169,994 B response, 18 chunks, 170,965 committed bytes and
2,673 SHA-256 blocks. It used Jolt commit
`1b8767289fccc58eb34fc0787c06077e80158817`, Rust 1.99.1, CPU-0 affinity and
`RAYON_NUM_THREADS=1`. `output_match=true`; the exact output tuple matched.

| Metric | Batched scanner |
|---|---:|
| Guest compile / execution+trace / row scan | 1.133 / 1.390 / 0.160 s |
| Trace command wall / user / system | 2.72 / 1.87 / 0.85 s |
| Executed / padded trace rows | 10,550,192 / 16,777,216 |
| Process peak RSS | 1,663,400 KiB |
| Per-run cgroup peak / OOM counter | unavailable / unavailable |

This is 1,748,236 rows (19.86%) more than the original 8,801,956-row trace and
1,749,100 more than the preallocation trace. The candidate is 2,161,584 rows
above the 8,388,608 target. Peak RSS is 273,528 KiB higher than the preceding
preallocation run. The latter run used a separate worktree, so only the trace
row counts and process RSS are compared; no cgroup value is attributed to the
trial. The instruction counts also increased in load/store and arithmetic
operations. The native regression and output equality pass establish
correctness for the tested cases, not a performance improvement.

Reject this scanner as an optimization and leave it only as an optional patch
for reproducibility. No fixed setup, proof, separate verifier, Worker POST or
R2 measurement was run. The padded trace is still 16,777,216, so this cannot
improve the prior proof time or capacity and must not be counted as a proof
candidate. Do not retry this iterator-based scan unchanged; proceed only with
a materially different implementation or backend experiment supported by the
existing measurements. Product Sparse remains disabled.

## 2026-12-08 Jolt BLAKE3 small fixed-setup component trial

### Question and boundary

After the Jolt copy-elision trace saved only 46,964 rows, the next bounded
comparison tested whether TLSN's BLAKE3 full-wire commitments could support a
smaller Jolt proof. The first proof used the existing synthetic small signed
Presentation, not live traffic. The guest was deliberately hash-only: it
recomputed the request/response commitments and returned a constant member ID.
It did not prove HTTP framing, JSON structure, key uniqueness, or the member
ID's relation to the response. Thus this trial is a fixed-setup binding
component only, not a valid Sparse proof.

The fixture contained a 939 B request and a 1,024 B response in 18 chunks.
The signed BLAKE3 Presentation was independently inspected before packing.
Private witness and public expected tuple were 1,995 B and 128 B. Their
identifiers, not their contents, were recorded:

| Input | SHA-256 |
|---|---|
| witness | `a776b1f97b059e7d56cfc5bfb6cd7328580f21ee4a74328d207fd6c767a82525` |
| expected tuple | `935de2a47e86ffe4dbb072ba7381414d3ad672b10e5748b5ff4984aaffad00a3` |
| hash-only guest source | `2129ee2abbdc9a7c3696a8aa16801b95399495e7127927820bbd0cfcbc5604df` |
| fixed verifier setup | `4949c18a67065a0a23843bab6c4d23f056146dfbcce45a92fa69836811ebda39` |

The disposable upstream Jolt checkout was commit
`1b8767289fccc58eb34fc0787c06077e80158817`, Rust/Cargo 1.99.1, and BLAKE3
1.8.8. Each measured command was put in its own systemd scope with
`CPUQuota=100%`, `AllowedCPUs=0`, `MemoryMax=12G`, and `MemorySwapMax=0`;
`RAYON_NUM_THREADS=1` was set. This establishes one logical CPU, not one OS
thread. The measured executable reported 1 thread at start and 2 at completion
for trace/prove; the sampler observed at most 2 threads for setup, prove, and
verification. The sampler watches the measured executable, not every child
process. CPU affinity/quota and memory cgroup limits apply to the scope and
children.

### Trace, fixed setup, proof, and verifier

The first two trace launches were setup failures, not performance results.
The first had not built the Jolt CLI (`JOLT_PATH=target/ci/jolt`) and panicked
before execution. After building it, the second launch ran outside `$JOLT`,
so the CLI could not find a workspace root. The successful retry built and
ran from the Jolt checkout. The reproducer now includes both required patches:
the BLAKE3 1.8.8 dependency plus lock entry and the BLAKE3 chunk counter in the
fixed-setup harness. The locked/offline host build succeeded; the BLAKE3 MPC
patch also passed `git apply --check` against the current synthetic runner.
Python syntax and `--help` checks passed for `pack_blake3.py` and
`extract_presentation.py`.

The structured guest was then tried on the same small BLAKE3 Presentation.
Its first compile failed because the generated no-std baseline parser lacked
`alloc::vec::Vec` (22.24 s, 450,304 KiB process peak, 576,532,480 B cgroup
peak, no OOM). Adding the import allowed the trace to pass. The source change
was only the BLAKE3 commitment replacement; the strict parser and member-ID
extraction came from the existing structured guest.

| Stage | Wall / phase | CPU user+system | Process peak RSS | cgroup peak | Other |
|---|---:|---:|---:|---:|---|
| Successful trace | 22.98 s | 20.05 s | 450,024 KiB | 572,456,960 B | compile 22.959 s; execution+trace 20.916 ms; 62,835 / 65,536 executed/padded rows; `output_match=true` |
| Fixed setup | 40.47 s | 35.40 s | 102,468 KiB | 98,025,472 B | prover preprocessing 1,929,044 B; verifier setup 355,678 B; max 2 threads |
| Fixed-setup proof | 28.55 s | 25.03 s | 102,380 KiB | 104,861,696 B | proof phase 21.620 s; proof 78,560 B; max 2 threads |
| Separate verification | 0.58 s | 0.49 s | 11,236 KiB | 12,685,312 B | verifier-reported 127.637 ms; accepted; changed ID and Presentation digest rejected |

The structured small-fixture trace-only check also matched the parsed member
ID:

| Structured trace measure | Result |
|---|---:|
| Guest compile / execution+trace / instruction scan | 1.230 s / 37.556 ms / 2.166 ms |
| Executed / padded rows | 147,136 / 262,144 |
| Command wall / CPU user+system | 1.27 s / 1.10 s |
| Process peak RSS / cgroup peak | 200,824 KiB / 150,802,432 B |
| Output comparison / OOM | matched / 0 |

This is 2.34x the hash-only trace rows on this small input. It used the
baseline parser with no dictionary hints and had no fixed setup or proof.
All successful measured cgroups reported
`MemoryMax=12,884,901,888 B` and zero OOM events.
The proof alone is 40,046 B above the 38,514 B compressed-Complete reference;
Presentation, Result, and packet framing would add bytes. Therefore no
Worker/R2 trial or full-size proof was warranted for this candidate. The
62,835-row hash-only trace and 147,136-row semantic trace are for a 1,024 B
response and cannot be extrapolated as a full-size trace or proof.

### Full-size limit and decision

A distinct one-CPU BLAKE3 MPC run for the 939 B request and 169,994 B,
18-chunk response stopped during commitment generation at 240.31 s. Process
peak RSS was 4,943,448 KiB and cgroup peak 5,054,472,192 B, with zero OOM and
no Presentation. Do not retry this unchanged. This timeout is not summed with
the small fixture's proof or verifier times. The plan's earlier 22.761 s
BLAKE3 commitment result was a different run configuration and is not a
one-CPU result for this comparison.

Reject this BLAKE3/Jolt hash-only path for the present targets: its small proof
already exceeds the POST reference, and its one-CPU full-size commitment
generation did not finish inside the 120 s comparison window. The successful
fixed-verifier test establishes only that the proof is bound to the inspected
small Presentation context and public member field; no second valid connection
was generated for a same-ID cross-connection exchange test. There is no
integrated MPC-to-Worker time, Worker POST, R2 byte count, or independent R2
readback.

For exact inputs, commands, and setup details see
[`jolt-cpu/blake3/README.md`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/blake3/README.md).
The next candidate must use a proof backend that can handle the full direction-
specific authenticated commitment and JSON semantics while keeping the proof
below 38,514 B; existing Groth16 and Noir/Barretenberg measurements remain
component comparisons only. Product Sparse, APP Complete-only preflight,
Complete v2, Sparse v3, production settings, Stage A/B/C, and Production
acceptance remain unchanged.

## 2026-12-08 UltraHonk synthetic semantic circuit: 512 B verified and 2 KiB intermediate

### Question, inputs, and profile boundary

After the full-size UltraHonk attempt timed out without a proof, a bounded
Noir/UltraHonk experiment checked whether a small circuit could prove the
requested JSON meaning against the SHA-256 direction commitments authenticated
by a signed TLSN Presentation. It used only synthetic responses and a
test-only TLS identity / Notary key. The 512-byte profile was run on three
separate connections: fixtures A and B have the same synthetic eight-digit
member ID (`16189463`) but different opaque values, key order, and nested
unrelated fields; fixture C uses a different valid ID (`73102458`). A second
profile enlarged the exact response wire length to 2,048 bytes. Each sparse
Presentation came from a separate MPC connection, was independently checked
for its signer, host, lengths, and full-range direction commitments, and
contained no plaintext transcript. The paired full-disclosure Presentation
was created from that same connection and verified by the fixture generator.

The circuit is intentionally a small bounded profile, not a general
`require_info` implementation:

* Request: exactly 939 bytes, checked by the circuit.
* Response: exactly 512 or 2,048 bytes for the pinned profiles, HTTP/1.1 with
  the synthetic status/header prefix, `Transfer-Encoding: chunked`,
  `Connection: close`, and identity coding. `Content-Length` is rejected.
  Exactly 18 non-empty hexadecimal chunks, each at most 128 bytes, must be
  followed by the terminal chunk at the end of the fixed-size wire.
* Body: `svdata=` followed by ASCII JSON. Each object has at most 8 properties,
  keys are at most 32 bytes, consecutive whitespace is at most 32 bytes,
  printable strings are at most 128 bytes, and unsigned integers have at most
  8 digits. JSON escapes, non-ASCII, arrays, booleans, null, and unrecognized
  structured values are rejected. The root must contain exactly one
  `api_result: 1` and `api_data.api_basic.api_member_id`; the member ID must
  be an eight-digit unsigned integer and match the public input.
* The same private request/response witness used by the request/framing/JSON
  checks is SHA-256 committed with the direction-specific 16-byte blinder.
  The resulting hashes, wire lengths, member ID, Presentation digest,
  attestation ID, and their context hash are public inputs. The worker does
  not receive the wire bytes or blinders in the experimental packet.

These are explicit profile restrictions. The results do not establish support
for arbitrary HTTP headers, arbitrary chunk counts, gzip, general JSON, or the
169,994-byte target response.

The exact signed synthetic fixture JSON files used for these measurements had
these SHA-256 digests (they include per-connection signed data; no real-game
response or credential is present):

| Fixture | Signed fixture SHA-256 |
|---|---|
| 512 A | `d997c94995d3912d796e94b43359e92b5f5654aa7e0f56e9ff3a3a19e0a2e319` |
| 512 B | `b209e2950d93e60b7ba6995385a16cfddba3a05e25d4dc9507390812865e0ffa` |
| 512 C | `cb0002f3d6649fe4d02cf4ba43e546fd7d25d51255e2c4f8ae8f58f2035831e9` |
| 2,048 A | `71eee683d40f73dd88d67d8661b35b81fc5964d5ca8f52660c091573af02e045` |
| 2,048 B | `e3409b9690d021e3f8d6d5fd1cfd5dbd74b902c937091cf10a199fb930070dfa` |

### Fixed setup and 1-CPU proof results

The 512-byte circuit was compiled with Nargo 1.0.0-beta.20 and prepared with
Barretenberg 5.0.0-nightly.20260324. Its source is 78,121 bytes; ACIR is
88,932,544 bytes, with 905,479 gates and a 1,048,576 dyadic size. The fixed
verification key is 3,680 bytes with SHA-256
`603519ccdd1134137ab8f5852fb1d95c74b33585248130d127978618c1d642b2`.
The 512-byte proof tests used `NativeUnixSocket`, `THREADS=1`, CPU affinity
`0`, `CPUQuota=100%`, and an 8 GiB no-swap scope. A cgroup sampler observed
up to 13 OS threads; the test was limited to one logical CPU, not one OS
thread.

| 512-byte proof trial | Wall | cgroup CPU | Witness | UltraHonk prove | Proof | cgroup peak |
|---|---:|---:|---:|---:|---:|---:|
| A, `16189463` | 24.12 s | 24.02 s | 3.806 s | 19.774 s | 14,656 B | 2,548,629,504 B |
| B, `16189463` | 24.36 s | 24.26 s | 3.859 s | 19.932 s | 14,656 B | 2,559,918,080 B |
| C, `73102458` | 24.45 s | 24.40 s | 3.842 s | 20.040 s | 14,656 B | 2,526,371,840 B |

All three generated proofs passed local self-verification and a separate
fixed-key process. A and B were independently valid under the same key and
same member ID; the verifier rejected each proof when paired with the other
connection's Presentation context. C's different valid member ID also proved
and verified, rejecting a constant-ID interpretation. Separate verification
reported 58–66 ms. The malformed-input suite accepted its positive witness and
rejected all 11 cases for each tested profile: duplicate and escaped-equivalent
target keys, wrong hierarchy/types, changed ID with a recomputed commitment,
invalid and over-claimed chunk sizes, mixed `Content-Length`/`Transfer-Encoding`,
an unexpected 19th chunk, and changed public member ID.

The 2,048-byte circuit has 3,865,741 gates, a 4,194,304 dyadic size, 33
response SHA-256 blocks, 409,739,416 bytes of ACIR, and a 3,680-byte fixed
verification key whose SHA-256 is
`6dcc3f0daba453914c23972a00ef3de2a1256d0be25ed54d953fca1e7890149f`.
Nargo compile took 3:07.63 wall / 186.93 s cgroup CPU, with a 6,485,590,016 B
cgroup peak and up to 4 observed threads. Fixed-key preparation took 36.09 s
wall / 35.79 s cgroup CPU (4.827 s circuit sizing and 29.934 s verification
key generation); its 8 GiB scope peaked at 8,537,677,824 B. One 2,048-byte
proof then completed in 98.97 s wall / 98.60 s cgroup CPU: 19.465 s witness,
77.694 s proving, and 6.57 ms local self-verification. It was 14,656 bytes
and passed a separate fixed-key verifier in 58.76 ms. The 12 GiB no-swap scope
peaked at 11,002,597,376 B; up to 13 OS threads were observed. Its
positive-plus-negative witness suite took 97.21 s and peaked at
2,970,062,848 B. This is one intermediate-size proof, not a three-run
performance result. The cgroup was removed at scope exit, so OOM event
counters were not retained; the commands exited successfully, stayed below
their memory limits, and reported no process swaps.

The 2,048-byte profile is only 1.2% of the 169,994-byte target response. Its
proof-stage time is below 120 seconds, but the complete MPC-to-Worker target
was not measured. Neither a proof-size nor a time extrapolation to the target
wire is justified.

### Payload comparison and integration boundary

The full-disclosure Complete body is the JSON envelope
`{"presentation_base64": <base64url-no-pad>}`. The experimental Sparse body is
a custom 13-byte length-prefixed binary packet containing the sparse
Presentation, proof, and 1,248 public-input bytes. The table measures whole
body bytes and gzip of those bodies; it excludes HTTP headers and does not
represent a Worker acceptance result.

| Fixture | Sparse Presentation | Proof | Public inputs | Sparse body / gzip | Complete Presentation | Complete JSON body / gzip |
|---|---:|---:|---:|---:|---:|---:|
| 512 A | 1,168 B | 14,656 B | 1,248 B | 17,085 / 11,552 B | 2,797 B | 3,756 / 1,510 B |
| 512 B | 1,168 B | 14,656 B | 1,248 B | 17,085 / 11,568 B | 2,797 B | 3,756 / 1,582 B |
| 512 C | 1,170 B | 14,656 B | 1,248 B | 17,087 / 11,570 B | 2,799 B | 3,758 / 1,513 B |
| 2,048 A | 1,169 B | 14,656 B | 1,248 B | 17,086 / 12,343 B | 4,334 B | 5,805 / 1,476 B |

The small-fixture Sparse bodies are larger than their paired Complete bodies,
even though their compressed size is below the 38,514-byte full-size Complete
reference. This is only an encoding/size comparison: the 13-byte packet is
explicitly marked as experimental and is not an existing Worker profile. The
current Noir-profile Worker expects 1,024 public-input bytes and its own fixed
verification key; it cannot accept this 1,248-byte circuit packet. No actual
Worker POST, Result signature, Queue/DO/R2 write, R2 exact-byte readback, or
R2 per-item size was measured. Do not label these sizes Worker POST or R2
results.

The existing CRS files occupy 1,077,936,325 bytes on disk; this shared setup
storage is separate from the per-run cgroup peaks. No production config,
APP code, Complete v2, Sparse v3, Stage A/B/C, or Production acceptance was
changed. Product Sparse remains disabled and APP remains Complete-only.

### Reproduction

The bounded script is
[`semantic-small-study.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs).
It defaults to the pinned 512-byte profile; set `RESPONSE_LENGTH=2048` for
the second pinned key. Generate a fresh synthetic identity and the two
same-ID fixtures with the existing local generator. Extract the sparse
Presentation bytes from each JSON fixture, run its `inspect` command against
the synthetic root certificate to produce `PUBLIC_CONTEXT_JSON`, and retain
the matching full-disclosure `.bin` only for Complete size comparison.

For either size, use the matching artifact directory and the fixed Nargo
program generated by `source` / Nargo `compile`; then run `prepare` with
`NARGO_PROGRAM` to generate and print the key digest. The digest must match
the pinned entry in `verificationKeyHashes` before proving. For example, from
`packages/FUSOU-TLSN-VERIFIER`:

```sh
CASE=/tmp/fusou-sparse-semantic.GzwmFy
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs
SCRIPT=experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs
ART=$CASE/artifacts-2048
NARGO=$CASE/tools/nargo

RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 node "$SCRIPT" source
(cd "$ART/semantic-small-circuit" && taskset -c 0 "$NARGO" compile --package require_info_semantic_small)
RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json BACKEND=NativeUnixSocket THREADS=1 node "$SCRIPT" prepare

systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS BACKEND=NativeUnixSocket THREADS=1 \
  SIGNED_JSON=$CASE/fixtures-2048/a-signed.json PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  COMPLETE_PRESENTATION_PATH=$CASE/fixtures-2048/a-complete.bin PROOF_NAME=semantic-2048-a \
  node "$SCRIPT" prove
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS BACKEND=NativeUnixSocket THREADS=1 \
  PRESENTATION_PATH=$CASE/fixtures-2048/a-presentation.bin PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  PROOF_PATH=$ART/semantic-2048-a.proof.bin node "$SCRIPT" verify
```

Run `node "$SCRIPT" negative` under the same cgroup with the corresponding
`RESPONSE_LENGTH`, `SIGNED_JSON`, and `PUBLIC_CONTEXT_JSON` to repeat the
positive witness plus 11 rejection cases. The three 512-byte proof names,
separate-verifier exchanges, exact fixture digests, and per-stage logs are
under `$CASE/artifacts-final` and `$CASE/fixtures-512`; the single 2 KiB
profile is under `$CASE/artifacts-2048` and `$CASE/fixtures-2048`. These `/tmp`
paths contain only synthetic data and may need regeneration on another host.

## 2026-12-08 UltraHonk key-buffer optimization and local Worker/R2 profile

### Change and gate measurements

The bounded Noir parser previously retained up to 32 bytes for every JSON
object key even though its target-key comparisons need at most 13 bytes. It
now retains only the first 13 bytes while still enforcing the 32-byte input
limit, rejecting escaped keys, and detecting duplicate target keys. The
change does not relax the parser's value, hierarchy, or framing checks.

| Response profile | Parser-only gates before / after | Full-circuit gates before / after | Dyadic size | Full proof wall before / after | New cgroup CPU time | Full proof cgroup peak before / after |
|---|---:|---:|---:|---:|---:|---:|
| 512 B | 806,625 / 601,402 (-25.4%) | 905,479 / 700,256 (-22.7%) | 1,048,576 / unchanged | 24.12-24.45 s / 21.66-22.14 s (new median 21.90 s) | 21.66-22.14 s | 2,559,918,080 / 2,159,329,280 B |
| 2,048 B | 3,672,225 / 2,728,570 (-25.7%) | 3,865,741 / 2,922,086 (-24.4%) | 4,194,304 / unchanged | 98.97 s / 82.84-83.46 s (new median 83.15 s) | 82.83-83.30 s | 11,002,597,376 / 8,954,929,152 B |

The 512-byte optimized proofs were 14,656 B each. Their two measured
wall times were 21.66 and 22.14 s, with maximum cgroup memory
2,159,329,280 B. The 2,048-byte optimized A/B proofs were also 14,656 B;
their proof-stage wall times were 82.84 and 83.46 s, with maximum cgroup
memory 8,954,929,152 B. The 2,048-byte A proof's witness and prover stages
were 15.204 and 66.190 s. Its separate fixed-key verifier accepted in
68.36 ms. The B verifier accepted its proof in 58.93 ms and rejected A's
proof under B's Presentation and public context. Both fixtures have the same
synthetic member ID but different opaque JSON values and key ordering.

The cgroup `cpu.stat` usage (which includes the native prover child) was
22.142/21.665 CPU seconds for the 512-byte proofs and 82.826/83.301 CPU
seconds for the 2,048-byte proofs. The observed process max RSS was
842,500/854,100 KiB and 3,113,080/3,108,596 KiB respectively. Keep the
cgroup CPU values separate from `/usr/bin/time`'s top-level Node process
accounting.

Both sizes used `THREADS=1`, CPU affinity `0`, `CPUQuota=100%`, a 12 GiB
no-swap systemd cgroup, and `NativeUnixSocket`. No OOM was recorded. The
proof cgroup `pids.peak` was 15 aggregate tasks, including wrappers; it is not
a per-process thread count. The 2,048-byte key preparation took 28.24 s and
peaked at 6,914,347,008 B cgroup memory. The 2,048-byte positive witness plus
11 rejection cases took 88.64 s and peaked at 2,805,526,528 B, with no OOM.
All 11 cases rejected: duplicate target, escaped-equivalent target, wrong
hierarchy or types, changed member ID, malformed chunk sizes/payload,
Content-Length mixed with Transfer-Encoding, excess chunk count, and changed
public member ID. The long unrelated-key positive variant also passed.

Source generation, compilation, and key preparation were one-time setup,
separate from proving:

| Profile | Source wall / cgroup CPU | Compile wall / cgroup CPU / cgroup peak | Key prep wall / cgroup CPU / cgroup peak |
|---|---:|---:|---:|
| 512 B | 0.16 / 0.17 s | 24.55 / 24.55 s / 1,373,696,000 B | 7.50 / 7.52 s / 1,602,785,280 B |
| 2,048 B | 0.15 / 0.16 s | 150.80 / 150.77 s / 5,699,866,624 B | 28.24 / 28.24 s / 6,914,347,008 B |

The 2,048-byte compile process peaked at 5,574,296 KiB RSS and the key
preparation process at 1,784,356 KiB RSS. Each setup stage completed with no
OOM under the 12 GiB limit.

The optimized 512-byte fixed verification key is 3,680 B with SHA-256
`815f406a7e4b92f86e0cd397cdc0d8056a5c3bde570b31532b493a778936d149`;
the local Worker profile pins this key. The optimized 2,048-byte fixed
verification key is 3,680 B with SHA-256
`fc9b443a334d6eb015f388fe9ee7ba9c7b86ce482a863e600208549da765358c`.
This digest is pinned in `semantic-small-study.mjs`. It is a test-only key
for this exact circuit profile, not a production verifier key.

### Intermediate signed-size progression

The fixture builder was reused with the same private synthetic TLS identity
and B JSON body to create fresh 2,304-byte and 4,096-byte chunked responses.
Both were independently inspected against the synthetic root and Notary key;
the signed contexts reported the expected 939-byte request, response length,
host, and member ID. They retain exactly 18 non-empty chunks. The B body is
the same bounded JSON shape as the 2 KiB B fixture; increasing the wire size
adds `X-Synthetic` header padding, so these runs measure larger authenticated
wire/framing input, not a longer JSON value.

| Response profile | Full-circuit gates / dyadic | Compile wall / cgroup CPU / cgroup peak | Key setup | Proof result |
|---|---:|---:|---:|---|
| 2,304 B | 3,292,391 / 4,194,304 | 2:47.50 / 167.40 s / 6,087,159,808 B | 32.18 s / 32.00 cgroup CPU s / 7,543,693,312 B peak | One 14,656 B proof: 88.76 s wall / 88.75 cgroup CPU s; peak 9,516,548,096 B |
| 4,096 B | 5,884,526 / 8,388,608 | 5:46.49 / 346.39 s / 11,326,803,968 B | ACIR sizing completed in 7.77 s; verification-key generation started but did not complete | No fixed key or proof |

The 2,304-byte proof passed a separate fixed-key verifier in 60.17 ms. The
positive witness, long unrelated-key variant, and all 11 rejection cases
passed; that suite took 1:42.26 wall / 102.23 cgroup CPU s and peaked at
2,960,248,832 B. Its proof process peaked at 3,432,872 KiB RSS. The compressed
experimental packet was 12,343 B versus 1,589 B for its paired 6,148-byte
Complete body, so this size still did not reduce bytes. No Worker/R2 path was
run for the 2,304-byte profile. Its fixed key is 3,680 B with SHA-256
`55c461b875780721f3d2159bb3ee3fb323659855231f4d164fc7dc43f66b5b93`, pinned
in `semantic-small-study.mjs`.

The 2,304-byte and 4,096-byte fixture MPC stages took 2.13 and 2.30 s wall,
with cgroup peaks 631,234,560 and 677,666,816 B respectively. Circuit
compile/proof/negative/verifier stages used `THREADS=1`, CPU affinity `0`,
`CPUQuota=100%`, `NativeUnixSocket`, and 12 GiB no-swap scopes. Their cgroup
`pids.peak` values were 7 for compile, 15 for proof, 14 for negative tests,
and 15 for separate verification; these are aggregate tasks including
wrappers, not process-local thread counts. All completed stages recorded
zero OOM.

The 4,096-byte Nargo compile finished without OOM, but used 11,057,352 KiB
process RSS and 11,326,803,968 B cgroup memory under the 12 GiB cap. The
overall command time limit interrupted key generation before it emitted a
completion marker or final resource files; a process check found no surviving
child. This does not establish that key generation would fail, but the
compile peak leaves too little measured headroom to repeat setup or start a
proof without a circuit-cost reduction. Do not retry the unchanged 4 KiB
key-generation/proof path. No 4 KiB proof timing, key, or Worker result exists.

The 2,304-byte signed JSON fixture SHA-256 is
`e23eba2d40d5b0eca9b867bf9701c7d8870526e18b8cd07094acb0d0014bd73b`, and its
Presentation SHA-256 is
`21f7d61968e612c2a2d951dc2aeb14e41eae79e5d5e472528bbb4bcce9080644`. For
4,096 bytes the corresponding digests are
`5c4efc5738dc90ccd061c9d56f9dc0ca0bc2e4a2a0a8b04b4b516e866b63b35d` and
`a252263c17bf8cbbdeaa4d63b875d56aa961775ba0e47ed361ba4191b0ad91c4`.
Private fixture files and raw wire remain only under the mode-0700 `/tmp`
test directory; none were sent to Worker or stored in R2.

### Local Worker/R2 integration at 512 B

A dedicated test-only Worker profile was connected to the existing signed
synthetic A/B Presentations. The Worker authenticates the synthetic Notary
signature, host, directional SHA-256 commitments, and lengths, then rebuilds
the proof public inputs from its authenticated statement instead of trusting
packet-supplied context. It verified the fixed-key proof, signed a local
Result, stored the packet and Result, read both objects back byte-for-byte,
verified the Result signature, and passed archive contents to a separate
verifier process. No raw wire or blinder was sent.

| Measurement | Result |
|---|---:|
| Actual Worker request body | 17,089 B |
| Diagnostic gzip of request body | 11,558 B |
| Paired Complete request body / gzip | 3,756 B / 1,510 B |
| Per-candidate R2 packet plus signed Result | 17,431 B (17,089 + 342) |
| Shared SRS in R2 | 71,303,296 B |
| Total R2 including the shared SRS | 71,320,727 B |
| Warm valid-request response / proof verification | 25.75-36.59 ms / 14-22 ms |
| Separate-process archive verification | 38.14 ms |
| Complete local harness wall / cgroup CPU / max RSS / cgroup peak | 4.50 s / 4.36 s / 1,027,544 KiB / 2,294,034,432 B |

Ten negative requests were rejected before archive creation, including
malformed framing/profile lengths, changed Presentation or public input,
modified proof, a same-ID proof from another connection, and swapped
Presentation/proof combinations. The single successful candidate was read
back exactly. The cgroup task peak was 46 across Node, Miniflare/workerd, and
child verification; this is an aggregate task count, not a process-local
thread count. OOM was zero. The test Worker uses one Barretenberg thread.

These are small, fixed-length profiles. In particular, the 512-byte Sparse
body is larger than its paired compressed Complete body; the 2,048-byte
length-prefixed packet was 17,086 B raw / 12,332-12,344 B gzipped versus
5,805 B / 1,476-1,542 B for Complete. The packet format is not an existing
production Worker profile. The 38,514 B full-fixture comparison is not
validated by either small fixture. No MPC-to-Worker same-run measurement,
169,994-byte proof, production Queue/DO/R2 path, or production acceptance
was established. Product Sparse remains disabled and APP remains
Complete-only; Complete v2, Sparse v3, Stage A/B/C, and Production acceptance
are unchanged.

The first local Miniflare attempt exposed the installed workerd runtime's
compatibility-date ceiling; the test harness now uses its supported
`2026-09-25` date only for this local run. A subsequent retry also exposed a
stale `node_modules` symlink. The runner now reuses an existing symlink only
when its resolved dependency root exactly matches the configured one.

### Reproduction

The following paths are local temporary artifacts containing only synthetic
inputs. Regenerate the fixture set using the existing fixture generator if
they are absent. Run each measured operation in a fresh directory under the
same resource scope so that per-stage logs remain attributable.

```sh
ROOT=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
PKG=$ROOT/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir
LIMITED=$ROOT/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/run-limited.sh
CASE=/tmp/fusou-sparse-semantic.GzwmFy
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs
SCRIPT=$PKG/semantic-small-study.mjs
ART=$CASE/artifacts-key13-2048
NARGO=$CASE/tools/nargo

systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 \
  "$LIMITED" "$ART/source-rerun" 120 node "$SCRIPT" source
(cd "$ART/semantic-small-circuit" && systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART \
  CRS_PATH=$CRS THREADS=1 "$LIMITED" "$ART/compile-rerun" 420 "$NARGO" compile --package require_info_semantic_small)
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 BACKEND=NativeUnixSocket \
  NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json \
  "$LIMITED" "$ART/prepare-rerun" 360 node "$SCRIPT" prepare

systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 BACKEND=NativeUnixSocket \
  SIGNED_JSON=$CASE/fixtures-2048/a-signed.json PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  COMPLETE_PRESENTATION_PATH=$CASE/fixtures-2048/a-complete.bin PROOF_NAME=semantic-2048-a \
  "$LIMITED" "$ART/prove-rerun" 300 node "$SCRIPT" prove
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 BACKEND=NativeUnixSocket \
  PRESENTATION_PATH=$CASE/fixtures-2048/a-presentation.bin PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  PROOF_PATH=$ART/semantic-2048-a.proof.bin \
  "$LIMITED" "$ART/verify-rerun" 120 node "$SCRIPT" verify
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 BACKEND=NativeUnixSocket \
  SIGNED_JSON=$CASE/fixtures-2048/a-signed.json PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  "$LIMITED" "$ART/negative-rerun" 360 node "$SCRIPT" negative
```

The 2,304-byte B profile was generated and proved as a separate intermediate
size. Use the existing synthetic MPC builder described in the
[experiment README](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md)
and a fresh private output directory:

```sh
MPC_BIN=/tmp/fusou-sparse-zk.C8AYu1/tls-target/release/examples/sparse_mpc_study
FIXTURE_OUT=$CASE/fixtures-2304-rerun
ART2304=$CASE/artifacts-key13-2304-rerun
mkdir -m 700 "$FIXTURE_OUT"
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env RAYON_NUM_THREADS=1 \
  "$LIMITED" "$FIXTURE_OUT/mpc-rerun" 120 "$MPC_BIN" \
  "$FIXTURE_OUT/b-signed.json" 2304 "$CASE/body-b.json" \
  "$CASE/fixtures-512/identity" "$FIXTURE_OUT/b-complete.bin"
python3 - "$FIXTURE_OUT/b-signed.json" "$FIXTURE_OUT/b-presentation.bin" <<'PY'
import json, sys
from pathlib import Path
fixture = json.loads(Path(sys.argv[1]).read_text())
Path(sys.argv[2]).write_bytes(bytes(fixture["presentation"]))
PY
chmod 600 "$FIXTURE_OUT/b-signed.json" "$FIXTURE_OUT/b-complete.bin" "$FIXTURE_OUT/b-presentation.bin"
taskset -c 0 "$MPC_BIN" inspect "$FIXTURE_OUT/b-presentation.bin" \
  "$CASE/fixtures-512/identity/root.der" 16189463 > "$FIXTURE_OUT/b-context.json"
chmod 600 "$FIXTURE_OUT/b-context.json"

ART=$ART2304
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2304 ARTIFACT_DIR=$ART \
  CRS_PATH=$CRS THREADS=1 "$LIMITED" "$ART/source-rerun" 120 node "$SCRIPT" source
(cd "$ART/semantic-small-circuit" && systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2304 \
  ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 "$LIMITED" "$ART/compile-rerun" 420 \
  "$NARGO" compile --package require_info_semantic_small)
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2304 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 BACKEND=NativeUnixSocket \
  NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json \
  "$LIMITED" "$ART/prepare-rerun" 300 node "$SCRIPT" prepare
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2304 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 BACKEND=NativeUnixSocket SIGNED_JSON=$FIXTURE_OUT/b-signed.json \
  PUBLIC_CONTEXT_JSON=$FIXTURE_OUT/b-context.json COMPLETE_PRESENTATION_PATH=$FIXTURE_OUT/b-complete.bin \
  PROOF_NAME=semantic-2304-b "$LIMITED" "$ART/prove-rerun" 300 node "$SCRIPT" prove
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2304 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 BACKEND=NativeUnixSocket PRESENTATION_PATH=$FIXTURE_OUT/b-presentation.bin \
  PUBLIC_CONTEXT_JSON=$FIXTURE_OUT/b-context.json PROOF_PATH=$ART/semantic-2304-b.proof.bin \
  "$LIMITED" "$ART/verify-rerun" 120 node "$SCRIPT" verify
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2304 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 BACKEND=NativeUnixSocket SIGNED_JSON=$FIXTURE_OUT/b-signed.json \
  PUBLIC_CONTEXT_JSON=$FIXTURE_OUT/b-context.json "$LIMITED" "$ART/negative-rerun" 360 node "$SCRIPT" negative
```

The local Worker/R2 trial can be repeated against the prepared 512-byte A/B
proofs with the pinned Wrangler and existing Node modules:

```sh
WORKROOT=$CASE/worker-key13
ART512=$CASE/artifacts-key13-512
WRANGLER=/home/ogu-h/Documents/GitHub/FUSOU/node_modules/.pnpm/wrangler@4.135.0_@cloudflare+workers-types@5.20261113.1_@types+node@26.6.2/node_modules/wrangler/package.json
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false \
  CRS_PATH=$CRS WORKER_NODE_MODULES=$PKG/node_modules AUTH_MODULE_DIR=$WORKROOT/modules \
  "$LIMITED" "$WORKROOT/workerd-rerun" 900 node "$PKG/run-semantic-small-profile-workerd.mjs" \
  "$WORKROOT/modules" "$WRANGLER" "$ART512" \
  "$CASE/fixtures-512/a-presentation.bin" "$CASE/fixtures-512/a-context.json" \
  "$CASE/fixtures-512/b-presentation.bin" "$CASE/fixtures-512/b-context.json" \
  "$CASE/fixtures-512/a-complete.bin" "$CASE/fixtures-512/a-signed.json"
```

The codec unit tests are
`node --test "$PKG/semantic-small-profile-codec.test.mjs"`. The test-only
Worker run has no deployment step and changes no production compatibility
date or configuration.

## 2026-12-08 UltraHonk packed-key v2 and placement feasibility

### A second circuit reduction at the same restricted profile

The prior `bytes` circuit retained the first 13 bytes of each key as separate
byte values. The test-only `KEY_ENCODING=packed` variant packs those same 13
ASCII bytes into four `u32` words and keeps the original key length for exact
comparison. This changes neither the accepted JSON/HTTP subset nor the
direction-specific SHA-256 commitments, canonical hash padding, public-input
layout, or independent Presentation binding. `KEY_ENCODING=bytes` remains the
default; `packed` has a distinct `synthetic-require-info-semantic-keypack-v2`
profile and must not be interpreted as the existing Worker or product profile.

| Response | Parser gates (`bytes` -> `packed`) | Full gates (`bytes` -> `packed`) | Dyadic size |
|---|---:|---:|---:|
| 512 B | 601,402 -> 488,505 (-18.8%) | 700,256 -> 587,359 (-16.1%) | 1,048,576, unchanged |
| 2,048 B | 2,728,570 -> 2,211,705 (-18.9%) | 2,922,086 -> 2,405,221 (-17.7%) | 4,194,304, unchanged |

On the same signed 2,048-byte header-heavy and JSON-heavy fixtures, witness
execution fell from 15.441 / 15.486 s to 12.525 / 12.907 s respectively.
Both diagnostics extracted the expected member ID, but did not generate
proofs. In particular, unchanged dyadic sizes mean gate reductions cannot be
translated directly into proof-size reductions.

The packed 2,048-byte circuit was compiled with native Nargo after the
`noir_wasm` compile path trapped with `RuntimeError: unreachable` after
109.70 s (3,481,456 KiB process peak, no OOM). Native compilation completed
in 135.24 s. Fixed-key preparation then took 24.89 s wall, used 5,435,428,864 B
peak cgroup memory, and emitted a 3,680 B key with SHA-256
`78a423525faff67d1185cede458efed00dd2ecaa282a4d0fb9a93b08683ee1c4`; this
digest is pinned only for the packed 2 KiB test profile.

| Proof | Witness | Prover | Whole command wall / cgroup CPU | Proof | Process max RSS | Cgroup peak |
|---|---:|---:|---:|---:|---:|---:|
| A | 12.508 s | 62.254 s | 76.10 / 76.10 s | 14,656 B | 2,869,352 KiB | 7,417,339,904 B |
| B | 12.406 s | 61.805 s | 75.50 / 75.49 s | 14,656 B | 2,811,080 KiB | 7,357,476,864 B |
| C (same signed input as A) | 13.161 s | 66.678 s | 81.13 / 81.08 s | 14,656 B | 2,786,872 KiB | 7,334,985,728 B |

All three proof runs were generated with `THREADS=1`, CPU affinity 0,
`CPUQuota=100%`, and a 12 GiB no-swap cgroup. All 3/3 completed and passed
separate fixed-key verification, with no OOM or timeout. Prover times ranged
from 61.805 to 66.678 s (median 62.254 s); command wall ranged from 75.50 to
81.13 s (median 76.10 s); maximum cgroup peak was 7,417,339,904 B. A third
run sampled 16 OS threads across the process tree; aggregate `pids.peak` was
17, including wrappers, not a per-process backend thread count. The separate
verifiers accepted A, B, and C in 58.47, 59.84, and 59.85 ms. They rejected
changed member ID, Presentation digest, response commitment, modified proof,
and cross-connection proof exchange in both directions. The 2 KiB positive
witness, long-unrelated-key variant, and all 11 prior rejection cases also
passed (75.62 s wall, 2,545,451,008 B cgroup peak, no OOM).

The 2 KiB experimental packet remains 17,086 B raw / 12,345 B gzip, while
the same fixture's Complete request is 5,805 B raw / 1,476 B gzip. The packet
is not an actual Worker POST, and no packed-key proof was run through the
Worker/R2 harness. At 512 B, the two packed-key proofs remained 14,656 B and
17,085 B packet-shaped; their separate verifier and exchanged-proof checks
passed. The actual 512 B Worker/R2 run below uses the earlier `key13-v1` key,
not this packed-key v2 key.

### Compute placement, memory, and cost boundary

The local full-SRS Worker test requires the complete 71,303,296 B SRS for
Barretenberg initialization. Skipping it failed before proof verification
with the backend error requiring `init_crs_factory`. With full SRS, the
Worker's WASM memory grew to 355,074,048 B; Cloudflare documents a 128 MB
isolate limit that includes WASM for both Free and Paid plans. Free CPU is
limited to 10 ms and Paid defaults to 30 s (configurable up to 5 minutes).
The local workerd process-tree RSS and cgroup peak are not isolate
measurements, but the measured WASM memory alone exceeds the hosted isolate
ceiling. Direct
Cloudflare Worker verification is therefore not viable with this backend and
profile. The local 512 B `key13-v1` Worker/R2 trial still accepted one request,
rejected 10 before archive creation, signed the Result, and passed exact-byte
R2 readback and separate-process verification; it measured 17,089 B POST,
17,431 B per-item R2 input plus Result, and 2,325,827,584 B whole-harness
cgroup peak. The 71,303,296 B shared SRS is separate from the per-item R2
amount. Isolate memory is not inferred from that process RSS.

The local NativeUnixSocket proof-verification-only harness passed on
machine-equivalent limits for Trigger.dev `micro` (0.25 vCPU / 0.25 GB),
`small-1x` (0.5 / 0.5), and `small-2x` (1 / 1). Verification itself was
about 59 ms; whole local command wall times were 0.79, 0.41, and 0.26 s, with
82-88 MB process max RSS. The trials rejected altered public input and a
proof from another connection. They did not authenticate the Presentation,
run a Queue job, contact hosted Trigger.dev, or test a complete deployment.

At the currently published compute rates ($0.0000169, $0.0000338, and
$0.0000675 per second, respectively), applying those local whole-command wall
times gives an indicative compute-only estimate per 1,000 successful
proof-verification-only runs of about $0.0134, $0.0139, and $0.0176. This is
not a hosted bill estimate: it excludes cold starts, authentication, queue
and network time, retries, plan fees, and any unmeasured integration work;
retries scale the compute portion with run time. The 2 KiB proof-generation
run itself peaked at 7.42 GB cgroup memory, so it does not fit any of the
three tested Trigger sizes. A larger machine was not tested, and the private
wire/blinder required for proving must not be sent to an external prover.

At the published R2 Standard rate of $0.015/GB-month, 1,000 items at the
measured 17,431 B each are about 17.431 MB-month, or $0.00026/month before
the account's 10 GB free tier. The measured roundtrip used two writes and two
reads per item; 1,000 such items are below the published free Class A/B
operation allowances. Shared SRS storage, Queue/DO charges, and retention
longer than one month are separate. No Raspberry Pi hardware, authenticated
tunnel, hosted Worker, hosted Trigger run, or paid execution was used.

The proof candidate is still small-size, restricted-profile evidence. It
does not establish the 169,994-byte proof, the 120-second same-run
MPC-to-Worker target, a Worker POST below the comparable full-size Complete,
or a valid packed-key R2 item. Keep the product path disabled, APP
Complete-only, and the existing Complete v2 / Sparse v3 contracts unchanged.
Cloudflare's [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
Trigger.dev's [machine presets](https://trigger.dev/docs/machines) and
[compute pricing](https://trigger.dev/pricing#computePricing), and
[R2 pricing](https://developers.cloudflare.com/r2/pricing/) were consulted
for this local placement comparison.

### Reproduction of the packed 2 KiB proof

The fixtures contain synthetic wire, Presentation, and test trust only. Keep
the generated files private; do not print or upload them. Use the existing
fixture set and fixed tools recorded in the preceding section:

```sh
ROOT=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
PKG=$ROOT/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir
LIMITED=$ROOT/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/run-limited.sh
CASE=/tmp/fusou-sparse-semantic.GzwmFy
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs
SCRIPT=$PKG/semantic-small-study.mjs
NARGO=$CASE/tools/nargo
ART=$CASE/circuit-keypack-v2-20261208/2048-full
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 \
  ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 \
  "$LIMITED" "$ART/source" 120 node "$SCRIPT" source
(cd "$ART/semantic-small-circuit" && systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env KEY_ENCODING=packed RESPONSE_LENGTH=2048 \
  ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 "$LIMITED" "$ART/compile" 360 \
  "$NARGO" compile --package require_info_semantic_small)
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 \
  ARTIFACT_DIR=$ART NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json \
  CRS_PATH=$CRS THREADS=1 "$LIMITED" "$ART/prepare" 360 node "$SCRIPT" prepare
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART \
  NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json \
  CRS_PATH=$CRS THREADS=1 PROOF_NAME=keypack-2048-a \
  SIGNED_JSON=$CASE/fixtures-2048/a-signed.json PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  COMPLETE_PRESENTATION_PATH=$CASE/fixtures-2048/a-complete.bin \
  "$LIMITED" "$ART/prove-a" 360 node "$SCRIPT" prove
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART \
  NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json \
  CRS_PATH=$CRS THREADS=1 PROOF_NAME=keypack-2048-b \
  SIGNED_JSON=$CASE/fixtures-2048/b-signed.json PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/b-context.json \
  "$LIMITED" "$ART/prove-b" 360 node "$SCRIPT" prove
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 PROOF_NAME=keypack-2048-a PRESENTATION_PATH=$CASE/fixtures-2048/a-presentation.bin \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  "$LIMITED" "$ART/verify-a" 120 node "$SCRIPT" verify
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 PROOF_NAME=keypack-2048-a PRESENTATION_PATH=$CASE/fixtures-2048/a-presentation.bin \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json OTHER_PROOF=$ART/keypack-2048-b.proof.bin \
  "$LIMITED" "$ART/verify-cross" 120 node "$SCRIPT" verify
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 PROOF_NAME=keypack-2048-b PRESENTATION_PATH=$CASE/fixtures-2048/b-presentation.bin \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/b-context.json OTHER_PROOF=$ART/keypack-2048-a.proof.bin \
  "$LIMITED" "$ART/verify-b-cross" 120 node "$SCRIPT" verify
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=packed RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 SIGNED_JSON=$CASE/fixtures-2048/a-signed.json \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  "$LIMITED" "$ART/negative" 360 node "$SCRIPT" negative
```

This keeps proof creation and independent verification in separate
processes and checks cross-connection proof exchange in both directions.

## 2026-12-08 Field-key/midstate proofs and local Trigger-micro Worker path

All results below use synthetic signed presentations and the existing test-only
trust material. No real-game traffic, hosted execution, deployment, product
configuration, or production setting was used.

### Circuit cost and proof results

The diagnostics use the same 939-byte request. SHA-only and parser-only
circuits are sizing diagnostics, not semantic proofs; their gate counts are
not additive. They show that framing/JSON parsing, rather than SHA alone, was
the larger component at these sizes.

| Response | SHA-only diagnostic | Framing/JSON-only diagnostic | Earlier full circuit | Packed-key full | Field-key + request-midstate full | New dyadic |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 512 B | 106,971 | 601,402 | 700,256 | 587,359 | 473,641 | 524,288 |
| 2,048 B | 202,305 | 2,728,570 | 2,922,086 | 2,405,221 | 2,079,919 | 2,097,152 |
| 4,096 B | — | — | 5,884,526 | — | 4,221,623 | 8,388,608 |

The Field-key profile accumulates the first 13 ASCII bytes of each bounded key
into one base-128 `Field` value instead of four `u32` words. Its fixed
synthetic 939-byte request also precomputes the first 14 SHA-256 blocks; the
remaining request bytes and blinder are still private witnesses, constrained
to the committed request. At 512 B and 2,048 B, this reduced full-circuit
gates by 19.4% and 13.5% respectively relative to packed-key. The 2,048-byte
profile moved below the 2,097,152 dyadic boundary.

An additional 4,096-byte full-circuit compile completed with 4,221,623 gates,
27,319 above the 4,194,304 boundary. It used 229.34 cgroup CPU seconds and
peaked at 6,606,782,464 B in a 12 GiB no-swap cgroup; no OOM occurred. No key
or proof was generated because the dyadic size remained 8,388,608. The
`RESPONSE_ENCODING=bytes` variant was also compiled as a bounded diagnostic:
4,224,614 gates (2,991 more than the word representation), 229.72 cgroup CPU
seconds, and 6,778,871,808 B peak. It did not improve the boundary and was
not used for proof generation.

The proof profiles were built and proved with `THREADS=1`, CPU affinity 0,
`CPUQuota=100%`, `MemoryMax=12G`, and swap disabled. Build/key preparation is
separate from per-proof time. The recorded cgroup CPU usage covers each
process tree; `pids.peak=15` includes wrappers and is not an OS-thread count.
No per-process OS-thread sample was captured for these Field-key proof runs.

| Response | Key preparation | Proof wall / cgroup CPU | Witness / UltraHonk proving | Peak cgroup memory | Separate fixed-key verify |
| --- | --- | --- | --- | ---: | ---: |
| 512 B | 4.294 s; 1,115,635,712 B peak | 13.57 s / 13.579 s | 2.535 s / 10.605 s | 1,516,990,464 B | 59.75 ms |
| 2,048 B A/B | 17.674 s; 4,644,204,544 B peak | 51.68–51.78 s / 51.683–51.778 s | 10.885–10.934 s / 39.671–39.683 s | 6,199,701,504 B | 58.70–59.99 ms |
| 2,304 B B | 20.124 s; 5,420,855,296 B peak | 75.95 s / 75.946 s | 12.813 s / 61.520 s | 7,320,731,648 B | 66.11 ms |

All four generated proofs (512 A, 2,048 A/B, and 2,304 B) were accepted by a
separate process using their pinned verification keys. The two 2,048-byte
proofs were distinct connections with the same member ID and different
unrelated values/key order; exchanging them in both directions was rejected.
The 11-case negative suite passed at 512 B, 2,048 B, and 2,304 B. It rejects
duplicate and escaped-equivalent target keys, wrong hierarchy/types, modified
member values, invalid/truncated chunk framing, Content-Length/Transfer-Encoding
mixing, an unexpected 19th chunk, and changed public member IDs. A long
unrelated-key positive variant also passed.

These are deliberately restricted profiles: HTTP/1.1 identity coding,
exactly 18 non-empty chunks of at most 128 B, bounded object/key/string sizes,
printable ASCII strings, and no JSON escapes or non-ASCII. They do not prove
general `require_info` support. Proofs are 14,656 B, but the experimental
packet-shaped payloads are not Worker POSTs:

| Response | Packet-shaped bytes / gzip | Paired Complete bytes / gzip |
| --- | ---: | ---: |
| 512 B | 17,085 / 11,174 B | 3,756 / 1,510 B |
| 2,048 B A/B | 17,086 / 11,951–11,970 B | 5,805 / 1,476–1,542 B |
| 2,304 B B | 17,087 / 12,339 B | 6,148 / 1,589 B |

Even at these sizes, the packet-shaped payload is larger than Complete. The
2,048-byte proof's `proveMs` is not an MPC-to-Worker measurement.

### Local Worker, Native executor, R2, and placement

The local end-to-end Worker test uses the separate packed-key v2 profile and
fixed key, not the new Field-key/midstate profile. It is local integration
evidence, not a hosted Trigger.dev job. The Worker authenticated the signed
Presentation and rebuilt the public inputs before dispatch. The executor
callback was bound to job ID, input digest, and profile; it returned a
signed Result only after native verification. The original wire and blinder
were not sent to the executor, stored in R2, or logged.

| Measurement | Result |
| --- | ---: |
| Worker POST body, each accepted 2,048-byte candidate | 17,090 B |
| Local executor request body / request including headers | 21,813 / 22,217 B |
| Signed callback body | 674–679 B |
| R2 packet input + signed Result per candidate | 17,090 + 770 = 17,860 B |
| R2 input + Result for two accepted candidates | 35,720 B across four objects |
| Shared CRS, separate from per-candidate storage | 71,303,296 B |
| Worker outcomes | 2 accepted; 10 malformed, modified, cross-connection, profile, or callback-failure cases rejected |

Both accepted jobs passed Result-signature verification, exact-byte R2
readback, and separate-process proof verification. Rejected cases created no
success record. The local executor ran under a 0.25-vCPU / 256 MiB limit:
proof verification took 6.9–7.4 ms, queue wait 0–5 ms, and Worker-to-executor
roundtrip 21–25 ms. Its process-tree peak RSS was 100,896,768 B, cgroup peak
39,452,672 B, and observed process-tree thread count 12; OOM count was zero.
The Node/workerd host process-tree peak was 336,863,232 B. That host RSS is
not an isolate measurement.

The separate full-SRS UltraHonk Worker WASM measurement remains
355,074,048 B, above Cloudflare's 128 MiB per-isolate limit; skipping SRS
previously failed backend initialization. Direct UltraHonk verification in a
Cloudflare Worker is therefore blocked for this backend. The local result
supports only a provisional architecture of Worker-side authentication and
R2 handling with native verification on a small external machine. Hosted
Workers and Trigger.dev were not tested, so this is not deployment evidence.
No Raspberry Pi or tunnel was tested.

Current published Trigger.dev Micro pricing is $0.0000169 per machine-second
plus $0.000025 per production run invocation; the Free plan has $5 monthly
compute credits, Hobby is $10/month with $10 credits, and Pro is $50/month
with $50 credits. A warm local 21–25 ms roundtrip mechanically extrapolates
to $0.000355–$0.000423 compute plus $0.025 invocation per 1,000 runs, or
$0.025355–$0.025423 before plan credits. This is not a hosted bill estimate:
startup, real queue/network time, retries, and account plan were not measured.
A retry that starts execution adds another invocation and compute charge.

At Cloudflare R2 Standard's current $0.015/GB-month, 1,000 items at 17,860 B
each occupy 17.86 MB-month, about $0.000268 before the 10 GB free tier. The
normal idempotent path uses two puts and two reads per new item: outside the
free allowance, about $0.00972 per 1,000 items at current Class A/B rates.
The test's explicit exact-byte readback adds two more reads per item, bringing
the tested request-operation estimate to about $0.01044 per 1,000, excluding
the test-only list operation. The 1,000-item workload is below R2's 1 million
Class A and 10 million Class B monthly free allowances, before other account
usage. Shared CRS is not included in per-item R2 storage.

The 17,090 B POST is from the 2,048-byte synthetic profile and is not a
comparable 169,994-byte response. Neither the 120-second same-run
MPC-to-Worker target nor the 38,514 B compressed-Complete comparison has been
met or measured at real size. Proof generation, Worker integration, and R2
readback were separate runs. Keep APP Complete-only, product Sparse disabled,
and Complete v2 / Sparse v3 unchanged.

### Reproduction

The artifacts from this run are under
`/tmp/fusou-sparse-semantic.GzwmFy/circuit-components-20261208/`; fixtures are
under `/tmp/fusou-sparse-semantic.GzwmFy/fixtures-{512,2048,2304}`. The
following regenerates and separately verifies 2,048-byte proof A. To repeat
proof B or the 512/2,304-byte profiles, substitute the matching fixture paths,
`PROOF_NAME`, `RESPONSE_LENGTH`, and artifact directory.

```sh
ROOT=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
PKG=$ROOT/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir
LIMITED=$ROOT/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/run-limited.sh
CASE=/tmp/fusou-sparse-semantic.GzwmFy
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs
ART=$CASE/circuit-components-20261208/2048-field-key-midstate-full
SCRIPT=$PKG/semantic-small-study.mjs
NARGO=$CASE/tools/nargo
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
  KEY_ENCODING=field CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 \
  ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 node "$SCRIPT" source
(cd "$ART/semantic-small-circuit" && systemd-run --user --scope \
  -p CPUQuota=100% -p AllowedCPUs=0 -p MemoryMax=12G -p MemorySwapMax=0 -- \
  taskset -c 0 env KEY_ENCODING=field RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART \
  CRS_PATH=$CRS THREADS=1 "$LIMITED" "$ART/compile" 360 \
  "$NARGO" compile --package require_info_semantic_small)
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
  KEY_ENCODING=field CIRCUIT_COMPONENT=full RESPONSE_LENGTH=2048 \
  ARTIFACT_DIR=$ART NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json \
  CRS_PATH=$CRS THREADS=1 "$LIMITED" "$ART/prepare" 360 node "$SCRIPT" prepare
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
  KEY_ENCODING=field RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART \
  NARGO_PROGRAM=$ART/semantic-small-circuit/target/require_info_semantic_small.json \
  CRS_PATH=$CRS THREADS=1 PROOF_NAME=field-midstate-2048-a \
  SIGNED_JSON=$CASE/fixtures-2048/a-signed.json \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  COMPLETE_PRESENTATION_PATH=$CASE/fixtures-2048/a-complete.bin \
  "$LIMITED" "$ART/prove-a" 360 node "$SCRIPT" prove
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
  KEY_ENCODING=field RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 \
  PROOF_NAME=field-midstate-2048-a \
  PRESENTATION_PATH=$CASE/fixtures-2048/a-presentation.bin \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  "$LIMITED" "$ART/verify-a" 120 node "$PKG/semantic-small-study.mjs" verify
```

For the A/B connection-swap rejection, generate B by repeating the prove
command with the `b-` fixture paths and `PROOF_NAME=field-midstate-2048-b`,
then run the verifier with `OTHER_PROOF=$ART/field-midstate-2048-b.proof.bin`
for A and the reciprocal A proof for B. Run the existing `negative` command
with the matching signed fixture and public context for the 11 rejection
witnesses.

```sh
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
  KEY_ENCODING=field RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 \
  PROOF_NAME=field-midstate-2048-a \
  PRESENTATION_PATH=$CASE/fixtures-2048/a-presentation.bin \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  OTHER_PROOF=$ART/field-midstate-2048-b.proof.bin \
  "$LIMITED" "$ART/verify-a-cross" 120 node "$SCRIPT" verify
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
  KEY_ENCODING=field RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 \
  PROOF_NAME=field-midstate-2048-b \
  PRESENTATION_PATH=$CASE/fixtures-2048/b-presentation.bin \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/b-context.json \
  OTHER_PROOF=$ART/field-midstate-2048-a.proof.bin \
  "$LIMITED" "$ART/verify-b-cross" 120 node "$SCRIPT" verify
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
  KEY_ENCODING=field RESPONSE_LENGTH=2048 ARTIFACT_DIR=$ART CRS_PATH=$CRS \
  THREADS=1 SIGNED_JSON=$CASE/fixtures-2048/a-signed.json \
  PUBLIC_CONTEXT_JSON=$CASE/fixtures-2048/a-context.json \
  "$LIMITED" "$ART/negative" 360 node "$SCRIPT" negative
```

The local packed-key Worker runner is
`packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/run-semantic-small-packed-trigger-workerd.mjs`;
it takes `MODULES WRANGLER_PACKAGE_JSON ARTIFACT_DIR FIXTURES` and requires
`AUTH_MODULE_DIR`, `CRS_PATH`, and a temporary `TRIGGER_SECRET_PATH`. It must
be run with the pinned test dependencies and local executor, not production
credentials. The temporary secret used for this run was removed after the
executor stopped. Current platform and pricing references are
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[Trigger.dev pricing](https://trigger.dev/pricing), and
[R2 pricing](https://developers.cloudflare.com/r2/pricing/).

## 2026-12-08 Fixed-header 4 KiB proofs, dynamic request A/B, and fresh Worker run

This update uses only synthetic signed TLS presentations. The worktree remained
on `tlsn-first-testplay-migration-20261203` at
`95a3c6a033f54d227aa2589649b719e829572c84`; pre-existing staged/unstaged and
untracked changes were preserved. `justfile` and APP roaming settings were not
read, searched, diffed, or changed. No `.codegraph/` directory or indexed graph
was available. No deployment, hosted/paid execution, real-game traffic,
production setting, commit, or push was performed.

### Fixed synthetic response-header profiles

The generic 4,096-byte Field-key profile remains at 4,221,623 gates and
8,388,608 dyadic size. Two deliberately separate profiles now specialize the
exact synthetic response header and seed SHA-256 from its midstate. They do
not broaden the generic profile or establish support for arbitrary 4 KiB
responses.

| Profile | Fixed header / private suffix | JSON body | Gates / dyadic | Compile wall / max RSS | Key prep wall / max RSS | Witness / prove / total wall | Proof / packet-shaped bytes | Separate verify |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Header-midstate 32 blocks | 2,048 / 2,048 B | 1,928 B, bounded values and at most 8 properties/object | 2,067,076 / 2,097,152 | 100.64 s / 3,322,572 KiB | 20.80 s / 1,348,128 KiB | 11.510 / 39.841 / 52.44 s | 14,656 / 17,086 B; diagnostic gzip 11,947 B | 58.53 ms |
| Header-midstate 60 blocks | 3,840 / 256 B | 154 B | 271,933 / 524,288 | 9.57 s / 518,084 KiB | 3.25 s / 269,500 KiB | 1.756 / 8.596 / 10.64 s | 14,656 / 17,085 B; diagnostic gzip 11,165 B | 58.36 ms |

Both use the same fixed 939-byte request, 18 non-empty chunks (each at most
128 bytes), identity coding, and the bounded ASCII JSON contract. Their
verification-key SHA-256 digests are respectively
`ca1ea7a8da3d07cf50c82d2caf7cd5658c4b90e359dc71de39f739f71ba2f769` and
`d007008c06c9ab6efced8a006e48adca67bd3b3923509386c695ac4465d41c4c`.
The 12-case negative suite passed for each profile, including duplicate and
escaped-equivalent target keys, wrong hierarchy/type, altered member ID,
invalid/truncated chunk framing, Content-Length/Transfer-Encoding mixing, a
19th chunk, and changed authenticated request input. Each proof was accepted
in a separate process with its pinned key. These packet-shaped byte counts are
not Worker POST or R2 measurements.

All compile/key/proof commands used one configured thread, `CPUQuota=100%`,
`AllowedCPUs=0`, `MemoryMax=12G`, and swap disabled. Max RSS above is
`/usr/bin/time -v` process RSS; a cgroup memory peak was not retained for those
commands. The 60-block profile is especially narrow: 3,840 bytes of response
header are constants and only a 256-byte suffix is private. The 32-block
profile does prove a 1,928-byte JSON body, but still fixes the full preceding
2,048-byte synthetic header. The `time -v` user+system counters were 12.86 s
(32 blocks) and 2.09 s (60 blocks); these are Node client counters, not a
captured cgroup total for the native prover. Neither profile is enabled for
product use.

### Bounded dynamic-request comparison

`sparse_mpc_study.rs` now accepts `REQUEST_SUFFIX_CHAR` for synthetic fixtures.
The experimental Field-key dynamic profile keeps request bytes 0–895 fixed
and permits only the final 43 request-body bytes to be lowercase ASCII. The
entire 939-byte request plus its blinder is still hashed against the
Notary-authenticated request commitment. This is a bounded suffix experiment,
not arbitrary-request support.

| Dynamic request mode | Gates / dyadic | One-time compile + key preparation wall / max RSS | Per-proof witness / prover time | Total proof wall / max RSS | Proof / packet-shaped bytes |
|---|---:|---:|---:|---:|---:|
| First 14 SHA blocks precomputed | 474,175 / 524,288 | 32.06 s / 1,399,332 KiB | 2.582 / 10.489 s (A); 2.632 / 10.548 s (B) | 13.51 s / 665,136 KiB (A); 13.57 s / 666,264 KiB (B) | 14,656 / 17,087 B (A), 14,656 / 17,086 B (B) |
| No request midstate | 529,423 / 1,048,576 | 32.82 s / 1,462,216 KiB | 2.580 / 16.156 s (A) | 19.11 s / 652,980 KiB | 14,656 / 17,087 B |

Two independent 512-byte-response MPC sessions used suffixes `a` and `b`;
both proofs verified with the same dynamic-midstate key, and exchanging them
against the other session's signed public context was rejected in both
directions. The negative suite also changed an allowed suffix byte while
retaining the old authenticated commitment and rejected it. The no-midstate
proof independently verified as well. Midstate saved 55,248 gates and about
5.67 seconds of prover time in this comparison; proof size stayed 14,656 B.
The fixed-request 512-byte baseline is 473,641 gates, so allowing the bounded
suffix added 534 gates. The response and request formats remain synthetic and
restricted. The `time -v` user+system counters were 3.10 / 3.11 s for the two
midstate proofs and 3.04 s for the no-midstate proof; these are process
counters, not a retained total for the native prover cgroup.

### Fresh 2 KiB MPC → proof → Worker/executor/R2

A new 939-byte request / 2,048-byte chunked response was generated by the
local paired-stream MPC tool with the existing synthetic identity. The
MPC-side command took 2.14 seconds and peaked at 612,456 KiB RSS. Its fresh
Presentation produced a 14,656-byte proof with 11.231 seconds witness time,
39.054 seconds proving time, 6.67 ms local self-verification, 51.43 seconds
total proving-process wall, and 2,478,492 KiB process max RSS. Proof generation
used one configured thread and a one-CPU scope.

The local Field-key Worker run then authenticated the Presentation and
reconstructed public inputs itself, dispatched the proof to the local
NativeUnixSocket executor, signed a Result, persisted it, read exact bytes
back from R2, and reverified in separate processes. From the timestamp just
before MPC through the first successful Worker response (including R2 put),
the same-run elapsed time was **68,653 ms**. R2 readback was separate at
50.11 ms; the two separate-process proof verifications took 58.57 and 58.01
ms. This is only a 2 KiB fixture and does not establish the 169,994-byte /
120-second target.

| Measurement | Result |
|---|---:|
| Field Worker POST, fresh proof / other connection | 17,089 / 17,090 B (gzip 11,949 / 11,955 B) |
| Paired Complete POST / gzip | 5,804 B / 1,519 B |
| R2 input + signed Result per job | 17,879 / 17,880 B (790-byte Result each) |
| Total for both R2 input + Result pairs | 35,759 B |
| Worker → executor request, including HTTP headers | 22,232 B per job |
| Original wire / blinder / Presentation bytes sent to executor | 0 / 0 / 0 B |
| Executor cap / cgroup peak / process-tree peak RSS | 250,000,000 B configured (249,999,360 B effective) / 44,015,616 B / 104,226,816 B |
| Executor CPU / memory result | 25% quota, CPU 0, one configured thread, 12 observed OS threads; no OOM |
| Local Workerd/Node process-tree peak RSS | 343,773,184 B; isolate memory not directly observed |

The executor cgroup accumulated 2.662633 CPU seconds across its 14 task
requests, including valid, invalid, and idempotent cases. Shared CRS
71,303,296 B is excluded from the per-job R2 totals.

Two Worker jobs succeeded; 13 malformed, modified, cross-connection, profile,
job-binding, or callback cases were rejected. Both directions of same-ID
cross-connection proof substitution were rejected before success records.
Result signatures, exact-byte R2 readback, duplicate-submission idempotency,
and separate-process verification passed. The sparse packet is larger than
Complete for this fixture; therefore this is integration evidence, not a
compression win. Hosted Workers/Trigger.dev and the 169,994-byte input remain
unmeasured. Keep APP Complete-only and product Sparse disabled; Complete v2,
Sparse v3, production settings, Stage A/B/C, and Production acceptance are
unchanged.

### Reproduction

All private synthetic fixtures, proofs, and keys from this run are under
`/tmp/fusou-sparse-semantic.GzwmFy`; do not copy signed fixture JSON into
logs, Worker packets, or source control. The local MPC executable was rebuilt
with Rust 1.98.1, `--locked --offline`, from the disposable copy described in
the experiment README. For the 2 KiB path, the following uses the saved Field
program/key and B proof:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
CASE=/tmp/fusou-sparse-semantic.GzwmFy
RUN=$CASE/rerun-field-2048
BASE=$CASE/circuit-components-20261208/2048-field-key-midstate-full
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs
MPC=/tmp/fusou-sparse-zk.C8AYu1/tls-target/release/examples/sparse_mpc_study
SCRIPT=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs
EXECUTOR=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-profile-trigger-executor.mjs
RUNNER=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/run-semantic-small-packed-trigger-workerd.mjs
WRANGLER=/home/ogu-h/Documents/GitHub/FUSOU/node_modules/.pnpm/wrangler@4.135.0_@cloudflare+workers-types@5.20261113.1_@types+node@26.6.2/node_modules/wrangler/package.json
MODULES=$CASE/worker-memory-full-auth-20261208/modules
SECRET=/tmp/fusou-semantic-field-rerun.trigger-secret

# Re-run the saved 4 KiB fixed-header proofs and the dynamic-request A/B proofs.
for blocks in 32 60; do
  ART=$CASE/circuit-components-20261208/4096-field-fixed-header-$blocks
  FIX=$CASE/4096-fixed-header
  for command in negative prove; do
    PROOF_NAME=field-header$blocks-4096
    systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
      -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
      ARTIFACT_DIR=$ART RESPONSE_LENGTH=4096 KEY_ENCODING=field \
      RESPONSE_HEADER_PREFIX_BLOCKS=$blocks SIGNED_JSON=$FIX/signed-$blocks.json \
      PUBLIC_CONTEXT_JSON=$FIX/context-$blocks.json THREADS=1 \
      PROOF_NAME=$PROOF_NAME node "$SCRIPT" "$command"
  done
  systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
    -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
    ARTIFACT_DIR=$ART RESPONSE_LENGTH=4096 KEY_ENCODING=field \
    RESPONSE_HEADER_PREFIX_BLOCKS=$blocks \
    PRESENTATION_PATH=$FIX/presentation-$blocks.bin \
    PUBLIC_CONTEXT_JSON=$FIX/context-$blocks.json \
    PROOF_PATH=$ART/field-header$blocks-4096.proof.bin THREADS=1 \
    node "$SCRIPT" verify
done

for mode in on off; do
  ART=$CASE/dynamic-request-512/field-$mode
  FIX=$CASE/dynamic-request-512
  NAME=dynamic-request-a
  if [ "$mode" = off ]; then NAME=dynamic-request-a-no-midstate; fi
  if [ "$mode" = on ]; then
    systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
      -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
      ARTIFACT_DIR=$ART RESPONSE_LENGTH=512 KEY_ENCODING=field \
      REQUEST_MODE=dynamic REQUEST_MIDSTATE=on SIGNED_JSON=$FIX/signed-a.json \
      PUBLIC_CONTEXT_JSON=$FIX/context-a.json THREADS=1 node "$SCRIPT" negative
  fi
  systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
    -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
    ARTIFACT_DIR=$ART RESPONSE_LENGTH=512 KEY_ENCODING=field \
    REQUEST_MODE=dynamic REQUEST_MIDSTATE=$mode SIGNED_JSON=$FIX/signed-a.json \
    PUBLIC_CONTEXT_JSON=$FIX/context-a.json PROOF_NAME=$NAME THREADS=1 \
    node "$SCRIPT" prove
  if [ "$mode" = on ]; then
    systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
      -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
      ARTIFACT_DIR=$ART RESPONSE_LENGTH=512 KEY_ENCODING=field \
      REQUEST_MODE=dynamic REQUEST_MIDSTATE=on SIGNED_JSON=$FIX/signed-b.json \
      PUBLIC_CONTEXT_JSON=$FIX/context-b.json PROOF_NAME=dynamic-request-b THREADS=1 \
      node "$SCRIPT" prove
    systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
      -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
      ARTIFACT_DIR=$ART RESPONSE_LENGTH=512 KEY_ENCODING=field \
      REQUEST_MODE=dynamic REQUEST_MIDSTATE=on \
      PRESENTATION_PATH=$FIX/presentation-a.bin PUBLIC_CONTEXT_JSON=$FIX/context-a.json \
      PROOF_PATH=$ART/dynamic-request-a.proof.bin \
      OTHER_PROOF=$ART/dynamic-request-b.proof.bin THREADS=1 node "$SCRIPT" verify
    systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
      -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
      ARTIFACT_DIR=$ART RESPONSE_LENGTH=512 KEY_ENCODING=field \
      REQUEST_MODE=dynamic REQUEST_MIDSTATE=on \
      PRESENTATION_PATH=$FIX/presentation-b.bin PUBLIC_CONTEXT_JSON=$FIX/context-b.json \
      PROOF_PATH=$ART/dynamic-request-b.proof.bin \
      OTHER_PROOF=$ART/dynamic-request-a.proof.bin THREADS=1 node "$SCRIPT" verify
  else
    systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
      -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
      ARTIFACT_DIR=$ART RESPONSE_LENGTH=512 KEY_ENCODING=field \
      REQUEST_MODE=dynamic REQUEST_MIDSTATE=off \
      PRESENTATION_PATH=$FIX/presentation-a.bin PUBLIC_CONTEXT_JSON=$FIX/context-a.json \
      PROOF_PATH=$ART/dynamic-request-a-no-midstate.proof.bin \
      THREADS=1 node "$SCRIPT" verify
  fi
done

umask 077
mkdir -m 700 -p "$RUN/artifact" "$RUN/fixtures"
cp "$BASE/semantic-small.program.json" "$BASE/semantic-small.vk.bin" "$RUN/artifact/"
cp "$BASE/field-midstate-2048-b.proof.bin" "$BASE/field-midstate-2048-b.public-inputs.bin" "$RUN/artifact/"
cp "$CASE/fixtures-2048/b-signed.json" "$CASE/fixtures-2048/b-context.json" \
  "$CASE/fixtures-2048/b-presentation.bin" "$CASE/fixtures-2048/b-complete.bin" "$RUN/fixtures/"

MPC_START_EPOCH_MS=$(date +%s%3N)
printf '%s\n' "$MPC_START_EPOCH_MS" > "$RUN/mpc-start-epoch.txt"
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- /usr/bin/time -v env \
  REQUEST_SUFFIX_CHAR=t "$MPC" "$RUN/fixtures/a-signed.json" 2048 \
  "$CASE/fresh-mpc-field-2048/body.json" "$CASE/fixtures-512/identity" \
  "$RUN/fixtures/a-complete.bin"

RUN=$RUN node --input-type=module -e 'import {readFile,writeFile} from "node:fs/promises"; const r=process.env.RUN; const x=JSON.parse(await readFile(`${r}/fixtures/a-signed.json`,"utf8")); const c={attestation_id:x.attestation_id,host:x.host,member_id:x.member_id,presentation_digest:x.presentation_digest,request_length:x.request_length,request_sha256_commitment:x.request_sha256_commitment,response_length:x.response_length,response_sha256_commitment:x.response_sha256_commitment}; await writeFile(`${r}/fixtures/a-context.json`,JSON.stringify(c),{mode:0o600}); await writeFile(`${r}/fixtures/a-presentation.bin`,Buffer.from(x.presentation),{mode:0o600});'
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- env CRS_PATH=$CRS \
  ARTIFACT_DIR=$RUN/artifact RESPONSE_LENGTH=2048 KEY_ENCODING=field \
  SIGNED_JSON=$RUN/fixtures/a-signed.json PUBLIC_CONTEXT_JSON=$RUN/fixtures/a-context.json \
  PROOF_NAME=field-mpc-rerun THREADS=1 node "$SCRIPT" prove

node --experimental-strip-types "$EXECUTOR" create-secret "$SECRET"
systemd-run --user --scope -p CPUQuota=25% -p AllowedCPUs=0 \
  -p MemoryMax=250000000 -p MemorySwapMax=0 -- env STUDY_PROFILE=field \
  ARTIFACT_DIR=$RUN/artifact CRS_PATH=$CRS TRIGGER_SECRET_PATH=$SECRET \
  node --experimental-strip-types "$EXECUTOR" serve
# In a second local terminal, run the Worker adapter:
MPC_START_EPOCH_MS=$(cat "$RUN/mpc-start-epoch.txt")
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- env \
  CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false \
  STUDY_PROFILE=field STUDY_PROOF_NAME_A=field-mpc-rerun \
  STUDY_PROOF_NAME_B=field-midstate-2048-b MPC_START_EPOCH_MS=$MPC_START_EPOCH_MS \
  AUTH_MODULE_DIR=$MODULES TRIGGER_SECRET_PATH=$SECRET \
  FUSOU_LOCAL_TRIGGER_URL=http://127.0.0.1:19003 CRS_PATH=$CRS \
  node --experimental-strip-types "$RUNNER" "$MODULES" "$WRANGLER" \
  "$RUN/artifact" "$RUN/fixtures"
```

For the local Worker/R2 run, create a temporary secret with
`node --experimental-strip-types <executor.mjs> create-secret <private-path>`,
start `<executor.mjs> serve` under a separate `CPUQuota=25%`,
`MemoryMax=250000000`, `AllowedCPUs=0` scope using `STUDY_PROFILE=field`,
then run
`run-semantic-small-packed-trigger-workerd.mjs MODULES WRANGLER_PACKAGE_JSON ARTIFACT_DIR FIXTURES`
with `STUDY_PROFILE=field`, the two proof-name overrides,
`MPC_START_EPOCH_MS` from before MPC, `AUTH_MODULE_DIR`, `CRS_PATH`, and
`TRIGGER_SECRET_PATH`. The runner shuts down the local executor after a
successful run. Remove the specific temporary secret only after confirming
the executor has stopped.

## 2026-12-09 Generic-header 4 KiB compact flags and multi-position request — test-only

This update adds an experimental parser-state variant and a separate
multi-position request profile. It does not change the default bounded-count
key, the existing fixed-request profiles, the local Worker profile, APP
Complete-only behavior, or product Sparse enablement.

### Generic-header 4,096-byte semantic proof

The full generic-header Field-key circuit with the existing property counter
measured 4,221,623 gates / 8,388,608 dyadic. In the new
`JSON_PROPERTY_MODE=compact-flags` profile, the object-property count state is
represented by compact flags rather than the bounded counter. The parse-only
diagnostic fell from 3,957,139 to 3,842,867 gates (114,272 fewer); the full
circuit fell to **4,107,352 gates**, 114,271 fewer (2.71%). Its rounded size is
**4,194,304**, now 86,952 gates below that boundary. This is a separate
profile: fixed request with the first 14 request SHA-256 blocks precomputed,
Field key, full semantic circuit, 4,096-byte response, no fixed response
header, printable ASCII JSON without escapes/non-ASCII, and the existing
18-nonempty-chunk / 128-byte-per-chunk limits. The legacy bounded-count key
remains unchanged. The compact-flags key SHA-256 is
`4a4ed515e81f9e47bf43d6f563049b17f39f2c450eea457ed89e2ad5b2d68041`.

Two independently generated signed synthetic responses had the same 4,096
wire length, but stressed different portions of that wire:

| Fixture | JSON body | Header | Chunks (maximum payload) | Witness / prove | Proof and packet-shaped size |
|---|---:|---:|---:|---:|---:|
| `header-long` | 68 B | 3,926 B | 18 (5 B) | 26.244 s / 79.284 s | proof 14,656 B; packet shape 17,086 B, gzip 12,342 B |
| `body-long` | 2,120 B, 20 root properties | 1,856 B | 18 (119 B) | 25.724 s / 80.621 s | proof 14,656 B; packet shape 17,086 B, gzip 12,341 B |

Both proofs passed the local proof check and separate fixed-key verification
against their own signed Presentation context. The separate verification took
66.28 ms (`body-long`) and 59.21 ms (`header-long`). Each rejected a changed
member ID, Presentation digest, transcript commitment, modified proof, and the
other fixture's proof. The `body-long` semantic/framing suite accepted the
signed witness, a long unrelated key, and a nine-property root object; it
rejected duplicate and escaped-equivalent target keys, wrong hierarchy/types,
changed member value, malformed/truncated chunk framing, mixed
Content-Length/Transfer-Encoding, a nineteenth chunk, changed public ID, and
the changed fixed request.

Each proof run used `THREADS=1`, CPU 0, `CPUQuota=100%`, a 12-GiB cgroup cap,
and swap disabled. `time -v` reported process RSS of 4,782,340 KiB
(`body-long`) and 4,779,208 KiB (`header-long`); the broader cgroup peaks were
12,397,858,816 B and 12,207,300,608 B, respectively, with zero OOM events
under a 12,884,901,888-B limit. The cgroup figure includes the native
Barretenberg child process; the `time -v` RSS is not a process-tree total.
Measured wall was 108.47 s and 107.66 s, and cgroup CPU was 108.25 s and
107.56 s. These are proof-only runs over already-created signed fixtures,
not MPC-start-to-Worker-completion trials. The packet shape is the experiment's
13-byte length-prefixed format, **not an existing Worker POST**. No Worker or
R2 test was run for this new 4-KiB profile, so neither the 120-second
end-to-end target nor the 38,514-B Complete comparison is established.

### Multi-position request A/B and midstate comparison

The Field-key request profile now allows only lowercase ASCII at byte ranges
`[800,816)` and `[896,939)` of the fixed 939-byte request. Every other byte is
checked against the canonical synthetic request. The `on` key precomputes the
first 12 SHA-256 blocks (768 bytes) as circuit constants; the `off` key hashes
the authenticated request without a precomputed prefix. Neither mode accepts
a prover-supplied midstate. Both retain the same TLS Presentation-bound
request commitment and response/JSON constraints.

Fresh synthetic MPC sessions used request A (`a` in the header range, `b` in
the trailing body range) and request B (`c`, `d`); each authenticated the
same 512-byte synthetic response and member ID. Their request SHA-256
identifiers were
`7df14ec8701abceaec2c9328418bc337c1acf2dcf3d7be0e295b414e3a79451b`
and
`8d2a6b9ff254248c5222711ecfb1ac5de63085b7b689b4ab6381028624d30062`.
The fixed verification-key digests are:

| Mode | Gates / dyadic | Source / bytecode | Verification-key SHA-256 |
|---|---:|---:|---|
| 12-block midstate on | 482,268 / 524,288 | 55,661 / 54,107,618 B | `c611708a3229fda9b2fefcd86087aa6e1d271573544f1f5500c12e51db017426` |
| Midstate off | 529,623 / 1,048,576 | 79,407 / 54,114,782 B | `7b21ae3b330f9a179fe3877f5ca455c93a4e8490ebf8af88e66d189a19bcbca1` |

The midstate version removes 47,355 gates (8.94%) and halves the dyadic size.
The same-key proof and rejection results were:

| Mode / request | Witness | Prove | Command wall | Process RSS / cgroup peak | Proof / packet-shaped gzip | Separate verify |
|---|---:|---:|---:|---:|---:|---:|
| on / A | 2.526 s | 10.759 s | 13.69 s | 643,460 KiB / 1,473,789,952 B | 14,656 / 11,179 B | 58.54 ms |
| on / B | 2.525 s | 10.890 s | 13.82 s | 649,532 KiB / 1,479,864,320 B | 14,656 / 11,177 B | 79.94 ms |
| off / A | 2.632 s | 16.526 s | 19.55 s | 660,144 KiB / 1,651,032,064 B | 14,656 / 11,570 B | 64.55 ms |
| off / B | 2.529 s | 16.506 s | 19.44 s | 654,996 KiB / 1,660,903,424 B | 14,656 / 11,572 B | 78.46 ms |

All four proof runs used one configured thread, CPU 0, a 100% CPU quota, and
had zero OOM events. A separate-process verifier accepted each proof against
its own Presentation and rejected modified public ID, Presentation digest,
commitment, proof, and the other connection's proof. Both request-range
mutations with a stale authenticated commitment were rejected in the on and
off negative suites. Each suite also passed the semantic/framing regressions.
The on-midstate proofs were 34.5% faster at the prover stage in this small
input, with unchanged proof size; this is a fixed synthetic request profile,
not evidence that arbitrary production requests can use the same prefix.
These profiles are not connected to the Worker/executor/R2 runner.

The first MPC attempt used the generator's default response, whose header
omits the semantic fixture's `X-Synthetic` prefix. The successful A/B fixtures
therefore passed an explicit local JSON body file to the generator. The
generator change `REQUEST_HEADER_VARIANT_CHAR` changes bytes 800–815; combine
it with `REQUEST_SUFFIX_CHAR` to produce the two allowed request ranges.
`signed.json` outputs contain private synthetic wire bytes and blinders; keep
them in the mode-0700 scratch directory and do not print or commit them.

#### Reproduction

Use the already-created private disposable TLSN copy if it is still present;
otherwise recreate that copy following the experiment README, apply current
working diffs, and use Rust 1.98.1 with the locked offline build. In this
session the copy and artifacts are under `/tmp/fusou-sparse-zk.C8AYu1` and
`/tmp/fusou-sparse-semantic-20261209`.

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
TRIAL=/tmp/fusou-sparse-zk.C8AYu1
CASE=/tmp/fusou-sparse-semantic-20261209
MPC_COPY=$TRIAL/tls/packages/FUSOU-TLSN-VERIFIER
TARGET=$TRIAL/tls-target
MPC=$TARGET/release/examples/sparse_mpc_study
FIX=$CASE/multi-request-fixtures
SCRIPT=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs
LIMITED=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/run-limited.sh
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs

cp "$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/sparse_mpc_study.rs" \
  "$MPC_COPY/examples/sparse_mpc_study.rs"
CARGO_TARGET_DIR=$TARGET cargo +1.98.1 build --manifest-path "$MPC_COPY/Cargo.toml" \
  --release --example sparse_mpc_study --locked --offline

umask 077
mkdir -m 700 -p "$FIX"
node -e 'require("node:fs").writeFileSync(process.argv[1],JSON.stringify({api_result:1,api_data:{api_basic:{api_member_id:12345678}}}),{mode:0o600})' \
  "$FIX/response-body.json"
REQUEST_HEADER_VARIANT_CHAR=a REQUEST_SUFFIX_CHAR=b \
  "$MPC" "$FIX/multi-a.synthetic.json" 512 "$FIX/response-body.json"
REQUEST_HEADER_VARIANT_CHAR=c REQUEST_SUFFIX_CHAR=d \
  "$MPC" "$FIX/multi-b.synthetic.json" 512 "$FIX/response-body.json"
for name in multi-a multi-b; do
  node -e 'const fs=require("node:fs");const p=process.argv[1],x=JSON.parse(fs.readFileSync(p));fs.writeFileSync(p.replace(".synthetic.json",".presentation.bin"),Buffer.from(x.presentation),{mode:0o600});fs.writeFileSync(p.replace(".synthetic.json",".root.der"),Buffer.from(x.root_der),{mode:0o600})' \
    "$FIX/$name.synthetic.json"
  "$MPC" inspect "$FIX/$name.presentation.bin" "$FIX/$name.root.der" 12345678 \
    > "$FIX/$name.context.json"
done

for mode in on off; do
  if [ "$mode" = on ]; then ART=$CASE/multi-request-midstate-source
  else ART=$CASE/multi-request-no-midstate-source; fi
  for op in source measure prepare; do
    systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
      -p MemoryMax=12G -p MemorySwapMax=0 -- taskset -c 0 env \
      KEY_ENCODING=field REQUEST_MODE=multi-position REQUEST_MIDSTATE=$mode \
      RESPONSE_LENGTH=512 CIRCUIT_COMPONENT=full JSON_PROPERTY_MODE=bounded-count \
      ARTIFACT_DIR=$ART CRS_PATH=$CRS THREADS=1 \
      "$LIMITED" "$ART/$op" 600 node "$SCRIPT" "$op"
  done
done
```

For each mode, run `negative` and `prove` with the matching
`SIGNED_JSON=$FIX/multi-{a|b}.synthetic.json` and
`PUBLIC_CONTEXT_JSON=$FIX/multi-{a|b}.context.json`; use unique
`PROOF_NAME=multi-a-on`, `multi-b-on`, `multi-a-off`, and `multi-b-off`.
`verify` takes the corresponding `.presentation.bin`, context, proof path,
and the other request's proof as `OTHER_PROOF`. For the generic 4-KiB pair,
use `KEY_ENCODING=field JSON_PROPERTY_MODE=compact-flags RESPONSE_LENGTH=4096`,
`SIGNED_JSON=$CASE/4096-fixtures/{body-long|header-long}.signed.json`, and
the matching `.context.json`; artifacts are in
`$CASE/4096-compact-flags-full`. The recorded test commands cap proving at
one CPU and 12 GiB; do not aggregate their proof-only wall time with the
separate fixture-generation run.

## 2026-12-09 Long-JSON 4 KiB profile and Worker/R2 integration — test-only

The generic-header 4,096-byte compact-flags circuit was further changed into
a separate long-JSON profile. The profile keeps the exact 939-byte synthetic
request and the 4,096-byte TLS response, but permits HTTP field-value header
bytes, up to 256 payload bytes in each of exactly 18 non-empty chunks, and
JSON strings bounded by the authenticated response length rather than a
128-byte circuit counter. It still rejects unsupported JSON escapes and
non-ASCII, verifies the same response SHA-256 commitment as the original
authenticated wire, and checks the requested hierarchy, type, and unique
member-ID path. It does not fix undisclosed values to a template: unrelated
values can change but are limited to printable-ASCII strings and unsigned
integers of at most eight digits. Arrays, booleans, null, and unrecognized
nested objects remain unsupported. The profile does not enable gzip/content
coding or larger responses.

The new profile ID is
`synthetic-require-info-semantic-keyfield-v3-midstate-v1-full-4096-byte-v1-compact-object-flags-v1-chunk-256-http-field-value-unbounded-json-string-v1`;
its pinned verification-key SHA-256 is
`d128964efe8804d200297a1e0dbd2daf518aac582e43949ffe7f64e53905857a`.
The 3,600-byte JSON fixture has a 376-byte header and a largest chunk of
201 bytes. A contrasting fixture has a 68-byte JSON body, a 3,926-byte
header, and a largest chunk of 5 bytes. Both authenticate exactly 4,096
response bytes, use the same fixed key, and produce 14,656-byte proofs.
Independent verification took about 58–59 ms per proof; each proof was
rejected against the other connection.
Under that same key, the semantic suite accepted changed header values,
shorter valid JSON, a long unrelated key/value, and a nine-property root
object. It rejected duplicate and escaped-equivalent target keys, wrong
hierarchy or types, changed member value, 257-byte and malformed/truncated
chunks, Content-Length/Transfer-Encoding mixing, a nineteenth chunk, changed
public member ID, and a changed fixed request.

| Circuit diagnostic | Gates | Dyadic |
|---|---:|---:|
| Previous 4 KiB compact-flags profile | 4,107,352 | 4,194,304 |
| Long-JSON profile, parse-only | 3,725,597 | 4,194,304 |
| Long-JSON profile, full | 3,990,082 | 4,194,304 |

The full profile saves 117,270 gates (2.85%) versus the prior 4 KiB profile.
The parse-only diagnostic is 93.37% of the full circuit; it is not an
additive parser-only cost because common constraints remain in that build.
The WASM compiler traps on this parse-only build, so the diagnostic was
compiled with native Nargo 1.0.0-beta.20 and measured by Barretenberg from
the resulting program. This decomposition confirms that parsing/framing,
not the small fixed-key proof encoding, dominates the current circuit. It
does not justify scaling this byte-per-byte circuit to 169,994 bytes.
The native parse-only compile used one CPU (`CPUQuota=100%`, CPU 0) and a
12-GiB no-swap scope: 3:49.73 wall, 229.65 s user+system, and 6,303,936 KiB
maximum process RSS, with zero swaps. The generated source was 44,056 B and
bytecode 488,544,322 B. Barretenberg initialization and circuit sizing took
6.154 s and 5.411 s. systemd did not retain the compile scope's cgroup
`MemoryPeak`, so the process RSS is the available peak metric.

The long-body proof's witness and prover phases took 29.538 s and 77.859 s;
the long-header proof took 28.536 s and 75.979 s. The separate proof
processes had maximum RSS 4,751,356 KiB and 4,718,252 KiB, respectively.
Their 12-GiB, no-swap cgroup peaks were 12,401,639,424 B and
12,161,622,016 B, with no OOM. A fresh same-trial run generated a new
Presentation, witness, and proof before entering the local Worker path:

| Stage / measurement | Result |
|---|---:|
| Fresh synthetic MPC, 4,096-byte response | 2.38 s wall; 2.41 s user+system; 636,168 KiB maximum RSS |
| Fresh proof witness / prover / proof-process wall | 28.793 s / 77.128 s / 108.06 s |
| Proof-process maximum RSS | 4,712,708 KiB; 12-GiB no-swap scope; no OOM or swaps |
| MPC start → first Worker success (same trial) | 111,202 ms, including R2 put; excludes R2 readback |
| Separate R2 exact-byte readback | 30.05 ms |
| Separate-process proof verification | 57.04 / 57.46 ms |

This 4-KiB same-trial result is below 120 seconds only for the 4-KiB
synthetic fixture; the 169,994-byte target remains unmeasured and unmet.
It is not a full-size performance result. The same-trial scope had a 12-GiB
memory limit and zero swaps; systemd did not retain `MemoryPeak` for the
completed scope, so that run's cgroup peak is unknown. The separate
proof-only runs above did retain cgroup peaks. `/usr/bin/time` reported 28.65
user and 2.67 system seconds for the top-level proof command; this is not a
full native-prover cgroup CPU total. The run configured one prover thread,
CPU 0, and a 100% CPU quota, but did not sample the native prover's OS-thread
peak.

The dedicated profile was then connected through local Workerd, the
0.25-vCPU / 250,000,000-byte native executor, signed Result, and local R2.
The suite accepted both valid connections and rejected 13 altered, crossed,
wrong-profile, wrong-key, or misbound cases. It verified the Result
signature, idempotent resubmission, exact-byte R2 readback, and separate
fixed-key verification. Both directions of same-ID cross-connection proof
substitution were rejected. The executor received no original wire,
blinders, or sparse Presentation.

| Local integration measure | Long-JSON A / header-long B |
|---|---:|
| Worker POST body | 17,089 / 17,090 B |
| Worker POST gzip body | 12,358 / 12,360 B |
| Paired Complete POST body / gzip body | 8,534 / 8,536 B / 1,548 / 1,443 B |
| R2 input + signed Result | 17,982 / 17,983 B (893-byte Result each) |
| Executor task request body / including HTTP headers | 21,902 / 22,323 B per task |
| Executor callback response body | 791 / 788 B |
| Executor valid-proof verification / queue wait | 7.67 / 5.69 ms / 0.006 / 6.384 ms |
| Executor process-tree peak RSS / cgroup peak | 106,430,464 / 46,940,160 B |
| Executor configured / effective memory limit | 250,000,000 / 249,999,360 B |
| Workerd/Node host process-tree peak RSS | 342,847,488 B; isolate memory not directly observed |

The Worker POST remains larger than the paired Complete body, both compressed
and uncompressed, at 4 KiB. Hosted Workers, hosted Trigger.dev, and direct
isolate memory remain unmeasured. The experiment is local only; it does not
change APP Complete-only behavior, product Sparse enablement, Complete v2,
Sparse v3, production settings, Stage A/B/C, or Production acceptance.

#### Reproduction

The current host's private synthetic artifacts are under
`/tmp/fusou-sparse-worker-4k-task-1/`; signed JSON includes private wire and
blinders, so keep it in a mode-0700 scratch directory and never print or send
it to the executor. The long-JSON proof/key artifacts are in
`long-json-256-open/`; the fresh same-trial input is
`fixtures/body-long-3600-same-trial.signed.json`. To repeat only the local
Worker/executor/R2 check, start the executor in a separate terminal with a
fresh secret and the long-JSON profile, then run:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
RUN=/tmp/fusou-sparse-worker-4k-task-1
ART=$RUN/long-json-256-open
MODULES=/tmp/fusou-sparse-semantic.GzwmFy/worker-memory-full-auth-20261208/modules
WRANGLER=/home/ogu-h/Documents/GitHub/FUSOU/node_modules/.pnpm/wrangler@4.135.0_@cloudflare+workers-types@5.20261113.1_@types+node@26.6.2/node_modules/wrangler/package.json
SCRIPT=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/run-semantic-small-packed-trigger-workerd.mjs

STUDY_PROFILE=field-long-json-4096 \
STUDY_PROOF_NAME_A=body-long-3600-same-trial \
STUDY_PROOF_NAME_B=header-long-68 \
AUTH_MODULE_DIR=$MODULES \
TRIGGER_SECRET_PATH=/private/path/to/fresh-trigger-secret \
FUSOU_LOCAL_TRIGGER_URL=http://127.0.0.1:19003 \
CRS_PATH=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs \
CLOUDFLARE_CF_FETCH_ENABLED=false WRANGLER_SEND_METRICS=false \
node --experimental-strip-types "$SCRIPT" "$MODULES" "$WRANGLER" \
  "$ART" "$RUN/fixtures/same-trial-run"
```

For a new same-trial measurement, start the executor before timing, record
`MPC_START_EPOCH_MS=$(date +%s%3N)` immediately before the fresh local MPC
fixture command, generate the public context from that fixture, prove it with
the `long-json-256-open` fixed key, and pass the saved timestamp plus that
proof name to the Worker runner. The runner's
`STUDY_PROOF_NAME_A/B` and `MPC_START_EPOCH_MS` options record the first
successful Worker response; R2 readback and separate verification remain
separately timed.

For the parse-only gate and compile measurement, use a fresh artifact
directory so native Nargo performs a cold compile:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
SCRIPT=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs
ART=/tmp/fusou-sparse-long-json-parse-only
NARGO=/path/to/nargo-1.0.0-beta.20
CRS=/path/to/pinned-private-crs
mkdir -m 700 "$ART"
cd "$REPO"

env ARTIFACT_DIR="$ART" CRS_PATH="$CRS" KEY_ENCODING=field RESPONSE_LENGTH=4096 \
  RESPONSE_ENCODING=words REQUEST_MODE=fixed REQUEST_MIDSTATE=on \
  JSON_PROPERTY_MODE=compact-flags RESPONSE_CHUNK_SIZE_LIMIT=256 \
  RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
  CIRCUIT_COMPONENT=parse-only \
  node --experimental-strip-types "$SCRIPT" source
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- bash -c \
  'cd "$1" && taskset -c 0 /usr/bin/time -v "$2" compile --package require_info_semantic_small' \
  bash "$ART/semantic-small-circuit" "$NARGO"
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- env \
  ARTIFACT_DIR="$ART" CRS_PATH="$CRS" \
  NARGO_PROGRAM="$ART/semantic-small-circuit/target/require_info_semantic_small.json" \
  THREADS=1 KEY_ENCODING=field RESPONSE_LENGTH=4096 RESPONSE_ENCODING=words \
  REQUEST_MODE=fixed REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags \
  RESPONSE_CHUNK_SIZE_LIMIT=256 RESPONSE_HEADER_VALUE_MODE=http-field-value \
  JSON_STRING_LIMIT_BYTES=0 CIRCUIT_COMPONENT=parse-only \
  node --experimental-strip-types "$SCRIPT" measure
```

The profile implementation and regression sources are
[`semantic-small-study.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs),
[`semantic-small-profile-codec.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-profile-codec.mjs),
[`semantic-small-profile-worker.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-profile-worker.mjs),
[`semantic-small-profile-trigger-executor.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-profile-trigger-executor.mjs),
and
[`run-semantic-small-packed-trigger-workerd.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/run-semantic-small-packed-trigger-workerd.mjs).
The candidate workflow runs the lightweight packet/profile codec regression;
the full cryptographic suite still needs the private synthetic proof
artifacts and local native executor.

## 2026-12-09 Packed payload-prefix reduction and 8 KiB parser scale check — test-only

The parser previously updated its payload-prefix position and compared each
byte of `svdata=` independently. `PAYLOAD_PREFIX_MODE=packed` now accumulates
the first seven payload bytes into one field and compares the packed value
once, including when a chunk boundary splits the prefix. This does not pin
unknown JSON values or a complete response template; the existing JSON value
and framing restrictions still apply.

| 4 KiB circuit | Before | Packed prefix | Change |
|---|---:|---:|---:|
| Parse-only gates / dyadic | 3,725,597 / 4,194,304 | 3,219,178 / 4,194,304 | -506,419 gates (-13.60%) |
| Full gates / dyadic | 3,990,082 / 4,194,304 | 3,483,663 / 4,194,304 | -506,419 gates (-12.69%) |

The packed-prefix full circuit produced 14,656-byte proofs for two different
signed synthetic 4 KiB connections. Both were independently verified and
cross-connection proof substitution was rejected. The long-body run took
22.261 s for witness generation, 72.700 s for proving, and 96.83 s wall for
the proof command; its cgroup peak was 10,136,166,400 B with no OOM. Its
pinned verification-key SHA-256 is
`2e6cf2436f1564385c133fab511ba9df0427d757c3f4d5c1a5542c65ae46f0dd`.
These remain local proof measurements, not Worker or R2 measurements.

The next profile keeps 18 chunks but raises the per-chunk limit to 512 B and
uses a 9,216-byte response with an 8,192-byte JSON body. Two same-length
synthetic wire fixtures vary body/header lengths, JSON order, unrelated
values, and chunk partitioning:

| Fixture | JSON body | HTTP header including delimiter | Response / chunks |
|---|---:|---:|---|
| Long body, ordered keys | 8,192 B | 886 B | 9,216 B / 18 chunks, max 456 B |
| Long body, reordered keys | 8,192 B | 888 B | 9,216 B / 18 chunks, first chunk 3 B, max 483 B |
| Long header, short JSON | 68 B | 9,046 B | 9,216 B / 18 chunks, 4–5 B payloads |

The header/body variants are equal in total wire length. The 4 KiB-to-9 KiB
comparison below is indicative rather than a perfectly controlled size sweep:
the 4 KiB profile caps chunks at 256 B, whereas this distinct 9 KiB profile
caps them at 512 B.

| Component | 4,096 B profile | 9,216 B profile | Profile result |
|---|---:|---:|---|
| SHA-only gates / dyadic | 274,171 / 524,288 | 591,951 / 1,048,576 | 2.16x gates |
| Parse-only gates / dyadic | 3,219,178 / 4,194,304 | 7,315,818 / 8,388,608 | 2.27x gates |

At 9,216 B, the parse-only Nargo program was 971,633,827 B. Native Nargo
1.0.0-beta.20 compilation took 7:56.42 wall (443.48 s user, 32.79 s system)
on CPU 0 with a 100% quota. Maximum process RSS was 12,086,992 KiB; cgroup
peak was 12,383,027,200 B under a 12 GiB / no-swap limit, with zero OOM and
swap events. Barretenberg circuit sizing measured 7,315,818 gates /
8,388,608 dyadic; initialization and sizing took 12.176 s and 10.712 s.
This is 96% of the compile memory limit. The earlier unoptimized 9,216-byte
parse-only compile ended with systemd `oom-kill` after 236.707 cgroup CPU
seconds; its exact cgroup peak was not retained. The packed-prefix result
therefore demonstrates a changed-circuit improvement, not a practical
full-proof result.

Native witness execution accepted all three 9,216-byte synthetic parser
fixtures, including reordered keys and a prefix split across chunk boundaries.
It rejected a duplicate `api_member_id`, an altered `svdata=` prefix, and a
malformed chunk terminator (3/3 accepts, 3/3 rejects). The Noir WASM
`diagnose-synthetic` path trapped with `RuntimeError: unreachable`; the
native Nargo executions are the fallback parser diagnostics, not proofs.
They use a `parse-only` circuit, fake diagnostic commitments, and no signed
Presentation. They do not establish binding to an authenticated TLS
response.

No 9,216-byte full circuit, verification key, proof, Worker POST, or R2 object
was produced. The parse-only circuit alone is 7.32 million gates and nearly
fills the 12 GiB compile cgroup, so a full-circuit compile/proof was not
attempted under that bound. The 169,994-byte / 120-second / 38,514-byte
targets remain unmet. APP remains Complete-only; product Sparse, Complete v2,
Sparse v3, production settings, Stage A/B/C, and Production acceptance are
unchanged.

For a fresh parse-only compile and gate measurement:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
SCRIPT=$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs
ART=/tmp/fusou-semantic-scale-8k-packed-prefix
NARGO=/path/to/nargo-1.0.0-beta.20
CRS=/path/to/local-crs-directory
mkdir -m 700 "$ART"

env ARTIFACT_DIR="$ART" CRS_PATH="$CRS" KEY_ENCODING=field RESPONSE_ENCODING=words \
  RESPONSE_BYTE_ACCESS=per-byte PAYLOAD_PREFIX_MODE=packed REQUEST_MODE=fixed \
  REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags \
  RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
  RESPONSE_HEADER_PREFIX_BLOCKS=0 RESPONSE_LENGTH=9216 RESPONSE_CHUNK_SIZE_LIMIT=512 \
  SYNTHETIC_BODY_LENGTH=8192 CIRCUIT_COMPONENT=parse-only node "$SCRIPT" source

systemd-run --user --scope -p CPUQuota=100% -p MemoryMax=12G -p MemorySwapMax=0 -- \
  bash -c 'cd "$1" && taskset -c 0 /usr/bin/time -v "$2" compile --package require_info_semantic_small' \
  bash "$ART/semantic-small-circuit" "$NARGO"

systemd-run --user --scope -p CPUQuota=100% -p MemoryMax=12G -p MemorySwapMax=0 -- env \
  ARTIFACT_DIR="$ART" CRS_PATH="$CRS" \
  NARGO_PROGRAM="$ART/semantic-small-circuit/target/require_info_semantic_small.json" \
  THREADS=1 KEY_ENCODING=field RESPONSE_ENCODING=words RESPONSE_BYTE_ACCESS=per-byte \
  PAYLOAD_PREFIX_MODE=packed REQUEST_MODE=fixed REQUEST_MIDSTATE=on \
  JSON_PROPERTY_MODE=compact-flags RESPONSE_HEADER_VALUE_MODE=http-field-value \
  JSON_STRING_LIMIT_BYTES=0 RESPONSE_HEADER_PREFIX_BLOCKS=0 RESPONSE_LENGTH=9216 \
  RESPONSE_CHUNK_SIZE_LIMIT=512 SYNTHETIC_BODY_LENGTH=8192 CIRCUIT_COMPONENT=parse-only \
  node "$SCRIPT" measure

env ARTIFACT_DIR="$ART" CRS_PATH="$CRS" KEY_ENCODING=field RESPONSE_ENCODING=words \
  RESPONSE_BYTE_ACCESS=per-byte PAYLOAD_PREFIX_MODE=packed REQUEST_MODE=fixed \
  REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags \
  RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
  RESPONSE_HEADER_PREFIX_BLOCKS=0 RESPONSE_LENGTH=9216 RESPONSE_CHUNK_SIZE_LIMIT=512 \
  SYNTHETIC_BODY_LENGTH=8192 CIRCUIT_COMPONENT=parse-only node "$SCRIPT" write-synthetic-provers
```

Run the generated cases from
`"$ART/semantic-small-circuit"` with the pinned Nargo binary and
`--prover-name Prover_synthetic_9216_variant_0` through `_2` for accepts;
`Prover_duplicate_target_member_id`, `Prover_invalid_svdata_prefix`, and
`Prover_invalid_chunked_terminator` must fail. These witness checks are
parser-only and do not replace signed-Presentation proof verification. SHA-only
sizes are measured by using separate artifact directories and changing
`CIRCUIT_COMPONENT=sha-only`; use `RESPONSE_LENGTH=4096` with
`RESPONSE_CHUNK_SIZE_LIMIT=256`, or `RESPONSE_LENGTH=9216` with
`RESPONSE_CHUNK_SIZE_LIMIT=512`.

## 2026-12-09 Same-chunk-limit parser comparison and word-unpacked access — test-only

The 4 KiB comparison profile now permits `RESPONSE_CHUNK_SIZE_LIMIT=512`
only for `CIRCUIT_COMPONENT=parse-only`; it has a distinct
`json-body-3600-v1` profile suffix and cannot be used as a pinned proof
profile. This aligns its parser limits with the 9,216-byte / 8,192-byte-body
profile without changing the existing 4 KiB proof profile or its key.

| Parser profile | Response / JSON body | Chunks / max payload (balanced fixture) | Parse-only gates / dyadic | Program bytes | Compile wall / cgroup CPU | Process RSS / cgroup peak |
|---|---:|---:|---:|---:|---:|---:|
| 4,096 B normalized | 4,096 / 3,600 B | 18 / 201 B | 3,219,178 / 4,194,304 | 426,669,093 | 187.25 s / 187.19 s | 5,758,120 KiB / 5,888,114,688 B |
| 9,216 B | 9,216 / 8,192 B | 18 / 456 B | 7,315,818 / 8,388,608 | 971,633,827 | 476.42 s / 476.28 s | 12,086,992 KiB / 12,383,027,200 B |

Both use Field keys, word response encoding, packed `svdata=` prefix,
compact object flags, generic HTTP field values, unbounded printable-ASCII
JSON strings, fixed synthetic request/midstate, native Nargo 1.0.0-beta.20,
one CPU (CPU 0, 100% quota), 12 GiB memory and no swap. Thus the parser
comparison holds the chunk limit and parser options constant; only response
and generated JSON body length differ. The 5,120-byte increase raises
parse-only gates by 4,096,640 (2.27x total gates) and cgroup peak by
6,494,912,512 B (2.10x). These circuits remain byte-linear and have no
demonstrated path to a 169,994-byte full semantic proof.

A second source-level candidate, `RESPONSE_BYTE_ACCESS=word-unpacked`, reads
each packed response word once and extracts its four byte lanes, while
retaining the existing per-byte JSON/framing state transitions. This avoids
the dynamic word/byte selection in `byte_at` without the prior four-byte
string fast path. On the exact normalized 4 KiB profile, it measured
3,219,178 gates / 4,194,304 dyadic, identical to per-byte access. Its source
and program were slightly smaller (43,588 / 426,668,703 B versus 43,723 /
426,669,093 B), but compilation was slower by 1.00 s and cgroup peak grew
from 5,888,114,688 B to 6,077,366,272 B (+3.21%). Barretenberg
initialization/sizing was 5.242 / 4.610 s versus 5.174 / 4.546 s. The mode
is retained as a diagnostic only, not selected for proofs or larger builds.
The earlier `word-batched` string fast path also increased 4 KiB parse-only
gates by 2.78%, so it was not repeated.

Native Nargo accepted 3/3 word-unpacked 4 KiB parser cases: long JSON with
two property orders and chunk layouts, and a short JSON body under a long
header. It rejected 3/3: duplicate target key, altered `svdata=` prefix, and
malformed chunk terminator. These and the matching 9 KiB cases are
parse-only diagnostics using fake commitments; they do not prove
Presentation signature or TLS commitment binding.

Because neither the 9 KiB parse-only resource envelope nor the normalized
4 KiB access-mode experiment shows an improvement sufficient to justify a
larger Noir circuit, no 9 KiB full compile/key/proof or Worker/R2 run was
started. This follows the earlier measured alternative rather than repeating
an expensive Jolt run: the existing 169,994-byte semantic Jolt proof took
349.526 s, was 92,477 B, and passed separate-process verification, so it
misses both current targets. The 4 KiB packed-prefix full proof remains the
best completed proof in this experiment, at 14,656 B and 96.83 s proof-command
wall, but it is a separate profile and was not a new same-trial
MPC-to-Worker/R2 measurement. The 169,994-byte target and product Sparse
enablement remain unmet.

The normalized 4 KiB source/compile/measure commands are the 8 KiB recipe
above with `ART=/tmp/fusou-semantic-scale-4k-comparable512`,
`RESPONSE_LENGTH=4096`, `RESPONSE_CHUNK_SIZE_LIMIT=512`,
`SYNTHETIC_BODY_LENGTH=3600`, and `CIRCUIT_COMPONENT=parse-only`.
For the word-unpacked comparison use a separate artifact directory and set
`RESPONSE_BYTE_ACCESS=word-unpacked`. To generate and execute the six
synthetic cases, run `write-synthetic-provers` with those same profile
settings, then execute the `Prover_synthetic_4096_variant_0` through `_2`
cases as accepts and the duplicate-key, bad-prefix, and bad-terminator cases
as rejects from the generated circuit directory. Keep all generated inputs
in private scratch storage.

## 2026-12-09 String-first JSON state dispatch — rejected

To try a parser-structure change after byte-access variants failed to reduce
cost, `JSON_STATE_LAYOUT=string-first` puts the long-string state check before
the other JSON token-state dispatch. It keeps the existing per-byte string,
escape, framing, and semantic constraints; it neither skips undisclosed bytes
nor assumes fixed values. This is a separate parse-only profile without a
registered proof key.

The comparison used the same 4,096-byte response, 3,600-byte JSON body,
18 chunks with a 512-byte ceiling, packed `svdata=` prefix, compact object
flags, Field keys, and fixed request/midstate as the normalized baseline.
Compilation and circuit sizing used one CPU (CPU 0, 100% quota), 12 GiB
no-swap cgroup, Nargo 1.0.0-beta.20, and Barretenberg 5.0.0-nightly.20260324.

| 4 KiB parse-only profile | Source / program bytes | Gates / dyadic | Compile wall / cgroup CPU | Process RSS / cgroup peak |
|---|---:|---:|---:|---:|
| Per-byte baseline | 43,723 / 426,669,093 | 3,219,178 / 4,194,304 | 187.25 s / 187.19 s | 5,758,120 KiB / 5,888,114,688 B |
| String-first | 43,724 / 434,962,713 | 3,315,428 / 4,194,304 | 191.38 s / 191.34 s | 5,984,224 KiB / 6,120,091,648 B |

String-first adds 96,250 gates (+2.99%), 8,293,620 program bytes (+1.94%),
231,976,960 B cgroup peak (+3.94%), and about 4.1 seconds of compile wall;
the dyadic size does not change. The compile exited successfully with no
cgroup OOM. On the same generated profile, native Nargo solved 3/3 positive
synthetic fixtures (two 3,600-byte bodies with differing header/key order and
one short body under a long header) and rejected 3/3 negative fixtures
(duplicate target member key, invalid `svdata=` prefix, and malformed chunk
terminator). These are parser-only witness checks: they do not prove a signed
TLS commitment, Presentation binding, or an independently verifiable proof.
The native witness suite took 43.14 s wall on one CPU; `/usr/bin/time`
reported a 2,005,460 KiB maximum RSS. A cgroup peak for this witness-only
command was not collected.

Reject this state-layout candidate and do not spend the near-12-GiB budget on
a 9 KiB build or fixed-key proof: both gate count and compile peak worsened,
while the proof-size dyadic boundary stayed fixed. The separate backend
requirement has already been exercised by the existing small RISC Zero
semantic proof: the synthetic 1,024-byte response produced a 1,915-byte
Groth16 receipt, independently verified in a separate process, and rejected
changed public context. That result remains a small-fixture result, not a
169,994-byte candidate. Existing full-size semantic RISC Zero measurements
remain far outside the 120-second target; they were not repeated.

To reproduce the rejected parser candidate, set the exact normalized profile
variables from the preceding section plus `JSON_STATE_LAYOUT=string-first`
and use a separate artifact directory. Run `semantic-small-study.mjs source`,
compile `semantic-small-circuit` with Nargo, then run `measure` with
`NARGO_PROGRAM` pointing at its `target/require_info_semantic_small.json`.
Run `write-synthetic-provers` and native `nargo execute` for the six fixtures
as described above. Keep the candidate parse-only; do not generate or reuse
a proof key for it. No full-size proof, Worker POST, R2 write, or product
configuration change resulted from this trial.

The exact profile and command shape used were:

```sh
STUDY=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs
ARTIFACT_DIR=/tmp/fusou-semantic-scale-4k-string-first
NARGO=/tmp/fusou-noir-toolchain/home/.nargo/bin/nargo
export ARTIFACT_DIR CRS_PATH=/tmp THREADS=1 KEY_ENCODING=field RESPONSE_ENCODING=words
export RESPONSE_BYTE_ACCESS=per-byte PAYLOAD_PREFIX_MODE=packed REQUEST_MODE=fixed REQUEST_MIDSTATE=on
export JSON_PROPERTY_MODE=compact-flags JSON_STATE_LAYOUT=string-first
export RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 RESPONSE_HEADER_PREFIX_BLOCKS=0
export RESPONSE_LENGTH=4096 RESPONSE_CHUNK_SIZE_LIMIT=512 SYNTHETIC_BODY_LENGTH=3600 CIRCUIT_COMPONENT=parse-only
node "$STUDY" source
(cd "$ARTIFACT_DIR/semantic-small-circuit" && taskset -c 0 "$NARGO" compile --package require_info_semantic_small)
export NARGO_PROGRAM="$ARTIFACT_DIR/semantic-small-circuit/target/require_info_semantic_small.json"
node "$STUDY" measure
node "$STUDY" write-synthetic-provers
```

For compile and measure, use the same `systemd-run --user --scope` limits as
the recorded run (`CPUQuota=100%`, `MemoryMax=12G`, `MemorySwapMax=0`) and
capture `memory.peak` before the scope exits. In the generated circuit
directory, run `nargo execute --package require_info_semantic_small
--prover-name Prover_synthetic_4096_variant_0` through `_2` as positives.
Run `Prover_duplicate_target_member_id`, `Prover_invalid_svdata_prefix`,
and `Prover_invalid_chunked_terminator` the same way and require each to
fail constraint solving.

## 2026-12-09 Short-member parser and proof-time follow-up — test-only

This follow-up used synthetic signed TLSN fixtures only. The parser shortcut
in `structured/short-members.patch` recognizes exact quoted dictionary keys
with short unsigned integer values in the existing object-skip path. It
shares the duplicate-key set and depth checks, and falls back to the regular
parser for whitespace, escapes, longer values, and other syntax. The
differential native parser suite passed 5/5 cases. The shortcut does not
template or fix undisclosed values.

### Measurements

All proof-generation runs used one logical CPU (`CPUQuota=100%`, one Rayon
thread; the full-size attempt also used `taskset -c 0`), `MemoryMax=12G`,
no swap, and cgroup v2 peak/OOM capture before scope exit. No OOM occurred.
Guest-only runs used one Rayon thread and the same 100% CPU quota.

| Fixture / stage | Current parser | Short-member parser | Result |
|---|---:|---:|---|
| 169,994-byte response, guest `execute` | 4,721,424 cycles, 6 segments; 105 ms wall, 158 ms cgroup CPU; 31,219,712 B peak | 3,107,008 cycles, 4 segments; 93 ms wall, 130 ms cgroup CPU; 31,522,816 B peak | 34.2% fewer cycles and two fewer segments; execution-only memory rose 0.97% |
| 1,024-byte response / 95-byte JSON body / 18 chunks, guest `execute` | 124,673 cycles; 53 ms wall; 17,465,344 B peak | 124,479 cycles; 35 ms wall; 9,506,816 B peak | 0.16% fewer cycles; execution-only peak fell |
| Same 1,024-byte signed fixture, Composite proof | 254.516 s, 254.437 s CPU, 2,465,325,056 B peak, 257,400-byte proof | 256.404 s, 256.327 s CPU, 2,457,812,992 B peak, 257,400-byte proof | No proof-time or proof-size improvement |

Both small Composite receipts passed verification in a separate process
against the same signed Presentation-derived public context. The baseline
and patched Image IDs were checked explicitly. Eight altered public-context
cases, a modified journal, and a changed Image ID were rejected. These
results are small-fixture checks, not a full-size Worker/R2 result.

The full-size optimized Composite run used the same 169,994-byte signed
fixture and patched program. It remained CPU-bound and was stopped after
1,078.769 s (1,078.566 s CPU) on one CPU because it had already exceeded
the 120-second end-to-end objective by nearly 9x. The cgroup peak was
9,841,274,880 B under the 12 GiB no-swap limit; OOM-kill delta was zero.
No receipt was written, so full-size proof verification and downstream
measurements did not occur. Do not report the run as a completed proof.

### Conversion path and scope

The host now builds a `direct` mode that asks `ApiClient::compress` for
Groth16 directly from a Composite receipt. It changes API orchestration, not
the SDK's underlying recursive proof and STARK-to-SNARK work. The exact
pinned prover image
`risczero/risc0-groth16-prover@sha256:49093ed164b82aca9305dd80e4a6eb996bd443201ac7bd50b52909b2761ef583`
was absent locally. The direct path was not run and no image was pulled.
The wrapper's default `wrap` mode and 12-CPU behavior remain unchanged;
optional mode, CPU count, CPU affinity, and timeout parameters are for
future synthetic experiments after the trusted image is provisioned.

The prior full-size Groth16 receipt (1,903 B), Worker POST (1,956 B), and
R2 input plus signed Result (2,192 B) refer to the earlier program/Image ID.
They are not measurements of this parser change. The earlier Composite,
Composite-to-Succinct, and Succinct-to-Groth16 times (654.44 s, 110.02 s,
57.51 s) are stage-history values, not a new one-CPU same-trial result.
Neither the 120-second target nor current-Image-ID Worker/R2 proof has been
met. The historical 4 KiB UltraHonk and Jolt results remain separate
backend profiles; do not scale or combine their timings.

### Artifacts and reproduction

Owner-only synthetic artifacts and logs are under
`/tmp/fusou-sparse-optimization-20261209/`; the generated bound input and
Presentation live in the existing dictionary-study temp directory used by
the run. The full-size execution-only measurements are in
`baseline-full.execute.log` and `optimized-full.execute.log`; the stopped
proof measurement is in `optimized-full.prove.log`. The
`optimized-full.composite` receipt was not produced. The 1 KiB receipts and
separate verification logs are `baseline-small.composite`,
`optimized-small.composite`, `baseline-small.verify.log`, and
`optimized-small.verify.log`.

The guest-only comparison can be reproduced without repeating proof
generation:

```sh
TRIAL=/tmp/fusou-sparse-optimization-20261209
DICT=/tmp/fusou-sparse-dictionary.Stql3y
R0=/tmp/fusou-sparse-zk.C8AYu1
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
MEASURE="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/structured/measure-cgroup-v2.sh"
HOST="$TRIAL/host-target/release/fusou-sparse-proof-study-host"
systemd-run --user --scope --quiet --property=CPUQuota=100% \
  --property=MemoryMax=12G --property=MemorySwapMax=0 \
  "$MEASURE" "$TRIAL/optimized-full.execute.log" -- \
  env -u RISC0_DEV_MODE -u BONSAI_API_URL -u BONSAI_API_KEY \
    RAYON_NUM_THREADS=1 RISC0_EXECUTOR=ipc RISC0_SERVER_PATH="$R0/bin/r0vm" \
    "$HOST" execute "$TRIAL/optimized.program" "$DICT/fixtures/bound.input"
```

Do not repeat the stopped 18-minute full-size proof without a material
change to the proof construction. The immediate next step is a genuinely
different, locally available proof path with a small signed semantic
fixture, then a measured full-size attempt only if the small proof and
resource profile justify it. The prior 4 KiB UltraHonk semantic proof is an
existing alternate-backend result; the larger Jolt and RISC Zero records
remain historical, and no current-Image-ID Worker/R2 run is claimed.

## 2026-12-09 Packed framing-split proof and string-span trial

### Packed framing-split comparison

The test-only `PARSER_LAYOUT=framing-split` plus
`PAYLOAD_PREFIX_MODE=packed` profile was added as a distinct profile; its
proof-key lookup includes the prefix mode. It first validates chunk framing
over the original response bytes and derives an in-circuit payload mask, then
parses those same authenticated wire bytes. The first seven payload bytes
are still checked against `svdata=`; no host-supplied offsets or reconstructed
plaintext are trusted. Both profiles below use Field keys, word response
encoding, 18 chunks, 256-byte maximum chunks, compact object flags, an
unbounded printable-ASCII string profile, and one CPU under a 12 GiB no-swap
cgroup.

| Response | Interleaved + packed parse gates / dyadic | Split + packed parse gates / dyadic | Interleaved wall / cgroup peak | Split wall / cgroup peak |
|---|---:|---:|---:|---:|
| 2,048 B | 1,580,522 / 2,097,152 | 1,488,247 / 2,097,152 | 87.58 s / 3,075,366,912 B | 82.38 s / 2,795,225,088 B |
| 4,096 B | 3,219,178 / 4,194,304 | 3,030,647 / 4,194,304 | 198.85 s / 5,903,699,968 B | 186.34 s / 5,552,603,136 B |

The split layout reduced parser gates by 5.84% and 5.85%, respectively.
From 2 to 4 KiB, the gate increment was 1,638,656 for interleaved+packed
and 1,542,400 for split+packed; compile-peak growth was 2,828,333,056 B and
2,757,378,048 B. The incremental improvement is small and does not change
the approximately linear growth or justify 9 KiB compilation by itself.

The 4 KiB full split+packed circuit measured 3,295,132 gates /
4,194,304 dyadic and uses fixed verification-key SHA-256
`f5b749f8e1105a9533371da5390d61e9a8ac5afe6baa5863fcfb9a633a835612`.
The existing packed-prefix full-circuit baseline is 3,483,663 gates /
4,194,304 dyadic. The split+packed full circuit is 5.41% smaller, but its
proof-size dyadic boundary is unchanged.

### Fresh 4 KiB signed proofs

Two 4,096-byte synthetic signed connections with the same member ID
`12345678` were proved using that fixed key. Each response had 18 chunks
capped at 256 bytes. The positive fixtures include a `svdata=` prefix split
after byte 3, so the parser validates the prefix across a chunk boundary.
Runs used one logical CPU (`CPUQuota=100%`, CPU 0, one Barretenberg thread),
12 GiB memory, and no swap; proof/key preparation was outside these proof
trials.

| Connection | Witness | Prover | Whole proof command wall / cgroup CPU | cgroup peak | Proof | Experimental packet / gzip | Same-fixture Complete-shaped POST / gzip |
|---|---:|---:|---:|---:|---:|---:|---:|
| A | 20.067 s | 71.503 s | 93.44 s / 93.342 s | 9,701,384,192 B | 14,656 B | 17,085 / 12,330 B | 8,534 / 1,548 B |
| B | 19.623 s | 70.543 s | 91.96 s / 91.948 s | 9,764,040,704 B | 14,656 B | 17,086 / 12,360 B | 8,536 / 1,443 B |

The prior packed-prefix full proof was 14,656 B, 96.83 s wall, and
10,136,166,400 B cgroup peak. These split+packed runs are modestly faster
and use 3.7–4.3% less cgroup memory, but do not change proof size or establish
a 169,994-byte result. The experimental 13-byte length-prefixed packet is
not a Worker request format; even on these small fixtures its gzip size is
larger than the Complete-shaped gzip body.

Each proof passed a fresh separate-process verification using the pinned
key, matching Presentation, and matching signed context. Verification took
59.85 ms for A and 57.59 ms for B. Each run rejected changed member ID,
Presentation digest, response commitment, modified proof, and the other
connection's proof. Thus both cross-connection swaps were rejected. The
proof outputs also report `privateWireOrBlinderSent=false`.

### Four-byte string-span diagnostic — rejected

After the split+packed comparison showed only a small change in growth, a
test-only `JSON_STRING_SPAN_MODE=skip4` was implemented for its 2/4 KiB
parse-only profiles. Inside an ordinary JSON string value, it may skip four
bytes of JSON state dispatch only after checking that all four positions are
payload bytes in the original wire mask and all four bytes are printable
ASCII excluding quote and backslash. It is unavailable for keys, escaped
strings, bounded-string profiles, other layouts, or other response sizes.
The `svdata=` prefix is processed before this fast path.

The 2 KiB diagnostic produced 1,564,335 gates / 2,097,152 dyadic, versus
1,488,247 gates for split+packed without span skipping (+5.11%). Its
`prepare` command took 129.21 s and peaked at 7,168,974,848 B. A signed
2 KiB fixture produced the context-matched member ID `16189463`; the parser
accepted five positive variants and rejected 15 negative cases, including
duplicate and escaped-equivalent target keys, wrong hierarchy/type, changed
target value, bad prefix, malformed terminator, chunk-limit violation,
truncation, mixed framing, extra chunk, changed public ID, and changed
request. This is parser-only evidence, not an authenticated proof.

The corresponding 4 KiB `prepare` attempt stopped in the installed
`noir_wasm` compiler with a WASM `RuntimeError: unreachable` after 91.77 s;
the cgroup peak was 3,456,630,784 B and no OOM event occurred. It emitted no
gate count or verification key. No full proof was attempted for this
candidate. Do not infer the compiler failure's cause from the resource
metrics. The mode remains an unpinned diagnostic and is rejected because
its 2 KiB gates, preparation time, and memory worsened, and the 4 KiB build
did not complete.

### Scope, artifacts, and re-verification

Artifacts and command logs are under
`/tmp/fusou-packed-split-20261209/4096-full-packed/` and
`/tmp/fusou-packed-split-20261209/string-span-{2k,4k}/`. The split+packed
proofs were not sent through Worker/executor or stored in R2; the packet
format is experimental and its small-fixture gzip result is larger than
Complete. No 9 KiB compile was repeated. There is still no 169,994-byte
proof, MPC-to-Worker same-trial result, Worker POST, Result signature, or R2
measurement, so the 120 s and 38,514 B targets remain unmet. APP stays
Complete-only; product Sparse, Complete v2, Sparse v3, Stage A/B/C, and
Production acceptance are unchanged.

Recheck both saved proofs and both cross-connection rejection directions
without regenerating them:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
SCRIPT="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs"
ART=/tmp/fusou-packed-split-20261209/4096-full-packed
FIX=/tmp/fusou-sparse-worker-4k-task-1/fixtures/same-trial-run
for side in a b; do
  if [ "$side" = a ]; then other=b; else other=a; fi
  taskset -c 0 env ARTIFACT_DIR="$ART" CRS_PATH=/tmp/fusou-sparse-semantic.GzwmFy/crs \
    KEY_ENCODING=field CIRCUIT_COMPONENT=full PARSER_LAYOUT=framing-split \
    PAYLOAD_PREFIX_MODE=packed RESPONSE_LENGTH=4096 RESPONSE_CHUNK_SIZE_LIMIT=256 \
    RESPONSE_ENCODING=words RESPONSE_BYTE_ACCESS=per-byte REQUEST_MODE=fixed \
    REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags \
    RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
    RESPONSE_HEADER_PREFIX_BLOCKS=0 THREADS=1 PROOF_NAME="packed-split-$side" \
    PRESENTATION_PATH="$FIX/$side-presentation.bin" \
    PUBLIC_CONTEXT_JSON="$FIX/$side-context.json" \
    PROOF_PATH="$ART/packed-split-$side.proof.bin" \
    OTHER_PROOF="$ART/packed-split-$other.proof.bin" \
    node "$SCRIPT" verify
done
```
APP stays Complete-only, product Sparse stays disabled, and Complete v2 /
Sparse v3 and Stage A/B/C / Production acceptance remain unchanged.

## 2026-12-09 Direct UltraHonk semantic proof follow-up — local synthetic inputs

### Candidate choice and scope

The local Noir/Barretenberg toolchain can produce a fixed-key UltraHonk proof
directly, without the RISC Zero Composite-to-Succinct-to-Groth16 recursion
pipeline. Jolt's existing full-size proof took 349.526 s and was 92,477 B;
the optimized RISC Zero full-size Composite run stopped after 1,078.769 s
without a receipt. The direct UltraHonk path was therefore selected for
small signed semantic proofs, reusing its pinned circuit and verification
keys rather than generating new setup material. All timings below are proof
stage only: they exclude TLS MPC, build/key preparation, Worker round trips,
and R2.

### Fresh proof results

Runs used one logical CPU, one Barretenberg thread, a 12 GiB no-swap cgroup,
and the existing pinned CRS and fixed verification key. No OOM occurred.

| Synthetic signed response | Result | Proof wall / CPU | cgroup peak | Witness / prover | Proof | Experimental packet / gzip |
|---|---:|---:|---:|---:|---:|---:|
| 2,048 B, A | independently verified | 74.665 s / 74.412 s | 7,517,810,688 B | 12.080 s / 61.284 s | 14,656 B | 17,086 B / 12,351 B |
| 2,048 B, B | independently verified | 74.027 s / 74.009 s | 7,358,750,720 B | 12.233 s / 60.529 s | 14,656 B | 17,086 B / 12,349 B |
| 4,096 B, fresh long-JSON fixture | independently verified | 105.614 s / 105.279 s | 12,288,221,184 B | 25.530 s / 78.043 s | 14,656 B | 17,086 B / 12,353 B |

The 2 KiB proofs use the packed-key verification key
`78a423525faff67d1185cede458efed00dd2ecaa282a4d0fb9a93b08683ee1c4`.
The 4 KiB proof uses the field-key compact-flags key
`d128964efe8804d200297a1e0dbd2daf518aac582e43949ffe7f64e53905857a`.
Separate-process verification took about 57–60 ms for the 2 KiB proofs and
about 58–60 ms for the 4 KiB proof. It rejected changed member ID,
Presentation digest, response commitment, modified proof, and a proof from
the other connection.

The two 2 KiB signed contexts contain the same member ID but differ in
unrelated values, root-key order, and chunk boundaries; exchanging their
proofs in either direction was rejected. The 4 KiB fixture also passed
four positive parser variants and rejected all 13 negative cases, including
duplicate and escaped-equivalent target keys, wrong type/hierarchy, changed
member value, malformed or mixed framing, truncation, excessive chunks,
and stale request authentication. The 2 KiB profile rejected all 12
negative cases. These profiles remain restricted: raw strings are printable
ASCII only; JSON escapes and non-ASCII are rejected. This restriction is
not evidence of support for arbitrary production JSON.

The packet is the experiment's 13-byte length-prefixed
Presentation/proof/public-input format, not a Worker POST contract. On the
same fixtures, Complete POSTs were 5,805 B with gzip sizes 1,476/1,542 B
for 2 KiB, and 8,536 B / 1,494 B for 4 KiB. Thus the experimental packet is
larger than Complete on both small fixtures; no transfer reduction is
demonstrated. The packet gzip values are below the 38,514 B full-size
Complete comparison threshold numerically, but they are not a same-size
169,994 B comparison.

### Scaling evidence, limitations, and decision

The existing same-condition parser-only comparison (18 chunks, 512 B maximum
chunk size, compact-flags profile) measured:

| Response / JSON body | Parser-only gates / dyadic size | Compile cgroup peak |
|---|---:|---:|
| 4,096 / 3,600 B | 3,219,178 / 4,194,304 | 5,888,114,688 B |
| 9,216 / 8,192 B | 7,315,818 / 8,388,608 | 12,383,027,200 B |

The 9,216 B case was a parser-only diagnostic, not an authenticated-wire
proof. It reached about 96% of the 12 GiB cgroup limit during compilation.
The fresh 4 KiB full proof itself peaked at 12,288,221,184 B (about 95.4% of
that limit). Neither result supports attempting a 169,994 B UltraHonk proof
without a structural reduction. A 6 KiB full proof, a 9 KiB full proof, and
the 169,994 B proof were not run.

No Worker, executor, Result-signature, R2 write/readback, or same-trial
MPC-to-Worker test was run for these fresh proofs. The candidate is not
advanced to integration because its packet is larger than same-fixture
Complete and its 4 KiB proof nearly exhausts the measured memory cap.
Consequently, there is no new Worker POST or R2 byte count. The 120 s
MPC-to-Worker goal and 169,994 B proof remain unmet; proof generation alone
used 105.614 s at 4 KiB, before any MPC or Worker work. Existing old-Image-ID
Groth16 POST/R2 numbers must not be attributed to this candidate.

Saved artifacts are under `/tmp/fusou-sparse-semantic.GzwmFy/`:
`circuit-keypack-v2-20261208/2048-full/` and `fixtures-2048/` contain the
2 KiB A/B proofs/contexts; the fresh 4 KiB proof and log are under
`/tmp/fusou-sparse-worker-4k-task-1/continued-20261209-4k/`, with its
fixed-key source artifacts in `long-json-256-open/`. Recheck a saved 2 KiB
proof against its signed context without regenerating it:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
SCRIPT="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs"
BASE=/tmp/fusou-sparse-semantic.GzwmFy
ART="$BASE/circuit-keypack-v2-20261208/2048-full"
FIX="$BASE/fixtures-2048"
env ARTIFACT_DIR="$ART" CRS_PATH="$BASE/crs" KEY_ENCODING=packed \
  RESPONSE_LENGTH=2048 RESPONSE_CHUNK_SIZE_LIMIT=128 THREADS=1 \
  PUBLIC_CONTEXT_JSON="$FIX/a-context.json" \
  PRESENTATION_PATH="$FIX/a-presentation.bin" \
  PROOF_PATH="$ART/continued-2048-a.proof.bin" \
  OTHER_PROOF="$ART/continued-2048-b.proof.bin" \
  node "$SCRIPT" verify

env ARTIFACT_DIR="$ART" CRS_PATH="$BASE/crs" KEY_ENCODING=packed \
  RESPONSE_LENGTH=2048 RESPONSE_CHUNK_SIZE_LIMIT=128 THREADS=1 \
  PUBLIC_CONTEXT_JSON="$FIX/b-context.json" \
  PRESENTATION_PATH="$FIX/b-presentation.bin" \
  PROOF_PATH="$ART/continued-2048-b.proof.bin" \
  OTHER_PROOF="$ART/continued-2048-a.proof.bin" \
  node "$SCRIPT" verify
```

Both invocations were run successfully: each proof verified against its
matching context and Presentation, and the other connection's proof was
rejected in both directions. The first invocation reported `verifyMs=3708.2`
and the second `58.7`; treat the first-call variance as a correctness rerun,
not a performance comparison. The script also rejected changed member ID,
Presentation digest, response commitment, and modified proof in each run.
Do not repeat proof generation solely to reproduce these checks. Any next
performance attempt needs a circuit/architecture change that reduces
length-dependent parsing or commitment costs before advancing beyond 4 KiB.
APP remains Complete-only, product Sparse remains disabled, and the
Complete v2 / Sparse v3, Stage A/B/C, and Production acceptance boundaries
are unchanged. See the [direct UltraHonk experiment notes](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/README.md).

## 2026-12-09 Framing-split parser follow-up — local synthetic inputs

### Change and normalized parser measurements

Added `PARSER_LAYOUT=framing-split` to
`packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs`.
The first pass validates HTTP/1.1 identity chunk framing directly over the
authenticated response bytes and derives a fixed-position payload mask. The
second pass parses only bytes selected by that in-circuit mask, still reading
the original response witness. There are no host-supplied offsets, reconstructed
plaintext, or fixed opaque values. The supported diagnostic profiles use 18
non-empty chunks; 2/4 KiB use a 256 B ceiling and 9 KiB uses 512 B.

An earlier dynamic payload-buffer prototype was OOM-killed during a 2 KiB
compile under the 12 GiB cap. The measured version uses the statically sized
wire-position mask. It has a small gate reduction at 2/4 KiB, but does not
improve the memory envelope enough to compile the 9 KiB profile.

The interleaved baseline and framing-split candidate used the same field-key,
compact-flags, 18-chunk, 256 B, HTTP-field-value, unbounded-printable-string
profile for 2/4 KiB. Both used one CPU, no swap, and a 12 GiB compile cgroup.

| Response | Baseline gates | Split gates | Gate delta | Dyadic boundary | Baseline compile wall / cgroup peak | Split compile wall / cgroup peak |
|---|---:|---:|---:|---:|---:|---:|
| 2,048 B | 1,828,381 | 1,749,859 | -4.29% | 2,097,152 (same) | 99.47 s / 3,242,975,232 B | 96.73 s / 3,229,458,432 B |
| 4,096 B | 3,725,597 | 3,565,155 | -4.31% | 4,194,304 (same) | 220.85 s / 6,520,651,776 B | 225.09 s / 6,326,050,816 B |

From 2 to 4 KiB, gate growth fell from 1,897,216 to 1,815,296 (4.32% less).
The added compile-memory growth fell from 3,277,676,544 B to 3,096,592,384 B
(about 5.5% less). This is a modest constant-factor reduction, not a change
from linear input-size growth. The 4 KiB compile wall was 4.24 s slower with
the split parser.

Baseline and split parser-only regression runs on the same fixtures each
accepted the four positive variants and rejected all 13 negative cases at
both sizes. Positive variants cover a long unrelated key, an authenticated
variable header value, shorter valid JSON at the same wire length, and a
nine-property root object. Negative cases cover duplicate and escaped-
equivalent target keys, wrong hierarchy/types, changed member value, oversized
and malformed chunks, truncation, mixed Content-Length/Transfer-Encoding,
extra chunks, changed public member ID, and changed authenticated request.
The profile still rejects JSON escapes and non-ASCII; it is not a general JSON
implementation.

### Fixed-key full proofs

The 2 KiB full circuit had 1,888,128 gates / 2,097,152 dyadic, compiled in
98.55 s, and peaked at 3,213,905,920 B cgroup memory.
Fixed-key preparation used the 12 GiB cgroup and produced key digest
`6936b51a17f0f765d53f2468a5852c6aa04c3119edb2e8ae9661bd19b7c661ea`;
that digest is pinned for the 2 KiB / 256 B framing-split profile. Two signed
connections with the same member ID but different unrelated values, key order,
and chunk boundaries generated 14,656 B proofs. A/B witness/prover times were
9.874/39.420 s and 9.927/38.945 s; whole process wall times were 50.43/50.00 s.
The cgroup, which includes native child processes, recorded 50.418/49.995 CPU
seconds and peaks of 5,541,076,992/5,414,772,736 B. Separate-process checks
accepted each proof against its own Presentation and rejected cross-connection
swaps in both directions, changed member ID, Presentation digest, response
commitment, and modified proof. Verification took 58.60/57.50 ms.

The 4 KiB full circuit had 3,829,640 gates / 4,194,304 dyadic, compiled in
219.94 s, and peaked at 6,430,105,600 B cgroup memory.
Fixed-key preparation took 69.52 s wall, peaked at 8,721,256,448 B, and pinned
digest
`d58ae549f3bbf1632f69b841e468fbb7a052acc35861bfc2da58075927ce025a`.
A saved 4,096 B signed synthetic response with a 3,600 B JSON body generated
a 14,656 B proof: witness 25.525 s, prover 76.060 s, and 103.79 s total
process wall; cgroup CPU was 103.722 s and peak 10,963,734,528 B, with no OOM.
Separate-process verification accepted it in 64.27 ms and rejected altered
member ID, Presentation digest, transcript commitment, and proof.

The 4 KiB experimental packet was 17,086 B (12,334 B gzip), while the same
fixture's Complete-shaped POST was 8,536 B (1,494 B gzip). This packet is not
the Worker POST contract. No Worker/executor request, Result signature, R2
write/readback, or same-trial MPC-to-Worker run was made. The proof stage alone
used 103.79 s, leaving only 16.21 s below the 120 s target for all MPC and
Worker work; this profile is not advanced to integration.

### 9 KiB result and decision

The new split parser was then enabled for the existing 9,216 B / 8,192 B JSON
body parse-only profile, with 18 chunks capped at 512 B. Nargo compile was
OOM-killed by the 12 GiB, no-swap systemd scope after 293.043 cgroup CPU
seconds (`Result=oom-kill`). `MemoryPeak` was not retained, the Nargo program
was not produced, and no gate measurement or proof was obtained. Do not infer
a split-parser gate count from this failed compile. The prior interleaved
9,216 B diagnostic remains 7,315,818 gates / 8,388,608 dyadic and
12,383,027,200 B peak; the new split architecture is therefore rejected for
9 KiB pending a different representation.

The maximum newly independently verified size is 4,096 B, not the
169,994 B target. The 120 s MPC-to-Worker limit, the 38,514 B full-size
Complete comparison, actual Worker POST reduction, and R2 reduction remain
unverified/unmet. Do not reuse the packet gzip figure as a Worker POST or
attribute previous Groth16/R2 measurements to this UltraHonk profile.
APP remains Complete-only; product Sparse remains disabled; Complete v2 /
Sparse v3, Stage A/B/C, and Production acceptance are unchanged.

### Reproduction

Artifacts and per-command time/cgroup logs are under
`/tmp/fusou-framing-split-20261209/{2048,4096}-{interleaved,split,full}/`;
the failed 9 KiB compile is under `9216-split/compile-parse-only/`.
Re-verify the 2 KiB A/B proofs and both swap directions without regenerating:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
SCRIPT="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs"
BASE=/tmp/fusou-framing-split-20261209
FIX=/tmp/fusou-sparse-semantic.GzwmFy/fixtures-2048
ART="$BASE/2048-full"
for side in a b; do
  if [ "$side" = a ]; then other=b; else other=a; fi
  env ARTIFACT_DIR="$ART" CRS_PATH=/tmp/fusou-sparse-semantic.GzwmFy/crs \
    KEY_ENCODING=field CIRCUIT_COMPONENT=full PARSER_LAYOUT=framing-split \
    RESPONSE_LENGTH=2048 RESPONSE_CHUNK_SIZE_LIMIT=256 RESPONSE_ENCODING=words \
    RESPONSE_BYTE_ACCESS=per-byte PAYLOAD_PREFIX_MODE=indexed REQUEST_MODE=fixed \
    REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags \
    RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
    RESPONSE_HEADER_PREFIX_BLOCKS=0 THREADS=1 \
    PUBLIC_CONTEXT_JSON="$FIX/$side-context.json" \
    PRESENTATION_PATH="$FIX/$side-presentation.bin" \
    PROOF_PATH="$ART/framing-split-$side.proof.bin" \
    OTHER_PROOF="$ART/framing-split-$other.proof.bin" \
    node "$SCRIPT" verify
done
```

The exact new profile names and fixed key hashes are enforced by the script;
do not disable the pin or substitute a proof by filename alone.

## 2026-12-09 Hinted JSON string-span parser — rejected, test-only

### Circuit change and result

[semantic-small-study.mjs](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs)
adds `JSON_STRING_SPAN_MODE=hinted` to the experimental Noir parser. The host
maps bytes in the original 18-chunk response and supplies the raw-wire start,
closing-quote position, and byte length of its longest unescaped JSON string
value. The parser circuit validates framing over the original response wire, then
requires the hinted range to start at the first content byte of a JSON value
string, contain only printable non-quote/non-backslash payload bytes, end at
the closing quote, and contain exactly the supplied number of payload bytes.
Chunk framing gaps are omitted only by the in-circuit payload mask. A missing
hint falls back to the ordinary parser; it does not skip validation. In a full
profile, the wire SHA-256 relation binds this parser to its commitment, but no
full hinted proof was generated. The profile has its own
`json-string-span-hinted` name and unpinned verification key digest, so it
cannot reuse a `split + packed` key.

Same-profile parser-only results used Nargo/noirc 1.0.0-beta.20
(`b4236c1957d0c26cb65d82adc9e5447b6ff1d629`), Node 22.21.1, one CPU,
`MemoryMax=12G`, and swap disabled:

| Response | `split + packed` baseline gates | Hinted gates | Change | Dyadic boundary | Hinted Nargo compile wall / cgroup CPU / cgroup peak |
|---|---:|---:|---:|---:|---:|
| 2,048 B | 1,488,247 | 1,630,741 | +142,494 (+9.57%) | 2,097,152 (unchanged) | 165.62 s / 116.83 s / 3,117,576,192 B |
| 4,096 B | 3,030,647 | 3,321,621 | +290,974 (+9.60%) | 4,194,304 (unchanged) | 239.11 s / 238.98 s / 6,083,596,288 B |

The 2-to-4 KiB gate increase was 1,690,880 for hinted parsing versus
1,542,400 for `split + packed` (+9.63%). Hinted compile peaks were 11.5% and
9.6% above the respective split+packed measurements. The 2 KiB compile had
lower CPU utilization during the run, so compile wall is recorded rather than
used to claim a speed comparison. The 4 KiB compile completed without OOM.
Both sizes retained the same dyadic boundary; this representation did not
reduce gates, memory, or proof capacity and is rejected.

### Parser regressions and scope

The 2 KiB parser-only synthetic run accepted three order/body variants,
including a body with no string value (which uses the full-parser fallback),
and rejected duplicate target member ID, an invalid `svdata=` prefix, and an
invalid chunk terminator. It took 39.68 s wall and peaked at 1,713,176,576 B.

The 4 KiB parser-only run read the existing signed synthetic A fixture and
extracted the same member ID as its public context (27.16 s witness execution;
28.41 s command wall; 2,960,039,936 B cgroup peak). Its regression suite
accepted seven positive variants, including a 160-byte value string crossing
chunk boundaries, the no-hint fallback, a variable header value, changed key
order, shorter JSON, and a `svdata=` prefix crossing a chunk boundary. It
rejected all 17 expected cases: misaligned hint start/end/length, duplicate
and escaped-equivalent target keys, wrong hierarchy/types, changed member
value/public ID, changed prefix, malformed/oversized/truncated framing,
Content-Length mixed with Transfer-Encoding, and an extra chunk. The suite
took 271.86 s wall and peaked at 3,318,763,520 B, with no OOM.

These are parser diagnostics, not authenticated semantic proofs: no hinted
verification key was pinned, no full proof was generated or independently
verified, and no MPC, Worker/executor POST, Result signature, or R2 operation
was run. The maximum independently verified size remains the existing 4 KiB
`split + packed` result, not this hinted profile. There is no 169,994 B proof
or evidence for the 120 s / 38,514 B targets. APP stays Complete-only;
product Sparse remains disabled, and Complete v2 / Sparse v3, Stage A/B/C,
and Production acceptance remain unchanged.

No locally available alternate proof path is promoted by this result:
SP1 Core/Compressed artifacts do not meet the privacy requirement, OpenVM's
final Halo2 proof remains ungenerated, and existing full-size Jolt /
RISC-Zero timings or sizes already miss the objective. A bounded next
candidate to investigate is a token-span circuit that proves each
authenticated payload range and JSON state transition while avoiding
per-wire-byte start/end conditions; require it to beat the 2 KiB split+packed
gate and memory baselines
before scaling to 4 KiB. Do not retry the same 9 KiB compile or generate a
hinted full proof for this rejected profile.

### Reproduction

Source, compile, gate-measurement, witness, and cgroup logs are under
`/tmp/fusou-json-span-hinted-20261209/{2048,4096}/`. The commands below
recreate the parser-only profile with the pinned local toolchain; run Nargo
compile and `measure` in the same one-CPU, 12 GiB no-swap scope as above.

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
SCRIPT="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs"
NARGO=/tmp/fusou-noir-toolchain/home/.nargo/bin/nargo
LIMIT="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/run-limited.sh"
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs

for SIZE in 2048 4096; do
  OUT="/tmp/fusou-json-span-hinted-20261209/$SIZE"
  env ARTIFACT_DIR="$OUT" CRS_PATH="$CRS" KEY_ENCODING=field RESPONSE_ENCODING=words \
    JSON_PROPERTY_MODE=compact-flags PARSER_LAYOUT=framing-split PAYLOAD_PREFIX_MODE=packed \
    RESPONSE_LENGTH="$SIZE" RESPONSE_CHUNK_SIZE_LIMIT=256 \
    RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
    JSON_STRING_SPAN_MODE=hinted CIRCUIT_COMPONENT=parse-only node "$SCRIPT" source
  systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
    -p MemoryMax=12G -p MemorySwapMax=0 -- "$LIMIT" "$OUT/compile-replay" 900s \
    bash -c 'cd "$1" && exec taskset -c 0 "$2" compile --package require_info_semantic_small' \
    bash "$OUT/semantic-small-circuit" "$NARGO"
  systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
    -p MemoryMax=12G -p MemorySwapMax=0 -- "$LIMIT" "$OUT/measure-replay" 600s \
    env ARTIFACT_DIR="$OUT" CRS_PATH="$CRS" \
    NARGO_PROGRAM="$OUT/semantic-small-circuit/target/require_info_semantic_small.json" \
    KEY_ENCODING=field RESPONSE_ENCODING=words RESPONSE_BYTE_ACCESS=per-byte \
    PAYLOAD_PREFIX_MODE=packed REQUEST_MODE=fixed REQUEST_MIDSTATE=on \
    JSON_PROPERTY_MODE=compact-flags PARSER_LAYOUT=framing-split \
    JSON_STRING_SPAN_MODE=hinted RESPONSE_HEADER_VALUE_MODE=http-field-value \
    JSON_STRING_LIMIT_BYTES=0 RESPONSE_HEADER_PREFIX_BLOCKS=0 RESPONSE_LENGTH="$SIZE" \
    RESPONSE_CHUNK_SIZE_LIMIT=256 CIRCUIT_COMPONENT=parse-only taskset -c 0 \
    node "$SCRIPT" measure
done

OUT=/tmp/fusou-json-span-hinted-20261209/2048
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- "$LIMIT" "$OUT/diagnose-replay" 300s \
  env ARTIFACT_DIR="$OUT" CRS_PATH="$CRS" THREADS=1 KEY_ENCODING=field \
  RESPONSE_ENCODING=words RESPONSE_BYTE_ACCESS=per-byte PAYLOAD_PREFIX_MODE=packed \
  REQUEST_MODE=fixed REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags \
  PARSER_LAYOUT=framing-split JSON_STRING_SPAN_MODE=hinted \
  RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
  RESPONSE_HEADER_PREFIX_BLOCKS=0 RESPONSE_LENGTH=2048 RESPONSE_CHUNK_SIZE_LIMIT=256 \
  SYNTHETIC_BODY_LENGTH=1600 CIRCUIT_COMPONENT=parse-only taskset -c 0 \
  node "$SCRIPT" diagnose-synthetic

OUT=/tmp/fusou-json-span-hinted-20261209/4096
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- "$LIMIT" "$OUT/negative-replay" 1200s \
  env ARTIFACT_DIR="$OUT" CRS_PATH="$CRS" THREADS=1 KEY_ENCODING=field \
  RESPONSE_ENCODING=words RESPONSE_BYTE_ACCESS=per-byte PAYLOAD_PREFIX_MODE=packed \
  REQUEST_MODE=fixed REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags \
  PARSER_LAYOUT=framing-split JSON_STRING_SPAN_MODE=hinted \
  RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 \
  RESPONSE_HEADER_PREFIX_BLOCKS=0 RESPONSE_LENGTH=4096 RESPONSE_CHUNK_SIZE_LIMIT=256 \
  CIRCUIT_COMPONENT=parse-only \
  SIGNED_JSON=/tmp/fusou-sparse-worker-4k-task-1/fixtures/same-trial-run/a-signed.json \
  PUBLIC_CONTEXT_JSON=/tmp/fusou-sparse-worker-4k-task-1/fixtures/same-trial-run/a-context.json \
  taskset -c 0 node "$SCRIPT" negative
```

## 2026-12-10 Fixed-width raw-wire micro-spans — local result

The previous token-span circuit padded every span to the whole HTTP chunk
limit. The new test-only `TOKEN_SPAN_MAX_BYTES` bounds each span independently
of that limit; the witness builder splits at both authenticated chunk
boundaries and this maximum. The circuit still checks each byte against the
framing-derived payload mask, ordered/non-overlapping raw-wire positions,
complete payload coverage, token contents, JSON state transitions, and unique
target keys. Profile names and fixed-key lookup now include the span capacity
and maximum width so these keys cannot be confused with the older profiles.

The same parser-only `split + packed` baselines were 1,488,247 / 3,030,647
gates and 2,795,225,088 / 5,552,603,136 B Nargo compile peaks at 2 / 4 KiB.
For the chosen nine-byte spans, the results were:

| Response | Span cap | Gates | Change from baseline | Dyadic | Nargo compile wall / cgroup peak |
|---|---:|---:|---:|---:|---:|
| 2,048 B | 256 | 1,470,919 | -17,328 (-1.16%) | 2,097,152 | 68.81 s / 2,644,275,200 B |
| 4,096 B | 512 | 2,954,247 | -76,400 (-2.52%) | 4,194,304 | 150.85 s / 5,103,661,056 B |

The 2-to-4 KiB gate increase was 1,483,328, 59,072 (3.83%) below the
`split + packed` increase of 1,542,400. The gate-sizing command took 3.01 /
5.85 s and peaked at 2,717,540,352 / 5,410,136,064 B. The nine-byte
parser-only diagnostics accepted three synthetic body/order/chunk variants
at each size (1,600 B and 68 B bodies at 2 KiB; 3,600 B and 68 B bodies at
4 KiB) and rejected the duplicate target, invalid `svdata=` prefix, and bad
chunk terminator. These diagnostics do not authenticate a Presentation.

Width tuning showed why capacity is part of the profile: 16-byte spans with
cap 192 cost 1,741,137 gates at 2 KiB; eight-byte spans with cap 256 cost
1,372,449 gates, but the long synthetic case required 269 spans and failed
the capacity check. Nine-byte spans with cap 256 passed that case. Capacity is
still a hard acceptance bound, not a general JSON guarantee.

### Fixed-key semantic proof results

The 512 B full circuit with capacity 96 and nine-byte spans used 525,270
gates / 1,048,576 dyadic. Its pinned verification-key SHA-256 is
`301853a967e001eaf59f85cbcf247ba3045f5a93a56560682e62061f2a73402b`.
The signed A/B synthetic connections both contain member ID `16189463`.
Eight positive cases and 18 negative cases passed, including long strings
across chunk boundaries, reordered keys, many short opaque values, span
misalignment/omission/reordering, escaped-equivalent duplicate keys, wrong
types/hierarchy, altered values, and malformed framing. A/B proofs were each
14,656 B; proof-command wall was 20.29 / 20.12 s with cgroup peaks
1,807,351,808 / 1,839,054,848 B. Separate-process verification accepted each
matching proof in 59.43 / 58.48 ms and rejected the other connection's proof
in both directions.

The 4 KiB full circuit used 3,218,732 gates / 4,194,304 dyadic, 2.32% below
the existing `split + packed` full-circuit baseline of 3,295,132 gates. Its
verification-key SHA-256 is
`e4ecbaca6072c9aa47c0f11bb1c752dd8f683cb6c85c4d6c684956c6d947b788`.
The signed B fixture passed eight positive and 19 negative witness cases.
Proof generation from that already-signed fixture took 92.67 s wall
(20.25 s witness, 70.51 s prover, 6.33 ms local self-verification), with
9,634,406,400 B cgroup peak; a separate process verified it in 60.63 ms and
rejected changed member ID, Presentation digest, response commitment, and
proof. The proof was 14,656 B. Its experimental packet was 17,086 B
(12,356 B gzip); this is not a Worker POST format.

These are synthetic proof-generation/verification measurements, not an
MPC-to-Worker trial. No Worker or executor POST, signed Worker Result, R2
write/readback, or candidate storage was run. The maximum new independent
proof is 4 KiB, and no 169,994 B proof was attempted. At nine bytes per span,
the 512-span 4 KiB profile cannot represent the 169,994 B response; scaling
the capacity to cover it would make this circuit substantially larger. The
4 KiB proof's sub-120-second wall therefore does not meet the 169,994 B
MPC-start-to-Worker target, and the packet size is not evidence for the
38,514 B Worker-POST target.

Artifacts and command/resource logs are under
`/tmp/fusou-token-microspans-20261210/{2048-w9,4096-w9,512-full-96,4096-full}/`.
The parser-only profile can be remeasured with `source`, Nargo `compile`,
`measure`, and `diagnose-synthetic` using `TOKEN_SPAN_MAX_BYTES=9`, capacities
256 / 512, response lengths 2048 / 4096, chunk limit 256, and body lengths
1600 / 3600. The full 4 KiB proof and independent verification can be replayed
from the saved circuit/key with:

```sh
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
SCRIPT="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/noir/semantic-small-study.mjs"
LIMIT="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/run-limited.sh"
OUT=/tmp/fusou-token-microspans-20261210/4096-full
CRS=/tmp/fusou-ultrahonk-audit.kH73GY/private-crs
FIXTURES=/tmp/fusou-sparse-semantic.GzwmFy/fixtures-4096
PROFILE="ARTIFACT_DIR=$OUT CRS_PATH=$CRS THREADS=1 KEY_ENCODING=field RESPONSE_ENCODING=words RESPONSE_BYTE_ACCESS=per-byte PAYLOAD_PREFIX_MODE=packed REQUEST_MODE=fixed REQUEST_MIDSTATE=on JSON_PROPERTY_MODE=compact-flags PARSER_LAYOUT=token-spans TOKEN_SPAN_CAPACITY=512 TOKEN_SPAN_MAX_BYTES=9 RESPONSE_HEADER_VALUE_MODE=http-field-value JSON_STRING_LIMIT_BYTES=0 RESPONSE_HEADER_PREFIX_BLOCKS=0 RESPONSE_LENGTH=4096 RESPONSE_CHUNK_SIZE_LIMIT=256 CIRCUIT_COMPONENT=full"

systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- "$LIMIT" "$OUT/prove-replay" 600s \
  env $PROFILE PROOF_NAME=microspan-4096-b \
  SIGNED_JSON="$FIXTURES/b-signed.json" \
  PUBLIC_CONTEXT_JSON="$FIXTURES/b-context.json" \
  taskset -c 0 node "$SCRIPT" prove
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- "$LIMIT" "$OUT/verify-replay" 300s \
  env $PROFILE PROOF_NAME=microspan-4096-b \
  PRESENTATION_PATH="$FIXTURES/b-presentation.bin" \
  PUBLIC_CONTEXT_JSON="$FIXTURES/b-context.json" \
  PROOF_PATH="$OUT/microspan-4096-b.proof.bin" \
  taskset -c 0 node "$SCRIPT" verify
```

Keep APP Complete-only, product Sparse disabled, and Complete v2 / Sparse v3
unchanged. No Stage A/B/C or Production acceptance status is advanced. The
next candidate must remove the per-response fixed-span-capacity bottleneck
(for example, ordered hash-linked blocks that carry JSON state) and must
measure all block proofs and metadata before any 169,994 B or Worker/R2 run.

## 2026-12-10 Two-block RISC Zero state handoff — partial local result

Added a test-only RISC Zero prototype under
[`two-block/`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/two-block/).
The block guest checks raw response ranges against incremental SHA-256 and
HTTP chunk-parser state. Block 0 authenticates the request and starts inside
the chunk payload; block 1 resumes both states, finishes chunked framing,
parses the reconstructed body, requires a unique `api_result=1` and
`api_data.api_basic.api_member_id`, and checks the response commitment. The
aggregate guest verifies both child receipts and requires matching context,
ordered non-empty ranges covering the complete response, initial/final state
conditions, continuous SHA/HTTP states, request/response commitments in the
right blocks, and the same extracted member ID. This is state-hash linkage,
not an incremental JSON parser stack: block 1 receives the decoded body
prefix in its private witness and parses the completed body.

The host is restricted to local IPC proving (`RISC0_PROVER=ipc`, an explicit
local `RISC0_SERVER_PATH`, no Dev Mode or Bonsai). Raw RISC-V ELFs are wrapped
as RISC Zero `ProgramBinary` values with the v1-compat kernel before image-ID
calculation and proving. The first run passed raw ELF bytes directly and
stopped immediately with `Malformed ProgramBinary`; it produced no proof.
The host packaging path was corrected before the measured attempts. A
monolithic single-guest control was also added and compiled, but it was not
proved.

### Results and bounded stop

| Attempt | Result | Resource evidence |
|---|---|---|
| Corrected synthetic A proof, one CPU | `block-0.receipt` produced: 271,110 B; no block-1 receipt existed when the run was stopped. | At the last sample, CPU usage was 1,329.8 s and observed cgroup peak was 9,104,416,768 B. |
| Resume from saved A block 0, one CPU | Block 0 was independently rechecked; block 1 was still proving when stopped. No aggregate Composite or Succinct receipt was produced. | At the last sample, CPU usage was 1,045.9 s and cgroup peak was 9,633,746,944 B, under a 10 GiB / no-swap cap. |
| Separate-process block-0 verification | Accepted A's receipt in 13 ms (40 ms process wall); rejected the same receipt under B's public context. | 7,468 KiB maximum RSS for the verification process. |

These are separate, interrupted attempts; do not sum their CPU or wall times
as a proof measurement. The completed child receipt establishes only the
first block, not the end-to-end member-ID statement. A/B final proofs,
proof-swap tests, aggregation/compression, and the single-guest proof remain
unmeasured. Five host tests passed, including block gaps, swaps, and state
substitution; host and block/aggregate/single guests built successfully.

The observed proving cost and memory already exceed the 120-second / 1-CPU
goal by a wide margin before a final proof exists. Therefore no 169,994 B
scaling, Worker POST, executor transfer, signed Result, R2 operation, or
candidate save was attempted. The <38,514 B POST objective is not measured.
This RISC Zero path is not a viable performance candidate on the measured
configuration; the saved first-block receipt is a correctness artifact only.
Do not enable product Sparse. APP remains Complete-only; Complete v2, Sparse
v3, Stage A/B/C, Production acceptance, and canonical settings are unchanged.

The partial receipt and toolchain are under
`/tmp/fusou-sparse-zk.C8AYu1/`. To reproduce the saved block-0 verification:

```sh
ROOT=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/two-block
RUN=/tmp/fusou-sparse-zk.C8AYu1/two-block-run-1
OUT=/tmp/fusou-sparse-zk.C8AYu1/two-block-run-2/proof-a-run-2
TOOLCHAIN=/tmp/fusou-sparse-zk.C8AYu1/toolchain
TARGET_RUSTFLAGS='-C passes=lower-atomic -C link-arg=-Ttext=0x00200800 -C link-arg=--fatal-warnings -C panic=abort --cfg getrandom_backend="custom"'

for package in host guest aggregate single; do
  cargo +1.98.1 generate-lockfile --offline --manifest-path "$ROOT/$package/Cargo.toml"
done
CARGO_TARGET_DIR="$RUN/host-target" cargo +1.98.1 test --manifest-path "$ROOT/host/Cargo.toml" --offline
CARGO_TARGET_DIR="$RUN/host-target" cargo +1.98.1 build --release --manifest-path "$ROOT/host/Cargo.toml" --offline
RUSTC="$TOOLCHAIN/bin/rustc" RUSTFLAGS="$TARGET_RUSTFLAGS" \
  CARGO_TARGET_DIR="$RUN/guest-target" cargo +1.98.1 build --release \
  --manifest-path "$ROOT/guest/Cargo.toml" --offline --target riscv32im-risc0-zkvm-elf
RUSTC="$TOOLCHAIN/bin/rustc" RUSTFLAGS="$TARGET_RUSTFLAGS" \
  CARGO_TARGET_DIR="$RUN/aggregate-target" cargo +1.98.1 build --release \
  --manifest-path "$ROOT/aggregate/Cargo.toml" --offline --target riscv32im-risc0-zkvm-elf
RUSTC="$TOOLCHAIN/bin/rustc" RUSTFLAGS="$TARGET_RUSTFLAGS" \
  CARGO_TARGET_DIR="$RUN/single-target" cargo +1.98.1 build --release \
  --manifest-path "$ROOT/single/Cargo.toml" --offline --target riscv32im-risc0-zkvm-elf

taskset -c 0 "$RUN/host-target/release/fusou-sparse-proof-study-host" \
  verify-block /tmp/fusou-sparse-zk.C8AYu1/small-public.json \
  "$RUN/guest-target/riscv32im-risc0-zkvm-elf/release/fusou-sparse-proof-study-guest" \
  "$OUT/block-0.receipt"
```

The host also supports `resume FIXTURE PUBLIC BLOCK_ELF AGGREGATE_ELF
BLOCK0_RECEIPT OUTDIR`; this verifies the saved first receipt against the
fixture before proving block 1. The previous bounded resume command was:

```sh
RUN=/tmp/fusou-sparse-zk.C8AYu1/two-block-run-1
OUT=/tmp/fusou-sparse-zk.C8AYu1/two-block-run-2/proof-a-run-2
systemd-run --user --scope -p CPUQuota=100% -p MemoryMax=10G \
  -p MemorySwapMax=0 -- taskset -c 0 env RAYON_NUM_THREADS=1 \
  RISC0_PROVER=ipc RISC0_SERVER_PATH=/tmp/fusou-sparse-zk.C8AYu1/bin/r0vm \
  "$RUN/host-target/release/fusou-sparse-proof-study-host" resume \
  /tmp/fusou-sparse-zk.C8AYu1/synthetic-small.json \
  /tmp/fusou-sparse-zk.C8AYu1/small-public.json \
  "$RUN/guest-target/riscv32im-risc0-zkvm-elf/release/fusou-sparse-proof-study-guest" \
  "$RUN/aggregate-target/riscv32im-risc0-zkvm-elf/release/fusou-sparse-proof-study-guest" \
  "$OUT/block-0.receipt" "$OUT"
```

Do not repeat the same one-CPU resume without a concrete optimization. The
next useful experiment must reduce per-block proving cost or use a different
proof backend, and must produce both child proofs and the compact final proof
before any large-response or Worker/R2 work is justified.

## 2026-12-10 Submitted battle-rank authenticity — Complete-only local trial

The immediate goal was to reject a battle rank that does not match the value
extracted from the authenticated game-server response, not to enable Sparse
intake. The test-only profile
`fusou-sortie-battleresult-complete-local-v1` validates the complete disclosed
`/kcsapi/api_req_sortie/battleresult` request and successful response, then
extracts the unique string `api_data.api_win_rank`. Worker and independent
CLI compare that authenticated value with the submitted rank. The parser
also rejects malformed/ambiguous HTTP or JSON, duplicate target keys, an
incorrect request path or host, and incomplete transcript disclosure.

### Local implementation

- [`lib.rs`](../../packages/FUSOU-TLSN-VERIFIER/src/lib.rs) contains the
  battle-result request/response parser and focused positive/negative cases.
- [`tlsn_alpha15.rs`](../../packages/FUSOU-TLSN-VERIFIER/src/tlsn_alpha15.rs)
  adds a separate complete-disclosure test profile; it does not alter the
  existing `require_info` profiles.
- [`wasm.rs`](../../packages/FUSOU-TLSN-VERIFIER/src/wasm.rs) exports the
  local complete Presentation verifier using explicit trust anchor and
  Notary pin. [`verify_experimental_sortie_battleresult.rs`](../../packages/FUSOU-TLSN-VERIFIER/examples/verify_experimental_sortie_battleresult.rs)
  is the independent process verifier.
- [`sparse_mpc_study.rs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/sparse_mpc_study.rs)
  generates the synthetic TLS exchange. A local experimental change to
  [`presentation.rs`](../../packages/tlsn-alpha15-sparse/crates/attestation/src/presentation.rs)
  adds a read-only accessor for verified transcript commitments to the
  vendored dependency.
- [`worker.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/complete-battle-intake/worker.mjs)
  and [`run-workerd.mjs`](../../packages/FUSOU-TLSN-VERIFIER/experiments/complete-battle-intake/run-workerd.mjs)
  exercise a local Miniflare Worker, gzip/FBR1 POST, Result signing, R2
  storage/readback, and separate-process verification. These files are not
  connected to the production intake route.

The synthetic request is 939 B. The authenticated response is HTTP/1.1,
identity-coded, exactly 169,994 B, and chunked into 18 pieces. The response
includes highly compressible repeating ASCII `opaque` padding. No game host,
game credential, or real-game response was used.

### Three integrated one-CPU runs

| Run | Full command wall | TLSN commitment | Worker verify/archive | Gzip FBR1 POST | Minimal JSON equivalent gzip | R2 total | cgroup peak |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 63.11 s | 60.287 s | 33.34 ms | 1,952 B | 2,708 B | 3,131 B | 10,489,229,312 B |
| 2 | 53.26 s | 50.742 s | 28.10 ms | 1,958 B | 2,714 B | 3,137 B | 10,449,297,408 B |
| 3 | 56.32 s | 53.784 s | 30.88 ms | 1,956 B | 2,646 B | 3,135 B | 10,488,905,728 B |

Each run used `CPUQuota=100%`, `AllowedCPUs=0`, `taskset -c 0`, a 12 GiB
no-swap systemd scope, and no OOM. The cgroup peak is the full command,
including the local synthetic endpoint, generator, negative cases, Worker,
R2 readback, and independent CLI; it is a conservative upper bound for
MPC-start-to-Worker acceptance, not a phase sum. The Worker call itself took
28.10–33.34 ms. The full command completed in 53.26–63.11 s, under the
120-second target for these synthetic runs.

The Worker rejected five cases before any R2 write: submitted-rank mismatch,
modified Presentation, truncated Presentation, malformed gzip, and a
different valid Presentation whose authenticated rank did not match the
submitted rank. It then verified a signed Result, read back exact evidence
bytes and record/Result objects, re-verified the readback Presentation in a
separate CLI process, and confirmed replay idempotency. Each R2 result
contained the compressed evidence envelope, record, and signed Result,
totalling 3,131–3,137 B.

The POST is a custom `FBR1` envelope containing the full Presentation and
submitted rank. Its 1,952–1,958 B gzip size is 26–28% below the run's minimal
JSON envelope gzip (2,646–2,714 B), but that JSON is only a comparison
representation, not the production Complete request. The 38,514 B Complete
reference belongs to a different fixture; because this response has
especially compressible padding, the two values are not an apples-to-apples
comparison and do not establish a general Sparse capacity improvement.

The end-to-end cgroup peak was 10,449,297,408–10,489,229,312 B
(approximately 9.73–9.77 GiB). This is near the prior approximately 9.83 GiB
MPC observation; memory improvement is not established by a matched baseline.
The isolated local Miniflare command peaked at 220,889,088 B cgroup memory
and 176,296 KiB process RSS; Worker-isolate memory was not measured. The
synthetic Notary endpoint is paired in-process, so separate Notary memory,
remote executor time/bytes, hosted Worker limits, and production R2 costs
remain unmeasured.

### Reproduction

Use the private disposable source-copy procedure in the experiment
[README](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md),
including each crate's `Cargo.lock.pinned` copied to `Cargo.lock`. The
commands below prepare tools/artifacts outside the measured trials, then run
MPC through independent verification under one CPU. They assume the
disposable source copy is at `$MPC_COPY`; do not put generated JSON,
Presentation, identity keys, or logs in the repository.

```sh
set -euo pipefail
umask 077
REPO=/home/ogu-h/Documents/GitHub/FUSOU-migration-a6b0f528-20261203
VERIFIER_COPY="$MPC_COPY"
RUN=$(mktemp -d)
mkdir -m 700 -p "$RUN/identity" "$RUN/native-target" "$RUN/wasm-target"

cp "$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/sparse_mpc_study.rs" \
  "$VERIFIER_COPY/examples/sparse_mpc_study.rs"
cp "$REPO/packages/FUSOU-TLSN-VERIFIER/examples/verify_experimental_sortie_battleresult.rs" \
  "$VERIFIER_COPY/examples/verify_experimental_sortie_battleresult.rs"
CARGO_TARGET_DIR="$RUN/native-target" cargo +1.98.1 build \
  --manifest-path "$VERIFIER_COPY/Cargo.toml" --release \
  --example sparse_mpc_study --locked --offline
CARGO_TARGET_DIR="$RUN/native-target" cargo +1.98.1 build \
  --manifest-path "$VERIFIER_COPY/Cargo.toml" --release \
  --example verify_experimental_sortie_battleresult --locked --offline
CARGO_TARGET_DIR="$RUN/wasm-target" wasm-pack build "$VERIFIER_COPY" \
  --mode no-install --target web --release \
  --out-dir pkg --out-name fusou_tlsn_verifier \
  -- --locked --offline

MPC="$RUN/native-target/release/examples/sparse_mpc_study"
VERIFY="$RUN/native-target/release/examples/verify_experimental_sortie_battleresult"
WASM_PACKAGE="$VERIFIER_COPY/pkg"
RUNNER="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/complete-battle-intake/run-workerd.mjs"
LIMITED="$REPO/packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/jolt-cpu/workerd/run-limited.sh"
WRANGLER_PACKAGE=$(node -p \
  'require.resolve("wrangler/package.json", { paths: [process.argv[1]] })' \
  "$REPO/packages/FUSOU-WEB")

"$MPC" provision "$RUN/identity"
FUSOU_SYNTHETIC_PROFILE=sortie-battleresult BATTLE_RESULT_WIN_RANK=A \
  "$MPC" "$RUN/alternate.json" 169994 - "$RUN/identity"
node -e 'const fs=require("node:fs");const x=JSON.parse(fs.readFileSync(process.argv[1]));fs.writeFileSync(process.argv[2],Buffer.from(x.presentation),{mode:0o600})' \
  "$RUN/alternate.json" "$RUN/alternate.presentation"

for n in 1 2 3; do
  ARTIFACT="$RUN/trial-$n.json"
  PRESENTATION="$RUN/trial-$n.presentation"
  systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
    -p MemoryMax=12G -p MemorySwapMax=0 -- env \
    RUN="$RUN" MPC="$MPC" ARTIFACT="$ARTIFACT" PRESENTATION="$PRESENTATION" \
    RUNNER="$RUNNER" LIMITED="$LIMITED" WASM_PACKAGE="$WASM_PACKAGE" \
    WRANGLER_PACKAGE="$WRANGLER_PACKAGE" VERIFY="$VERIFY" -- \
    "$LIMITED" "$RUN/trial-$n-metrics" 900 taskset -c 0 bash -c '
      set -euo pipefail
      FUSOU_SYNTHETIC_PROFILE=sortie-battleresult BATTLE_RESULT_WIN_RANK=S \
        "$MPC" "$ARTIFACT" 169994 - "$RUN/identity"
            node -e "const fs=require(\"node:fs\");const x=JSON.parse(fs.readFileSync(process.argv[1]));fs.writeFileSync(process.argv[2],Buffer.from(x.presentation),{mode:0o600})" \
        "$ARTIFACT" "$PRESENTATION"
      node "$RUNNER" "$ARTIFACT" "$PRESENTATION" "$RUN/identity" \
        "$WASM_PACKAGE" "$WRANGLER_PACKAGE" "$VERIFY" \
        "$RUN/alternate.presentation" A
    '
done
```

`run-limited.sh` writes GNU `time -v` and cgroup peak/event data into each
`$RUN/trial-*-metrics` directory before the systemd scope exits. For a
Worker-only memory run, use a previously generated base artifact/Presentation
under the same scope (this does not include MPC):

```sh
systemd-run --user --scope -p CPUQuota=100% -p AllowedCPUs=0 \
  -p MemoryMax=12G -p MemorySwapMax=0 -- \
  "$LIMITED" "$RUN/worker-only" 600 taskset -c 0 node "$RUNNER" \
  "$RUN/trial-1.json" "$RUN/trial-1.presentation" "$RUN/identity" \
  "$WASM_PACKAGE" "$WRANGLER_PACKAGE" "$VERIFY" \
  "$RUN/alternate.presentation" A
```

Remove only the resolved private `$RUN` directory after retaining the public
aggregate metrics.

Validation completed: `cargo test --locked --offline --lib
sortie_battleresult` (4 passed), the independent verifier example check,
release WASM build, Node syntax checks, and all three local Worker/R2 runs
passed. Focused `rustfmt --edition 2024 --check` for the two standalone
examples passed. The broad stable-rustfmt check remains non-clean because the
available stable formatter does not support the repository's nightly-only
format settings and reports unrelated existing-file reflows; those broad
changes were not applied. The profile does not bind a battle to
`require_info`, a game account, or a same-game-session identity. APP remains
Complete-only; product Sparse intake, Complete v2, Sparse v3, Stage A/B/C,
Production acceptance, and the production Worker schema are unchanged.

## 2026-12-10 `require_info` Complete parser and Session-context follow-up

対象は `POST /kcsapi/api_get_member/require_info` の成功応答だけ。戦闘データ、
実ゲーム接続、製品設定、Complete v2／Sparse v3のwire契約は変更していない。

### 実装と意味回帰

`JsonCursor` は未エスケープ文字列を入力のUTF-8 sliceから借用し、エスケープ文字列だけを
デコード済み所有値にする。オブジェクトキーの重複判定にはデコード後の値を使い、
opaqueな無関係文字列はUTF-8・escape・surrogateを検証しながら値を保持しない。
応答終端まで走査し、重複・階層・型・framing・末尾検査は省略しない。
`require_info_parser_bench.rs` はIDを出力せず、同じ合成HTTP応答を反復計時する。

実験MPC runnerには、既定4 MiBを保った `FUSOU_MAX_RECV_DATA_BYTES` の試験用override、
合成Session grantとNotary acceptanceの署名、同一MPC sessionから全開示Presentationを
別ファイルへ書く任意引数を追加した。独立CLIはSession Authority key IDとSPKIを対で
受け取った場合にSession extension profileを検証し、grant内のdevice commitmentと
device challengeをCLIに与えられたcanonical device/challengeと照合する。これは既存WASM
verificationと同じ制約に揃えたもの。これらは実験・CLIのみに限定し、APPや本番Verifierの
設定は変えていない。

### 同一169,994 B合成応答の計測

入力は169,994 B・18 chunks、合成JSON 169,500 B。構造は2,332 objects、
9,532 keys、10,989 numbers、52 arrays、5 strings。すべて合成値で、生のIDはログに出さない。
100回の完全parseを1 CPUにpinし、各iterationの中央値とprocess max RSSを採った。

| 測定 | 既存parser | `Cow` / opaque-skip後 | 差 |
|---|---:|---:|---:|
| parse中央値（3 run） | 6.60 / 5.56 / 5.58 ms（median 5.58 ms） | 2.70 / 2.83 / 2.62 ms（median 2.70 ms） | medianで51.6%短縮 |
| process max RSS | 3,140–3,216 KiB（median 3,168 KiB） | 3,072–3,136 KiB（median 3,112 KiB） | medianで1.8%減 |

現在の3 runは `/usr/bin/time` と `taskset -c 0` で再計測した。これは小さなparser processの
RSSであって、APP/Prover・Notary・Workerのheapやcgroup peakを表さない。Rustの対象回帰7件
（Complete framing/重複/数値/gzip、借用文字列、Sparse opaque境界）はすべてpass。

受信上限については、以前の同一サイズ相当MPC記録を再利用し、原因が見えない再試行はしない。

| `ProverConfig` receive cap | MPC wall | process peak RSS | 結果 |
|---:|---:|---:|---|
| 4 MiB | 90 sでcommit prep中にtimeout | 未取得 | 未完了 |
| 169,994 B | 41.89 s | 10,420,380 KiB | 応答を収容 |
| 256 KiB | 20.34 s（別repeat 20.31 s） | 10,380,116 KiB | 応答を収容 |

169,994 B capから256 KiBへのRSS差は40,264 KiB（0.39%）に留まり、時間差から上限が
速度の原因とは結論しない。512 KiBは未実施。256 KiBでも200 MB目標を約50.7倍超えるため、
上限の細かな調整は止め、既存4 MiBを製品から変更しない。上記processには合成originと
Notaryの処理も同一runner内にあり、Notary単体やAPP単体へRSSを割り当てない。
別roleのcgroup peakは未計測。

別のfail-closed確認では、1,024 B応答に対して512 B capを設定したrunnerが150秒を超えて
停止したため手動停止した。JSON／Presentation出力は残らなかったが、標準出力を破棄していた
ので停止stageは未特定であり、上限超過時の迅速な拒否を確認したとは扱わない。この実験capを
小さくする変更や製品への転用は行わない。

### Session付きComplete CLIと可逆圧縮

Session grant/Notary acceptanceの負例確認では、1,024 B合成応答を受け取り、Complete
Presentation 3,948 Bを生成した。`taskset -c 0` の1試行はMPC 595 ms、受信まで836 ms、
command wall 1.59 s、max RSS 386,204 KiB、GNU timeのswap count 0。これは小型試験であり、
同一process内のProver・Notary・originを分離していない。Full-disclosure Presentationを
別processの `verify_tlsn_require_info` CLIが検証し、同じ合成member IDを抽出した。
Session Authority key ID、canonical device ID、device challengeをそれぞれ変えた再検証は
拒否された。ID値はstdout/logに出していない。
非開示PresentationはComplete CLIで拒否され、同じMPC runから生成したfull-disclosure版で
Complete検証を行った。

同じ3,948 B Presentationを使った小型encoding試験では、base64 JSON 5,290 B、
gzip JSON 2,124 B、binary length-envelope 3,956 B、gzip binary 1,767 B。gzip復元後の
bytes一致とtruncated gzip拒否を確認した。これは1,024 B応答のローカル変換試験だけであり、
169,994 Bの同一Complete POST/R2比較やWorker受信上限の試験ではない。過去の
169,994 B比較値229,733 B JSON／38,514 B gzipは別記録の基準としてのみ参照する。

### 未達と次の変更箇所

本作業では169,994 Bの新しいComplete Session proof、Worker isolate、R2書込・読戻しを
実施していない。ローカルtool probeではwasm-pack 0.13.1のみ確認でき、
`wasm-bindgen` CLIと`wasm-opt`がなく、repo記録のWASM toolchainに合わないためWorker試験を
成功扱いにしない。Worker JS/WASMメモリ、Complete POST、R2一件分、同一試行の
MPC-to-Worker wallはいずれも未計測。既存の169,994 B MPC process RSSは約9.9 GiBであり、
APP/ProverとNotaryを別々に200 MB以下へする目標は未達。120秒・POST 38,514 B未満も
このComplete `require_info` 経路では未達／未測定。parser最適化の時間効果は大きいが、
MPCがメモリ支配要因のままである。次はMPCの大きな割当元をprocess/cgroupで分離計測し、
受信上限ではなくbuffer/batch/commitment lifetimeを変える候補を比較する。

### 再実行

構造fixtureを作り、`svdata=` prefix付きの18-chunk responseを169,994 Bに揃える:

```sh
RUN=/tmp/fusou-require-info-repro
mkdir -m 700 -p "$RUN/shape"
python3 packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/fixture.py "$RUN/shape"
python3 - "$RUN/shape/body.json" "$RUN/require-info.http" <<'PY'
from pathlib import Path
import sys
json_body = Path(sys.argv[1]).read_bytes()
assert len(json_body) == 169500
body = b"svdata=" + json_body
prefix = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nX-Synthetic-Padding: "
ending = b"\r\n\r\n"
base, remainder = divmod(len(body), 18)
chunks = bytearray()
offset = 0
for index in range(18):
    length = base + (index < remainder)
    chunks += f"{length:x}\r\n".encode() + body[offset:offset + length] + b"\r\n"
    offset += length
chunks += b"0\r\n\r\n"
padding = 169994 - len(prefix) - len(ending) - len(chunks)
assert padding >= 0
wire = prefix + b"x" * padding + ending + chunks
assert len(wire) == 169994
with Path(sys.argv[2]).open("xb") as output:
    output.write(wire)
PY

cd packages/FUSOU-TLSN-VERIFIER
taskset -c 0 cargo +1.98.1 run --locked --offline --example require_info_parser_bench -- "$RUN/require-info.http" 100
cargo +1.98.1 test --locked --offline --lib json_cursor_borrows_unescaped_strings_and_decodes_escaped_strings
```

MPC runner／Session CLIの使い方と、private identity・Presentationを外へ出さない手順は
[experiment README](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md)
を参照する。高メモリの全サイズ再試験は、1 CPU・no-swapの専用scopeとscope内cgroup peak採取を
確保してから行う。APP Complete-only、製品Sparse disabled、Complete v2／Sparse v3、
Stage A/B/C、Production acceptanceは変更していない。

## 2026-12-10 `require_info` separated Prover/Notary memory — local synthetic result

This supersedes the earlier statement in the preceding section that full-size
role-separated memory had not been measured. It does not change the separate
Worker/R2, APP, or production-readiness boundary.

The study runner now executes the synthetic HTTPS origin, Prover, and Notary
as separate processes and systemd cgroups. Each trial used one synthetic
Session and the same 939 B POST plus 169,994 B HTTP/1.1 chunked response
(169,500 B JSON, 18 chunks). `CPUQuota=100%`, `AllowedCPUs=0`, and
`MemorySwapMax=0` were applied to the roles; `cpu.max` was `100000 100000`,
the observed affinity was CPU 0, and each Prover/Notary cgroup had
`memory.swap.max=0`. System-wide swap was active, but no role used swap.
Each role peaked at four OS threads; this is one-CPU placement/quota, not a
single-thread claim. Only one TLS session was processed per trial.

### Three matched runs

The baseline used 4 KiB BLAKE3 commitment ranges, sequential batch size 1,
and requested 300,000,000 B caps (effective 299,999,232 B). The tuned study
used the same fixture and commitment profile plus glibc
`MALLOC_TRIM_THRESHOLD_=0`, requested 200,000,000 B caps (effective
199,999,488 B). The trim setting is an opt-in study-runner option; TLSN
defaults and product settings are unchanged.

| Run | Baseline Prover peak | Baseline Notary peak | Baseline Prover phase wall | Baseline full-run bound | Trim Prover peak | Trim Notary peak | Trim Prover phase wall | Trim full-run bound |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 233,373,696 B | 212,922,368 B | 16.817 s | 26.965 s | 153,862,144 B | 150,376,448 B | 21.569 s | 31.959 s |
| 2 | 228,990,976 B | 225,345,536 B | 17.073 s | 27.233 s | 158,650,368 B | 149,778,432 B | 21.886 s | 32.348 s |
| 3 | 239,296,512 B | 205,123,584 B | 16.458 s | 26.693 s | 153,915,392 B | 148,430,848 B | 21.722 s | 32.227 s |

`Prover phase wall` is from MPC commit start through Presentation output.
`Full-run bound` is the runner's MPC-start-to-completion time; it includes
positive independent CLI verification, four CLI negative cases, and three
malformed-response trials, so it conservatively bounds the positive
MPC-to-independent-verification path rather than isolating its exact endpoint.
All six trials returned `VERIFIED`; the Prover's extracted synthetic member
ID and Session matched the fixture/grant. Each also rejected Presentation
tampering and wrong Session, device, and challenge values, and rejected
duplicate target keys, truncated framing, and malformed chunk framing before
writing a Presentation.

Across the three runs, mean Prover cgroup peak fell from 233,887,061 B to
155,475,968 B (33.53%); mean Notary peak fell from 214,463,829 B to
149,528,576 B (30.28%). Every tuned role completed below the effective
199,999,488 B cap; the highest tuned peaks were 158,650,368 B for Prover and
150,376,448 B for Notary. The mean full-run bound increased from 26.964 s to
32.178 s (19.34%), and mean Prover phase wall increased from 16.783 s to
21.726 s (29.46%). Both remain below the 120 s target for this synthetic
input.

Process RSS is reported separately from cgroup memory: baseline sampled RSS
was 243,466,240–254,095,360 B for Prover and 218,755,072–238,604,288 B for
Notary; tuned RSS was 167,784,448–172,761,088 B and
161,206,272–163,561,472 B respectively. Maximum sampled simultaneous
`memory.current` summed across the active origin/Prover/Notary scopes was
440,307,712–452,296,704 B baseline and 296,689,664–306,466,816 B tuned.
These are sampled concurrent totals, not a sum of each role's separate peak.
The independent CLI cgroup peak was approximately 3.0–3.1 MB; its short-lived
process RSS sample was approximately 6 MB.

The largest observed role peaks occurred during sequential `hash-batch-*`
execution, not TLS receive or the origin. Without trimming, sampled batch
phase peaks reached 239,296,512 B for Prover and 225,345,536 B for Notary;
with trimming they reached 157,601,792 B and 149,516,288 B. This is
consistent with freed glibc allocations being retained between hash batches;
no allocator profiler was run, so individual allocation sizes are not
claimed. The opt-in glibc setting trades extra CPU/wall time for materially
lower cgroup peaks.

### Failed candidates and harness correction

An 8 KiB range candidate without trimming did not produce a Presentation at
the 200 MB caps. In one run the Notary hit its cgroup cap in `hash-batch-0`
and the Prover waited until the 180 s timeout; in a later 30 s run the Prover
was OOM-killed during `hash-batch-0` (the cgroup sample was only
169,578,496 B, so the recorded peak is a lower bound at the
199,999,488 B cap), while the Notary reached 197,054,464 B. Neither run
independently verified an artifact; 8 KiB is rejected.

The first 300 MB trial generated a 177,959 B Presentation and completed
Notary attestation, but its CLI step appeared to time out after 600 s. A
saved-Presentation replay showed the CLI was blocked writing its 458,826 B
JSON result to an undrained stdout pipe, not spending CPU in proof
verification. The runner now drains captured stdout concurrently with a 4 MiB
capture limit and reports extra verifier scopes on failures. The same saved
Presentation then verified in a separate process, matching both synthetic
member ID and Session. All six subsequent full trials completed through the
independent CLI. Cgroup removal during final sampling is also handled as an
unavailable optional metric rather than aborting the report.

### Reproduction

Build the release binaries with the pinned Rust toolchain and lockfiles from
the disposable source copy described in the experiment README, then run the
runner with its default synthetic fixture:

```sh
python3 packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/run-separated-mpc-study.py \
  --hash-commit-chunk-bytes 4096 \
  --hash-commit-batch-size 1 \
  --glibc-malloc-trim \
  --prover-memory-cap-bytes 200000000 \
  --notary-memory-cap-bytes 200000000 \
  --timeout-seconds 120
```

The no-trim comparison omits `--glibc-malloc-trim` and uses 300,000,000 B
caps. The runner includes CLI and parser negatives by default; generated
Presentation, identity, and per-trial logs remain under a private
`/tmp/fusou-separated-mpc/trial-*` directory. The 8 KiB failure can be
reproduced by changing the chunk size to `8192`; it is not an accepted profile.

This result establishes the requested per-role 200 MB limit and independent
`member_id`/Session verification only for the synthetic local TLSN flow. No
Worker, R2, real game server, APP, deployment, or product setting was used.
The measurement does not change Complete-only behavior, Sparse disablement,
Complete v2 / Sparse v3, Stage A/B/C, or Production acceptance.

## 2026-12-10 Local Worker/R2 and persistent Notary follow-up

This follow-up closes the local Worker/R2 and persistent-Notary steps left
open above. It uses synthetic data and test-only routes; it does not enable
product Sparse or change APP, Complete v2 / Sparse v3, Stage A/B/C, or
Production acceptance.

### Same-Presentation Worker and R2 comparison

The normal `/verify/tlsn` JSON/base64url route and the test-only
`/test/verify/tlsn-gzip` route received the exact same 177,130 B Presentation
(SHA-256
`50_q1KbjmYyXD2WcqSuJB3DIb7oUVidx1A6cjqyp_Kg`). Both reached terminal
verified status; the Result signature and consume receipt were checked, the
Presentation read back from local R2 matched exactly, and the independent
CLI verified that R2-read bytes against the expected Session and member.

| Route | Actual POST body | R2 objects / total |
|---|---:|---:|
| Normal JSON + base64url | 236,594 B | 2 / 406,262 B |
| Test-only gzip JSON | 42,672 B | 2 / 406,262 B |

Gzip reduced the actual POST by 81.96%; it did **not** reduce R2 storage,
which keeps the uncompressed Presentation and Result. Malformed and
truncated gzip returned HTTP 400; expansion beyond the 12 MiB limit returned
413. These cases created no job. A corrupted Presentation reached terminal
`failed` without a successful Result/archive; the failed Presentation input
was retained for diagnosis.

### One long-lived Notary: sequential and queued sessions

Ten sequential full-size Sessions completed through one Notary process and
one cgroup: 10/10 Presentations independently verified, with 0 failures.
The run took 184,781.8 ms total; per-session exchange time was
18,047–18,675 ms. With `CPUQuota=100%`, `AllowedCPUs=0`, swap disabled for
the role scopes, 4 KiB commitment ranges, batch size 1, and the
test-only `MALLOC_TRIM_THRESHOLD_=0`, the Prover peak was 156,917,760 B and
the persistent Notary peak was 150,237,184 B, both under their
200,000,000 B caps. Notary `memory.current` was 1,302,528 B at startup and
15,130,624 B immediately before stop; idle samples after sessions were about
12.6–16.8 MB. Maximum observed concurrent MPC sessions was 1.

An unbounded two-session attempt failed with `TLSN prove failed`. Its Prover
peak was 224,825,344 B under a 400,000,000 B diagnostic cap, but that panic
path did not capture a reliable Notary peak; it is not evidence that the
Notary OOMed. The server now gates the heavy MPC phase with a single permit,
acquired before sending admission acknowledgment. A subsequent
`concurrent-pair` test submitted two distinct Session grants to the same
Notary. Both Presentations independently verified, and the observed maximum
concurrent MPC count was 1. One request waited 17,793 ms for the permit; its
full exchange took 36,955 ms, versus 17,810 ms for the first queued request.
The Notary cgroup peak was 148,357,120 B and its `memory.current` just before
stop was 12,562,432 B. The harness also ran one primary Session, so its
metadata reports three completed Sessions total. The Prover cap for this
two-client diagnostic run was 400,000,000 B; it does not establish a
200,000,000 B aggregate Prover bound for concurrent clients. The separate
single-session 200 MB trials above and the sequential 10-session run are the
evidence for the Prover cap.

### Reproduction

Start an isolated local Worker, issue three fresh Session grants with the
existing `local-trigger-test-client.mjs issue-session-test-auth` action, and
place one grant in the private run directory as `primary-session.json` and
the other two in `notary-load-sessions/`. Keep the credentials, grants,
identity, and Presentation in a mode-0700 temporary directory. Build the
release test binary and Notary as described in the experiment README, then
run:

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

For the sequential persistence run, use one primary grant plus nine fresh
pool grants (ten Sessions total), set
`FUSOU_TEST_PROVER_MEMORY_CAP_BYTES=200000000`,
`FUSOU_TEST_NOTARY_LOAD_MODE=sequential`, and
`FUSOU_TEST_NOTARY_LOAD_SESSIONS=10`. The runner fixes the Notary cap at
200,000,000 B, CPU quota/affinity, no-swap scope, and study-only allocator
setting, and records load metadata with the verification results. The
Worker/R2 comparison is reproduced with
`local-queue-test-client.mjs` in fresh isolated local state, once normally
and once with `--gzip`; do not reuse a consumed Session or infer an R2
savings from the compressed POST.

These are local synthetic results. Worker-isolate memory was not measured;
the Miniflare/Workerd process RSS is not an isolate-memory measurement.
There was no external deployment or real game-server traffic.

## 2026-12-10 Canonical R2 archive gzip — test-only

The local archive layer now has an explicit `identity`/`gzip` storage format.
The Worker default remains `identity`; only the local comparison harness
selects gzip. The Archive catalog, Result signature, and consume receipt
continue to refer to canonical uncompressed bytes and their SHA-256/length.
R2 custom metadata separately records the physical encoding and its size and
digest. Readback checks the physical object, applies the 8 MiB expansion
limit, restores the canonical bytes, and then checks their catalog digest and
length. Legacy unmarked identity objects remain readable. The Archive HTTP
handler returns canonical bytes, not the compressed object. Failed
verification does not delete an R2 key unless its exact generation can be
targeted.

### Fixed evidence pair and measured R2 objects

One new 169,994 B synthetic chunked response produced a 177,131 B
Presentation. The same canonical Presentation and signed Result bytes were
used for both storage formats:

| Canonical object | Canonical bytes | Canonical SHA-256 |
|---|---:|---|
| Presentation | 177,131 B | `33807ecef1f207ff7657283b32c6554542bb00b44fe3b87cec92eda632534fcf` |
| Signed Result | 229,132 B | `893589b9628038f7728786a6d389c598e2a437b5f6dcdd8409414d3239c5691b` |

| R2 format | Presentation object | Result object | Objects | Total physical R2 bytes |
|---|---:|---:|---:|---:|
| Identity | 177,131 B | 229,132 B | 2 | 406,263 B |
| Gzip | 29,354 B | 41,915 B | 2 | 71,269 B |

The measured reduction is 334,994 B (82.46%). Both test buckets contain
exactly two objects; no sidecar or shared setup object is included in either
per-evidence total. The gzip object sizes are measurements from local
Miniflare R2 `head`, not estimates from temporary compression files.

| Measured stage (two objects) | Identity | Gzip |
|---|---:|---:|
| Encode | 1.239 ms | 9.543 ms |
| R2 PUT | 35.187 ms | 22.814 ms |
| R2 GET | 5.721 ms | 5.408 ms |
| Read | 13.354 ms | 7.288 ms |
| Decode | 2.061 ms | 4.133 ms |
| Persist and immediate readback | 83.339 ms | 75.231 ms |
| Later Archive HTTP readback (Presentation + Result) | 90.618 ms | 83.079 ms |

Each variant performed 2 PUT, 4 GET, 2 HEAD, and 1 LIST operations. These are
local Miniflare/Node timings, not hosted Worker or Cloudflare R2 measurements.
Worker-isolate memory was not measured.

### Verification and negative cases

The test-role Worker accepted the second Session's Presentation through the
Queue and reached terminal `verified`. Result signature and consume receipt
were checked. Both identity and gzip objects were subsequently read by the
Archive HTTP handler; each restored byte string matched the fixed canonical
Presentation and Result. The Result checks were repeated on the restored
bytes, and a separate `verify_tlsn_require_info` process independently
verified each R2-read Presentation against the issuing Session and Worker
Result's extracted member value. The member value is not logged.

The local test also submitted a separate valid Presentation/Result pair from
another consumed Session to the archive comparison. Replacing either member
of the current pair with the other Session's valid, correctly gzip-encoded
object was rejected with `ARCHIVE_HTTP_READBACK_MISMATCH`. A different
Session lookup and a validly decoded noncanonical replacement were rejected
as well. Same-job Queue redelivery did not add or change R2 objects.
`archive-storage.test.mjs` passed 5/5 cases, covering identity/gzip and legacy
readback, corruption/truncation/unknown format/expansion overflow,
noncanonical replacement, and generation-safe cleanup. The local comparison
test passed with both cross-Session object-replacement checks.

### Reproduction

Start from the prepared private synthetic run directory used in the earlier
Worker/Notary steps. Build the release `verify_tlsn_require_info` CLI, the
`local_notary_interop` test binary, and `fusou-notary` as described above.
Configure the test identity to use the isolated verifier, then start the
local Queue/R2 server in a separate terminal:

```sh
RUN=/path/to/private-run
WORKER=/path/to/repository/packages/FUSOU-TLSN-VERIFICATION-WORKER
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" \
FUSOU_LOCAL_INDEPENDENT_VERIFIER_BIN="$RUN/verifier-target/release/verify_tlsn_require_info" \
node --experimental-transform-types "$WORKER/scripts/local-trigger-test-client.mjs" configure-test-auth

FUSOU_LOCAL_TEST_RUN_DIR="$RUN" \
node --experimental-transform-types \
  /path/to/repository/packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-worker-queue-test.mjs serve
```

In another terminal, issue Session 1, generate its Presentation, and commit
it through the existing Worker client in `valid` mode. Save the returned job
ID as `JOB1`:

```sh
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" node --experimental-transform-types \
  "$WORKER/scripts/local-trigger-test-client.mjs" issue-session-test-auth
SESSION1=<session-id-from-output>
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" FUSOU_LOCAL_SESSION_FILE="$RUN/sessions/$SESSION1.json" \
FUSOU_TEST_ORIGIN_RESPONSE_INPUT="$RUN/require-info.http" \
FUSOU_OPERATIONAL_TEST_BINARY=/path/to/local_notary_interop \
FUSOU_OPERATIONAL_NOTARY_BIN=/path/to/fusou-notary \
FUSOU_TEST_PROVER_MEMORY_CAP_BYTES=200000000 \
node --experimental-transform-types "$WORKER/scripts/run-local-worker-presentation.mjs"
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" FUSOU_LOCAL_SESSION_FILE="$RUN/sessions/$SESSION1.json" \
FUSOU_LOCAL_PRESENTATION_FILE="$RUN/presentation.bin" \
node --experimental-transform-types "$WORKER/scripts/local-queue-test-client.mjs" valid
JOB1=<job-id-from-output>
```

Issue Session 2 and repeat proof generation with
`FUSOU_LOCAL_PRESENTATION_OUTPUT_DIR="$RUN/session-2"` so the first
Presentation and measurements remain intact. Then run the archive comparison
against that new evidence and the valid Session 1 pair:

```sh
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" FUSOU_LOCAL_SESSION_FILE="$RUN/sessions/$SESSION2.json" \
FUSOU_LOCAL_PRESENTATION_FILE="$RUN/session-2/presentation.bin" \
FUSOU_LOCAL_ALTERNATE_JOB_ID="$JOB1" \
node --experimental-transform-types "$WORKER/scripts/local-queue-test-client.mjs" valid-archive
```

The last command checks Queue completion, duplicate delivery, R2 source
readback, both independent archive buckets, Archive HTTP readback, Result
signature/receipt, separate-process Presentation verification, and the
cross-Session replacement negatives. Relevant checks are:

```sh
node --experimental-transform-types --test \
  /path/to/repository/packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-archive-storage-comparison.test.mjs
node --test "$WORKER/scripts/archive-storage.test.mjs"
pnpm --dir "$WORKER" run typecheck
pnpm --dir /path/to/repository/packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR run typecheck
```

This is synthetic, local test-role evidence only. No production archive
setting, product Sparse mode, deployment, or real game-server connection was
changed or used. The earlier 177,130 B / 406,262 B pair is a different
Presentation and is not mixed into this same-evidence comparison.

## 2026-12-10 Production DO/OIDC, Result range-reference, and MPC latency follow-up — partial

This follow-up does not promote the existing gzip format or change product
settings. It records the current boundaries for the requested ordered work.

### 1. Production DO catalog and normal OIDC path

The recent small synthetic Session (3,483 B Presentation) completed the
local `/verify/tlsn` Queue path, `commitVerifiedResult` catalog creation in
the actual local Durable Object, Archive HTTP readback with the normal RS256
OIDC verifier and pinned synthetic JWKS, R2 readback, Result signature and
consume-receipt checks, and separate-process `verify_tlsn_require_info`
verification. Queue redelivery did not add successful objects or change the
catalog. This closes the small-input path only.

A fresh 169,994 B proof attempt using the 200,000,000 B Notary cap and a
120-second deadline ended with `TLSN proof deadline exceeded`. It produced no
new full-size Presentation or DO catalog, so the small-input success is not
evidence for the requested full-size production-DO/OIDC path. The earlier
full-size identity/gzip comparison below came from an existing capture and
used the isolated comparison catalog/handler path; it is not relabeled as a
fresh full-size DO/OIDC readback.

### 2. Result disclosure-range reference candidate

The preserved full-size synthetic pair is 177,139 B Presentation and
229,215 B signed Result. Its prior measured R2 comparison was:

| Same pair | Presentation | Result | Objects / total |
|---|---:|---:|---:|
| Identity | 177,139 B | 229,215 B | 2 / 406,354 B |
| Gzip | 29,346 B | 42,018 B | 2 / 71,364 B |

Parsing the signed Result showed one 121 B request range and one 169,994 B
response range. Their base64url strings occupy 162 B and 226,659 B, while the
serialized range arrays occupy 203 B and 226,703 B. Removing both arrays
from the stored JSON leaves 2,254 B; the existing Worker
`encodeArchiveStorage(..., "gzip")` codec produced 1,206 B for that compact
JSON. Pairing this encoded candidate with the already measured 29,346 B
Presentation gives a **30,552 B estimate**, 40,812 B (57.17%) below the
measured 71,364 B gzip pair. This is an encoded-size estimate, not an R2
measurement: the compact Result was not written as an R2 object, and its
catalog format/readback support has not been implemented.

The small Presentation's CLI-derived Result was previously reattached to
the saved signature and restored the signed Result and envelope byte for
byte, with signature, receipt, and member comparison passing. That result
does not validate full-size range reconstruction. A direct full-size CLI
replay was not successful: the archived Session was expired, and the CLI
reported `Notary session context does not match the authorized device
challenge`. No full-size signature-preserving compact-Result restoration is
claimed. The candidate is therefore **not adopted**; existing identity and
gzip formats remain unchanged.

### 3. MPC timing under the per-role cap

The last verified 200,000,000 B profile remains 4 KiB BLAKE3 ranges,
sequential batch size 1, and study-only `MALLOC_TRIM_THRESHOLD_=0`.
Three matched full-size trials peaked at 153,862,144–158,650,368 B for
Prover and 148,430,848–150,376,448 B for Notary. The mean Prover
MPC-to-Presentation phase was 21.726 s, versus 16.783 s for the no-trim
baseline; trimming reduced memory but did not shorten proof generation.
The persistent-Notary sequential result remains 18,047–18,675 ms per
exchange. No new latency candidate completed.

The current checkout's missing `separated_mpc_study` binary was not
reproducible with a local release build. Both
`cargo build --release --locked --features local-test-notary --example
separated_mpc_study --bin fusou-local-test-notary` and the
`operational-notary,local-test-notary-fault-injection` feature combination
failed with TLSN `TlsConnection`/`Extension` type mismatches and a `uuid::Uuid`
type mismatch in `proxy-https`. No batch-size-2 trial was started, and the
previously rejected 8 KiB chunk candidate was not repeated.

After resolving this build/dependency mismatch in the disposable pinned-lock
build, the next bounded timing candidate is to keep 4 KiB BLAKE3 ranges and
trim enabled, change only sequential hash batch size from 1 to 2, and run the
existing separated runner with both role caps at 200,000,000 B. Record
Presentation generation time and both cgroup peaks; reject the candidate if
either role exceeds the cap or independent CLI verification fails. Do not
claim a speedup from the compact-Result byte estimate.

| Gate | Current result |
|---|---|
| Actual DO catalog + normal OIDC + R2 + independent CLI, fresh full-size evidence | **Not met**; small evidence passed, new full-size proof timed out |
| Same full-size pair, compact Result saved and exact signed Result restored through readback | **Not met**; 40,812 B is an encoded-size estimate, no compact R2 object/readback |
| Prover and Notary each <= 200,000,000 B | **Met by the previous 4 KiB/batch-1 synthetic profile** |
| Shorter MPC time under the same caps | **Not met**; candidate runner build failed before the comparison |

All prior evidence remains synthetic and local. APP Complete-only behavior,
product Sparse enablement, Complete v2 / Sparse v3, Stage A/B/C, Production
acceptance, and existing archive contents are unchanged.

## 2026-12-11 Full-size DO/OIDC, Result reference, and trim candidate — updated outcome

This supersedes the current-status table above. The initial proof timeout,
encoded-size estimate, and build failure remain valid historical outcomes; the
following work used a fresh full-size synthetic Presentation. Product formats
and acceptance settings remain unchanged.

### 1. Actual DO catalog and normal OIDC Archive readback

A 169,994 B synthetic response produced a 177,139 B Complete Presentation and
a 229,215 B signed Result. The existing Worker `/verify/tlsn` Queue path
verified the Presentation, and the actual local DO `commitVerifiedResult`
created the Archive catalog. The normal Archive HTTP reader then used the
existing RS256 OIDC verification and pinned synthetic JWKS path to read the
catalog's gzip-stored Presentation and Result from local R2. The R2-read
Presentation was passed to a separate `verify_tlsn_require_info` process.
Canonical bytes, Result signature, consume receipt, Session binding, and
independent `require_info` verification all passed. Only synthetic JWKS
retrieval was controlled locally; the OIDC verifier was not stubbed.

Four OIDC and three Archive authorization/readback negatives were rejected.
Queue redelivery returned `ack`; backlog stayed zero and the seven R2 objects
and catalog did not change. The full-size positive path passed, but the
separate `verify-logs` predicate remains unmet: it requires evidence of a
safely classified WASM failure and controlled-dispatch observations, which
this positive job did not produce. WASM runtime hash
`VsMxOdcJpOq63NrQspG5-x_MFYizcUzFEuDugfnkN44` was observed, but reproducible
WASM provenance is still blocked because `wasm-opt` 117 is unavailable.

### 2. Same-evidence storage and exact signed-Result reconstruction

The same canonical Presentation and signed Result read from the consumed
Production-role capture were used in isolated local R2 buckets:

| Same canonical pair | Presentation | Result | Objects / total |
|---|---:|---:|---:|
| Identity | 177,139 B | 229,215 B | 2 / 406,354 B |
| Gzip | 29,345 B | 42,018 B | 2 / 71,363 B |
| Presentation gzip + Result range reference | 29,345 B | 1,345 B | 2 / 30,690 B |

The existing gzip pair saves 334,991 B (82.44%) against identity. The
Presentation-dependent Result candidate saves 40,673 B (56.99%) against the
same gzip pair. It removes 121 B of request ranges and 169,994 B of response
ranges from the Result payload, stores a 2,605 B candidate payload as a
1,345 B gzip object, and reconstructs the exact signed Result from the
Presentation bytes. Full-size reconstruction, Result signature, consume
receipt, Session checks, and separate-process CLI verification passed. The
candidate used two PUTs, two GETs, two HEADs, and one LIST; restoration and
signature/receipt checks took 9.46 ms, and independent CLI verification took
151.92 ms.

This reference format is **not adopted**: normal Archive HTTP currently
supports canonical identity/gzip objects, not a Presentation-dependent Result
reference. It would fail the catalog's canonical Result digest check without a
versioned reader that first verifies the Presentation digest and generation,
restores the Result, and then checks its canonical digest. Identity and
existing gzip remain the only effective storage formats.

### 3. MPC latency under both per-role caps

The cap-matched baseline was 4 KiB BLAKE3 ranges, batch size 1,
`MALLOC_TRIM_THRESHOLD_=0`, one CPU, no role swap, and 200,000,000 B requested
per role. Its median Prover MPC-to-Presentation time was 21.722 s. The
candidate changed only the study-only glibc trim threshold to 4,194,304 B;
hash parameters and verification conditions were unchanged.

| Run | Prover MPC-to-Presentation | MPC start to independent CLI | Prover peak | Notary peak | Presentation |
|---|---:|---:|---:|---:|---:|
| 1 | 20.460 s | 30.765 s | 160,845,824 B | 154,341,376 B | 177,959 B |
| 2 | 20.271 s | 30.593 s | 160,956,416 B | 155,561,984 B | 177,958 B |
| 3 | 21.563 s | 31.913 s | 159,866,880 B | 151,441,408 B | 177,959 B |

All three Presentations independently verified. The candidate median was
20.460 s, 5.81% faster than the cap-matched trim-0 median; its maximum
Prover and Notary peaks were 160,956,416 B and 155,561,984 B. The effective
200,000,000 B cgroup limit was 199,999,488 B. This is a local study-only
setting, not a product default.

The candidate was then exercised through one persistent Notary under
200,000,000 B Prover and Notary caps:

| Mode | Sessions completed | Total elapsed | Maximum MPC overlap | Queue wait samples | Prover peak | Notary peak |
|---|---:|---:|---:|---|---:|---:|
| Sequential | 3/3 | 52.736 s | 1 | 0, 0, 0 ms | 164,638,720 B | 152,539,136 B |
| Concurrent pair queued at MPC limit 1 | 3/3 (primary + pair) | 51.885 s | 1 | 0, 0, 17,292 ms | 163,610,624 B | 153,231,360 B |

Every Presentation in both runs passed independent CLI verification. The
queued pair used three fresh grants, and both concurrent load exchanges
completed through the same Notary process; the 17,292 ms sample is the
second load exchange waiting for the single MPC permit. This validates
three-session persistence and queued execution under the candidate profile,
not a ten-session candidate run. The prior 10/10 sequential result belongs to
the different trim-0 profile.

A batch-size-2 trial under the same 200,000,000 B caps was rejected: the
Prover was OOM-killed after 4.823 s during `hash-batch-2`, with a recorded
peak of 199,999,488 B; Notary peak was 176,730,112 B. No Presentation or
independent verification resulted. Do not repeat without a structural change.

### Reproduction

Use the existing synthetic response and fresh local Session grants. For the
separated three-process study:

```sh
python3 packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/dictionary/run-separated-mpc-study.py \
  --hash-commit-chunk-bytes 4096 \
  --hash-commit-batch-size 1 \
  --glibc-malloc-trim-threshold 4194304 \
  --prover-memory-cap-bytes 200000000 \
  --notary-memory-cap-bytes 200000000 \
  --timeout-seconds 120
```

For the persistent-Notary trial, place one fresh Session JSON at
`$RUN/primary-session.json` and two other fresh grants at
`$RUN/notary-load-sessions/`; keep the run directory private. Set
`FUSOU_LOCAL_MALLOC_TRIM_THRESHOLD=4194304`,
`FUSOU_TEST_PROVER_MEMORY_CAP_BYTES=200000000`,
`FUSOU_TEST_NOTARY_LOAD_SESSIONS=3`, and
`FUSOU_TEST_NOTARY_LOAD_MODE=sequential` for the sequential case. For the
queued pair, set `FUSOU_TEST_NOTARY_LOAD_SESSIONS=2` and
`FUSOU_TEST_NOTARY_LOAD_MODE=concurrent-pair`. In both cases run
`node --experimental-strip-types packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/run-local-worker-presentation.mjs`
with `FUSOU_LOCAL_TEST_RUN_DIR`, `FUSOU_LOCAL_SESSION_FILE`,
`FUSOU_TEST_ORIGIN_RESPONSE_INPUT`,
`FUSOU_OPERATIONAL_TEST_BINARY`,
`FUSOU_OPERATIONAL_NOTARY_BIN`, and a fresh
`FUSOU_LOCAL_PRESENTATION_OUTPUT_DIR` set.

For the actual DO/OIDC path, use the existing
`local-production-queue-test.mjs` harness with the full-size Session:
`archive-readback SESSION_ID`, then
`archive-storage-comparison SESSION_ID`, and
`redeliver JOB_ID`. The comparison reads the canonical pair from the
consumed capture; do not generate or re-sign a second Result for the
same-evidence table. The precise script options and setup are documented in
the [experiment README](../../packages/FUSOU-TLSN-VERIFIER/experiments/sparse-proof-study/README.md).

### Gate summary

| Gate | Current result |
|---|---|
| Fresh full-size actual DO catalog + normal OIDC + R2 + independent CLI | **Met locally** |
| Same-evidence identity/gzip physical R2 comparison | **Met locally**; 406,354 B to 71,363 B |
| Presentation-dependent Result exact restoration | **Verified in isolated R2 trial; not adopted** because normal Archive HTTP lacks the versioned reader |
| Prover and Notary each <= 200,000,000 B | **Met** for three separated trials, three sequential Sessions, and queued pair |
| MPC latency improvement | **Met locally**; median 20.460 s vs 21.722 s baseline |
| Ten sequential Sessions with the 4 MiB trim candidate | **Not measured**; only 3 candidate-profile Sessions |
| WASM provenance and `verify-logs` failure predicate | **Unresolved** as described above |

All results use synthetic data and local services. APP remains Complete-only;
product Sparse, Complete v2 / Sparse v3, Stage A/B/C, Production acceptance,
and production archive formats are unchanged.

## 2026-12-11 Result-reference Archive HTTP, persistent Notary, and provenance

This update supersedes the earlier open-status rows above for the local
Result-reference Archive reader, ten-session Notary run, and `verify-logs`.
Earlier measurements remain historical baselines and are not rewritten.

### Normal Archive HTTP and same-evidence R2 comparison

A fresh synthetic 169,994 B chunked response produced a 177,139 B Complete
Presentation (`AgPeIWLuwGP44G4KLpj4p-JkIP9LkCf3yiTa7WynbwE`). The existing
authenticated `/verify/tlsn` entry returned 202/queued, then the Queue
consumer completed with 200/verified. The actual Production Durable Object
`commitVerifiedResult` supplied the catalog; the normal
`/internal/tlsn/archive-readback/v1` Worker route used pinned synthetic RS256
OIDC/JWKS and the actual local DO/R2 bindings.

The route restored the Result from the catalog-pinned Presentation. The
canonical Result was 229,215 B
(`o5wnzabs2M1QaLFPnAulHsflxSvGGEzujjmhKbkDKx0`); its signature, consume
receipt, Session binding, and independent CLI verification all passed. The
CLI input was the Presentation written from the Archive HTTP response, not the
pre-upload file. The result response was 308,332 B; its Archive HTTP request
took 83.46 ms on the first successful read and 61.20 ms in the repeated
same-evidence comparison. Result-reference readback used two R2 GETs (the
reference and its pinned Presentation).

| Same canonical Presentation and signed Result | Presentation object | Result object | R2 objects | Total |
|---|---:|---:|---:|---:|
| Identity | 177,139 B | 229,215 B | 2 | 406,354 B |
| Gzip | 29,345 B | 42,003 B | 2 | 71,348 B |
| Queue Result-reference format | 29,345 B | 1,400 B | 2 | 30,745 B |

The Queue Result-reference objects were measured in the actual capture R2;
the identity and gzip rows were same-canonical-input copies in isolated
Miniflare R2 comparison buckets. The Result-reference total is 40,603 B
(56.91%) below the same-evidence gzip baseline. It replaces 170,115 decoded
disclosure bytes / 226,906 JSON bytes in the Result with a 1,400 B compressed
range-reference object, while restoring the exact signed Result bytes.
The local candidate timing was 278.19 ms total: Presentation gzip 2.85 ms,
reference construction+gzip 31.27 ms, R2 PUT 16.93 ms, R2 GET+decode 11.64
ms, independent CLI 137.53 ms, and signature/receipt/Session restoration
35.48 ms. These are local harness timings, not Cloudflare isolate timings.
The admin-process RSS sample moved from 371,970,048 B to 377,430,016 B; it is
not a Worker-isolate peak or a memory-limit result.

Normal OIDC and Archive HTTP rejection checks passed (four OIDC and three
Archive negatives). The candidate also rejected a different-Session
Presentation digest, a changed Result signature, and truncated gzip. Queue
redelivery was acknowledged without changing the consumed status or catalog;
the R2 object count remained 2 before and after, and Result signature,
consume receipt, and independent CLI checks passed.

### Ten sequential Sessions on one Notary

The same long-lived Notary process completed all ten 169,994 B synthetic
Sessions with the 4 KiB BLAKE3 commitment chunk, batch size 1,
`MALLOC_TRIM_THRESHOLD_=4194304`, one logical CPU, no swap, and
200,000,000 B Prover and Notary caps. All ten Presentations passed their
Session-specific independent CLI verification; the Notary was not restarted
and no Session timed out or OOMed.

| Sessions | Total | Per-exchange range | Median | Prover peak | Notary peak | Notary idle after last |
|---:|---:|---:|---:|---:|---:|---:|
| 10/10 | 176.454 s | 17.209–17.901 s | 17.523 s | 165,416,960 B | 154,714,112 B | 20,631,552 B |

The previously recorded three-session 4 MiB-trim trial is not used as a
substitute for this ten-session result. The queued-pair test still limits MPC
overlap to one; it is not evidence that concurrent MPC fits the aggregate
200,000,000 B Notary budget.

### WASM provenance, Queue negative, and cleanup

The Worker integration used the current-source WASM built with the candidate
toolchain (wasm-pack 0.15.1, wasm-bindgen 0.2.128, wasm-opt 133, Rust 1.98.1,
Clang 18.1.3), SHA-256 base64url
`qPLUILBzXKcV9BWPXIvWtDpgxdCawGRrC7f-uGCmzC0`. Its local consistency
verification passed, but the tree was dirty and clean-commit binding remains
unverified. The saved 806,556 B artifact matched its saved artifact digest,
but strict source verification rejected stale/substituted fingerprints for
`verify_tlsn_require_info.rs` and `prover_transport.rs`. Its recorded
wasm-opt 117 is distinct from candidate CI's 133. The original `src/wasm`
directory was restored after the integration; no generated WASM was left as
the release artifact.

The separate synthetic Queue negative satisfied `verify-logs`: at least one
actual Queue delivery and 13 controlled dispatches reached a terminal
`not_verified` at `wasm_verification`; no successful Result or archive was
created, and only the submitted Presentation remained. The safe diagnostic
fell back to `unknown`, so a more specific WASM error subcode is not claimed.
Three task-created synthetic Auth users were deleted; Auth Admin readback
returned absent for all three and the related device, mapping, nonce, proof,
and pending rows were zero.

### Reproduction

Use a private run directory, local Supabase/WEB, the existing deterministic
169,994 B synthetic HTTP response, and the same Queue persistence directory
for Session issuance and submission. A new Session must be issued while that
DO state is running; restarting against a different persistence directory
produces `binding_unknown`. A failed submission can consume its device proof,
so retry with a fresh synthetic identity and Session.

With the test Worker running, configure and generate the full-size proof:

```sh
RUN=/path/to/private-run
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" \
FUSOU_LOCAL_DEVICE_IDENTITY="$RUN/device-identity.json" \
node packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/local-trigger-test-client.mjs issue-session

# After obtaining the Session ID privately, stop/restart the Worker using the
# same FUSOU_LOCAL_TEST_QUEUE_STATE_DIRECTORY for every step below.
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" \
FUSOU_LOCAL_DEVICE_IDENTITY="$RUN/device-identity.json" \
node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  configure-archive-readback "$SESSION_ID" result-reference

FUSOU_LOCAL_TEST_RUN_DIR="$RUN" \
FUSOU_LOCAL_DEVICE_IDENTITY="$RUN/device-identity.json" \
FUSOU_LOCAL_PRESENTATION_FILE=presentation.bin \
FUSOU_TEST_ORIGIN_RESPONSE_INPUT="$RUN/synthetic-response.http" \
FUSOU_TEST_MALLOC_TRIM_THRESHOLD=4194304 \
node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  prepare-fixture "$SESSION_ID"

# Submit, wait for terminal status, then use the real DO/OIDC/R2 reader.
FUSOU_LOCAL_TEST_RUN_DIR="$RUN" \
FUSOU_LOCAL_DEVICE_IDENTITY="$RUN/device-identity.json" \
FUSOU_LOCAL_PRESENTATION_FILE=presentation.bin \
node packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-production-queue-test.mjs \
  submit "$SESSION_ID"
# Run status "$JOB_ID", archive-readback "$SESSION_ID",
# archive-storage-comparison "$SESSION_ID", and redeliver "$JOB_ID".
```

The focused regressions and type checks passed:

```sh
node --experimental-strip-types --test \
  packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/archive-storage.test.mjs \
  packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/scripts/local-archive-storage-comparison.test.mjs
corepack pnpm --dir packages/FUSOU-TLSN-VERIFICATION-WORKER run typecheck
corepack pnpm --dir packages/FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR run typecheck
```

The local Result-reference reader is now verified, but production storage
defaults, existing archives, product Sparse acceptance, APP behavior, Stage
A/B/C, and Production acceptance remain unchanged.

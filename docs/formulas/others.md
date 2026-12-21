---
title: 索敵(33式)・疲労度・演出スプライト・その他戦闘仕様
description: 判定式33（索敵スコア式・分岐点係数）、疲労度（cond値・キラキラ）、経験値、入渠修理、緊急泊地修理、洋上補給、ダメコン女神、勝利判定、クライアント演出スプライト仕様の完全仕様書。
contributors: ["tsukasa-u", "claude-code", "github-copilot"]
date: 2026-12-20
slug: formulas/others
tags: [formulas, others, line of sight, formula 33, morale, sprite, repairs, presentation]
---

# 索敵(33式)・疲労度・演出スプライト・その他戦闘仕様

## 情報源
- JP Wiki: `wikiwiki.jp/kancolle/索敵`, `wikiwiki.jp/kancolle/戦意高揚`, `wikiwiki.jp/kancolle/経験値`, `wikiwiki.jp/kancolle/泊地修理`
- Fandom: `kancolle.fandom.com/wiki/Line_of_Sight`, `kancolle.fandom.com/wiki/Morale`, `kancolle.fandom.com/wiki/Repairs`
- KCWIKI: `en.kancollewiki.net/Line_of_Sight`, `en.kancollewiki.net/Morale`, `en.kancollewiki.net/Repairs`
- 個人検証ブログ: 作戦室、Dewy氏（判定式33・分岐点係数・洋上補給回復式）

---

## 1. 索敵計算（判定式33 / Formula 33）

海域マップ上の索敵分岐マスにおいて、ボスマスや特定の資源マスへ進行できるかを判定するための公式スコア計算式です。

### 1-1. 判定式33の完全な計算式

$$
\text{索敵スコア} = \sum_{\text{全艦}} \sqrt{\text{素索敵}} + C_n \times \sum_{\text{装備}} (\text{装備索敵} \times \text{装備係数} + \text{改修索敵ボーナス}) - \lceil 0.4 \times \text{司令部Lv} \rceil + 2 \times (6 - \text{艦隊隻数})
$$

- **$C_n$ (分岐点係数)**: マップごとに指定される係数（一般に $1, 2, 3, 4$ のいずれか）。
- **素索敵の平方根圧縮**: 各艦娘の素索敵値は平方根（$\sqrt{\text{素索敵}}$）で合算されます。
- **司令部レベル補正**: 司令部Lvが上がるほど索敵要求が厳しくなるペナルティ項（$- \lceil 0.4 \times \text{Lv} \rceil$）。
- **隻数補正**: 艦隊隻数が6隻未満（遊撃部隊7隻の場合はマイナス補正）の場合の補正項。

### 1-2. 装備カテゴリ係数一覧

| 装備カテゴリ | 係数 | 改修索敵係数 | 代表装備 |
| :--- | :---: | :---: | :--- |
| **艦上偵察機 (彩雲・二式艦偵等)** | **1.0** | $1.2 \times \sqrt{★}$ | 彩雲、二式艦偵 |
| **水上偵察機 (零式水偵・夜偵等)** | **1.2** | $1.2 \times \sqrt{★}$ | 零式水上観測機、紫雲 |
| **水上爆撃機 (瑞雲・晴嵐等)** | **0.8** | $1.15 \times \sqrt{★}$ | 瑞雲12型、晴嵐 |
| **小型電探 (水上/対空)** | **0.6** | $1.25 \times \sqrt{★}$ | 22号対水上電探改四 |
| **大型電探 (水上/対空)** | **0.6** | $1.4 \times \sqrt{★}$ | 32号対水上電探 |
| **大型飛行艇 (二式大艇等)** | **1.0** | $1.2 \times \sqrt{★}$ | 二式大艇、カタリナ |
| **ソナー / 潜水艦電探** | **0.6** | $0.0$ | 潜水艦搭載電探 |

---

## 2. 疲労度（cond値・モラル）

### 2-1. 基本仕様
- cond値の内部範囲: **0 ～ 100**
- 通常母港待機時の上限（自然回復上限）: **49**
- **キラキラ状態**: **cond $\ge 50$**（命中+20%、回避30%向上）
- **通常状態**: **cond 40 ～ 49**
- **橙疲労状態**: **cond 20 ～ 29**（命中-20%、回避低下）
- **赤疲労状態**: **cond 0 ～ 19**（命中-50%、回避激減、大破進撃で轟沈リスク）

### 2-2. 戦闘および行動によるcond変動
- 出撃開始: **-2**
- 昼戦通常戦闘: **-3**
- 夜戦突入: **-2**
- S勝利: **+4**（味方全体）
- A勝利: **+3** / B勝利: **+1** / C敗北: **0** / D敗北: **-3** / E敗北: **-5**
- **旗艦ボーナス**: 戦闘勝利時 **+3**
- **MVP獲得**: **+10**（旗艦MVP時は最大 +17 以上の急上昇）

### 2-3. 自然回復とアイテム回復
- **自然回復**: 母港待機 3分ごとに **+3**（cond 49 まで回復）
- **給糧艦「間宮」**: 全艦娘のcond値を **50（キラキラ）** まで回復
- **給糧艦「伊良湖」**: 随伴艦を含めた複数艦を **cond 53 ～ 55（強キラ）** まで回復

---

## 3. 経験値（EXP）

### 3-1. 出撃時の艦娘経験値
$$
\text{獲得艦EXP} = \lfloor \text{マス基礎EXP} \times \text{勝利ランク補正} \times \text{旗艦補正} \times \text{MVP補正} \rfloor
$$
- **勝利ランク補正**: S: 1.2 / A: 1.0 / B: 1.0 / C: 0.8 / D: 0.7 / E: 0.5
- **旗艦補正**: **x 1.5**
- **MVP補正**: **x 2.0**（旗艦かつMVPの場合は **x 3.0**）
- **練習巡洋艦ボーナス**: 香取・鹿島が艦隊にいる場合、演習・出撃で追加EXPボーナス。

---

## 4. 入渠（修理）と資源消費

### 4-1. 入渠時間計算式
$$
\text{入渠時間 (秒)} = \text{減少HP} \times \text{Lv係数} \times \text{艦種係数} + 30
$$
- 減少HP 1あたりの修理時間は艦種とレベルに依存。戦艦・空母などの大型艦かつ高レベル艦は数十時間に及ぶため、高速修復材（バケツ）の使用が前提となります。

### 4-2. 資源消費（出撃・弾薬ペナルティ）
- 通常戦闘1戦あたり: 燃料 **-20%**、弾薬 **-20%**（夜戦突入時は弾薬追加 **-10%**）
- 残弾薬が 50% を切ると、与ダメージに直接ペナルティ（残40%で0.8倍、残20%で0.4倍）が発生します。

---

## 5. 特殊支援機構（泊地修理・洋上補給・ダメコン）

### 5-1. 緊急泊地修理（明石・秋津洲）
工作艦（明石改、秋津洲改）が「艦艇修理施設」を搭載してイベント海域の泊地マス（修理マス）へ到達した際、洋上で味方艦の耐久値を直接回復できます。
- **発動条件**: 修理施設を装備した工作艦が小破以下
- **資材消費**: 修理する艦娘の減少HPに応じた鋼材・燃料を消費
- **回復量**: 減少HPの約 20%〜30% を即時回復し、中破・大破艦の進撃継続を支援。

### 5-2. 洋上補給（速吸・神威・宗谷）
補給艦が「洋上補給」を装備してボスマス突入前に消費することで、戦闘による燃料・弾薬ペナルティを劇的に緩和します。
- **回復量**: 洋上補給 1基あたり燃料・弾薬 **+15%**、2基で **+27.5%**
- **効果**: 過密ルート（5戦目ボス）での弾薬補正 0.40 を **0.80〜1.00** まで引き戻し、本来の火力を発揮させます。

### 5-3. ダメージコントロール（応急修理要員・女神）
- **応急修理要員**: 大破進撃でHPが0になった瞬間に発動。**消費されて残HP 20% で復活**（轟沈完全防止）。
- **応急修理女神**: 大破進撃でHPが0になった瞬間に発動。**消費されてHP 100% 全快 ＋ 燃料・弾薬 100% 完全回復**で即座に戦線復帰。弾薬ペナルティが完全にゼロ化するため、決戦海域での超強力ギミックとなります。

---

## 6. 戦闘勝利判定とMVP選定

### 6-1. 勝利ランク判定基準
| ランク | 条件 |
| :--- | :--- |
| **完全勝利S** | 敵艦隊全滅 ＋ 味方艦隊被ダメージ 0 |
| **勝利S** | 敵艦隊全滅（味方被弾あり） |
| **勝利A** | 敵旗艦健在 ＋ 敵撃沈数過半数（6隻編成なら4隻以上撃沈） |
| **戦術的勝利B** | 敵旗艦撃沈、または自軍損害率の 2.5倍以上の敵損害率 |
| **戦術的敗北C** | 敵損害率が自軍を上回るがB条件に届かない場合 |
| **敗北D** | 自軍損害率が敵損害率を大幅に上回る場合 |
| **敗北E** | 敵にほぼ損害を与えられず自軍が壊滅した場合 |

### 6-2. MVP選定アルゴリズム
昼戦・夜戦を通じて「敵艦に与えた総与ダメージ（整数値）」が最も高かった艦娘が選定されます。同点の場合は編成順（旗艦優先）となります。

---

## 7. サイト間差異まとめ

| 項目 | JP Wiki | Fandom | KCWIKI |
| :--- | :--- | :--- | :--- |
| **判定式33** | 分岐点係数1〜4のマップ網羅 | 基礎式のみ | 基礎式および係数 |
| **cond値回復** | 3分+3（49上限） | 一致 | 一致 |
| **洋上補給** | 実測表あり | 簡易記述 | 割合式掲載 |

---

## 8. クライアント演出・スプライト表示仕様 (Client Presentation & Sprite Specs)

戦闘シミュレーションおよびリプレイ再生において重要な、艦これクライアント内部（Flash/HTML5）で動作する画面演出・スプライト挙動の仕様です。

### 8-1. 索敵演出の代表機選定ロジック


#### 概要

`packages/equip_synergy_detector/output/deobfuscated.js` の battle `PhaseSakuteki` には、
索敵演出に使用する代表機を選ぶロジックがある。

ここで重要なのは、次の 2 つが **別処理** だという点である。

1. 索敵が成功したかどうか
2. 索敵演出でどの機体を飛ばすか

前者は戦闘データの `api_search` を読むだけであり、このコードでは再計算していない。
後者だけが `装備索敵値 + sqrt(改修値)` の比較で決まる。

---

#### 情報源

- 実装: `main.js`
- 主要クラス: `PhaseSakuteki`, `SakutekiData`

---

#### 1. 索敵成功判定

##### 1-1. 判定元データ

索敵成功判定は `SakutekiData` が戦闘データの `api_search` をそのまま読んでいる。

```ts
_data_f = api_search[0];
_data_e = api_search[1];
```

##### 1-2. 成功判定

```ts
isSuccess(value) = value == 1 || value == 2 || value == 5;
```

##### 1-3. 索敵機あり判定

```ts
hasPlane(value) = value == 1 || value == 2 || value == 3 || value == 4;
```

##### 1-4. 未帰還機あり判定

```ts
hasMikikan(value) = value == 2 || value == 3;
```

##### 1-5. 結論

- 索敵成功かどうかは `api_search` の受信結果で決まる
- このコード内では Formula 33 や索敵値合計を再計算していない
- `sqrt(改修値)` は **索敵成功判定には使われない**

---

#### 2. 代表機選定ロジック

##### 2-1. 呼ばれる条件

`PhaseSakuteki._startSakuteki()` では、味方側に索敵機ありと判定された場合だけ代表機選定が呼ばれる。

```ts
if (record.raw.sakuteki.hasPlane_f() == 1) {
  const slot = _searchEquipedSlotitems();
  _loadPlaneImage(slot);
}
```

##### 2-2. 候補条件

候補になる装備は次の条件を満たすものだけである。

- 味方艦隊に装備されている
- 装備種別が `PlaneConst.SAKUTEKI` に含まれる
- そのスロットの搭載数が 1 以上

`PlaneConst.SAKUTEKI` には、艦上偵察機・水上偵察機・水上爆撃機・大型飛行艇・噴式偵察機などの索敵演出対象カテゴリが入る。

##### 2-3. 評価式

各候補の評価値は次式で計算される。

$$
score = sakuteki + \sqrt{level}
$$

- `sakuteki`: 装備マスタが持つ素の索敵値
- `level`: 装備個体の改修値（★0〜10）

##### 2-4. 選び方

候補の中から `score` が最大の 1 機を選ぶ。

これは確率処理ではなく、単純な最大値選択である。

```ts
if (score > maxScore) {
  maxScore = score;
  selected = slot;
}
```

##### 2-5. 特例除外

選ばれた装備が `mst_id == 25` の場合は `null` に戻される。

その場合は専用機画像ではなく、汎用の索敵機スプライトが使われる。

---

#### 3. 選ばれた後に何が起こるか

選ばれた装備は `_loadPlaneImage()` に渡され、装備 `mst_id` に対応する `item_up` 画像が読み込まれる。

その後 `_flyPlane()` で索敵カットインの飛行演出に使われる。

##### 3-1. 実際に変わるもの

- 索敵演出で飛ぶ機体画像
- 機体の見た目のスケール補正
- どの索敵機が「代表機」として扱われるか

##### 3-2. 変わらないもの

- 索敵成功か失敗か
- `api_search` の値
- ルート分岐判定
- 触接判定
- 装備画面や艦詳細画面で見える索敵値の表示

---

#### 4. ユーザーから見える効果

この式による効果は **見た目上はあるが、索敵結果そのものではない**。

ユーザーが確認できる違いは、索敵演出で採用される代表機が変わる点である。

たとえば、同じ素索敵値 8 の水偵が 2 つあるとする。

- A: 素索敵 8, ★0
- B: 素索敵 8, ★9

このとき評価値は次のようになる。

$$
A = 8 + \sqrt{0} = 8
$$

$$
B = 8 + \sqrt{9} = 11
$$

そのため B が代表機として選ばれ、索敵カットインでは B の機体画像が優先される。

ただし、このドキュメント対象コードからは「B を積んでいるから索敵成功率が上がる」とは言えない。

---

#### 5. 実装上の意味

このロジックは、索敵判定の本体式ではなく、**演出に表示する代表索敵機を自然に選ぶための補助式** と解釈するのが妥当である。

整理すると次の通り。

- 索敵成否: `api_search` の受信結果
- 索敵演出の代表機: `装備索敵値 + sqrt(改修値)` の最大値

したがって、改修値の影響先は「索敵演出の見た目」であり、少なくともこのコード範囲では「索敵本体の成功計算」ではない。

---

### 8-2. かばう演出とシールドモーション判定

#### 1. スコープ

この資料は、戦闘演出における「かばう」表示（シールド表示と被弾モーション）を整理する。

対象コード:

- packages/equip_synergy_detector/output/deobfuscated.js

対象要素:

- シールド発生判定
- かばわれ先（旗艦）の決定
- 被弾時モーション分岐
- フェーズ別入力キー

#### 2. 用語

- shield: かばう演出を有効化する内部判定
- defender: 実際に攻撃を受けた艦
- shield target: シールドエフェクトを表示する旗艦バナー

#### 3. シールド判定の基本

複数の戦闘データモデルで、次の規則が使われる。

- 生ダメージ値に小数部がある場合: shield = true
- 小数部がない場合: shield = false

一般化式:

$$
shield = (raw\_damage \bmod 1) > 0
$$

実装上は、次が分離される。

- getDamage(): ダメージ表示用に整数化（floor）
- isShield(): 生ダメージ配列を参照し小数部判定

#### 4. フェーズ別の入力データと判定

##### 4-1. 砲撃戦（昼/夜）

入力:

- damages[idx]

判定式:

$$
shield(idx)=\big(damages[idx] \neq null\big)\land\big(damages[idx] \bmod 1 > 0\big)
$$

##### 4-2. 雷撃戦

入力キーと判定式:

- 友軍側 isShield_f(idx): api_fydam[idx] を参照

$$
shield\_f(idx)=\big(api\_fydam[idx] \neq null\big)\land\big(api\_fydam[idx] \bmod 1 \neq 0\big)
$$

- 敵側 isShield_e(idx): 実装は api_eydam ではなく api_fydam[idx] を参照

$$
shield\_e(idx)=\big(api\_fydam[idx] \neq null\big)\land\big(api\_fydam[idx] \bmod 1 \neq 0\big)
$$

- 友軍側 hasShield_f(): api_fdam 全要素を走査

$$
hasShield\_f=\exists x\in api\_fdam\;\text{s.t.}\;(x \bmod 1 \neq 0)
$$

- 敵側 hasShield_e(): api_edam 全要素を走査

$$
hasShield\_e=\exists x\in api\_edam\;\text{s.t.}\;(x \bmod 1 \neq 0)
$$

##### 4-3. 開幕雷撃（複数ヒット）

入力キーと判定式:

- 友軍側 isShield_f(idx): api_fydam_list_items[idx][0] を参照

$$
shield\_f(idx)=\big(api\_fydam\_list\_items[idx][0] \neq null\big)\land\big(api\_fydam\_list\_items[idx][0] \bmod 1 \neq 0\big)
$$

- 敵側 isShield_e(idx): 実装は api_eydam_list_items ではなく api_fydam_list_items[idx][0] を参照

$$
shield\_e(idx)=\big(api\_fydam\_list\_items[idx][0] \neq null\big)\land\big(api\_fydam\_list\_items[idx][0] \bmod 1 \neq 0\big)
$$

- 友軍側 isMultiShield_f(idx): api_fydam_list_items[idx] の各要素を判定

$$
multiShield\_f(idx)[k]=\big(api\_fydam\_list\_items[idx][k] \bmod 1 \neq 0\big)
$$

- 敵側 isMultiShield_e(idx): 実装は api_eydam_list_items ではなく api_fydam_list_items[idx] の各要素を判定

$$
multiShield\_e(idx)[k]=\big(api\_fydam\_list\_items[idx][k] \bmod 1 \neq 0\big)
$$

##### 4-4. 航空戦 Stage3

判定:

- このモデル経路では整数化後ダメージ値で shield 判定されるため、
  実装上 shield は発生しない（常に false 扱い）

含意:

- 航空戦 Stage3 単体では、かばう演出は出ない
- かばう演出が発生する判定は砲撃/雷撃側モデルに存在する

#### 5. かばわれ先（表示対象）の決定

シールドが true のとき、演出レイヤは「対象艦そのもの」ではなく、
同じサイド内の旗艦バナーへシールド演出を出す。

判定ルール:

- 主力艦隊所属なら主力側 index 0
- 連合側所属なら連合側 index 0
- 友軍側所属なら友軍側 index 0

要点:

- シールド演出の表示先は常にそのグループの旗艦
- これが「旗艦をかばう」見た目を作る
- defender はそのまま被弾モーションを行い、shield target は旗艦側に分離される

#### 6. 被弾モーション分岐

バナー側は moveAtDamage(shield) を受け、分岐する。

- shield = false: 通常被弾シェイク
- shield = true: シールド専用モーションと色演出

追加条件:

- バナーが不可視状態の場合は moveAtDamage が早期終了し、見た目の移動は再生されない

#### 7. タスク実行時の適用順

実装順序は次順になる。

1. フェーズデータから defender ごとの damage/hit/shield を取得
2. shield=true の defender について、旗艦バナーを shield target として解決
3. layer_damage.showShieldAtBanner(shield target) を実行
4. defender 側で moveAtDamage(shield) を実行
5. 通常のダメージ数字・爆発・HP更新を実行

#### 8. 航空戦経路での適用条件

航空戦の被弾表示経路では、対象艦ごとに次の条件式で被弾処理に入る。

$$
damage\_process = (\lnot isRai(idx)) \land (isBak(idx) \lor getDamage(idx) > 0)
$$

- 雷撃フラグが立っていない
- かつ 爆撃フラグあり または ダメージ値 > 0

また、同経路の shield 判定は常に false になる。

$$
shield(idx) = false
$$

したがって、
旗艦側シールド演出は発生せず、通常被弾モーションのみ再生される。

#### 9. サポート攻撃での集約動作

支援砲撃・支援雷撃系タスクでは、shield target を一時配列で重複排除してから
シールド演出タスクを積む実装になっている。

要点:

- 同じ旗艦に対する重複シールド表示を抑制する
- defender ごとのダメージ演出は通常どおり個別に実行される

#### 10. フェーズ横断の一般化

フェーズごとに次のとおり分岐する。

- 砲撃戦/雷撃戦（通常・開幕）: isShield=true の場合に「旗艦側シールド表示 -> moveAtDamage(true)」を実行
- 航空戦 Stage3: isShield=false 固定のため「旗艦側シールド表示」は実行されず、moveAtDamage(false) のみ実行

#### 11. まとめ

- かばう表示のトリガは、ダメージ配列の小数部を使う shield 判定
- 表示先は被弾艦ではなく、同一グループの旗艦バナー
- モーションは shield 有無で専用分岐する
- 雷撃戦と開幕雷撃の旗艦シールド表示 (`showShieldAtBanner`) は `hasShield_f()` (`api_fdam` 全体) / `hasShield_e()` (`api_edam` 全体) で旗艦 index 0 のみに表示されるため、同時被弾の性質上どの個別艦がかばったかは画面から判別できない（なお被弾モーション `moveAtDamage` 用の `isShield_f` / `isShield_e` は実装上 `api_fydam` 系配列を参照する）
- 支援砲撃・支援雷撃も同時被弾であり、`showShieldAtBanner` はグループ旗艦（敵主力 `0..6` / 敵随伴 `6..12`）単位で重複排除されるため、グループ内のどの個別艦がかばったかは画面から判別できない
- 夜戦の 2hit 単一表示カットイン (`sp = 2, 3, 11..14`) は合算ダメージ `floor(d0) + floor(d1)` を表示し、shield 判定は `isShield(0)`（1打目のみ）を参照する
- 航空戦 Stage3 経路では shield は発生しない（常に false）

#### 12. 判定再現アルゴリズム

次の手順で、資料から shield 判定をそのまま再現できる。

1. phase を判定する。
2. phase が 砲撃戦（昼/夜）なら、逐次攻撃のため `shield(idx)` を `damages[idx]` の小数部で打撃単位に判定する（夜戦 2hit 単一表示カットインは `isShield(0)`）。
3. phase が 雷撃戦 / 開幕雷撃の旗艦シールド表示 (`showShieldAtBanner`) なら、friend 側は `api_fdam` 全体の有無 (`hasShield_f`)、enemy 側は `api_edam` 全体の有無 (`hasShield_e`) で旗艦 index 0 へ表示する（どの個別艦がかばったかは判別不可。被弾モーション `moveAtDamage` のみ `isShield_f` / `isShield_e` として `api_fydam` 系を参照する）。
4. phase が 航空戦 Stage3 なら、`shield(idx)=false` を返す。
5. phase が 支援砲撃・支援雷撃なら、敵主力 (`0..6`) / 敵随伴 (`6..12`) のグループ単位で `api_damage` に小数部があるかにより、重複排除されたグループ旗艦へ `showShieldAtBanner` を実行する。
6. `shield(idx)=true` のときだけ、表示先を defender の所属グループ旗艦 index 0 に固定して `showShieldAtBanner` を実行する。
7. defender 側バナーには `moveAtDamage(shield(idx))` を渡す。

---

### 8-3. cond値による状態マーカー（疲労・キラキラ）切替条件

#### 1. スコープと位置づけ

> [!NOTE]
> **位置づけ**: 本資料は、数式の実証実験（一次検証）ではなく、**艦これクライアントの画面表示（UI・演出）における状態マーカー切替条件を、コミュニティの観察知見およびUI挙動分析から整理した技術資料**です。

この資料は、艦バナー/艦カードに表示される状態マーカーの切替条件を整理する。

主に次の表示を扱う。

- 疲労マーカー（顔アイコン付き）
- キラキラ演出（強弱を含む）

#### 2. 入力値

- cond 値: ShipModel の api_cond 由来
- 表示コンテキスト: バナー表示系、カード表示系

#### 3. 疲労マーカー切替条件

疲労マーカーは cond の閾値で切り替わる。

- cond < 20: 強い疲労マーカーを表示
- 20 <= cond < 30: 軽い疲労マーカーを表示
- cond >= 30: 疲労マーカー非表示

要点:

- 疲労マーカーは 30 未満でのみ表示される
- 30 以上は疲労表示なし

#### 4. キラキラ演出切替条件

キラキラは cond の閾値で強度が切り替わる。

- cond >= 71: 最強演出
- 58 <= cond < 71: 強演出
- 50 <= cond < 58: 通常演出
- cond < 50: 停止

要点:

- キラキラ表示の下限は cond 50
- 58, 71 で段階的に演出が強化される

#### 5. 表示コンテキスト差分

##### 5-1. 艦バナー系

バナー系は上記閾値をそのまま使い、疲労マーカーとキラキラを同時制御する。

##### 5-2. 艦カード系

カード系でも疲労マーカー閾値は同じ。
加えて、キラキラ可視化には「kira 有効フラグ」が必要な実装経路がある。

- cond >= 50 かつ kira 有効: 表示
- それ以外: 非表示

#### 6. 実装上の判定順

一般化すると、次の順で評価される。

1. cond から疲労マーカーの有無と種類を決定
2. cond からキラキラ強度を決定
3. コンテキスト固有の可視条件（例: kira フラグ）を適用

#### 7. まとめ

- 疲労表示は cond 30 を境に消える
- キラキラ表示は cond 50 以上で開始し、58/71 で強化
- バナー/カードで基準値は共通だが、カード側には追加可視条件が入る経路がある

---

### 8-4. 航空戦機体数データとスプライトモーション対応

#### 1. スコープ

この資料は、難読化解除済みクライアントコードで確認できた
航空戦スプライト実装を整理する。

対象コード:

- `packages/equip_synergy_detector/output/deobfuscated.js`

この資料は、次の対応関係を定義する。

- 入力データ: `count`, `lostcount`, `plane_from`
- 表示結果: `sprite_total`, `damage`, `crash`
- 推定可能範囲と推定不能範囲

対象は、開発実装・分析指標設計・UI表示設計で共通して使う解釈ルール。

#### 2. 用語

- `count`: サイド全体の機数
- `lost_count_stage1`: Stage1の損失機数
- `lost_count_stage2`: Stage2の損失機数
- `plane_from`: 発艦元インデックス（機数ではない）
- `sprite_total`: 画面上に生成されたスプライト総数
- `power`: 各スプライトに保持される損耗用の内部値（初期値1）
- `crash`: スプライトが墜落状態に遷移した件数

#### 3. データ側の基礎式

航空戦データは以下で整理できる。

$$
count\_stage1 = count - lost\_count\_stage1
$$

$$
count\_stage2 = count\_stage1 - lost\_count\_stage2
$$

`lostcount` は機数の損失であり、表示スプライト数そのものではない。

重要:

- 戦闘計算上の航空機損耗は各スロット単位だが、この資料はあくまでクライアント表示実装を扱う
- このクライアント表示実装では、各スロット残数を直接見てスプライト本数を更新していない
- `count/lostcount` は既存スプライトへの損耗配分に使われる

#### 4. スプライト総数 (`sprite_total`) の扱い

##### 4-1. 観測値（推奨）

画面に生成されたスプライト配列長を `sprite_total` とする。
このクライアントでは、まずこの配列が作られ、以後の損耗は既存要素に対して反映される。

生成時の実装仕様（要点）:

- `plane_from` の各要素は発艦元の艦インデックスとして扱われる
- 1艦あたり描画される機体スプライトは最大3
- 実際のスプライト数は、その艦の航空機系装備スロット数に依存する（0〜3）
- 生成時点では `onslot` や現在搭載数は参照していない
- `plane_from` に同じ艦が複数回あれば、そのたびにその艦の最大3機セットが追加生成される
- `plane_from` に負値や範囲外インデックスが含まれていても、そのエントリは無視して続行される

生成対象判定は、次の順で行われる。

1. `plane_from` で発艦元の艦を選ぶ
2. その艦の装備スロットを先頭から走査する
3. 事前定義された「航空機として描画する装備種別集合」に一致するスロットだけ採用する
4. 採用数が3に達したら、その艦の探索を打ち切る

このため、同じ艦でも「装備順」と「3機上限」の影響で
描画される装備と描画されない装備が分かれる場合がある。

##### 4-2. スプライト画像の決定

描画対象として採用された各装備は、装備マスタIDをキーにして画像を引く。

- 通常装備: 装備マスタのアイコン種別を画像キーとして使用
- 敵装備: 敵側用の変換テーブルを通した画像キーを使用

要点:

- 「どの装備を描くか」の判定と「どの画像で描くか」は別段階
- 画像選択段階では、すでに採用済みの装備だけが対象
- したがって、画像差分は選定結果を増減させない

##### 4-3. 再計算値（推定）

`plane_from` と装備情報から近似計算できる。

ここでいう装備情報は「どのスロットに航空機系装備が載っているか」を指す。

$$
sprite\_total = \sum_{entry \in plane\_from} \min(3, eligible\_slots(ship(entry)))
$$

注意:

- `eligible_slots` は装備種別フィルタを含む
- `plane_from` は艦インデックス列であり、どのスロットから何機飛ぶかまでは表さない
- 機数は `count/lostcount` 側で扱われ、生成本数の決定には直接使われない
- `plane_from` 欠損時は厳密再計算できない
- 再計算値は観測値の代替ではなく補助値

##### 4-4. 支援航空攻撃（Support Air）の友軍側例外

支援航空攻撃の友軍側は、通常航空戦の `plane_from` 基準とは異なる。

- 友軍側スプライトは `plane_from_f` ではなく、支援艦隊の艦種構成から決まる
- 判定対象の艦は、その戦闘レスポンスに含まれる支援艦隊 `api_ship_id` スナップショットを使う
- 対象艦種はクライアント実装で定義された空母系艦種集合
- 生成本数は対象艦の隻数を上限6で丸めた値
- 敵側は通常どおり `plane_from_e` と装備種別フィルタの経路を使う

したがって、Support Air の `friend sprite_total` は
通常航空戦と同じ式で再計算してはいけない。

#### 5. `lostcount` から `crash` への変換

表示側は、機数を直接1対1で落とすのではなく、
損失率を既存スプライト群へ配分して `damage/crash` を決める。

この実装では、スロット別残数に応じてスプライト本数を再構成しない。

##### 5-1. 損失率

$$
p = \frac{\min(lostcount, count)}{count}
$$

$$
damage\_budget = sprite\_total \times p
$$

##### 5-2. 結果の性質

- 同じ `lostcount` でも `crash` 件数は毎回同じとは限らない
- Stage2はStage1で減った各スプライトの `power` を引き継ぐ
- `crash` は演出結果、`lostcount` は記録値という役割分離が必要
- `count/lostcount` は既存スプライトへの配分に使われるため、スロット別枯渇を1対1には表現しない
- したがって「あるスロットが枯れたら対応スプライトが必ず消える」という実装にはなっていない

##### 5-3. クラッシュ判定の実装準拠手順

初期状態:

- 各スプライトは `power = 1` で開始

1ステージ分の処理（Stage1/Stage2共通）:

1. `count <= 0` または `lostcount <= 0` なら終了
2. `ratio = min(lostcount, count) / count`
3. `budget = sprite_total * ratio`
4. スプライト配列のコピーからランダムに1件ずつ取り出し
5. 取り出したスプライトの `power > 0` なら
6. `delta = min(budget, power)` を減算
7. `power = power - delta`
8. `power == 0` なら `crash`、`0 < power < 1` なら `damage`
9. `budget <= 0` または候補が尽きたら終了

選択方式:

- 各反復で `Math.random()` により候補から1件を選ぶ
- 選んだ候補は候補配列から除外される（無置換抽出）

重要:

- 1ステージ内では同じスプライトは1回しか処理されない
- Stage2はStage1で減った `power` をそのまま使う（持ち越し）
- Stage2でも新しいスプライト再生成は行わない
- Stage2の `count` も `count_stage1` や `api_stage2.api_f/e_count` ではなく、元の `count`（`api_stage1.api_f/e_count`）を使う

##### 5-4. Stage適用順

航空戦タスク内では、概ね次順で処理される。

1. Stage1損失反映
2. 対空処理
3. Stage2損失反映

この順序のため、Stage2の見た目はStage1の `power` 残量に依存する。

##### 5-5. `damage` と `crash` の見た目差

- `damage`: 機体は残る（煙演出・軌道変化）
- `crash`: 機体は消える（墜落完了）

同じ `lostcount` でも `damage` と `crash` の内訳は固定ではないため、
再生結果の完全一致を前提にした比較は避ける。

#### 6. 何が確定できて何が推定になるか

##### 6-1. 確定できるもの

- `count`, `lost_count_stage1`, `lost_count_stage2`
- それらから導出される `count_stage1`, `count_stage2`

##### 6-2. 条件付きで求まるもの

- `sprite_total` 再計算値（`plane_from` と装備情報が必要）
- `damage_budget` と、その結果として起こりうる `damage/crash` の範囲

##### 6-3. 確定できないもの

- `lostcount` のみからの厳密 `crash` 件数
- `plane_from` 欠損時の厳密 `sprite_total`
- サイド合計 `count/lostcount` のみからの「どのスロットが枯れたか」
- スロット別枯渇を反映した見た目

#### 7. 指標設計の推奨

同一画面・同一集計で混同を防ぐため、3系統で保持・表示する。

- 記録値: `plane_count_api`, `lost_count_api`
- 観測値: `sprite_total_observed`, `sprite_crash_observed`
- 推定値: `sprite_total_estimated`, `expected_crash_estimated`

推奨表示名:

- 機数損失（記録値）
- 表示クラッシュ（観測値）
- スプライト総数（推定）
- 推定クラッシュ（参考値）

#### 8. 一次情報から言える結論と FUSOU `v0.7.0` のデータセット設計

- スプライト生成本数は、`plane_from` と航空機装備スロット数で決まる
- 生成後の損耗反映は、`count/lostcount` を既存スプライトへランダム配分する
- 各スロット残数を直接見て、対応スプライトを減らす実装ではない
- したがって、このクライアント実装に限れば「スロットが枯れたのでそのスロット由来のスプライトが必ず消える」とは言えない
- **FUSOU `schema_v0_7_0` での扱い（なぜ生 `loss_plane` を削除しスプライト数のみ保存するのか）**:
  - 戦闘画面上に `api_f_lostcount` / `api_e_lostcount` の整数値は一切表示されない（自軍総撃墜数のみ、帰投後の補給画面における「ボーキサイト消費量 ÷ 5」から逆算可能）。
  - そのため `schema_v0_7_0` では `OpeningAirAttack` / `AirBaseAirAttack` / `AirBaseAssult` / `CarrierBaseAssault` / `DestructionBattle` / `SupportAirattack` から生の `f_loss_plane1/2`・`e_loss_plane1/2`（および `f/e_loss_plane`）をスキーマレベルで完全除外し、画面から直接観測可能なスプライト統計（`f/e_sprite_fly_count`, `crash_count`, `damage_count`, `non_normal_count`）のみを保持する。

---

### 8-5. ダメージ表示・クリティカル・MISS 判定仕様（`LayerDamage.show` / 航空戦 Stage3 `+1`）

#### 1. スコープと根拠コード

- 対象コード: `packages/kcs-script-tools/output/deobfuscated.js`
  - `LayerDamage.show`: L254693–254708
  - `AirWarStage3Model.getHitType`: L211384–211390
- 対応する FUSOU 実装: `packages/kc_api/crates/kc-api-interface-adapter/src/from_trait/battle.rs`（`calc_critical`）

#### 2. `LayerDamage.show` の表示変換ルール

クライアントのダメージ表示レイヤー `LayerDamage.show(pos, damage, hitType, ...)` は、サーバーから受信した内部命中フラグ（`hitType`）と整数ダメージ値（`dmg = Math.floor(damage)`）から画面表示を以下の順で決定する。

| 条件 | 画面表示 | FUSOU 記録値 (`cl`) | 根拠 (`deobfuscated.js`) |
| :--- | :--- | :---: | :--- |
| `dmg <= 0` | `"MISS"` スプライト（`0` ダメージと回避は同一表示） | `0` | L254694–254696 (`_showMiss`) |
| `dmg >= 40` | **強制的に `"CRITICAL"` 演出**（内部 `hitType == 1` でも強制昇格） | `2` | L254698–254701 (`40 <= dmg -> critical`) |
| `0 < dmg < 15` かつ `hitType == 2` | **通常命中表示へ降格**（`"CRITICAL"` 文字・SE なし） | `1` | L254702–254706 (`dmg < 15 -> normal`) |
| `15 <= dmg <= 39` | 内部 `hitType` をそのまま表示（`1` = 通常、`2` = `"CRITICAL"`） | `hitType` (`1` or `2`) | L254702–254708 |

#### 3. 航空戦 Stage 3 の `+1` シフトと雷撃戦の防御側集約仕様

- **航空戦 Stage 3**: 砲撃・雷撃の `api_cl_list` は `0=MISS, 1=通常命中, 2=クリティカル` を返すのに対し、航空戦 Stage 3 の `api_fcl_flag` / `api_ecl_flag` は **`0=通常命中, 1=クリティカル`** で送られる。`AirWarStage3Model.getHitType`（L211384–211390）はこれを `LayerDamage.show` へ渡す直前に **`raw_cl + 1`** へ変換する（`0 -> 1`, `1 -> 2`）。
- **開幕・閉幕雷撃**: `api_fcl` / `api_ecl` は「攻撃艦側」配列であるのに対し、`api_fdam` / `api_edam` は「被弾艦側」配列である。`PhaseRaigeki` は攻撃側の `api_frai` / `api_erai` ターゲット解決を経て被弾艦側へ集約し、さらに `LayerDamage.show` で表示クランプを適用する。FUSOU では被弾側アライメント後の `f_cl` / `e_cl` を保存する。
- **夜戦の 2hit 単一表示カットイン (`sp = 2, 3, 11..14`)**: `PhaseHougekiNight`（`_kuchiku_special_double` L227239 / `_special` L227274）は合算ダメージ `floor(d0) + floor(d1)` に対し、クリティカル判定もかばう判定と同様に **1打目の `getHitType(0)` のみ** を `LayerDamage.show` へ渡す（2打目の内部 `cl` は画面表示に反映されない）。そのため FUSOU でも `cl_list[0]` のみを参照した上で `LayerDamage.show` クランプを適用する。
- **支援砲撃・支援雷撃 (`SupportHourai` / `NightSupportHourai`)**: `SupportData.prototype.getHitType`（L214784–214793）は `api_cl_list[idx] == 1` なら `2`、それ以外なら `1` を返すクライアント実装上の反転仕様を持つ。これにより `15 <= dmg <= 39` の無歪窓では、サーバー生値 `1`（通常命中）が画面上で `"CRITICAL"` (`2`)、生値 `2`（クリティカル）が通常表示 (`1`) として描画される。FUSOU でも画面等価性を厳守するため、この変換を適用した後に `LayerDamage.show` クランプを行う。

#### 4. なぜ FUSOU でこの変換を行うのか（識別可能性の根拠）

1. **MISS と 0 ダメージの不可分性**: 画面上では完全回避も割合/装甲ブロックの 0 ダメージも同じ `"MISS"` スプライトで描画されるため、区別せず `0` に統一することが画面等価である。
2. **15–39 ダメージ無歪クリティカル窓**: ブラウザ版通常海域では `15 <= dmg <= 39` の範囲のみ画面表示と内部クリティカル判定が 100% 一致する。`dmg >= 40` で `cl=1` をそのまま残したり `dmg < 15` で `cl=2` をそのまま残すと、画面では判別不能な内部 `api_cl_list` の漏洩になるため、`calc_critical` で `LayerDamage.show` と完全一致するクランプを強制する。

---

### 8-6. 敵艦・友軍艦隊パラメータ・装備スロット露出仕様（`CutinStatusBox`）および画面等価・匿名化ポリシー

#### 1. スコープと根拠コード

- 対象コード: `packages/kcs-script-tools/output/deobfuscated.js`
  - `CutinStatusBox`: L252882–253100（ステータス4値と `IconWeapon(slot.iconType)` 全スロット・5スロ艦対応の描画。補強増設 `slot_ex` は一切描画しない）
  - `CutinAttack`: L230763（通常砲撃カットインからの `CutinStatusBox` 生成）
  - `CutinDouble1..4`: L231747, L231890, L232085（連撃カットインからの `CutinStatusBox` 生成。魚雷連撃は `PhaseAttackDouble._doubleR()` により `_cutin.start()` を呼ばないため非表示）
  - `PhaseAllyAttack._opening` (L226236) / `PhaseAllyAirAttack._opening` (L223115): 友軍艦隊バナーには `mst_id`, `nowhp`, `maxhp` のみ表示（`lv`, `params`, `slot`, `slot_ex` は非表示）
  - `PhaseHougeki._hasRocketEffect` / `PhaseAttackRocket` (L216058): 陸上型（`soku == 0`）に対するロケラン装備（`mst_id ∈ {126, 346, 347, 348, 349}`）通常攻撃は `slot = -1` となり `CutinStatusBox` 非表示
  - `PhaseRation._createDic` (L221828–221899): `api_combat_ration` はアカウント固有の艦娘個体ID（`ship.mem_id`）配列
  - 昼戦 `_getNormalAttackType`: L224414–224445 / 夜戦 `_getNormalAttackType`: L227367–227398
  - `SlotitemModel.iconType` (`api_type[3]`): L28944–28951
- 対応する FUSOU 実装:
  - `packages/kc_api/crates/kc-api-database/src/models/deck.rs`（`collect_enemy_cutin_status_revealed`, `collect_friend_cutin_status_revealed`, `resolve_enemy_slot_icon_types`）
  - `packages/kc_api/crates/kc-api-database/src/models/slotitem.rs`（`EnemySlotItem.icon_type`, `FriendSlotItem.icon_type`）
  - `packages/kc_api/crates/kc-api-database/src/models/ship.rs`（`FriendShip` の `slotnum` 除外）
  - `packages/kc_api/crates/kc-api-interface-adapter/src/from_trait/battle.rs`（`resolve_combat_ration_indices`）

#### 2. `CutinStatusBox` が画面に描画される厳密条件

艦これの戦闘画面では、敵艦および NPC 友軍艦隊のステータス・レベル・装備アイコンは**戦闘開始時（バナー表示）には一切表示されず**、その艦が以下のいずれかの攻撃を実行して **`CutinStatusBox`（画面左/右のステータス付きカットイン枠）** が開かれた場合にのみ画面上に露出する。

| 攻撃フェーズ・種別 | `CutinStatusBox` 表示 | 根拠 |
| :--- | :---: | :--- |
| **昼砲撃 通常攻撃 (`at_type == 0`)** — 水上艦（非潜水・非空母）による砲撃 / 上陸用舟艇・内火艇攻撃 | **表示される** | `PhaseHougeki._normal` → `CutinAttack`（空母系 `stype ∈ {7,11,18}` の艦載機発艦、潜水艦 `stype ∈ {13,14}` の魚雷攻撃、対潜攻撃、および陸上型に対するロケラン通常攻撃 `PhaseAttackRocket` は非表示） |
| **昼砲撃 連撃 (`at_type == 2`)** — 非魚雷連撃 | **表示される** | `CutinDouble1..4` が `CutinStatusBox` を描画 |
| **昼砲撃 弾着CI (`at_type == 3..6`) / 空母CVCI (`at_type == 7`) / 特殊砲撃 (`at_type >= 100`)** | **非表示** | 専用装備カットイン（装備カードのみ表示で `CutinStatusBox` なし） |
| **夜戦 通常攻撃 (`sp_list == 0`)** — 本隊・友軍の非空母夜襲 (`n_mother_list != 1`) かつ非潜水・非魚雷・非ロケラン・非対潜攻撃 | **表示される** | `PhaseHougekiNight._normal` → `CutinAttack`（空母は夜戦砲撃許可艦 `mst_id ∈ {432,353,433,529,536,646,735,889,966,1025,1030}` またはリコリス棲姫/深海海月姫のみ表示、それ以外の空母・潜水・魚雷通常・ロケラン・`n_mother_list == 1` は非表示） |
| **夜戦 連撃 (`sp_list == 1`)** — 砲撃連撃のみ | **表示される** | `CutinDouble` 系が `CutinStatusBox` を描画（`slot1 ?? slot2` が魚雷 `equipTypeSp ∈ {5, 32}` のときは `_doubleR()` へ分岐し非表示） |
| **夜戦 夜間瑞雲CI (`sp_list == 1000`)** | **表示される** | `PhaseAttackSpType4KaTsu` が `si[0]` 既知時に `CutinStatusBox` を描画 |
| **夜戦 各種CI (`sp_list >= 2, != 1000`) / 航空戦 / 雷撃戦 / 基地空襲 (`DestructionBattle`) / 未攻撃艦** | **非表示** | `CutinStatusBox` を呼び出す経路が存在しない |

#### 3. 露出する情報と FUSOU `v0.7.0` でのマスキング・匿名化根拠

1. **レベル・パラメータ4値（`lv`, `karyoku`, `raisou`, `taiku`, `soukou`）**: `CutinStatusBox.prototype.initilize`（L252944）でのみ敵艦・NPC 友軍艦のレベルおよびステータス4値が数値描画され、`BannerInfoEnemy`（L261945–262086）および `PhaseAllyAttack._opening`（L226236）のバナーには描画されない。そのため `schema_v0_7_0` では `CutinStatusBox` 露出条件を満たした艦に限り `EnemyShip` / `FriendShip` に `lv` とパラメータ4値を記録し、未露出艦および基地空襲（`DestructionBattle`）の敵艦はすべて `None` にマスクする。また `FriendShip.slotnum`（実体は画面非表示の `slot_ex`）は `schema_v0_7_0` でスキーマから除外する。
2. **装備スロット（`mst_slotitem_id` → `icon_type`）**: `CutinStatusBox._updateSlot`（L253008–253034）は通常スロット全枠（5スロ艦は幅広背景に自動切替、`slot_ex` は含まない）の**装備種別アイコン**（`IconWeapon(slot.iconType)`、すなわち `mst_slotitem.type[3]`）のみを描画し、装備名や固有 `mst_slotitem_id` は描画しない。そのため `schema_v0_7_0` では `EnemySlotItem` および `FriendSlotItem` から `mst_slotitem_id` を削除し、画面から視認可能な `icon_type` のみを `CutinStatusBox` 露出艦に限って保持する（`DestructionBattle` は常に `slot = None`、マスタ未キャッシュ時は安全側フェイルクローズで `None`）。
3. **敵側索敵結果（`e_reconnaissance`）および交戦形態（`engagement`）の表示条件**:
   - `PhaseSakuteki`（L225295–225566）は味方索敵（`api_search[0]`）の演出のみを描画し、敵側索敵コード（`api_search[1]`）は一切画面表示されないため、`schema_v0_7_0` では `Battle.e_reconnaissance` を除外する。
   - `PhaseFormation`（L223710–223716）は空襲戦（`ld_airbattle`: `isAirRaid()`）および開幕夜戦（`sp_midnight`: `PhaseNight`）で交戦形態を表示しないため、`Battle.engagement` は昼通常・航空戦（`airbattle` を含む）等でのみ記録し、`ld_airbattle` / `sp_midnight` では `None` にマスクする。
4. **戦闘糧食発動艦（`Battle.f_combat_ration`）の匿名化**: `api_combat_ration` はプレイヤーアカウント固有の艦娘個体 ID（`ship.mem_id`）配列であるため、公開データセットへそのまま出力すると PII / 端末識別子漏洩となる。FUSOU では出撃艦隊 `DeckPorts` から **0-based の艦隊内インデックス（`0..11`、`f_escape_idx` と同一規約）** へ変換し、解決できない ID は破棄することで生 `mem_id` の漏洩を防止する。
5. **艦娘成長規定値（`ShipGrowthEntry` の `kaihi_max` / `taisen_max` / `sakuteki_max`）の設計判断**: 艦娘の Lv.99 上限値は個別艦を Lv.99 まで育成すれば画面上で確定する艦種・艦娘ごとの固定パラメータ規定値であり、レベル成長曲線および装備シナジー逆算の基準値検証に不可欠であるため、意図的に収集・保持対象としている。
6. **MVP インデックス規約（`BattleResult.mvp_ship_indexes`）**: `v0.6.0` 以降で永続化される `mvp_ship_indexes` は KanColle API と同一の **1-based インデックス（`1..=6`、連合艦隊時は `[本隊MVP, 護衛隊MVP]`）** を保持する（既存 `v0.6.0` / `v0.6.1` データとの後方互換維持のため統一）。

---

### 8-7. 昼戦・夜戦カットイン種別および夜戦空母攻撃の画面識別仕様

#### 1. スコープと根拠コード

- 対象コード: `packages/kcs-script-tools/output/deobfuscated.js`
  - 昼戦 `api_at_type` 分岐: L224097–224126, `CutinDanchaku1..4`: L215159–215167
  - 夜戦 `api_sp_list` 分岐: L226882–226919, L227208–227295
  - 駆逐艦夜戦CI 単発 (`7..10`) vs 2hit (`11..14`): L216277–216448, L216885–217054, L217474–217647, L217892–218063
  - 夜戦空母攻撃 `api_n_mother_list`: L213790–213805, L226929–226956
- 対応する FUSOU 実装: `packages/kc_api/crates/kc-api-database/src/models/battle.rs`（`Hougeki.at_type`, `MidnightHougeki.sp_type`, `MidnightHougeki.is_night_carrier_attack`, `FriendlySupportHourai.sp_type`, `FriendlySupportHourai.is_night_carrier_attack`）

#### 2. 昼戦 (`at_type`) と夜戦 (`sp_type`) が画面から一意識別できる根拠

| フェーズ | コード値 | 演出種別 | 画面上の識別特徴 |
| :--- | :---: | :--- | :--- |
| **昼戦 (`at_type`)** | `0` | 通常攻撃 | 装備カットインなし（水上艦は `CutinStatusBox`、空母は発艦演出） |
| | `2` | 昼連撃 | 2回砲撃＋2回の独立ダメージ表示 |
| | `3 / 4 / 5 / 6` | 弾着CI（主副 / 主電 / 主徹 / 主主） | `CutinDanchaku1..4` で**表示される装備カード構成**が異なる（`si_list` に対応） |
| | `7` | 空母戦爆連合 (CVCI) | 専用空母カットイン＋艦載機種別表示（FBA / BBA / BA） |
| | `100..401` | 特殊砲撃（ネルソン / 長門 / 陸奥 / コロラド / 金剛 / 大和 / リシュリュー / QE / 潜水艦隊等） | 艦種・攻撃回数・全画面専用カットインで一意識別 |
| **夜戦 (`sp_type`)** | `0` | 通常攻撃 | 装備カットインなし（下記 `is_night_carrier_attack` で空母発艦と砲撃を区別） |
| | `1` | 夜戦連撃 | 2回攻撃＋2回の独立ダメージ表示 |
| | `2 / 3` | 主魚CI / 魚雷CI | 専用カットイン装備カード（主砲+魚雷 vs 魚雷×2）＋合算1数値表示 |
| | `4 / 5` | 主副CI / 主主CI | 専用カットイン装備カード（主砲×2+副砲 vs 主砲×3） |
| | `6` | 空母夜襲CI | 専用夜間航空カットイン演出 |
| | `7..10` | 駆逐専用CI 1hit（主魚電 / 魚見電 / 魚魚水 / 魚ド水） | 専用装備カード構成＋魚雷1射＋**小爆発1回**→本爆発＋合算1数値 |
| | `11..14` | 駆逐専用CI 2hit（同4種別の2打目発動） | 装備カード・発射・合算1数値表示は `7..10` と同一だが、着弾演出で **`playExplosionSmall` が `wait(350)` 間隔で2回再生（計 +350ms）** されるため画面動画・フレーム上で厳密に識別可能 |
| | `100..401, 1000` | 夜戦特殊攻撃（金剛型 / 潜水艦隊 / 夜間瑞雲CI 等） | 専用カットイン・攻撃回数で一意識別 |

#### 3. 夜戦空母攻撃フラグ (`api_n_mother_list` → `is_night_carrier_attack`)

夜戦通常攻撃 (`sp_list == 0`) において、`PhaseHougekiNight._normal`（L226929–226956）は `api_n_mother_list[i] == 1` かどうかで**夜間航空機発艦アニメーション（`PhaseAttackKansaiki`）**と**通常砲撃アニメーション（`PhaseAttackNormal`、例：Graf Zeppelin・Ark Royal 等の砲撃夜戦）**を切り替える。これは画面上で明確に視認でき、かつ夜戦空母攻撃式（`A-02e`）と通常夜戦式を分離する必須共変量であるため、`schema_v0_7_0` で `MidnightHougeki` および `FriendlySupportHourai` に `is_night_carrier_attack: Option<bool>` として永続化する。

---

### 8-8. 航空戦の制空表示・対空演出（三式弾・噴進弾幕）・反跳爆撃仕様

#### 1. スコープと根拠コード

- 対象コード: `packages/kcs-script-tools/output/deobfuscated.js`
  - 制空バナー描画 `TaskAirWarShowSeiku`: L230341–230366 / 呼出元 `_showSeikuResult`: L210095 (`TaskAirWar`), L210341 (`TaskAirUnit` の `gekimetsu_data != null` 分岐のみ)
  - 対空演出分類 `_getAntiAircraftAbility`: L210698–210746 / 実行 `_antiAircraft`: L210655–210695
  - 対空演出・弾幕/三式弾バナー `TaskAirWarAntiAircraft`: L229493–229560 / `BannerInfoLayer`: L254200–254233
  - 噴進弾幕による `"MISS"` 抑止 `TaskAirWarDamageNumber`: L229975–229988
  - 反跳爆撃フラグ `api_f/e_sp_list` (`BOUNCE_BOM`): L211393–211397
- 対応する FUSOU 実装:
  - 制空マスク・`f_sp`/`e_sp` 永続化: `packages/kc_api/crates/kc-api-database/src/models/battle.rs`（`mask_visible_air_superiority`）
  - 対空演出ヘルパー: `packages/fusou-datasets/python/fusou_datasets/_visuals.py`（`classify_ship_aa_visual_type`, `resolve_air_damage_aa_banner`, `derive_aa_visual_effects`）

#### 2. 制空状態の画面表示境界と FUSOU `v0.7.0` でのマスキング根拠

`TaskAirWarShowSeiku`（L230352–230363）は制空値コードに対し、以下の3種別のみバナーを描画し、**`0`（航空拮抗）と `3`（航空劣勢）は即座にタスク終了して画面に何も表示しない**。

| `api_disp_seiku` | 意味 | 画面表示 | `schema_v0_7_0` 記録値 |
| :---: | :--- | :--- | :---: |
| `1` | 制空権確保 | バナー表示（tex 150） | `Some(1)` |
| `2` | 航空優勢 | バナー表示（tex 155） | `Some(2)` |
| `4` | 制空権喪失 | バナー表示（tex 153） | `Some(4)` |
| `0` | 航空拮抗 | **非表示（空白）** | `None`（マスク） |
| `3` | 航空劣勢 | **非表示（空白）** | `None`（マスク） |

さらに `_showSeikuResult` が呼ばれるのは **本隊航空戦（`OpeningAirAttack`）** と **基地防空戦（`DestructionBattle`）** のみであり、**基地航空隊出撃（`AirBaseAirAttack`）および基地噴式強襲（`AirBaseAssult`）では制空バナー自体が一切描画されない**。したがって `schema_v0_7_0` では `AirBaseAirAttack` / `AirBaseAssult` から `air_superiority` カラムを削除し、`OpeningAirAttack` / `DestructionBattle` でも `0` と `3` を `None` にマスクして画面観測と完全一致させる。

#### 3. 対空演出（三式弾・噴進弾幕・高角砲・機銃: `type 1..6`）のクライアント決定論仕様

航空戦 Stage 2 の対空射撃アニメーションおよび「対空噴進弾幕」「三式弾」のバナー演出は、**サーバーから専用フラグが送られるのではなく、クライアントが自艦隊の艦種・装備マスタと Stage 3 ダメージから 100% 決定論的に計算**している。

| 優先順位 (`type`) | 判定条件（`slots` + `slot_ex` 全体、轟沈/退避艦は `0`） | 再生アニメーション・バナー演出 |
| :---: | :--- | :--- |
| **`6`** | 三式弾 (`equipType == 18`) **かつ** 噴進砲改二 (`mst_id == 274`) かつ対象6艦種 (`stype ∈ {6,7,10,11,16,18}`) | 三式弾＋噴進砲改二アニメ。`floor(dmg) <= 0` なら **`showDanmaku`**（`"MISS"` 抑止）、`floor(dmg) > 0` なら **`showSanshiki`** |
| **`5`** | 三式弾 (`equipType == 18`) のみ | 三式弾アニメ。ダメージ値・撃墜結果に関わらず**常に `showSanshiki`**（純粋な装飾演出） |
| **`4`** | 噴進砲改二 (`mst_id == 274`) かつ対象6艦種 (`stype ∈ {6,7,10,11,16,18}`) | 噴進砲改二アニメ。`floor(dmg) <= 0` なら **`showDanmaku`**（`"MISS"` 抑止）、`> 0` ならバナーなし |
| **`3`** | 12cm30連装噴進砲 (`mst_id == 51`) | 噴進砲アニメ（バナーなし） |
| **`2`** | 高角砲 (`iconType == 16`) | 高角砲アニメ（バナーなし） |
| **`1`** | 対空機銃 (`equipType == 21`) または対空電探 (`iconType == 11 && tyku > 0`) | 機銃待機アニメ（バナーなし）。なお全艦が未該当でタスク配列が空の場合のみ旗艦 index 0 がフォールバック `type = 1` になる経路を持つ |
| **`0`** | 上記非該当・轟沈 (`nowhp <= 0`)・退避 (`isTaihi == 1`) | 演出なし |

> [!WARNING]
> **検証上の重要な注意点（`showDanmaku` と `showSanshiki` の誤解釈防止）**:
> - `TaskAirWarAntiAircraft`（L229553–229560）と `TaskAirWarDamageNumber`（L229979–229984）は、敵機が飛来した（`plane_from_e.length > 0`）すべての航空戦で `floor(stage3_f.getDamage(ship.index)) <= 0` を判定している。そのため **`type 4 / 6` の艦は、敵航空攻撃のターゲットにされなかった場合や通常回避した場合でも `showDanmaku` が表示され `"MISS"` 表示が抑止される**。噴進弾幕の実際の無効化率を検証する際は、必ず対象艦の `f_rai_flag == 1 || f_bak_flag == 1`（被タゲ）と併せて集計する必要がある。
> - `type 5` の `showSanshiki` は撃墜成功の有無と無関係に必ず表示される純粋な装飾演出である。
> - これらは `own_ship`・`own_slotitem`・`mst_ships`・`mst_slot_items` と Stage 3 ダメージから完全に再構成できるため、FUSOU では Avro スキーマを冗長化せず、`fusou_datasets.load("own_ship")`（および `VerificationDataset("own_ship")`）実行時に **`aa_visual_type` / `aa_visual_label` / `can_show_danmaku` / `can_show_sanshiki` の 4 カラムをデフォルトで自動付与**する（不要時は `include_aa_visuals=False` で無効化可能。個別呼び出し用に `derive_aa_visual_effects` / `resolve_air_damage_aa_banner` も提供）。

#### 4. 反跳爆撃（`api_f/e_sp_list` → `f_sp` / `e_sp`, `BOUNCE_BOM`）および敵阻塞気球数（`Battle.e_balloon_count`）

- **反跳爆撃 (`BOUNCE_BOM`)**: `AirWarStage3Model` の `api_fsp_list` / `api_esp_list`（L211393–211397）は**サーバーが戦闘ごとに返す反跳爆撃演出フラグ**であり、装備マスタだけからは事後再現できない画面可視情報である。そのため `schema_v0_7_0` では `OpeningAirAttack` / `AirBaseAirAttack` / `AirBaseAssult` / `CarrierBaseAssault` / `SupportAirattack` の各テーブルに `f_sp` / `e_sp` として直接永続化する。
- **敵阻塞気球数 (`Battle.e_balloon_count`)**: `api_balloon_cell == 1` かつ昼戦フェーズ（`PhaseEnemyEnter._enterEnemies` L221719 の `balloon_cell == 1 && phase == "day"`）の気球マスでは、`main.js` の `ShipModel.hasBalloon()`（味方 `513`・敵 `ENEMY_BALLOON = [1640]`, L5157 / L30837–30842）および `LayerBalloon`（`LIMIT_NUM = 3`, L254285–254371）により、敵艦が `CutinStatusBox` を開かなくても生存中の気球装備敵艦の気球が画面上に最大 3 個描画される。`v0.7.0` で未露出敵艦の `e_slot` をマスクした際に気球個数情報（`E-01`/`E-02` 検証に必須）が失われないよう、昼戦かつ `balloon_flag == 1` 時に限り `Battle.e_balloon_count`（`0..=3`、非気球マスおよび開幕夜戦 `sp_midnight` は `None`）を永続化する。

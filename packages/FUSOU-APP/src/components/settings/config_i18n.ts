import type { ResolvedLocale } from "../../utility/i18n";
import type {
  ConfigFieldSpec,
  ConfigSectionSpec,
  ConfigSelectOption,
  DataSenderSpec,
} from "./config_schema";

interface LocalizedText {
  label: string;
  description?: string;
}

const JA_SECTION_TEXT: Record<string, { title: string; description?: string }> =
  {
    general: { title: "一般・外観" },
    data_sync: { title: "データ保存・同期" },
    discord: { title: "Discord Rich Presence" },
    proxy_capture: { title: "プロキシ・通信キャプチャ" },
    ui_tabs: {
      title: "タブ表示設定",
      description:
        "上部ナビゲーションタブの表示／非表示を切り替えます。設定タブは常に表示されます。",
    },
    ui_fleet_tab: {
      title: "艦隊タブのセクション",
      description: "艦隊タブ内の各リストの表示有無と初期展開状態を設定します。",
    },
    ui_fleets: {
      title: "各艦隊（第1〜第4艦隊）",
      description: "艦隊リスト内の各艦隊およびCOND数値の表示を設定します。",
    },
    ui_items: {
      title: "アイテム一覧・分類",
      description: "アイテムタブ内の各分類の表示有無と初期展開状態を設定します。",
    },
    ui_quests: {
      title: "任務一覧・カテゴリ",
      description: "任務タブ内の各カテゴリの表示有無と初期展開状態を設定します。",
    },
    advanced_window: {
      title: "ゲームブラウザ・ウィンドウ",
      description: "起動時URLおよびゲームウィンドウのサイズ・アスペクト比設定。",
    },
    advanced_proxy: {
      title: "プロキシネットワーク・証明書・PAC",
      description: "ポート固定、TCP調整、カスタムSSL証明書、PACスクリプト設定。",
    },
    advanced_sync_retry: {
      title: "同期スケジュール・保存・リトライ調整",
      description: "バッチサイズ、cronスケジュール、アセット同期・再試行間隔の設定。",
    },
    advanced_endpoints: {
      title: "API エンドポイント・認証",
      description: "セルフホストや開発環境向けのバックエンドURL上書き設定。",
    },
  };

const JA_FIELD_TEXT: Record<string, LocalizedText> = {
  "app.language.locale": {
    label: "表示言語",
    description:
      "FUSOU アプリの表示言語を選択します。「OSに合わせる（自動）」はOSの言語設定に従います。",
  },
  "app.theme.theme": {
    label: "カラーテーマ",
    description: "FUSOU ウィンドウの配色テーマを選択します（configs.toml に保存されます）。",
  },
  "app.font.font_family": {
    label: "フォント",
    description:
      "Google Fonts またはシステムにインストール済みのフォントを指定します。空欄でOS標準フォントを使用します。",
  },
  "app.autostart.enable": {
    label: "OS起動時に自動起動",
    description: "OSログイン時の自動起動とトレイの自動起動トグルを有効にします。",
  },
  "app.connect_kc_server.kc_server_name": {
    label: "艦これサーバー（鎮守府）",
    description:
      "プロキシ対象のサーバーホスト名です。「自動検出」のままにすると自動で判定されます。",
  },
  "app.browser.external_screenshot_directory": {
    label: "スクリーンショット保存先",
    description:
      "ゲーム画面のスクリーンショット保存先フォルダです。空欄で Pictures/FUSOU/screenshots を使用します。",
  },
  "app.kc_window.window_mode": {
    label: "ウィンドウモード",
    description:
      "FUSOU とゲーム画面を分離ウィンドウにするか、1つの一体型ウィンドウにするか選択します。",
  },
  "app.kc_window.dock_position": {
    label: "一体型パネルの配置",
    description:
      "一体型モード時の FUSOU パネル配置位置です。「自動」は横長で右、縦長で下に配置します。",
  },
  "app.kc_window.dock_panel_ratio_percent": {
    label: "一体型パネルの幅比率",
    description:
      "一体型モード時に FUSOU パネルへ割り当てる割合（15〜80%）です。境界ドラッグでも調整できます。",
  },
  "app.auth.allow_auth": {
    label: "認証とクラウド同期を有効化",
    description:
      "匿名認証およびすべてのクラウド送信（共有R2・アセット同期・スナップショット・統計送信）のマスタースイッチです。オフでもローカル保存は動作します。",
  },
  "app.database.allow_data_to_shared_cloud": {
    label: "共有クラウドデータベース（R2）",
    description: "戦闘・マスタテーブルを共有の Cloudflare R2 データベースへ提出します。",
  },
  "app.asset_sync.asset_upload_enable": {
    label: "アセットアップロードワーカー",
    description: "新しくキャッシュされたゲームアセットを自動で Cloudflare R2 へ同期します。",
  },
  "app.database.allow_data_to_local": {
    label: "ローカルファイル保存",
    description: "艦これの戦闘・マスタテーブルをローカルディスクに保存します。",
  },
  "app.database.local.output_directory": {
    label: "ローカル保存先ディレクトリ",
    description:
      "ローカルのテーブルファイルや JSONL ログの保存先です。空欄で Documents/FUSOU/storage を使用します。",
  },
  "app.discord.enable_discord_integration": {
    label: "Discord 連携を有効化",
    description: "起動時に Discord Rich Presence で FUSOU のプレイ状況を表示します。",
  },
  "app.discord.client_id": {
    label: "Discord アプリケーション ID (Client ID)",
    description: "Rich Presence に使用する公開アプリケーションIDです。",
  },
  "app.discord.use_custom_message": {
    label: "カスタムメッセージを使用",
    description: "Discord Rich Presence のステータス・詳細テキストを上書きします。",
  },
  "app.discord.custom_message": {
    label: "カスタム状態メッセージ",
    description: "Discord Rich Presence の1行目に表示するテキスト。",
  },
  "app.discord.custom_details": {
    label: "カスタム詳細テキスト",
    description: "Discord Rich Presence の2行目に表示するテキスト。",
  },
  "app.discord.use_custom_image": {
    label: "カスタム画像を使用",
    description: "Discord Rich Presence にカスタム画像URLを表示します。",
  },
  "app.discord.custom_image_url": {
    label: "カスタム画像 URL",
    description: "Discord Rich Presence に表示する HTTP(S) 画像URL。",
  },
  "proxy.allow_save_api_requests": {
    label: "API リクエストを保存",
    description: "観測した艦これ API リクエストをディスクに保存します。",
  },
  "proxy.allow_save_api_responses": {
    label: "API レスポンスを保存",
    description: "観測した艦これ API レスポンスをディスクに保存します。",
  },
  "proxy.allow_save_resources": {
    label: "ゲームリソースを保存",
    description: "画像やメタデータなどのゲームリソースファイルを保存します。",
  },
  "proxy.allow_save_main_js_local": {
    label: "main.js をローカル保存",
    description: "main.js のみをローカルに保存します（JSファイルはクラウドへ送信されません）。",
  },
  "proxy.save_file_location": {
    label: "キャプチャ保存先ディレクトリ",
    description:
      "プロキシ保存ファイルの出力先です。空欄で Documents/fusou/FUSOU-PROXY-DATA を使用します。",
  },
  "app.ui.tabs.show_fleet": { label: "艦隊タブを表示" },
  "app.ui.tabs.show_ship": { label: "艦一覧タブを表示" },
  "app.ui.tabs.show_equip": { label: "装備タブを表示" },
  "app.ui.tabs.show_item": { label: "アイテムタブを表示" },
  "app.ui.tabs.show_quest": { label: "任務タブを表示" },
  "app.ui.tabs.show_uploads": { label: "送信状況タブを表示" },
  "app.ui.tabs.show_logs": { label: "ログタブを表示" },
  "app.ui.tabs.show_policy": { label: "方針タブを表示" },
  "app.ui.fleet_tab.show_materials": { label: "資材セクションを表示" },
  "app.ui.fleet_tab.open_materials": { label: "資材セクションを初期展開" },
  "app.ui.fleet_tab.show_fleets": { label: "艦隊リストを表示" },
  "app.ui.fleet_tab.open_fleets": { label: "艦隊リストを初期展開" },
  "app.ui.fleet_tab.show_repair_docks": { label: "入渠ドックを表示" },
  "app.ui.fleet_tab.open_repair_docks": { label: "入渠ドックを初期展開" },
  "app.ui.fleet_tab.show_air_bases": { label: "基地航空隊を表示" },
  "app.ui.fleet_tab.open_air_bases": { label: "基地航空隊を初期展開" },
  "app.ui.fleet_tab.open_air_base_squadrons": { label: "各航空隊の中隊を初期展開" },
  "app.ui.fleet_tab.show_battles": { label: "戦闘セクションを表示" },
  "app.ui.fleet_tab.open_battles": { label: "戦闘セクションを初期展開" },
  "app.ui.fleets.show_condition_value": {
    label: "COND値（疲労度数値）を表示",
    description:
      "艦隊一覧に各艦の疲労度（COND）数値を表示します。オフの場合はアイコンのみ残し「--」と表示します。",
  },
  "app.ui.fleets.show_fleet_1": { label: "第1艦隊を表示" },
  "app.ui.fleets.open_fleet_1": { label: "第1艦隊を初期展開" },
  "app.ui.fleets.show_fleet_2": { label: "第2艦隊を表示" },
  "app.ui.fleets.open_fleet_2": { label: "第2艦隊を初期展開" },
  "app.ui.fleets.show_fleet_3": { label: "第3艦隊を表示" },
  "app.ui.fleets.open_fleet_3": { label: "第3艦隊を初期展開" },
  "app.ui.fleets.show_fleet_4": { label: "第4艦隊を表示" },
  "app.ui.fleets.open_fleet_4": { label: "第4艦隊を初期展開" },
  "app.ui.items.show_items": { label: "アイテム一覧を表示" },
  "app.ui.items.open_items": { label: "アイテム一覧を初期展開" },
  "app.ui.items.show_normal": { label: "通常アイテムを表示" },
  "app.ui.items.open_normal": { label: "通常アイテムを初期展開" },
  "app.ui.items.show_special": { label: "特別アイテムを表示" },
  "app.ui.items.open_special": { label: "特別アイテムを初期展開" },
  "app.ui.items.show_purchased": { label: "購入済みアイテムを表示" },
  "app.ui.items.open_purchased": { label: "購入済みアイテムを初期展開" },
  "app.ui.items.show_resources": { label: "資源を表示" },
  "app.ui.items.open_resources": { label: "資源を初期展開" },
  "app.ui.items.show_furniture": { label: "家具屋さんを表示" },
  "app.ui.items.open_furniture": { label: "家具屋さんを初期展開" },
  "app.ui.quests.show_quests": { label: "任務一覧を表示" },
  "app.ui.quests.open_quests": { label: "任務一覧を初期展開" },
  "app.ui.quests.show_accepted": { label: "遂行中の任務を表示" },
  "app.ui.quests.open_accepted": { label: "遂行中の任務を初期展開" },
  "app.ui.quests.show_available": { label: "未受注の任務を表示" },
  "app.ui.quests.open_available": { label: "未受注の任務を初期展開" },
  "app.ui.quests.show_completed": { label: "達成済みの任務を表示" },
  "app.ui.quests.open_completed": { label: "達成済みの任務を初期展開" },
  "proxy.network.proxy_server_port": {
    label: "プロキシサーバーポート",
    description:
      "ローカルプロキシの固定待受ポートです（他OSSツールの上流プロキシとして設定する値）。0 で空きポートを自動割当します。",
  },
  "proxy.pac.pac_server_port": {
    label: "PACサーバーポート",
    description: "PACサーバーの固定待受ポートです。0 で空きポートを自動割当します。",
  },
  "proxy.pac.use_custom_pac": {
    label: "カスタム PAC スクリプトを使用",
    description: "自動生成の proxy.pac の代わりにユーザー指定の PAC ファイルを配信します。",
  },
  "proxy.pac.pac_script": {
    label: "カスタム PAC スクリプトのパス",
    description: "使用する .pac ファイルのパス。",
  },
  "proxy.certificates.use_generated_certs": {
    label: "自動生成 CA 証明書を使用",
    description: "ローカル CA 証明書を自動生成して信頼します。オフにするとカスタム PEM ファイルを指定できます。",
  },
  "proxy.certificates.cert_file": { label: "カスタム SSL 証明書ファイル" },
  "proxy.certificates.key_file": { label: "カスタム SSL 秘密鍵ファイル" },
  "proxy.network.enforce_http": { label: "クライアント通信を HTTP に強制" },
  "proxy.network.set_nodelay": { label: "TCP_NODELAY を有効化" },
  "proxy.network.connect_timeout": { label: "接続タイムアウト" },
  "proxy.network.keepalive_interval": { label: "TCP キープアライブ間隔" },
  "proxy.network.recv_buffer_size": { label: "受信バッファサイズ" },
  "proxy.network.send_buffer_size": { label: "送信バッファサイズ" },
  "app.browser.url": { label: "ゲーム開始 URL" },
  "app.kc_window.default_inner_width": { label: "デフォルトウィンドウ幅" },
  "app.kc_window.default_inner_height": { label: "デフォルトウィンドウ高さ" },
  "app.kc_window.max_inner_width": { label: "最大ウィンドウ幅" },
  "app.kc_window.max_inner_height": { label: "最大ウィンドウ高さ" },
  "app.kc_window.resize_debounce_millis": { label: "リサイズデバウンス (Linux / Wayland)" },
  "app.kc_window.keep_window_size_duration_millis": { label: "サイズ固定保持時間 (Linux / Wayland)" },
  "app.database.integration_schedule_cron": {
    label: "ローカル統合スケジュール (Cron)",
    description:
      'ローカル Avro ファイルを結合する 6 フィールド Cron 式（"秒 分 時 日 月 曜日"、例: "0 0 * * * *"）。',
  },
  "app.database.local.integration_batch_size": {
    label: "ローカル統合バッチサイズ",
    description: "1 回の結合バッチでまとめるローカル Avro ファイル数（1〜10000）。",
  },
  "app.asset_sync.scan_interval_seconds": { label: "アセットスキャン間隔" },
  "app.asset_sync.asset_skip_extensions": { label: "送信除外拡張子" },
  "app.asset_sync.retry.max_attempts": { label: "最大リトライ回数" },
  "app.asset_sync.retry.ttl_seconds": { label: "未送信データ保持期限 (TTL)" },
  "app.asset_sync.retry.interval_seconds": { label: "リトライ基本間隔" },
  "app.asset_sync.retry.auth_backoff_seconds": { label: "認証失敗時の待機時間" },
  "app.asset_sync.retry.item_interval_seconds": { label: "項目間リトライ待機時間" },
  "app.map_cell_labels.bundle_url": { label: "海域セルラベル取得 URL" },
  "app.database.r2.upload_endpoint": { label: "戦闘データ提出エンドポイント" },
  "app.database.r2.master_data_upload_endpoint": { label: "マスタデータ提出エンドポイント" },
  "app.asset_sync.asset_upload_endpoint": { label: "アセット同期エンドポイント" },
  "app.asset_sync.fleet_snapshot_endpoint": { label: "艦隊スナップショットエンドポイント" },
  "app.asset_sync.kc_period_endpoint": { label: "期間タグ取得エンドポイント" },
  "app.asset_sync.asset_existing_keys_endpoint": { label: "既存アセットキー取得エンドポイント" },
  "app.quest_tree_sender.ingest_endpoint": { label: "任務ツリー送信エンドポイント" },
  "app.ship_growth_sender.ingest_endpoint": { label: "艦の成長送信エンドポイント" },
  "app.soku_speed_sender.ingest_endpoint": { label: "艦隊速力送信エンドポイント" },
  "app.remodel_sender.ingest_endpoint": { label: "改修データ送信エンドポイント" },
  "app.auth.anonymous_sync_v2_register_endpoint": { label: "匿名同期 端末登録エンドポイント" },
  "app.auth.anonymous_sync_v2_challenge_endpoint": { label: "匿名同期 チャレンジエンドポイント" },
  "app.auth.anonymous_sync_v2_refresh_endpoint": { label: "匿名同期 更新エンドポイント" },
  "app.auth.anonymous_sync_v2_complete_endpoint": { label: "匿名同期 完了エンドポイント" },
};

const JA_OPTION_LABELS: Record<string, Record<string, string>> = {
  "app.language.locale": {
    auto: "OSに合わせる（自動）",
    ja: "日本語",
    en: "English",
  },
  "app.theme.theme": {
    light: "ライト",
    dark: "ダーク",
  },
  "app.kc_window.window_mode": {
    separate: "分離ウィンドウ",
    combined: "一体型ウィンドウ",
  },
  "app.kc_window.dock_position": {
    right: "右",
    bottom: "下",
    left: "左",
    top: "上",
    auto: "自動（レスポンシブ）",
  },
};

const JA_SENDER_TEXT: Record<string, { label: string; description: string }> = {
  quest_tree_sender: {
    label: "任務ツリー（実験的）",
    description: "任務の開放遷移と前提条件を記録します。",
  },
  ship_growth_sender: {
    label: "艦の成長",
    description: "艦の経験値と素ステータス成長の観測値を記録します。",
  },
  soku_speed_sender: {
    label: "艦隊速力",
    description: "出撃時に観測された艦隊速力の組み合わせを記録します。",
  },
  remodel_sender: {
    label: "改修ツリー（実験的）",
    description: "装備改修レシピと消費資材の観測値を記録します。",
  },
};

export function getLocalizedSectionTitle(
  section: ConfigSectionSpec,
  locale: ResolvedLocale,
): string {
  if (locale === "ja") {
    return JA_SECTION_TEXT[section.id]?.title ?? section.title;
  }
  return section.title;
}

export function getLocalizedSectionDescription(
  section: ConfigSectionSpec,
  locale: ResolvedLocale,
): string | undefined {
  if (locale === "ja") {
    return JA_SECTION_TEXT[section.id]?.description ?? section.description;
  }
  return section.description;
}

export function getLocalizedFieldLabel(
  field: ConfigFieldSpec,
  locale: ResolvedLocale,
): string {
  if (locale === "ja") {
    return JA_FIELD_TEXT[field.key]?.label ?? field.label;
  }
  return field.label;
}

export function getLocalizedFieldDescription(
  field: ConfigFieldSpec,
  locale: ResolvedLocale,
): string {
  if (locale === "ja") {
    return JA_FIELD_TEXT[field.key]?.description ?? field.description;
  }
  return field.description;
}

export function getLocalizedOptionLabel(
  fieldKey: string,
  option: ConfigSelectOption,
  locale: ResolvedLocale,
): string {
  if (locale === "ja") {
    return JA_OPTION_LABELS[fieldKey]?.[option.value] ?? option.label;
  }
  return option.label;
}

export function getLocalizedSenderLabel(
  sender: DataSenderSpec,
  locale: ResolvedLocale,
): string {
  if (locale === "ja") {
    return JA_SENDER_TEXT[sender.id]?.label ?? sender.label;
  }
  return sender.label;
}

export function getLocalizedSenderDescription(
  sender: DataSenderSpec,
  locale: ResolvedLocale,
): string {
  if (locale === "ja") {
    return JA_SENDER_TEXT[sender.id]?.description ?? sender.description;
  }
  return sender.description;
}

export function getLocalizedKeyLabelByLocale(
  key: string,
  fallbackEnglishLabel: string,
  locale: ResolvedLocale,
): string {
  if (locale !== "ja") return fallbackEnglishLabel;
  if (JA_FIELD_TEXT[key]?.label) return JA_FIELD_TEXT[key].label;
  if (key.endsWith(".enable")) {
    const id = key.split(".")[1];
    if (id && JA_SENDER_TEXT[id]) {
      return `${JA_SENDER_TEXT[id].label}（クラウド送信）`;
    }
  }
  if (key.endsWith(".allow_data_to_local")) {
    const id = key.split(".")[1];
    if (id && JA_SENDER_TEXT[id]) {
      return `${JA_SENDER_TEXT[id].label}（ローカル JSONL）`;
    }
  }
  return fallbackEnglishLabel;
}

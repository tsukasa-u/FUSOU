import type { TranslationKey } from "./en";

// NOTE: DESIGN.md 用語規約に従い、艦を表す表現には必ず「艦」を使用し、別称は使用しないこと。
export const ja: Record<TranslationKey, string> = {
  // Common
  "common.on": "オン",
  "common.off": "オフ",
  "common.disabled": "無効",
  "common.cancel": "キャンセル",
  "common.close": "閉じる",
  "common.save": "保存",
  "common.saving": "保存中...",
  "common.discard": "破棄",
  "common.dismiss": "閉じる",
  "common.back": "戻る",
  "common.next": "次へ",
  "common.apply": "適用",
  "common.copy": "コピー",
  "common.copied": "コピーしました",
  "common.browse": "参照",
  "common.load": "読込",
  "common.loading": "読み込み中...",
  "common.refreshing": "更新中...",
  "common.checking": "確認中...",
  "common.restarting": "再起動中...",
  "common.delete": "削除",
  "common.deleting": "削除中...",
  "common.view": "表示",
  "common.modified": "変更あり",
  "common.restart_required": "要再起動",
  "common.applies_immediately": "即時反映",
  "common.available_after_launch": "起動後に利用可能",
  "common.auto": "自動",
  "common.custom": "カスタム",
  "common.recommended": "おすすめ",
  "common.unknown_error": "不明なエラー",
  "common.open_setup_wizard": "セットアップウィザード",

  // Navigation Tabs
  "tabs.start": "起動",
  "tabs.fleet": "艦隊",
  "tabs.ship": "艦一覧",
  "tabs.equip": "装備一覧",
  "tabs.item": "アイテム",
  "tabs.quest": "任務",
  "tabs.uploads": "送信状況",
  "tabs.settings": "設定",
  "tabs.logs": "ログ",
  "tabs.policy": "方針",

  // Titlebar
  "titlebar.capture_screenshot": "スクリーンショットを撮影（ゲーム画面）",
  "titlebar.capturing_screenshot": "スクリーンショット撮影中...",
  "titlebar.capturing": "撮影中...",
  "titlebar.reload_external": "ゲーム画面を再読み込み（Shift+クリック: アプリ再読込）",
  "titlebar.reload_app": "アプリを再読み込み",
  "titlebar.mute_audio": "ミュート",
  "titlebar.unmute_audio": "ミュート解除",
  "titlebar.game_volume": "ゲーム音量",
  "titlebar.switch_dock": "パネル配置を切替（現在: {position}）",
  "titlebar.hide_game_title": "ゲーム画面を隠す（バックグラウンドで継続）",
  "titlebar.show_game_title": "ゲーム画面を表示",
  "titlebar.hide_game": "ゲーム非表示",
  "titlebar.show_game": "ゲーム表示",
  "titlebar.minimize": "最小化",
  "titlebar.maximize": "最大化",
  "titlebar.restore": "元に戻す",
  "titlebar.close": "閉じる",

  // Start Page
  "start.title": "起動オプション",
  "start.subtitle":
    "プロキシ接続と起動するウィンドウを選択して FUSOU を開始します。",
  "start.wizard_button": "かんたん設定ウィザード",
  "start.proxy_section": "プロキシサーバー",
  "start.run_proxy_title": "プロキシサーバーを起動",
  "start.run_proxy_desc":
    "艦これサーバーからの通信レスポンスを観測するローカルプロキシを起動します。",
  "start.already_running": "起動済み",
  "start.state_mismatch": "状態不一致",
  "start.mismatch_title": "プロキシ状態の不一致",
  "start.mismatch_pac_stopped":
    "プロキシサーバーは稼働中ですが、PACサーバーが停止しています。システムトレイから FUSOU を再起動してください。",
  "start.mismatch_proxy_stopped":
    "PACサーバーは稼働中ですが、プロキシサーバーが停止しています。システムトレイから FUSOU を再起動してください。",
  "start.mismatch_generic":
    "状態に問題が発生しました。システムトレイから FUSOU を再起動してください。",
  "start.recheck_status": "状態を再確認",
  "start.kc_server_title": "艦これサーバー（鎮守府）",
  "start.kc_server_desc":
    "接続先サーバーを選択するか、「自動検出」のままにして自動的に検出します。",
  "start.auto_listen": "自動検出",
  "start.windows_section": "アプリケーションウィンドウ",
  "start.open_app_title": "FUSOU ダッシュボードを開く",
  "start.open_app_desc":
    "艦隊・戦闘・装備などの観測データを表示する FUSOU アプリ画面を開きます。",
  "start.open_kc_title": "艦これゲーム画面を開く",
  "start.open_kc_desc": "内蔵 WebView で艦これのゲーム画面を開きます。",
  "start.ready_title": "起動準備完了",
  "start.ready_desc":
    "上記のプロキシとウィンドウ設定を確認し、「開始」をクリックしてください。",
  "start.launch_button": "開始",
  "start.launching": "起動中...",

  // Settings Page
  "settings.title": "設定",
  "settings.subtitle":
    "FUSOU の動作設定、スナップショット同期、認証セッション診断、キャッシュデータ読込を管理します。",
  "settings.wizard_card_title": "セットアップウィザード",
  "settings.wizard_card_desc":
    "言語・データ提出・COND値表示・他OSS連携プロキシなどの基本設定を、テンプレートまたは対話形式で再設定できます。",
  "settings.wizard_open_button": "ウィザードを開く",
  "settings.sync_section": "同期・アプリ操作",
  "settings.manual_snapshot_title": "手動スナップショット同期",
  "settings.manual_snapshot_desc":
    "設定されたサーバーへ艦隊スナップショットを即時同期します。",
  "settings.sync_snapshot_btn": "スナップショット同期",
  "settings.syncing": "同期中...",
  "settings.reload_ui_title": "アプリUIを再読み込み",
  "settings.reload_ui_desc":
    "ゲーム画面に影響を与えずに FUSOU ダッシュボードのみを再読み込みします。",
  "settings.reload_ui_btn": "UI再読み込み",
  "settings.session_section": "セッション・認証",
  "settings.session_health_title": "アップロード認証セッション診断",
  "settings.session_health_desc":
    "キャッシュされている匿名データセットトークンの有無・長さ・有効期限を確認します。",
  "settings.check_session_btn": "セッションを確認",
  "settings.session_label": "セッション",
  "settings.session_present": "あり",
  "settings.session_missing": "なし",
  "settings.status_label": "状態",
  "settings.status_ok": "正常",
  "settings.status_invalid": "無効 / 破損",
  "settings.dataset_token_label": "データセットトークン",
  "settings.expires_label": "有効期限",
  "settings.clear_session_title": "ローカルセッションをクリア",
  "settings.clear_session_desc":
    "この端末にキャッシュされたアップロード用トークンを削除し、次回ログイン時に匿名認証を再実行します。",
  "settings.force_sign_out_btn": "ローカルサインアウト",
  "settings.signing_out": "処理中...",
  "settings.confirm_sign_out_title": "ローカルサインアウトの確認",
  "settings.confirm_sign_out_desc":
    "この端末のアップロード用トークンを削除します。次回のゲームログイン時に自動で再発行されます。",
  "settings.confirm_sign_out_btn": "削除を実行",
  "settings.web_link_title": "FUSOU-WEB アカウント連携",
  "settings.web_link_desc":
    "使い捨て連携コード（有効期限 5 分）を発行し、ブラウザで FUSOU-WEB を開いてアカウントと関連付けます。",
  "settings.web_link_open_btn": "FUSOU-WEB を開く",
  "settings.web_link_copy_btn": "連携コードをコピー",
  "settings.web_linking": "発行中...",
  "settings.cached_data_section": "キャッシュ済みゲームデータ",
  "settings.load_all_title": "キャッシュデータを一括読込",
  "settings.load_all_desc":
    "ゲームサーバーへ通信せず、ローカルに保存されたマスタ・提督レスポンスデータを依存順に復元します。",
  "settings.load_all_btn": "すべて読み込む",
  "settings.individual_loaders": "個別データセット読込",

  // Config Editor
  "config.file_label": "設定ファイル",
  "config.open_file": "configs.toml を開く",
  "config.reset_defaults": "デフォルトに戻す",
  "config.load_error_title": "設定の読み込みに失敗しました",
  "config.save_error_title": "設定を保存できませんでした",
  "config.pending_restart_title": "再起動待ちの変更があります",
  "config.pending_restart_desc":
    "保存済みの変更（{keys}）は FUSOU を再起動した後に反映されます。",
  "config.restart_failed_title": "再起動に失敗しました",
  "config.restart_now": "今すぐ再起動",
  "config.ui_display_section": "UI 表示・レイアウト",
  "config.advanced_section": "高度な設定",
  "config.modified_count": "{count} 件変更",
  "config.unsaved_one": "1 件の未保存の変更",
  "config.unsaved_other": "{count} 件の未保存の変更",
  "config.restart_required_count": "要再起動 ({count})",
  "config.fix_validation": "保存前に入力エラーを修正してください。",
  "config.save_hint": "保存すると変更内容が configs.toml に書き込まれます。",
  "config.save_changes": "変更を保存",
  "config.senders_title": "各種検証・統計データ送信",
  "config.senders_desc":
    "各観測データを FUSOU-WEB へ送信するか、ローカルの JSON Lines (.jsonl) ファイルに保存するかを設定します。",
  "config.senders_auth_note":
    "クラウド送信を行うには「認証とクラウド同期を有効化」をオンにする必要があります。",
  "config.sender_upload": "クラウド送信",
  "config.sender_local_jsonl": "ローカル JSONL",
  "config.server_auto_listen": "自動検出（自動で判定）",
  "config.server_custom": "カスタムホスト名 / IP...",
  "config.value_required": "値を入力してください。",
  "config.desktop_required_restart":
    "再起動はデスクトップアプリ実行時のみ利用できます。",

  // Restart Modal
  "restart.title": "変更を反映するには再起動が必要です",
  "restart.desc":
    "設定は configs.toml に保存されました。今すぐ FUSOU を再起動して反映するか、「後で再起動」を選んで次回起動時に反映できます。",
  "restart.waiting_list": "再起動で反映される項目 ({count})",
  "restart.note":
    "再起動するとゲーム画面を閉じ、ローカルプロキシを安全に終了してから FUSOU を再起動します。",
  "restart.later": "後で再起動",
  "restart.now": "今すぐ再起動",

  // Uploads / Data Collection Status
  "uploads.title": "送信状況",
  "uploads.subtitle":
    "未送信データの再試行キューおよびローカル重複送信抑止キーを確認します。",
  "uploads.pending_section": "未送信データ",
  "uploads.pending_title": "未送信データの再試行",
  "uploads.pending_desc":
    "次回起動や定期間隔を待たずに未送信データを即時再試行します。個別項目の再試行・削除も行えます。",
  "uploads.refresh_status": "状態を更新",
  "uploads.retry_now_btn": "今すぐ再試行",
  "uploads.run_retry": "再試行を実行",
  "uploads.retrying": "再試行中...",
  "uploads.suppression_section": "重複送信抑止",
  "uploads.refresh_suppression": "抑止状態を更新",

  // Policy Panel
  "policy.back_to_app": "アプリに戻る",
  "policy.title": "通信保全基準",
  "policy.subtitle": "Communication Integrity Policy",
  "policy.principles_heading": "設計方針",
  "policy.intro":
    "FUSOU APP はゲーム通信を観測して情報を表示するツールです。以下は本ツールの設計方針であり、運用上の指針として公開しています。",
  "policy.item_1": "通信を観測専用で扱う設計です",
  "policy.item_2": "通信内容を改変しない設計です",
  "policy.item_3": "ゲームサーバーへ追加通信を行わない設計です",
  "policy.item_4": "チート・マクロ機能を含まない設計です",
  "policy.item_5": "パケット改変・スプーフィングを行わない設計です",
  "policy.contact_heading": "お問い合わせ",
  "policy.contact_desc":
    "バグ報告・機能要望・利用方針に関するお問い合わせは以下から受け付けています。",
  "policy.copyright_heading": "著作権について",
  "policy.copyright_desc":
    "本ツールで使用する画像・データは著作権法第32条に基づき引用しています。著作権は各権利者に帰属します。",

  // Update Page
  "update.title": "アップデート",
  "update.subtitle":
    "最新リリースの確認、更新内容の閲覧、自動アップデートを行います。",
  "update.check_btn": "アップデートを確認",
  "update.checking_title": "アップデートを確認中",
  "update.checking_desc": "リリースサーバーから最新バージョンを取得しています...",
  "update.error_title": "アップデートエラー",
  "update.error_hint":
    "再度確認するか、GitHub Releases から手動でインストールしてください。",
  "update.open_releases": "GitHub Releases を開く",
  "update.view_releases": "GitHub Releases を見る",
  "update.installed_title": "インストール完了",
  "update.installed_desc":
    "アップデートが完了しました。新しいバージョンを反映するため FUSOU を再起動してください。",
  "update.restart_btn": "アプリを再起動",
  "update.available_title": "新しいバージョンがあります",
  "update.available_desc":
    "FUSOU v{version} をダウンロードしてインストールできます。",
  "update.current_version": "現在のバージョン",
  "update.available_version": "最新バージョン",
  "update.release_date": "公開日",
  "update.not_specified": "未設定",
  "update.release_notes": "リリースノート",
  "update.downloading": "アップデートをダウンロード・インストール中...",
  "update.auto_restart_note": "インストール完了後、アプリは自動的に再起動します。",
  "update.auto_btn": "自動でアップデート",
  "update.browser_preview_title": "ブラウザプレビューモード",
  "update.browser_preview_desc":
    "自動アップデート確認はデスクトップアプリ版で動作します。GitHub でリリース一覧を確認できます。",
  "update.up_to_date_title": "最新バージョンです",
  "update.up_to_date_desc": "現在お使いの FUSOU は最新バージョンです。",
  "update.back_to_launch": "起動画面に戻る",

  // Not Found Page
  "not_found.title": "ページが見つかりません",
  "not_found.desc": "指定されたページは存在しません。",
  "not_found.back": "起動画面へ戻る",

  // Setup Wizard
  "wizard.header_title": "FUSOU かんたん設定ウィザード",
  "wizard.header_subtitle": "必要最低限の設定を数ステップで完了できます",
  "wizard.banner.first_install":
    "FUSOU へようこそ！利用開始に必要な基本設定をかんたんに決めましょう。",
  "wizard.banner.wizard_introduced":
    "既存の設定ファイル（configs.toml）を読み込みました。現在の設定を引き継ぎながら言語やおすすめ設定を確認できます。",
  "wizard.banner.major_update":
    "重要な設定項目が更新されました。既存の設定は保持されたまま、新しい項目を確認できます。",
  "wizard.banner.manual":
    "現在の設定内容を読み込んでいます。テンプレート選択または対話形式で変更できます。",
  "wizard.step.language": "言語",
  "wizard.step.mode": "テンプレート",
  "wizard.step.data": "データ",
  "wizard.step.display": "表示",
  "wizard.step.proxy": "プロキシ",
  "wizard.step.review": "確認",

  // Wizard Step 1: Language & Theme
  "wizard.lang.title": "言語設定 / Display Language",
  "wizard.lang.desc": "表示言語を選択してください。選択するとすぐに画面に反映されます。",
  "wizard.lang.ja": "日本語",
  "wizard.lang.ja_desc": "メニュー・設定画面・艦隊情報をすべて日本語で表示します。",
  "wizard.lang.en": "English",
  "wizard.lang.en_desc": "Display all menus, settings, and fleet data in English.",
  "wizard.lang.auto": "OSの言語に合わせる（自動）",
  "wizard.lang.auto_desc": "お使いのOSの言語設定に合わせて自動で切り替えます。",
  "wizard.theme.title": "カラーテーマ",
  "wizard.theme.light": "ライト",
  "wizard.theme.dark": "ダーク",

  // Wizard Step 2: Mode / Preset Selection
  "wizard.mode.title": "設定方法・テンプレートの選択",
  "wizard.mode.desc":
    "用途に合ったテンプレートを選ぶだけでかんたんに設定できます。項目ごとに細かく決めることも可能です。",
  "wizard.mode.current_badge": "現在の設定に一致",
  "wizard.mode.changes_badge": "現在から {count} 件変更",
  "wizard.mode.no_changes_badge": "現在から変更なし",
  "wizard.mode.keep_current_title": "現在の設定を引き継いで個別に調整",
  "wizard.mode.keep_current_desc":
    "既存の configs.toml の値をそのままベースにして、対話形式で必要な項目だけを変更します。",
  "wizard.mode.apply_template_btn": "この内容で確認へ進む",
  "wizard.mode.customize_btn": "対話形式で細かく設定する",

  // Wizard Presets
  "wizard.preset.recommended.title": "おすすめ（クラウド協力・標準表示）",
  "wizard.preset.recommended.desc":
    "匿名の戦闘・アセット・検証データを FUSOU プロジェクトへ提供しつつ、COND値を含めて標準表示します。",
  "wizard.preset.local_only.title": "ローカル保存のみ（外部送信なし）",
  "wizard.preset.local_only.desc":
    "外部サーバーへの送信は一切行わず、戦闘データや JSONL ログを自分のPC内だけに保存します。",
  "wizard.preset.viewer_only.title": "閲覧専用（最小構成・控えめ表示）",
  "wizard.preset.viewer_only.desc":
    "外部送信・ローカル保存ともにオフ。COND数値も非表示にしてシンプルに閲覧します。",
  "wizard.preset.oss_companion.title": "他OSS併用（プロキシポート固定）",
  "wizard.preset.oss_companion.desc":
    "他のOSSツールから上流プロキシとして接続しやすいよう、プロキシポートを固定（初期値 3128）にします。",

  // Wizard Step 3: Data Consent & Storage
  "wizard.data.title": "データ提出の同意と保存先の選択",
  "wizard.data.desc":
    "匿名データのクラウド提供に同意するかどうか、およびどのデータを提出・ローカル保存するかを選択します。",
  "wizard.data.consent_title": "匿名データのクラウド提出に同意しますか？",
  "wizard.data.consent_desc":
    "FUSOU はゲーム通信を観測専用で扱い、パスワードや認証情報の送信・通信改変は一切行いません。",
  "wizard.data.consent_yes": "同意する（匿名クラウド同期を有効化）",
  "wizard.data.consent_no": "同意しない（外部へ送信しない）",
  "wizard.data.cloud_section": "クラウドへ提出するデータ",
  "wizard.data.cloud_disabled_note":
    "クラウド提出がオフになっています。提出データを選ぶには上で「同意する」を選択してください。",
  "wizard.data.cloud_select_all": "すべて選択",
  "wizard.data.cloud_clear_all": "すべて解除",
  "wizard.data.cloud_battle": "戦闘・母港データベース共有（R2）",
  "wizard.data.cloud_battle_desc":
    "出撃・戦闘ログおよびマスタデータを共有データベースへ提出します。",
  "wizard.data.cloud_assets": "ゲームアセット同期",
  "wizard.data.cloud_assets_desc":
    "キャッシュされたゲーム画像・メタデータを同期します（JS・音声は除外）。",
  "wizard.data.cloud_quest": "任務ツリー観測データ（実験的）",
  "wizard.data.cloud_ship_growth": "艦の成長・パラメータ観測データ",
  "wizard.data.cloud_soku": "艦隊速力観測データ",
  "wizard.data.cloud_remodel": "改修レシピ観測データ（実験的）",
  "wizard.data.local_section": "ローカル保存（自分のPCに保存）",
  "wizard.data.local_db": "戦闘・母港データをローカルに保存",
  "wizard.data.local_db_desc":
    "戦闘・マスタテーブルを自分のPC内の保存先フォルダへ書き出します。",
  "wizard.data.local_jsonl": "各種観測ログをローカル保存（.jsonl）",
  "wizard.data.local_jsonl_desc":
    "任務・艦の成長・速力・改修の観測データをローカルの JSONL ファイルに保存します。",
  "wizard.data.local_jsonl_details": "ローカル JSONL の個別設定",

  // Wizard Step 4: Extended Info Display & Window Mode
  "wizard.display.title": "詳細情報の表示・ウィンドウ設定",
  "wizard.display.desc":
    "COND値など他のOSSツールでも確認できる詳細情報の表示有無と、ウィンドウ構成を選びます。",
  "wizard.display.cond_title": "COND値（疲労度数値）の表示",
  "wizard.display.cond_desc":
    "他のOSSと同様に艦の疲労度（COND）の数値を表示するか、アイコンのみ表示（数値は「--」）にするか選択します。",
  "wizard.display.cond_on": "COND数値を表示する（例: 49 / 85）",
  "wizard.display.cond_off": "COND数値を隠す（アイコンのみ、「--」表示）",
  "wizard.display.window_title": "ウィンドウ表示モード",
  "wizard.display.window_desc":
    "FUSOU とゲーム画面を別々のウィンドウにするか、1つのウィンドウに統合するか選択します。",
  "wizard.display.window_separate": "分離ウィンドウ",
  "wizard.display.window_separate_desc":
    "FUSOU ダッシュボードとゲーム画面を独立したウィンドウで開きます。",
  "wizard.display.window_combined": "一体型ウィンドウ",
  "wizard.display.window_combined_desc":
    "1つのウィンドウ内にゲーム画面と FUSOU パネルを並べて表示します。",

  // Wizard Step 5: External OSS Proxy Fixed Port
  "wizard.proxy.title": "他OSS利用時のプロキシ設定固定",
  "wizard.proxy.desc":
    "FUSOU 単体で使う場合は自動のままで問題ありません。他のOSSツールと併用する場合はポートを固定できます。",
  "wizard.proxy.auto_title": "自動割り当て（FUSOU 単体利用向け・推奨）",
  "wizard.proxy.auto_desc":
    "起動ごとに空いているポートを自動で選びます（proxy_server_port = 0）。",
  "wizard.proxy.fixed_title": "ポートを固定する（他のOSSツールと併用する場合）",
  "wizard.proxy.fixed_desc":
    "ローカルプロキシの待受ポートを固定値にします。",
  "wizard.proxy.upstream_explanation":
    "ここで指定したポート番号は、七四式電子観測儀・ElectronicObserver・poi など他のOSSツール側で「上流プロキシ（Upstream Proxy）」として設定する値になります。固定しておくと、FUSOU を再起動するたびに他ツール側のプロキシ設定を書き換える必要がなくなります。",
  "wizard.proxy.port_label": "プロキシサーバーポート（1024〜65535 推奨）",
  "wizard.proxy.preview_label": "他OSSツールの上流プロキシ設定値",
  "wizard.proxy.pac_advanced": "詳細: PACサーバーポート固定（任意）",
  "wizard.proxy.pac_port_label": "PACサーバーポート（0 = 自動）",
  "wizard.proxy.pac_port_desc":
    "通常は 0（自動）のままで問題ありません。他ツールから proxy.pac の URL を直接参照する場合のみ固定してください。",

  // Wizard Step 6: Review & Apply
  "wizard.review.title": "設定内容の確認と適用",
  "wizard.review.desc":
    "configs.toml に反映される変更内容を確認してください。ここに記載のない既存設定は変更されません。",
  "wizard.review.no_changes":
    "現在の設定からの変更はありません。「完了」を押してウィザードを閉じます。",
  "wizard.review.before": "変更前",
  "wizard.review.after": "変更後",
  "wizard.review.restart_warning":
    "{count} 件の設定は FUSOU の再起動後に反映されます。",
  "wizard.review.finish_btn": "保存して完了",
  "wizard.review.skip_btn": "スキップ（次回から表示しない）",
  "wizard.review.later_btn": "あとで設定する（次回再表示）",
  "wizard.done.title": "設定が完了しました",
  "wizard.done.restart_desc":
    "設定を保存しました。データ同期・プロキシ・ウィンドウモード等の変更を反映するには再起動してください。",
  "wizard.done.restart_later": "後で再起動して閉じる",

  // Game Viewers
  "materials.title": "資材",
  "materials.empty": "資材データを読込中... または資材が空です",
  "fleet.title": "艦隊",
  "fleet.all_hidden": "UI設定によりすべての艦隊が非表示になっています。",
  "fleet.loading": "艦隊データを読込中...",
  "fleet.first": "第1艦隊",
  "fleet.second": "第2艦隊",
  "fleet.third": "第3艦隊",
  "fleet.fourth": "第4艦隊",
  "ndock.title": "入渠ドック",
  "ndock.loading": "入渠データを読込中...",
  "ndock.empty_slot": "空き",
  "airbase.title": "基地航空隊",
  "airbase.loading": "基地航空隊データを読込中...",
  "items.title": "アイテム",
  "items.normal": "通常アイテム",
  "items.special": "特別アイテム",
  "items.purchased": "購入済みアイテム",
  "items.resources": "資源",
  "items.furniture": "家具屋さん",
  "items.search_placeholder": "アイテムを検索...",
  "quests.title": "任務",
  "quests.accepted": "遂行中",
  "quests.available": "未受注",
  "quests.completed": "達成済み",
  "quests.search_placeholder": "任務を検索...",
  "battles.title": "戦闘",
  "battles.loading": "戦闘データを待機中...",
  "spec.ship_list": "艦一覧",
  "spec.equip_list": "装備一覧",
  "spec.ship_table_title": "艦船諸元表",
  "spec.equip_table_title": "装備諸元表",
  "spec.select_properties": "表示項目",
  "spec.visible_columns": "表示列",
  "spec.categorized": "種別タブ表示",
  "spec.filtered": "絞込中",
  "spec.done": "完了",
  "spec.reset_filter": "フィルターをリセット",
  "spec.clear_all": "すべて解除",
  "spec.show_all": "すべて表示",
  "spec.hide_all": "すべて非表示",
  "spec.or": "または",
  "spec.input_number": "数値を入力してください",
  "spec.min": "最小",
  "spec.max": "最大",
  "spec.eq": "一致",
  "spec.sort": "ソート",
  "spec.reset_sort": "ソートをリセット",
  "spec.order": "並び順",
  "spec.asc": "昇順",
  "spec.desc": "降順",
  "spec.sort_parameters": "ソート項目",
  "spec.sort_default": "デフォルト",
  "spec.sort_column": "この項目でソート",
  "spec.search_name": "名前で検索",
  "spec.search": "検索",
  "spec.clear_search": "検索をクリア",
  "spec.locked": "ロック済み",
  "spec.none": "なし",
  "spec.speed.slow": "低速",
  "spec.speed.fast": "高速",
  "spec.speed.fast_plus": "高速+",
  "spec.speed.fastest": "最速",
  "spec.range.short": "短",
  "spec.range.medium": "中",
  "spec.range.long": "長",
  "spec.range.very_long": "超長",
  "spec.prop.ship_name": "艦名",
  "spec.prop.equip_name": "装備名",
  "spec.prop.ship_type": "艦種",
  "spec.prop.equip_type": "装備種別",
  "spec.prop.level": "練度",
  "spec.prop.equip_level": "改修",
  "spec.prop.durability": "耐久",
  "spec.prop.firepower": "火力",
  "spec.prop.torpedo": "雷装",
  "spec.prop.anti_air": "対空",
  "spec.prop.speed": "速力",
  "spec.prop.armor": "装甲",
  "spec.prop.evasion": "回避",
  "spec.prop.anti_submarine": "対潜",
  "spec.prop.luck": "運",
  "spec.prop.aircraft": "搭載",
  "spec.prop.recon": "索敵",
  "spec.prop.range": "射程",
  "spec.prop.proficiency": "熟練度",
  "spec.prop.bomb": "爆装",
  "spec.prop.anti_bomber": "対爆",
  "spec.prop.interception": "迎撃",
  "spec.prop.distance": "半径",
  "logs.search_placeholder": "ログを絞り込み...",
  "logs.clear": "クリア",
  "logs.auto_scroll": "自動スクロール",
  "logs.live": "ライブ",
  "logs.paused": "一時停止",
};

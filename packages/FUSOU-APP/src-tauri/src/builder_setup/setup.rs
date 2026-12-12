#[cfg(dev)]
use std::{env, path::PathBuf};
use std::{fs, sync::Mutex, time};

use tauri::{
    menu::{CheckMenuItemBuilder, IconMenuItemBuilder, MenuBuilder, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::mpsc;

use crate::{
    builder_setup::{
        bidirectional_channel::{
            get_pac_bidirectional_channel, get_proxy_bidirectional_channel,
            get_response_parse_bidirectional_channel,
            get_scheduler_integrate_bidirectional_channel,
        },
        cli, logger, tray_icons,
    },
    cmd::{native_cmd, tauri_cmd},
    i18n::tr,
    integration::discord,
    notify, scheduler,
    storage::integrate,
    util::{get_DEFAULT_CONFIG_PATH, get_ROAMING_DIR, try_anonymous_auth},
    window::external,
};
use proxy_https::bidirectional_channel::request_shutdown;

use fusou_auth::{AuthManager, FileStorage};
use fusou_upload::{PendingStore, UploadRetryService};
use std::sync::Arc;

#[cfg(any(not(dev), check_release))]
use crate::builder_setup::updater::setup_updater;

use crate::RESOURCES_DIR;
use crate::ROAMING_DIR;

#[derive(Clone, Copy, Debug)]
enum ShutdownSignal {
    Exit,
    Restart,
}

#[derive(Clone)]
pub struct AppShutdownController {
    tx: mpsc::Sender<ShutdownSignal>,
}

impl AppShutdownController {
    pub fn request_restart(&self, app: &tauri::AppHandle) {
        crate::window::host::hide_all_windows_for_shutdown(app);

        native_cmd::remove_pac(app);
        discord::close();

        let shutdown_tx_clone = self.tx.clone();
        tauri::async_runtime::spawn(async move {
            let _ = shutdown_tx_clone.send(ShutdownSignal::Restart).await;
        });
    }
}

fn setup_deep_link(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
    app.deep_link().register_all()?;

    app.deep_link().on_open_url(|event| {
        tracing::info!(
            "deep-link event received (url_count={})",
            event.urls().len()
        );
    });
    Ok(())
}

#[allow(clippy::unnecessary_wraps)] // Returns Err on release builds when resource/app_data dir lookup fails
pub fn set_paths(
    #[allow(unused_variables)] app: &tauri::App,
) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(dev)]
    let _ = RESOURCES_DIR.set(Mutex::new(PathBuf::from(format!(
        "{}/resources",
        env!("CARGO_MANIFEST_DIR")
    ))));

    #[cfg(any(not(dev), check_release))]
    match app.path().resource_dir() {
        Ok(path) => {
            let _ = RESOURCES_DIR.set(Mutex::new(path.join("resources")));
        }
        Err(e) => {
            tracing::error!("Failed to get resource_dir: {}", e);
            return Err(e.into());
        }
    }

    #[cfg(dev)]
    let _ = ROAMING_DIR.set(Mutex::new(PathBuf::from(format!(
        "{}/roaming",
        env!("CARGO_MANIFEST_DIR")
    ))));

    #[cfg(any(not(dev), check_release))]
    match app.path().app_data_dir() {
        Ok(path) => {
            let _ = ROAMING_DIR.set(Mutex::new(path));
        }
        Err(e) => {
            tracing::error!("Failed to get app_data_dir: {}", e);
            return Err(e.into());
        }
    }
    Ok(())
}

fn configure_autostart(app: &tauri::App, autostart_allowed: bool) {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if autostart_allowed {
            if let Err(e) = ensure_autostart_initialized(app) {
                tracing::warn!("Failed to initialize autostart entry: {}", e);
            }
        } else {
            tracing::info!("Autostart disabled via config; skipping initialization");
            if let Err(e) = app.autolaunch().disable() {
                tracing::debug!("Failed to disable autostart entry: {}", e);
            }
        }
    }
}

const MAIN_TRAY_ID: &str = "fusou-main-tray";
static WEB_LINK_IN_PROGRESS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

struct AtomicFlagResetGuard(&'static std::sync::atomic::AtomicBool);

impl Drop for AtomicFlagResetGuard {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

struct TrayMenuHandles {
    restart: tauri::menu::IconMenuItem<tauri::Wry>,
    quit: tauri::menu::IconMenuItem<tauri::Wry>,
    launch_at_startup: Option<tauri::menu::CheckMenuItem<tauri::Wry>>,
}

fn build_tray_menu(
    app: &tauri::AppHandle,
    autostart_allowed: bool,
) -> Result<(tauri::menu::Menu<tauri::Wry>, TrayMenuHandles), Box<dyn std::error::Error>> {
    let danger_ope_sub_menu_title = IconMenuItemBuilder::with_id(
        "danger-title".to_string(),
        tr("危険な操作", "Danger Zone"),
    )
    .icon(tray_icons::warning())
    .enabled(false)
    .build(app)?;
    let proxy_serve_shutdown = IconMenuItemBuilder::with_id(
        "proxy-serve-shutdown".to_string(),
        tr("プロキシサーバーを停止", "Shutdown Proxy Server"),
    )
    .icon(tray_icons::stop())
    .build(app)?;
    let pac_server_shutdown = IconMenuItemBuilder::with_id(
        "pac-serve-shutdown".to_string(),
        tr("PACサーバーを停止", "Shutdown PAC Server"),
    )
    .icon(tray_icons::stop())
    .build(app)?;
    let delete_registry = IconMenuItemBuilder::with_id(
        "delete-registry".to_string(),
        tr("プロキシ設定を削除", "Delete Registry"),
    )
    .icon(tray_icons::trash())
    .build(app)?;

    #[cfg(dev)]
    let open_debug_window = IconMenuItemBuilder::with_id(
        "open-debug-window".to_string(),
        tr("デバッグウィンドウを開く", "Open Debug Window"),
    )
    .icon(tray_icons::debug_bug())
    .build(app)?;

    let quit = IconMenuItemBuilder::with_id("quit".to_string(), tr("終了", "Quit"))
        .icon(tray_icons::power())
        .build(app)?;
    let restart = IconMenuItemBuilder::with_id("restart".to_string(), tr("再起動", "Restart"))
        .icon(tray_icons::restart())
        .build(app)?;
    let mut title_builder =
        IconMenuItemBuilder::with_id("title".to_string(), "FUSOU").enabled(false);
    if let Some(app_icon) = app.default_window_icon() {
        title_builder = title_builder.icon(app_icon.clone());
    }
    let title = title_builder.build(app)?;
    let external_open_close = IconMenuItemBuilder::with_id(
        "external-open/close".to_string(),
        tr("ゲーム画面を開く", "Open WebView"),
    )
    .icon(tray_icons::game_monitor())
    .build(app)?;
    let main_open_close = IconMenuItemBuilder::with_id(
        "main-open/close".to_string(),
        tr("メインウィンドウを表示/非表示", "Open Main Window"),
    )
    .icon(tray_icons::window())
    .build(app)?;
    let open_launch_page = IconMenuItemBuilder::with_id(
        "open-launch-page".to_string(),
        tr("起動画面を開く", "Open Launch Page"),
    )
    .icon(tray_icons::launch())
    .build(app)?;
    let open_setup_wizard = IconMenuItemBuilder::with_id(
        "open-setup-wizard".to_string(),
        tr("セットアップウィザードを開く", "Open Setup Wizard"),
    )
    .icon(tray_icons::wizard())
    .build(app)?;
    let link_fusou_web = IconMenuItemBuilder::with_id(
        "link-fusou-web".to_string(),
        tr("FUSOU-WEB とアカウント連携", "Link FUSOU-WEB Account"),
    )
    .icon(tray_icons::link())
    .build(app)?;
    let open_license = IconMenuItemBuilder::with_id(
        "open-license".to_string(),
        tr("ライセンス情報", "License Information"),
    )
    .icon(tray_icons::info())
    .build(app)?;

    let open_configs = IconMenuItemBuilder::with_id(
        "open-configs".to_string(),
        tr("設定ファイルを開く", "Open Configs"),
    )
    .icon(tray_icons::config_file())
    .build(app)?;

    let open_log_file = IconMenuItemBuilder::with_id(
        "open-log-file".to_string(),
        tr("ログファイルを開く", "Open log file"),
    )
    .icon(tray_icons::log_file())
    .build(app)?;

    let external_force_refresh = IconMenuItemBuilder::with_id(
        "external-force-refresh".to_string(),
        tr("ゲーム画面: 強制再描画", "External WebView: Force Repaint"),
    )
    .icon(tray_icons::refresh())
    .build(app)?;

    let external_screenshot = IconMenuItemBuilder::with_id(
        "external-screenshot".to_string(),
        tr("ゲーム画面: スクリーンショット", "External WebView: Screenshot"),
    )
    .icon(tray_icons::camera())
    .build(app)?;

    let sync_snapshot = IconMenuItemBuilder::with_id(
        "sync-snapshot".to_string(),
        tr("スナップショット同期", "Sync snapshot"),
    )
    .icon(tray_icons::sync_cloud())
    .build(app)?;

    let launch_at_startup = if autostart_allowed {
        let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
        Some(
            CheckMenuItemBuilder::with_id(
                "toggle-autostart".to_string(),
                tr("OS起動時に自動起動", "Launch at Startup"),
            )
            .checked(autostart_enabled)
            .build(app)?,
        )
    } else {
        None
    };

    let integrate_local_files = if configs::get_user_configs_for_app()
        .database
        .get_allow_data_to_local()
    {
        Some(
            IconMenuItemBuilder::with_id(
                "integrate-local-files".to_string(),
                tr("ローカルデータファイルを統合", "Compact Local Data Files"),
            )
            .icon(tray_icons::layers())
            .build(app)?,
        )
    } else {
        None
    };

    let check_update = IconMenuItemBuilder::with_id(
        "check-update".to_string(),
        tr("アップデートを確認", "Check Update"),
    )
    .icon(tray_icons::update())
    .build(app)?;

    let check_session_health = IconMenuItemBuilder::with_id(
        "check-session-health".to_string(),
        tr("認証セッションを確認", "Check Session Health"),
    )
    .icon(tray_icons::shield_check())
    .build(app)?;

    let force_local_sign_out = IconMenuItemBuilder::with_id(
        "force-local-sign-out".to_string(),
        tr("ローカルセッションをクリア", "Force Local Sign Out"),
    )
    .icon(tray_icons::sign_out())
    .build(app)?;

    let danger_ope_sub_menu = SubmenuBuilder::new(app, tr("危険な操作", "Danger Zone"))
        .item(&danger_ope_sub_menu_title)
        .separator()
        .item(&proxy_serve_shutdown)
        .item(&pac_server_shutdown)
        .item(&delete_registry);

    #[cfg(dev)]
    let danger_ope_sub_menu = danger_ope_sub_menu.separator().item(&open_debug_window);

    let danger_ope_sub_menu = danger_ope_sub_menu.build()?;

    let advanced_title = IconMenuItemBuilder::with_id(
        "advanced-title".to_string(),
        tr("高度な操作", "Advanced"),
    )
    .icon(tray_icons::sliders())
    .enabled(false)
    .build(app)?;

    let mut advanced_sub_menu = SubmenuBuilder::new(app, tr("高度な操作", "Advanced"))
        .item(&advanced_title)
        .separator();

    if let Some(ref launch_at_startup) = launch_at_startup {
        advanced_sub_menu = advanced_sub_menu.item(launch_at_startup);
    }

    let mut advanced_sub_menu = advanced_sub_menu
        .item(&open_configs)
        .item(&open_log_file)
        .item(&external_force_refresh)
        .item(&external_screenshot)
        .item(&sync_snapshot);

    if let Some(ref integrate_local_files) = integrate_local_files {
        advanced_sub_menu = advanced_sub_menu.item(integrate_local_files);
    }

    let advanced_sub_menu = advanced_sub_menu
        .item(&check_update)
        .item(&check_session_health)
        .item(&force_local_sign_out);

    let advanced_sub_menu = advanced_sub_menu
        .separator()
        .item(&danger_ope_sub_menu)
        .build()?;

    let tray_menu = MenuBuilder::new(app)
        .item(&title)
        .separator()
        .item(&main_open_close)
        .item(&external_open_close)
        .item(&open_launch_page)
        .item(&open_setup_wizard)
        .item(&link_fusou_web)
        .item(&open_license)
        .separator()
        .item(&advanced_sub_menu)
        .separator()
        .item(&restart)
        .item(&quit)
        .build()?;

    Ok((
        tray_menu,
        TrayMenuHandles {
            restart,
            quit,
            launch_at_startup,
        },
    ))
}

pub fn refresh_tray_menu(app: &tauri::AppHandle) {
    let Some(tray) = app.tray_by_id(MAIN_TRAY_ID) else {
        return;
    };
    let autostart_allowed = configs::get_user_configs_for_app()
        .autostart
        .get_enable_autostart();
    match build_tray_menu(app, autostart_allowed) {
        Ok((menu, handles)) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                tracing::warn!(error = %err, "Failed to update system tray menu");
            } else if let Some(state) = app.try_state::<Mutex<TrayMenuHandles>>() {
                *state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = handles;
            }
        }
        Err(err) => {
            tracing::warn!(error = %err, "Failed to rebuild system tray menu");
        }
    }
}

fn setup_tray(
    app: &tauri::App,
    shutdown_tx: mpsc::Sender<ShutdownSignal>,
    autostart_allowed: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let (tray_menu, tray_handles) = build_tray_menu(app.handle(), autostart_allowed)?;
    app.manage(Mutex::new(tray_handles));

    let _system_tray = TrayIconBuilder::with_id(MAIN_TRAY_ID)
        .menu(&tray_menu)
        .tooltip("FUSOU")
        // .icon(tauri::image::Image::new(
        //     include_bytes!("../icons/128x128.png"),
        //     128,
        //     128,
        // ))
        .icon_as_template(false)
        .title("fusou-system-tray")
        .show_menu_on_left_click(true)
        .icon(app.default_window_icon().unwrap().clone())
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                crate::window::host::show_primary_window(app);
            }
        })
        .on_menu_event(move |tray, event| {
                match event.id().as_ref() {
                    #[cfg(dev)]
                    "open-debug-window" => match tray.get_webview_window("debug") {
                        Some(debug_window) => {
                            if let Err(e) = debug_window.show() {
                                tracing::error!("Failed to show debug window: {}", e);
                            }
                        }
                        None => {
                            if let Err(e) = tauri::WebviewWindowBuilder::new(
                                tray.app_handle(),
                                "debug",
                                tauri::WebviewUrl::App("/debug".into()),
                            )
                            .fullscreen(false)
                            .title("fusou-debug")
                            .build()
                            {
                                tracing::error!("Failed to build debug window: {}", e);
                            }
                        }
                    },
                    "proxy-serve-shutdown" => {
                        let app_handle = tray.app_handle().clone();
                        tauri::async_runtime::spawn(async move {
                            let channel = get_proxy_bidirectional_channel().clone_master();
                            match request_shutdown(channel).await {
                                Ok(()) => {
                                    notify::show(
                                        &app_handle,
                                        tr("プロキシサーバー", "Proxy Server"),
                                        tr(
                                            "プロキシサーバーの停止を要求しました。",
                                            "Proxy server shutdown requested.",
                                        ),
                                    );
                                }
                                Err(e) => {
                                    tracing::error!("Failed to shutdown proxy server: {:?}", e);
                                    notify::show(
                                        &app_handle,
                                        tr("プロキシサーバー", "Proxy Server"),
                                        tr(
                                            "プロキシサーバーの停止に失敗しました。",
                                            "Failed to shutdown proxy server.",
                                        ),
                                    );
                                }
                            }
                        });
                    }
                    "pac-serve-shutdown" => {
                        let app_handle = tray.app_handle().clone();
                        tauri::async_runtime::spawn(async move {
                            let channel = get_pac_bidirectional_channel().clone_master();
                            match request_shutdown(channel).await {
                                Ok(()) => {
                                    notify::show(
                                        &app_handle,
                                        tr("PACサーバー", "PAC Server"),
                                        tr(
                                            "PACサーバーの停止を要求しました。",
                                            "PAC server shutdown requested.",
                                        ),
                                    );
                                }
                                Err(e) => {
                                    tracing::error!("Failed to shutdown PAC server: {:?}", e);
                                    notify::show(
                                        &app_handle,
                                        tr("PACサーバー", "PAC Server"),
                                        tr(
                                            "PACサーバーの停止に失敗しました。",
                                            "Failed to shutdown PAC server.",
                                        ),
                                    );
                                }
                            }
                        });
                    }
                    "delete-registry" => {
                        let app_handle = tray.app_handle().clone();
                        native_cmd::remove_pac(&app_handle);
                        notify::show(
                            &app_handle,
                            tr("プロキシ設定", "Proxy Settings"),
                            tr(
                                "PAC設定の削除コマンドを実行しました。",
                                "PAC settings removal command has been executed.",
                            ),
                        );
                    }
                    "restart" => {
                        crate::window::host::hide_all_windows_for_shutdown(tray.app_handle());

                        if let Some(state) = tray.app_handle().try_state::<Mutex<TrayMenuHandles>>()
                        {
                            let handles = state
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            let _ = handles.restart.set_enabled(false);
                            let _ = handles.quit.set_enabled(false);
                        }

                        native_cmd::remove_pac(tray.app_handle());
                        discord::close();

                        let shutdown_tx_clone = shutdown_tx.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = shutdown_tx_clone.send(ShutdownSignal::Restart).await;
                        });
                    }
                    "quit" => {
                        crate::window::host::hide_all_windows_for_shutdown(tray.app_handle());

                        if let Some(state) = tray.app_handle().try_state::<Mutex<TrayMenuHandles>>()
                        {
                            let handles = state
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            let _ = handles.quit.set_enabled(false);
                        }

                        native_cmd::remove_pac(tray.app_handle());

                        discord::close();

                        let shutdown_tx_clone = shutdown_tx.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = shutdown_tx_clone.send(ShutdownSignal::Exit).await;
                        });
                    }
                    "toggle-autostart" => {
                        let launch_at_startup = tray
                            .app_handle()
                            .try_state::<Mutex<TrayMenuHandles>>()
                            .and_then(|state| {
                                state
                                    .lock()
                                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                                    .launch_at_startup
                                    .clone()
                            });
                        if let Some(launch_at_startup) = &launch_at_startup {
                            match launch_at_startup.is_checked() {
                                Ok(true) => {
                                    if let Err(e) = tray.app_handle().autolaunch().disable() {
                                        tracing::error!(
                                            "Failed to disable autostart entry: {}",
                                            e
                                        );
                                    } else if let Err(e) = launch_at_startup.set_checked(false) {
                                        tracing::error!(
                                            "Failed to update autostart menu item: {}",
                                            e
                                        );
                                    }
                                }
                                Ok(false) => {
                                    if let Err(e) = tray.app_handle().autolaunch().enable() {
                                        tracing::error!(
                                            "Failed to enable autostart entry: {}",
                                            e
                                        );
                                    } else if let Err(e) = launch_at_startup.set_checked(true) {
                                        tracing::error!(
                                            "Failed to update autostart menu item: {}",
                                            e
                                        );
                                    }
                                }
                                Err(e) => tracing::error!(
                                    "Unable to read autostart menu state: {}",
                                    e
                                ),
                            }
                        } else {
                            tracing::debug!(
                                "Autostart menu event fired while feature is disabled"
                            );
                        }
                    }
                    "open-license" => {
                        let url = "https://fusou.dev/docs/license/fusou_app";

                        if let Err(e) = tray.app_handle().opener().open_url(url, None::<&str>) {
                            tracing::error!("Failed to open license url: {}", e);
                        }
                    }
                    "open-launch-page" => {
                        crate::window::host::show_primary_window(tray.app_handle());
                        let _ = tray.app_handle().emit_to(
                            "main",
                            crate::events::SET_MAIN_PAGE_LAUNCH,
                            (),
                        );
                    }
                    "open-setup-wizard" => {
                        crate::window::host::restore_and_focus_primary_window(tray.app_handle());
                        let _ = tray.app_handle().emit_to(
                            "main",
                            crate::events::OPEN_SETUP_WIZARD,
                            (),
                        );
                    }
                    "link-fusou-web" => {
                        if WEB_LINK_IN_PROGRESS
                            .compare_exchange(
                                false,
                                true,
                                std::sync::atomic::Ordering::SeqCst,
                                std::sync::atomic::Ordering::SeqCst,
                            )
                            .is_err()
                        {
                            return;
                        }
                        let app_handle = tray.app_handle().clone();
                        let auth_manager = Arc::clone(
                            app_handle
                                .state::<Arc<Mutex<AuthManager<FileStorage>>>>()
                                .inner(),
                        );
                        tauri::async_runtime::spawn(async move {
                            let in_progress_guard = AtomicFlagResetGuard(&WEB_LINK_IN_PROGRESS);
                            let result = tauri_cmd::create_web_link_code_internal(
                                &app_handle,
                                &auth_manager,
                            )
                            .await;
                            drop(in_progress_guard);
                            match result {
                                Ok(res) => {
                                    if let Err(err) =
                                        app_handle.opener().open_url(&res.signin_url, None::<&str>)
                                    {
                                        notify::show(
                                            &app_handle,
                                            tr("FUSOU-WEB 連携エラー", "FUSOU-WEB Link Error"),
                                            &format!(
                                                "{}{err}",
                                                tr(
                                                    "ブラウザを開けませんでした: ",
                                                    "Failed to open browser: ",
                                                )
                                            ),
                                        );
                                    }
                                }
                                Err(err) => {
                                    notify::show(
                                        &app_handle,
                                        tr("FUSOU-WEB 連携エラー", "FUSOU-WEB Link Error"),
                                        &err,
                                    );
                                }
                            }
                        });
                    }
                    "open-configs" => {
                        let config_path = get_ROAMING_DIR().join("user").join("configs.toml");
                        let path_str = config_path.to_string_lossy();
                        let _ = tray.app_handle().opener().open_path(path_str, None::<&str>);
                    }
                    "open-log-file" => {
                        let log_path = get_ROAMING_DIR()
                            .join("log")
                            .join(logger::get_log_file_name());
                        let path_str = log_path.to_string_lossy();
                        let _ = tray.app_handle().opener().open_path(path_str, None::<&str>);
                    }
                    "external-force-refresh" => {
                        if external::force_refresh_focused_external_window(tray.app_handle()) {
                            notify::show(
                                tray.app_handle(),
                                tr("ゲーム画面", "External WebView"),
                                tr(
                                    "強制再描画を要求しました。",
                                    "Force repaint has been requested.",
                                ),
                            );
                        } else {
                            notify::show(
                                tray.app_handle(),
                                tr("ゲーム画面", "External WebView"),
                                tr(
                                    "表示中のゲーム画面が見つかりませんでした。",
                                    "No visible game window was found.",
                                ),
                            );
                        }
                    }
                    "external-screenshot" => {
                        if external::capture_focused_external_window_screenshot(tray.app_handle())
                            .is_none()
                        {
                            notify::show(
                                tray.app_handle(),
                                tr("スクリーンショット", "External Screenshot"),
                                tr(
                                    "スクリーンショットの撮影に失敗しました。ゲーム画面が表示されているか、保存先フォルダに書き込み権限があるか確認してください。",
                                    "Failed to capture screenshot. Check whether the external WebView is visible and the screenshot directory is writable.",
                                ),
                            );
                        }
                    }
                    "sync-snapshot" => {
                        tracing::info!("Tray menu action: sync-snapshot selected");
                        let app_handle = tray.app_handle();
                        if !configs::get_user_configs_for_app().auth.get_allow_auth() {
                            notify::show(
                                app_handle,
                                tr("スナップショット同期は無効です", "Snapshot Sync Disabled"),
                                tr(
                                    "設定で認証とクラウド同期が無効になっています (app.auth.allow_auth = false)。",
                                    "Authentication & Cloud Sync is disabled in Settings (app.auth.allow_auth = false).",
                                ),
                            );
                            return;
                        }
                        let auth_manager = app_handle.state::<Arc<Mutex<AuthManager<FileStorage>>>>();
                        let manager = { auth_manager.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone() };

                        let app_handle_clone = app_handle.clone();
                        let auth_manager_clone = Arc::clone(auth_manager.inner());

                        tauri::async_runtime::spawn(async move {
                            let mut has_dataset_token = crate::util::resolve_dataset_id_for_current_member(&manager)
                                .await
                                .is_some();

                            if !has_dataset_token {
                                tracing::warn!("Snapshot sync requires dataset token; trying background anonymous auth instead of opening browser.");
                                try_anonymous_auth(&app_handle_clone).await;

                                let refreshed_manager = {
                                    auth_manager_clone
                                        .lock()
                                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                                        .clone()
                                };
                                has_dataset_token = crate::util::resolve_dataset_id_for_current_member(&refreshed_manager)
                                    .await
                                    .is_some();

                                if !has_dataset_token {
                                    notify::show(
                                        &app_handle_clone,
                                        tr("スナップショット同期をスキップしました", "Snapshot Sync Skipped"),
                                        tr(
                                            "データセットトークンが利用できません。バックグラウンド匿名サインインに失敗しました。",
                                            "Dataset token not available. Background anonymous sign-in did not succeed.",
                                        ),
                                    );
                                    return;
                                }
                            }

                            match crate::storage::snapshot::perform_snapshot_sync_app(&app_handle_clone, auth_manager_clone).await {
                                Ok(_) => tracing::info!("Snapshot sync completed (tray-trigger)"),
                                Err(e) => tracing::error!("Snapshot sync failed (tray-trigger): {}", e),
                            }
                        });
                    }
                    "integrate-local-files" => {
                        if !configs::get_user_configs_for_app()
                            .database
                            .get_allow_data_to_local()
                        {
                            notify::show(
                                tray.app_handle(),
                                tr("ローカルデータ統合", "Local Data Compaction"),
                                tr(
                                    "ローカルデータ保存が無効のためスキップしました。",
                                    "Skipped because local data storage is disabled.",
                                ),
                            );
                            return;
                        }
                        let pending_store =
                            Arc::clone(tray.app_handle().state::<Arc<PendingStore>>().inner());
                        let retry_service =
                            Arc::clone(tray.app_handle().state::<Arc<UploadRetryService>>().inner());
                        integrate::integrate_port_table(pending_store, retry_service);
                        notify::show(
                            tray.app_handle(),
                            tr("ローカルデータ統合", "Local Data Compaction"),
                            tr(
                                "ローカルデータファイルの統合を開始しました。",
                                "Started compacting local data files.",
                            ),
                        );
                    }
                    "check-update" => {
                        crate::window::host::show_primary_window(tray.app_handle());
                        tauri_cmd::set_update_page(tray.app_handle());
                    }
                    "check-session-health" => {
                        let app_handle = tray.app_handle().clone();
                        let auth_manager = app_handle.state::<Arc<Mutex<AuthManager<FileStorage>>>>();
                        let manager = { auth_manager.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone() };

                        tauri::async_runtime::spawn(async move {
                            if !configs::get_user_configs_for_app().auth.get_allow_auth() {
                                notify::show(
                                    &app_handle,
                                    tr("認証は無効です", "Authentication Disabled"),
                                    tr(
                                        "設定で認証とクラウド同期が無効になっています (app.auth.allow_auth = false)。",
                                        "Authentication & Cloud Sync is disabled in Settings (app.auth.allow_auth = false).",
                                    ),
                                );
                                return;
                            }

                            let member_dataset_id =
                                crate::util::resolve_dataset_id_for_current_member(&manager).await;
                            if manager
                                .resolve_valid_dataset_token_for_upload(member_dataset_id.as_deref())
                                .await
                                .is_some()
                            {
                                notify::show(
                                    &app_handle,
                                    tr("セッション確認", "Session Check"),
                                    tr(
                                        "アップロード用データセットトークンは有効です。",
                                        "Upload dataset token is valid.",
                                    ),
                                );
                                return;
                            }

                            notify::show(
                                &app_handle,
                                tr("セッション未取得", "Session Missing"),
                                tr(
                                    "バックグラウンドで匿名認証を試行しています...",
                                    "Attempting background anonymous authentication...",
                                ),
                            );

                            try_anonymous_auth(&app_handle).await;

                            let member_dataset_id =
                                crate::util::resolve_dataset_id_for_current_member(&manager).await;
                            if manager
                                .resolve_valid_dataset_token_for_upload(member_dataset_id.as_deref())
                                .await
                                .is_some()
                            {
                                notify::show(
                                    &app_handle,
                                    tr("セッション復旧", "Session Recovered"),
                                    tr(
                                        "バックグラウンド匿名認証に成功しました。",
                                        "Background anonymous authentication succeeded.",
                                    ),
                                );
                            } else {
                                notify::show(
                                    &app_handle,
                                    tr("セッション利用不可", "Session Unavailable"),
                                    tr(
                                        "バックグラウンド認証に失敗したか、艦これの提督IDがまだ読み込まれていません。",
                                        "Background authentication failed or KanColle member ID is not loaded yet.",
                                    ),
                                );
                            }
                        });
                    }
                    "force-local-sign-out" => {
                        let app_handle = tray.app_handle().clone();
                        let auth_manager = app_handle.state::<Arc<Mutex<AuthManager<FileStorage>>>>();
                        let manager = { auth_manager.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone() };

                        tauri::async_runtime::spawn(async move {
                            match manager.clear_dataset_tokens().await {
                                Ok(()) => {
                                    let _ = manager.clear().await;
                                    crate::util::clear_auth_attempt_flag();
                                    notify::show(
                                        &app_handle,
                                        tr("ローカルセッションクリア", "Local Sign Out"),
                                        tr(
                                            "ローカルのアップロードトークンをクリアしました。必要に応じて匿名認証が自動実行されます。",
                                            "Local upload tokens cleared. Anonymous authentication will run automatically when needed.",
                                        ),
                                    );
                                }
                                Err(e) => {
                                    notify::show(
                                        &app_handle,
                                        tr("サインアウトエラー", "Sign Out Error"),
                                        &format!(
                                            "{}{e}",
                                            tr(
                                                "ローカルトークンのクリアに失敗しました: ",
                                                "Failed to clear local tokens: ",
                                            )
                                        ),
                                    );
                                }
                            }
                        });
                    }
                    "main-open/close" => {
                        crate::window::host::toggle_primary_window(tray.app_handle());
                    }
                    "external-open/close" => {
                        if crate::window::host::is_combined_mode(tray.app_handle()) {
                            let app_handle = tray.app_handle().clone();
                            tauri::async_runtime::spawn(async move {
                                external::create_external_window(&app_handle);
                            });
                        } else {
                            let window = tray.get_webview_window("external");
                            match window {
                                Some(window) => {
                                    if let Ok(false) = window.is_visible() {
                                        if let Err(e) = window.show() {
                                            tracing::error!("Failed to show external window: {}", e);
                                        }
                                    }
                                    if window.is_minimized().unwrap_or(false) {
                                        let _ = window.unminimize();
                                    }
                                    crate::window::host::on_separate_external_window_shown(
                                        tray.app_handle(),
                                    );
                                }
                                None => {
                                    external::create_external_window(tray.app_handle());
                                }
                            }
                        }
                    }
                    _ => {}
                }
            })
        .build(app)?;

    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn ensure_autostart_initialized(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let flags_dir = get_ROAMING_DIR().join("flags");
    let marker = flags_dir.join("autostart-initialized");

    if marker.exists() {
        return Ok(());
    }

    app.autolaunch().enable()?;
    if !flags_dir.exists() {
        fs::create_dir_all(&flags_dir)?;
    }
    fs::write(marker, b"1")?;
    Ok(())
}

fn notify_startup(app: &tauri::App) {
    crate::notify::show(
        app.handle(),
        "FUSOU",
        tr(
            "FUSOU はバックグラウンドで実行中です。操作はシステムトレイから行えます。",
            "FUSOU is running in the background. Use the tray for controls.",
        ),
    );
}

pub fn setup_discord() {
    discord::connect();
    // discord::set_activity("experimental implementation", "playing KanColle with FUSOU");
    discord::set_activity_button(
        "experimental implementation",
        "playing KanColle with FUSOU",
        "Visit GitHub Repository",
        "https://github.com/tsukasa-u/FUSOU",
    );
}

pub fn setup_configs() -> Result<bool, Box<dyn std::error::Error>> {
    let resources_config_path = get_DEFAULT_CONFIG_PATH();
    let roaming_config_path = get_ROAMING_DIR().join("user").join("configs.toml");
    tracing::info!("open configs: {:?}", roaming_config_path);
    tracing::info!("default configs: {:?}", resources_config_path);
    let existed_before_startup = fs::metadata(&roaming_config_path).is_ok();
    if !existed_before_startup {
        if let Some(parent) = roaming_config_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(&resources_config_path, &roaming_config_path)?;
    }
    let path_str = roaming_config_path.to_string_lossy();
    configs::set_user_config(&path_str)?;
    Ok(existed_before_startup)
}

pub fn setup_init(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let (shutdown_tx, mut shutdown_rx) = mpsc::channel::<ShutdownSignal>(1);
    app.manage(AppShutdownController {
        tx: shutdown_tx.clone(),
    });

    let cli_invocation = cli::parse_invocation();
    cli::prepare_terminal_logs(&cli_invocation);
    cli::handle_metadata_commands(app, &cli_invocation)?;

    // set_paths() is called by lib.rs before setup_init() to initialize ROAMING_DIR
    // early enough for PendingStore/AuthManager construction. Do not call it again here.
    logger::setup(app);
    #[cfg(any(not(dev), check_release))]
    setup_updater(app);
    setup_deep_link(app)?;
    let _ = setup_configs()?;
    let autostart_allowed = configs::get_user_configs_for_app()
        .autostart
        .get_enable_autostart();
    configure_autostart(app, autostart_allowed);
    setup_tray(app, shutdown_tx, autostart_allowed)?;
    if configs::get_user_configs_for_app()
        .discord
        .get_enable_discord_integration()
    {
        setup_discord();
    }
    notify_startup(app);

    let pending_store = Arc::clone(app.state::<Arc<PendingStore>>().inner());
    let retry_service = Arc::clone(app.state::<Arc<UploadRetryService>>().inner());
    scheduler::integrate_file::start_scheduler(pending_store, retry_service);

    let proxy_bidirectional_channel_master_clone = get_proxy_bidirectional_channel().clone_master();
    let pac_bidirectional_channel_master_clone = get_pac_bidirectional_channel().clone_master();
    let response_parse_channel_master_clone =
        get_response_parse_bidirectional_channel().clone_master();
    let scheduler_integrate_channel_master_clone =
        get_scheduler_integrate_bidirectional_channel().clone_master();

    let app_handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let mut intent = ShutdownSignal::Exit;
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                tracing::info!("Received Ctrl+C, shutting down.");
            }
            signal = shutdown_rx.recv() => {
                if let Some(sig) = signal {
                    tracing::info!("Received shutdown signal: {:?}", sig);
                    intent = sig;
                } else { tracing::info!("Shutdown channel closed, exiting.") }
            }
        }
        // is it needed to add select! for timeout?
        let _ = tokio::join!(
            request_shutdown(proxy_bidirectional_channel_master_clone),
            request_shutdown(pac_bidirectional_channel_master_clone),
            request_shutdown(response_parse_channel_master_clone),
            request_shutdown(scheduler_integrate_channel_master_clone),
        );

        discord::close();

        tokio::time::sleep(time::Duration::from_millis(2000)).await;
        app_handle.cleanup_before_exit();
        match intent {
            ShutdownSignal::Restart => app_handle.request_restart(),
            ShutdownSignal::Exit => app_handle.exit(0_i32),
        }
    });

    // // Check Google Drive client availability on startup
    // tauri::async_runtime::spawn(async move {
    //     if !configs::get_user_configs_for_app()
    //         .database
    //         .get_allow_data_to_cloud()
    //     {
    //         return;
    //     }

    //     if google_drive::create_client().await.is_none() {
    //         tracing::info!("Google Drive client creation failed, opening auth page");
    //         if let Err(e) = auth_server::open_auth_page() {
    //             tracing::error!("Failed to open auth page: {}", e);
    //         }
    //     }
    // });

    Ok(())
}

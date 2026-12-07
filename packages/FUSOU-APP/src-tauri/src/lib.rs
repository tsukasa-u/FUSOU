#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")] // Prevents additional console window on Windows in release
                                                                   // #![recursion_limit = "256"]

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use kc_api::interface;
use tauri::Manager;
// use crate::notify; // access via module path since we declare below
mod json_parser;

use fusou_auth::{AuthManager, FileStorage, Storage};
use tauri::AppHandle;

mod auth;
mod builder_setup;
mod cmd;
mod events;
mod integration;
mod map_cell_labels;
mod notify;
mod scheduler;
mod senders;
mod sequence;
mod storage;
mod util;
mod window;
mod wrap_proxy;
use senders::{quest_tree_sender, remodel_sender, ship_growth_sender, soku_speed_sender};

use fusou_upload::PendingStore;
use fusou_upload::UploadRetryService;

use tauri_plugin_autostart::MacosLauncher;

static RESOURCES_DIR: OnceLock<Mutex<PathBuf>> = OnceLock::new();

static ROAMING_DIR: OnceLock<Mutex<PathBuf>> = OnceLock::new();

async fn bootstrap_tokens_on_startup(
    _app_handle: AppHandle,
    _app_handle_for_notification: AppHandle,
    storage: Arc<FileStorage>,
    auth_manager: AuthManager<FileStorage>,
) {
    if !configs::get_user_configs_for_app().auth.get_allow_auth() {
        tracing::info!(
            "startup: authentication disabled (app.auth.allow_auth = false); skipping token bootstrap"
        );
        return;
    }

    // Try to load existing session from storage
    if let Ok(Some(session)) = storage.load_session().await {
        tracing::info!("startup: session loaded from storage");
        // Verify token validity by attempting to get a valid access token
        // This will automatically refresh if needed, or fail if refresh token is invalid
        match auth_manager.get_access_token().await {
            Ok(_access_token) => {
                tracing::info!("startup: found existing session and token is valid (or refreshed), emitting tokens to frontend");

                // Load the potentially refreshed session
                let _updated_session = storage
                    .load_session()
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or(session);

                // Note: No need to emit tokens to frontend
                // Frontend doesn't use Supabase tokens directly
                // All auth operations handled by Rust AuthManager

                // Fetch all cloud provider tokens from Supabase
                // This supports multiple providers: google, dropbox, icloud, onedrive, etc.
                let supported_providers = storage::CloudProviderFactory::supported_providers();
                tracing::info!(
                    ?supported_providers,
                    "startup: fetching provider refresh tokens"
                );

                for &provider in supported_providers {
                    tracing::info!(provider, "startup: begin fetch provider token");
                    match auth_manager.fetch_provider_token(provider).await {
                        Ok(Some(token)) => {
                            tracing::info!(
                                provider,
                                "startup: fetched provider token successfully"
                            );
                            match storage::CloudProviderFactory::create(provider) {
                                Ok(mut p) => {
                                    tracing::info!(provider, "startup: created provider instance");
                                    if let Err(e) = p.initialize(token).await {
                                        tracing::warn!(provider, error = ?e, "startup: provider initialize failed");
                                    } else {
                                        tracing::info!(
                                            provider,
                                            "startup: provider initialized successfully"
                                        );
                                    }
                                }
                                Err(e) => {
                                    tracing::warn!(provider, error = %e, "startup: provider factory create failed");
                                }
                            }
                        }
                        Ok(None) => tracing::info!(provider, "startup: no provider token for user"),
                        Err(e) => {
                            tracing::warn!(provider, error = %e, "startup: failed to fetch provider token");
                        }
                    }
                }
            }
            Err(e) => {
                tracing::warn!("startup: token validation/refresh failed: {} - will attempt background anonymous auth when game starts", e);

                // Do NOT open auth page here - wait for game to start
                // Background anonymous auth will be attempted from try_anonymous_auth() after Set::Basic
            }
        }
    } else {
        tracing::warn!("startup: no existing session found - will attempt background anonymous auth when game starts");

        // Do NOT open auth page here - wait for game to start
        // Background anonymous auth will be attempted from try_anonymous_auth() after Set::Basic
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tokio::main]
pub async fn run() {
    let ctx = tauri::generate_context!();

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    // tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    // tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
                ])
                .build(),
        )
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[window::host::COMBINED_WINDOW_LABEL])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_single_instance::init(
            move |app: &tauri::AppHandle, argv: Vec<String>, _cwd| {
                builder_setup::single_instance::single_instance_init(app, &argv);
            },
        ));

    builder = builder
        .invoke_handler(tauri::generate_handler![
            // cmd::tauri_cmd::close_splashscreen,
            // cmd::tauri_cmd::show_splashscreen,
            cmd::tauri_cmd::get_mst_ships,
            cmd::tauri_cmd::get_mst_slot_items,
            cmd::tauri_cmd::get_slot_items,
            cmd::tauri_cmd::get_ships,
            cmd::tauri_cmd::get_materials,
            cmd::tauri_cmd::get_deck_ports,
            cmd::tauri_cmd::get_air_bases_ports,
            cmd::tauri_cmd::get_mst_equip_exslot_ships,
            cmd::tauri_cmd::get_mst_slotitem_equip_types,
            cmd::tauri_cmd::get_mst_equip_ships,
            cmd::tauri_cmd::get_mst_stypes,
            cmd::tauri_cmd::get_mst_useitems,
            cmd::tauri_cmd::get_mst_useitem_metas,
            cmd::tauri_cmd::get_use_items,
            cmd::tauri_cmd::get_pay_items,
            cmd::tauri_cmd::get_quests,
            cmd::tauri_cmd::get_n_docks,
            cmd::tauri_cmd::get_mst_missions,
            cmd::tauri_cmd::launch_with_options,
            cmd::tauri_cmd::check_pac_server_health,
            cmd::tauri_cmd::check_proxy_server_health,
            #[cfg(feature = "gdrive")]
            cmd::tauri_cmd::set_refresh_token,
            cmd::tauri_cmd::check_open_window,
            cmd::tauri_cmd::get_app_theme,
            cmd::tauri_cmd::get_app_font,
            cmd::tauri_cmd::get_kc_server_name,
            cmd::config_cmd::get_app_configs,
            cmd::config_cmd::save_app_configs,
            cmd::config_cmd::restart_app,
            cmd::config_cmd::open_config_file,
            cmd::config_cmd::open_external_url,
            cmd::config_cmd::list_system_fonts,
            cmd::config_cmd::pick_config_path,
            cmd::tauri_cmd::get_access_token,
            cmd::tauri_cmd::get_user_tokens,
            cmd::tauri_cmd::check_supabase_session_health,
            cmd::tauri_cmd::force_local_sign_out,
            cmd::tauri_cmd::perform_snapshot_sync,
            cmd::tauri_cmd::retry_pending_uploads_now,
            cmd::tauri_cmd::retry_pending_upload_item_now,
            cmd::tauri_cmd::delete_pending_upload_item,
            cmd::tauri_cmd::get_pending_upload_retry_status,
            cmd::tauri_cmd::get_pending_upload_preview,
            cmd::tauri_cmd::get_ship_growth_suppression_status,
            cmd::tauri_cmd::get_quest_tree_suppression_status,
            cmd::tauri_cmd::get_remodel_suppression_status,
            cmd::tauri_cmd::get_all_logs,
            cmd::tauri_cmd::set_log_stream_enabled,
            #[cfg(dev)]
            cmd::tauri_cmd::open_debug_window,
            #[cfg(dev)]
            cmd::tauri_cmd::close_debug_window,
            #[cfg(dev)]
            cmd::tauri_cmd::read_emit_file,
            window::external::external_window_shortcut,
            window::external::trigger_external_screenshot,
            window::external::trigger_external_reload,
            window::external::set_external_volume,
            cmd::layout_cmd::get_window_layout_state,
            cmd::layout_cmd::set_dock_position,
            cmd::layout_cmd::set_dock_panel_ratio,
            cmd::layout_cmd::open_game_pane,
            cmd::layout_cmd::close_game_pane,
            cmd::layout_cmd::begin_splitter_drag,
            cmd::layout_cmd::update_splitter_drag,
            cmd::layout_cmd::end_splitter_drag,
        ])
        .setup(move |app: &mut tauri::App| {
            crate::notify::set_app_handle(app.handle().clone());

            // Initialize ROAMING_DIR global first so all subsequent code can use get_ROAMING_DIR()
            builder_setup::setup::set_paths(app)?;

            // Initialize AuthManager
            let session_path = util::get_ROAMING_DIR().join("fusou-auth-session.json");
            let dataset_token_path = util::get_ROAMING_DIR().join("fusou-auth-dataset-token.json");
            let storage = Arc::new(FileStorage::new(session_path));

            let auth_manager =
                AuthManager::from_env(Arc::clone(&storage)).expect("failed to create auth manager");

            // Set dataset_token persistent storage path
            auth_manager.set_dataset_token_path(Some(dataset_token_path));

            // Bridge app-specific capabilities into fusou-storage runtime hooks.
            // Keep dataset_id semantics aligned with pre-extraction behavior by
            // resolving through AuthManager.
            let auth_manager_for_storage_hooks = Arc::new(auth_manager.clone());
            if let Err(err) = crate::storage::set_dataset_id_resolver(move || {
                let auth_manager = Arc::clone(&auth_manager_for_storage_hooks);
                async move {
                    crate::util::resolve_dataset_id_for_current_member(&auth_manager)
                        .await
                        .unwrap_or_default()
                }
            }) {
                tracing::debug!(%err, "storage dataset_id resolver hook already initialized");
            }

            let auth_manager_for_retry = Arc::new(auth_manager.clone());
            let auth_manager_state = Arc::new(Mutex::new(auth_manager.clone()));
            app.manage(auth_manager_state);

            // Initialize PendingStore and UploadRetryService
            let pending_dir = util::get_ROAMING_DIR().join("pending_uploads");
            let pending_store = Arc::new(PendingStore::new(pending_dir));

            // Register app-level custom retry handler so pending items are retried and deleted on success
            let retry_handler =
                Arc::new(crate::storage::retry_handler::AppUploadRetryHandler::new(
                    Arc::clone(&auth_manager_for_retry),
                    Arc::clone(&pending_store),
                ));
            let retry_handler_for_service = Arc::clone(&retry_handler);
            let retry_service = Arc::new(UploadRetryService::new(
                Arc::clone(&pending_store),
                auth_manager_for_retry,
                Some(retry_handler_for_service),
            ));
            retry_handler.attach_retry_service(&retry_service);

            app.manage(Arc::clone(&pending_store));
            app.manage(Arc::clone(&retry_service));
            if let Err(err) = fusou_storage::set_shared_pending_retry(
                Arc::clone(&pending_store),
                Arc::clone(&retry_service),
            ) {
                tracing::debug!(%err, "shared asset sync retry dependencies already initialized");
            }

            // Ensure user config file path is initialized before reading retry and window layout settings.
            builder_setup::setup::setup_configs()?;
            window::host::init_primary_window(app.handle());

            // Kick retry on startup and keep retrying on configured interval.
            let retry_service_for_background = Arc::clone(&retry_service);
            let retry_interval_seconds = configs::get_user_configs_for_app()
                .asset_sync
                .retry
                .get_interval_seconds()
                .max(1);
            tokio::spawn(async move {
                tracing::info!(
                    retry_interval_seconds,
                    "starting background pending upload retry loop"
                );
                tracing::info!("running one-time forced pending upload retry on startup");
                retry_service_for_background.trigger_retry_force().await;

                let mut ticker =
                    tokio::time::interval(std::time::Duration::from_secs(retry_interval_seconds));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    retry_service_for_background.trigger_retry().await;
                }
            });

            // Initialize storage dependencies for submit_data
            let pending_store_clone = Arc::clone(&pending_store);
            let retry_service_clone = Arc::clone(&retry_service);
            tokio::spawn(async move {
                storage::submit_data::initialize_storage_deps(
                    pending_store_clone,
                    retry_service_clone,
                )
                .await;
            });

            // Start background period tag updater & cache warmup
            crate::auth::supabase::start_period_tag_background_updater();

            // Run remaining setup (logger, tray, schedulers, etc.) so that logging is available
            // before we perform token fetch below.
            let cached_map_labels = crate::map_cell_labels::load_cached_labels();
            builder_setup::setup::setup_init(app)?;
            if let Err(error) = cached_map_labels {
                tracing::warn!(error = %error, "failed to load cached map cell labels");
            }

            // Fetch tokens and emit to frontend (after logger is initialized inside setup_init)
            let app_handle = app.handle().clone();
            let app_handle_for_notification = app.handle().clone();
            let auth_manager_for_bootstrap = auth_manager.clone();
            let map_labels_bundle_url = configs::get_user_configs_for_app()
                .map_cell_labels
                .get_bundle_url();

            let app_handle_for_map_labels = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let Some(bundle_url) = map_labels_bundle_url else {
                    tracing::warn!("map cell label bundle URL is not configured");
                    return;
                };
                crate::map_cell_labels::refresh_from_web(app_handle_for_map_labels, bundle_url)
                    .await;
            });

            tauri::async_runtime::spawn(async move {
                bootstrap_tokens_on_startup(
                    app_handle,
                    app_handle_for_notification,
                    storage,
                    auth_manager_for_bootstrap,
                )
                .await;
            });

            // Initialize JSONL/ingest senders if remote or local saving is enabled
            {
                type SenderStartFn = fn(
                    Option<String>,
                    bool,
                    Arc<AuthManager<FileStorage>>,
                    Arc<PendingStore>,
                    Arc<UploadRetryService>,
                    &std::path::Path,
                );

                let app_configs = configs::get_user_configs_for_app();
                let allow_auth = app_configs.auth.get_allow_auth();
                let resolve_remote_endpoint =
                    |sender_name: &str, remote_enabled: bool, endpoint: Option<String>| {
                        if !remote_enabled {
                            return None;
                        }
                        if !allow_auth {
                            tracing::info!(
                                "{sender_name} remote upload skipped because authentication is disabled (app.auth.allow_auth = false)"
                            );
                            return None;
                        }
                        if endpoint.is_none() {
                            tracing::warn!(
                                "{sender_name} enabled but ingest_endpoint not configured"
                            );
                        }
                        endpoint
                    };
                let suppression_root = util::get_ROAMING_DIR()
                    .join("cache")
                    .join("request_suppression");

                let sender_entries: [(&str, bool, bool, Option<String>, SenderStartFn); 4] = [
                    (
                        "quest_tree_sender",
                        app_configs.quest_tree_sender.get_enable(),
                        app_configs.quest_tree_sender.get_allow_data_to_local(),
                        app_configs.quest_tree_sender.get_ingest_endpoint(),
                        quest_tree_sender::start,
                    ),
                    (
                        "ship_growth_sender",
                        app_configs.ship_growth_sender.get_enable(),
                        app_configs.ship_growth_sender.get_allow_data_to_local(),
                        app_configs.ship_growth_sender.get_ingest_endpoint(),
                        ship_growth_sender::start,
                    ),
                    (
                        "soku_speed_sender",
                        app_configs.soku_speed_sender.get_enable(),
                        app_configs.soku_speed_sender.get_allow_data_to_local(),
                        app_configs.soku_speed_sender.get_ingest_endpoint(),
                        soku_speed_sender::start,
                    ),
                    (
                        "remodel_sender",
                        app_configs.remodel_sender.get_enable(),
                        app_configs.remodel_sender.get_allow_data_to_local(),
                        app_configs.remodel_sender.get_ingest_endpoint(),
                        remodel_sender::start,
                    ),
                ];

                for (name, remote_enable, local_enable, endpoint, start_fn) in sender_entries {
                    let ingest_endpoint =
                        resolve_remote_endpoint(name, remote_enable, endpoint);
                    if ingest_endpoint.is_some() || local_enable {
                        tracing::info!(
                            sender = name,
                            remote = ingest_endpoint.is_some(),
                            local = local_enable,
                            "starting sender"
                        );
                        start_fn(
                            ingest_endpoint,
                            local_enable,
                            Arc::new(auth_manager.clone()),
                            Arc::clone(&pending_store),
                            Arc::clone(&retry_service),
                            &suppression_root.join(name),
                        );
                    }
                }
            }

            Ok(())
        })
        .on_window_event(move |window: &tauri::Window, event: &tauri::WindowEvent| {
            builder_setup::window_event::window_event_handler(window, event);
        });

    if let Err(e) = builder.run(ctx) {
        tracing::error!("error while building tauri application: {}", e);
    }
}

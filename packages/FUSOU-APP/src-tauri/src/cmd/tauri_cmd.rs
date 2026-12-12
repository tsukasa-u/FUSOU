use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[cfg(dev)]
use std::fs;

use proxy_https::bidirectional_channel;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::builder_setup::bidirectional_channel::get_pac_bidirectional_channel;
use crate::builder_setup::bidirectional_channel::get_proxy_bidirectional_channel;
use crate::builder_setup::logger::MessageVisitor;
use crate::events;
use crate::interface::air_base::AirBases;
use crate::interface::deck_port::DeckPorts;
use crate::interface::material::Materials;
use crate::interface::mst_equip_exslot_ship::MstEquipExslotShips;
use crate::interface::mst_equip_ship::MstEquipShips;
use crate::interface::mst_mission::MstMissions;
use crate::interface::mst_ship::MstShips;
use crate::interface::mst_slot_item::MstSlotItems;
use crate::interface::mst_slot_item_equip_type::MstSlotItemEquipTypes;
use crate::interface::mst_stype::MstStypes;
use crate::interface::mst_use_item::{MstUseItemMetas, MstUseItems};
use crate::interface::n_dock::NDocks;
use crate::interface::quest::Quests;
use crate::interface::ship::Ships;
use crate::interface::slot_item::SlotItems;
use crate::interface::use_items::{PayItems, UseItems};
use crate::storage::cloud_provider_trait::{CloudProviderFactory, GOOGLE_PROVIDER_KEY};
#[cfg(feature = "gdrive")]
use crate::storage::providers::gdrive;

use crate::sequence;
use fusou_upload::{PendingStore, UploadContext, UploadRetryService};

// use tauri_plugin_notification::NotificationExt; // replaced by notify wrapper where needed

#[tauri::command]
pub async fn get_mst_ships(window: tauri::Window) {
    let data = MstShips::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_SHIPS, data);
}

#[tauri::command]
pub async fn get_mst_slot_items(window: tauri::Window) {
    let data = MstSlotItems::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_SLOT_ITEMS, data);
}

#[tauri::command]
pub async fn get_slot_items(window: tauri::Window) {
    let data = SlotItems::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_SLOT_ITEMS, data);
}

#[tauri::command]
pub async fn get_ships(window: tauri::Window) {
    let data = Ships::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_SHIPS, data);
}

#[tauri::command]
pub async fn get_materials(window: tauri::Window) {
    let data = Materials::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MATERIALS, data);
}

#[tauri::command]
pub async fn get_deck_ports(window: tauri::Window) {
    let data = DeckPorts::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_DECK_PORTS, data);
}

#[tauri::command]
pub async fn get_air_bases_ports(window: tauri::Window) {
    let data = AirBases::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_AIR_BASES_PORTS, data);
}

#[tauri::command]
pub async fn get_mst_equip_exslot_ships(window: tauri::Window) {
    let data = MstEquipExslotShips::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_EQUIP_EXSLOT_SHIPS, data);
}

#[tauri::command]
pub async fn get_mst_slotitem_equip_types(window: tauri::Window) {
    let data = MstSlotItemEquipTypes::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_SLOT_ITEM_EQUIP_TYPES, data);
}

#[tauri::command]
pub async fn get_mst_equip_ships(window: tauri::Window) {
    let data = MstEquipShips::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_EQUIP_SHIPS, data);
}

#[tauri::command]
pub async fn get_mst_stypes(window: tauri::Window) {
    let data = MstStypes::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_STYPES, data);
}

#[tauri::command]
pub async fn get_mst_useitems(window: tauri::Window) {
    let data = MstUseItems::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_USE_ITEMS, data);
}

#[tauri::command]
pub async fn get_mst_useitem_metas(window: tauri::Window) {
    let data = MstUseItemMetas::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_USE_ITEM_METAS, data);
}

#[tauri::command]
pub async fn get_use_items(window: tauri::Window) {
    let data = UseItems::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_USE_ITEMS, data);
}

#[tauri::command]
pub async fn get_pay_items(window: tauri::Window) {
    let data = PayItems::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_PAY_ITEMS, data);
}

#[tauri::command]
pub async fn get_quests(window: tauri::Window) {
    let data = Quests::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_QUESTS, data);
}

#[tauri::command]
pub async fn get_n_docks(window: tauri::Window) {
    let data = NDocks::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_N_DOCKS, data);
}

#[tauri::command]
pub async fn get_mst_missions(window: tauri::Window) {
    let data = MstMissions::load();
    let _ = window
        .app_handle()
        .emit_to("main", events::SET_KCS_MST_MISSIONS, data);
}

#[allow(dead_code, clippy::unused_async)]
#[tauri::command]
pub async fn show_splashscreen(window: tauri::Window) {
    // Show splashscreen
    if let Some(splash) = window.get_webview_window("splashscreen") {
        if let Err(e) = splash.show() {
            tracing::warn!("failed to show splashscreen: {}", e);
        }
    } else {
        tracing::warn!("no window labeled 'splashscreen' found");
    }
}

#[allow(dead_code, clippy::unused_async)]
#[tauri::command]
pub async fn close_splashscreen(window: tauri::Window) {
    // Close splashscreen
    if let Some(splash) = window.get_webview_window("splashscreen") {
        if let Err(e) = splash.close() {
            tracing::warn!("failed to close splashscreen: {}", e);
        }
    } else {
        tracing::warn!("no window labeled 'splashscreen' found");
    }
    // Show main window
    if let Some(main) = window.get_webview_window("main") {
        if let Err(e) = main.show() {
            tracing::warn!("failed to show main window: {}", e);
        }
    } else {
        tracing::warn!("no window labeled 'main' found");
    }
    if let Some(external) = window.get_webview_window("external") {
        if let Err(e) = external.show() {
            tracing::warn!("failed to show external window: {}", e);
        }
    } else {
        tracing::warn!("no window labeled 'external' found");
    }
}

#[cfg(feature = "gdrive")]
#[tauri::command(rename_all = "snake_case")]
pub async fn set_refresh_token(_window: tauri::Window, token: String) -> Result<(), ()> {
    let mut parts = token.split('&').map(str::trim).filter(|s| !s.is_empty());

    let Some(refresh_token) = parts.next().map(str::to_string) else {
        return Err(());
    };

    // Backward compatibility:
    // - old format: refresh_token&token_type
    // - extended format: refresh_token&token_type&provider
    // - provider is optional and defaults to google
    let provider = parts
        .filter_map(CloudProviderFactory::canonicalize_provider_name)
        .last()
        .unwrap_or(GOOGLE_PROVIDER_KEY);

    gdrive::set_refresh_token(refresh_token, provider.to_string())
}

use fusou_auth::{AuthManager, FileStorage};

#[derive(Debug, Serialize)]
pub struct SessionHealth {
    pub has_session: bool,
    pub allow_auth: bool,
    pub dataset_id_present: bool,
    pub token_len: usize,
    pub expires_at: Option<String>,
    pub seems_valid: bool,
    pub reason: Option<String>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn check_auth_session_health(
    _window: tauri::Window,
    auth_manager: tauri::State<'_, Arc<Mutex<AuthManager<FileStorage>>>>,
) -> Result<SessionHealth, String> {
    let allow_auth = configs::get_user_configs_for_app().auth.get_allow_auth();
    if !allow_auth {
        return Ok(SessionHealth {
            has_session: false,
            allow_auth: false,
            dataset_id_present: false,
            token_len: 0,
            expires_at: None,
            seems_valid: false,
            reason: Some(
                "Authentication is disabled in Settings (app.auth.allow_auth = false).".to_string(),
            ),
        });
    }

    let manager = {
        let guard = auth_manager
            .lock()
            .map_err(|e| format!("auth_manager lock poisoned: {e}"))?;
        guard.clone()
    };

    let member_dataset_id = crate::util::resolve_dataset_id_for_current_member(&manager).await;
    let token_opt = manager
        .resolve_valid_dataset_token_for_upload(member_dataset_id.as_deref())
        .await;

    if let Some(dataset_token) = token_opt {
        let expires_soon = dataset_token.expires_at <= chrono::Utc::now() + chrono::Duration::days(1);
        let reason = if expires_soon {
            Some("Dataset token expires within 24 hours and will auto-refresh on next login.".to_string())
        } else {
            None
        };
        Ok(SessionHealth {
            has_session: true,
            allow_auth: true,
            dataset_id_present: dataset_token.dataset_id.is_some(),
            token_len: dataset_token.token.len(),
            expires_at: Some(dataset_token.expires_at.to_rfc3339()),
            seems_valid: true,
            reason,
        })
    } else {
        Ok(SessionHealth {
            has_session: false,
            allow_auth: true,
            dataset_id_present: member_dataset_id.is_some(),
            token_len: 0,
            expires_at: None,
            seems_valid: false,
            reason: Some(
                "No active dataset token stored yet (issued automatically after KanColle login)."
                    .to_string(),
            ),
        })
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn force_local_sign_out(
    auth_manager: tauri::State<'_, Arc<Mutex<AuthManager<FileStorage>>>>,
) -> Result<(), String> {
    let manager = {
        let guard = auth_manager
            .lock()
            .map_err(|e| format!("auth_manager lock poisoned: {e}"))?;
        guard.clone()
    };

    manager
        .clear_dataset_tokens()
        .await
        .map_err(|e| e.to_string())?;
    let _ = manager.clear().await;
    crate::util::clear_auth_attempt_flag();

    Ok(())
}

#[derive(serde::Serialize)]
pub struct WebLinkCodeResponse {
    pub link_code: String,
    pub signin_url: String,
    pub expires_at: String,
}

#[derive(serde::Deserialize)]
struct LinkCodeApiResponse {
    link_code: String,
    expires_at: String,
}

fn derive_link_code_urls(complete_endpoint: &str) -> Result<(String, String), String> {
    let trimmed = complete_endpoint.trim();
    let without_query = trimmed.split('?').next().unwrap_or(trimmed).trim_end_matches('/');
    let Some(prefix) = without_query.strip_suffix("/pending/{token}/complete") else {
        return Err(
            "Invalid anonymous_sync_v2_complete_endpoint format for link-code derivation"
                .to_string(),
        );
    };
    let link_code_endpoint = format!("{prefix}/link-code");

    let parsed = reqwest::Url::parse(&link_code_endpoint)
        .map_err(|e| format!("Invalid link-code endpoint URL: {e}"))?;
    let is_allowed_scheme = match parsed.scheme() {
        "https" => true,
        #[cfg(debug_assertions)]
        "http" => matches!(parsed.host_str(), Some("localhost" | "127.0.0.1")),
        _ => false,
    };
    if !is_allowed_scheme {
        return Err("Link-code endpoint URL must use https".to_string());
    }
    let origin = parsed.origin().ascii_serialization();
    if origin == "null" {
        return Err("Unable to determine FUSOU-WEB origin from link-code endpoint".to_string());
    }
    Ok((link_code_endpoint, format!("{origin}/auth/local/signin")))
}

pub(crate) async fn create_web_link_code_internal(
    app: &tauri::AppHandle,
    auth_manager: &Arc<Mutex<AuthManager<FileStorage>>>,
) -> Result<WebLinkCodeResponse, String> {
    if !configs::get_user_configs_for_app().auth.get_allow_auth() {
        return Err(crate::i18n::tr(
            "設定で認証とクラウド同期が無効になっています。",
            "Authentication & Cloud Sync is disabled in Settings.",
        )
        .to_string());
    }

    let manager = {
        let guard = auth_manager
            .lock()
            .map_err(|e| format!("auth_manager lock poisoned: {e}"))?;
        guard.clone()
    };

    let member_dataset_id = crate::util::resolve_dataset_id_for_current_member(&manager).await;
    let mut dataset_token = manager
        .resolve_valid_dataset_token_for_upload(member_dataset_id.as_deref())
        .await;

    if dataset_token.is_none() {
        crate::util::try_anonymous_auth(app).await;
        let refreshed = {
            let guard = auth_manager
                .lock()
                .map_err(|e| format!("auth_manager lock poisoned: {e}"))?;
            guard.clone()
        };
        let member_dataset_id =
            crate::util::resolve_dataset_id_for_current_member(&refreshed).await;
        dataset_token = refreshed
            .resolve_valid_dataset_token_for_upload(member_dataset_id.as_deref())
            .await;
    }

    let Some(dataset_token) = dataset_token.filter(|t| !t.token.trim().is_empty()) else {
        return Err(crate::i18n::tr(
            "ゲームのデータセットトークンがまだ取得できていません。艦これにログインしてから再度お試しください。",
            "Dataset token is not available yet. Please log in to KanColle first and try again.",
        )
        .to_string());
    };

    let complete_endpoint = configs::get_user_configs_for_app()
        .auth
        .get_anonymous_sync_v2_complete_endpoint()
        .ok_or_else(|| "anonymous_sync_v2_complete_endpoint is not configured".to_string())?;
    let (link_code_endpoint, signin_base_url) = derive_link_code_urls(&complete_endpoint)?;
    let app_instance_id = crate::builder_setup::single_instance::get_or_create_app_instance_id();

    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let response = client
        .post(&link_code_endpoint)
        .json(&serde_json::json!({
            "dataset_token": dataset_token.token,
            "app_instance_id": app_instance_id,
        }))
        .send()
        .await
        .map_err(|e| format!("Failed to request web link code: {e}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
            .unwrap_or_else(|| body.trim().chars().take(160).collect());
        if detail.is_empty() {
            return Err(format!("Failed to issue link code (HTTP {status})"));
        }
        return Err(format!("Failed to issue link code (HTTP {status}: {detail})"));
    }

    let payload = response
        .json::<LinkCodeApiResponse>()
        .await
        .map_err(|e| format!("Invalid link-code response: {e}"))?;
    let trimmed_code = payload.link_code.trim();
    if trimmed_code.is_empty() {
        return Err("Server returned an empty link code".to_string());
    }

    let mut signin_url = reqwest::Url::parse(&signin_base_url)
        .map_err(|e| format!("Invalid signin URL: {e}"))?;
    signin_url
        .query_pairs_mut()
        .append_pair("link_code", trimmed_code);
    Ok(WebLinkCodeResponse {
        link_code: trimmed_code.to_string(),
        signin_url: signin_url.to_string(),
        expires_at: payload.expires_at,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_web_link_code(
    app: tauri::AppHandle,
    auth_manager: tauri::State<'_, Arc<Mutex<AuthManager<FileStorage>>>>,
) -> Result<WebLinkCodeResponse, String> {
    create_web_link_code_internal(&app, auth_manager.inner()).await
}

/// Get the current valid access token from Rust-managed session.
/// This ensures only Rust handles token refresh, avoiding duplicate refresh loops.
/// SolidJS should call this instead of maintaining its own Supabase session.
#[tauri::command(rename_all = "snake_case")]
pub async fn get_access_token(
    auth_manager: tauri::State<'_, Arc<Mutex<AuthManager<FileStorage>>>>,
) -> Result<String, String> {
    let manager = {
        let guard = auth_manager
            .lock()
            .map_err(|e| format!("auth_manager lock poisoned: {e}"))?;
        guard.clone()
    };

    // This automatically refreshes if token is near expiry
    manager
        .get_access_token()
        .await
        .map_err(|e| format!("Failed to get access token: {e}"))
}

#[cfg(dev)]
#[tauri::command]
pub async fn read_emit_file(window: tauri::Window, path: &str) -> Result<(), String> {
    use crate::json_parser::{emit_data, struct_selector_response, struct_selector_resquest};

    let content = fs::read_to_string(path).map_err(|e| e.to_string())?;

    let file_name = path.rsplit('/').next().unwrap_or(path);
    let path_split_at: Vec<&str> = file_name.split('@').collect();
    let formated_path = format!("/kcsapi/{}/{}", path_split_at[1], path_split_at[2]);

    match path_split_at[0] {
        s if s.ends_with('S') => {
            if let Ok(emit_data_list) = struct_selector_response(&formated_path, &content) {
                for emit_data_element in emit_data_list {
                    emit_data(window.app_handle(), emit_data_element);
                }
            }
        }
        s if s.ends_with('Q') => {
            if let Ok(emit_data_list) = struct_selector_resquest(&formated_path, &content) {
                for emit_data_element in emit_data_list {
                    emit_data(window.app_handle(), emit_data_element);
                }
            }
        }
        _ => {}
    }

    Ok(())
}

#[tauri::command]
pub async fn check_pac_server_health(_window: tauri::Window) -> Result<String, String> {
    match bidirectional_channel::check_health(get_pac_bidirectional_channel().clone_master()).await
    {
        Ok(()) => Ok("PAC server is running".to_string()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn check_proxy_server_health(_window: tauri::Window) -> Result<String, String> {
    match bidirectional_channel::check_health(get_proxy_bidirectional_channel().clone_master())
        .await
    {
        Ok(()) => Ok("Proxy server is running".to_string()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn launch_with_options(
    window: tauri::Window,
    options: HashMap<String, i32>,
    auth_manager: tauri::State<'_, Arc<Mutex<AuthManager<FileStorage>>>>,
) -> Result<(), ()> {
    sequence::launch::launch_with_options(window, options, Arc::clone(auth_manager.inner())).await
}

#[tauri::command]
pub async fn check_open_window(window: tauri::Window, label: &str) -> Result<bool, ()> {
    let app = window.app_handle();
    if let Some(webview) = app.get_webview(label) {
        let host_window = webview.window();
        let is_visible = host_window.is_visible().unwrap_or(false);
        if !is_visible {
            let _ = host_window.show();
        }
        return Ok(host_window.is_visible().unwrap_or(false));
    }

    Err(())
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn get_app_locale(_window: tauri::Window) -> Result<String, ()> {
    let locale = configs::get_user_configs_for_app().language.get_locale();
    Ok(locale)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn get_app_theme(_window: tauri::Window) -> Result<String, ()> {
    let theme = configs::get_user_configs_for_app().theme.get_theme();
    Ok(theme)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn get_app_font(_window: tauri::Window) -> Result<String, ()> {
    let font = configs::get_user_configs_for_app().font.get_font_family();
    Ok(font)
}

#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn get_kc_server_name(_window: tauri::Window) -> Result<String, ()> {
    let name = configs::get_user_configs_for_app()
        .connect_kc_server
        .get_kc_server_name()
        .unwrap_or_default();
    Ok(name)
}

//--------------------------------------------------------------

pub fn set_update_page(app: &AppHandle) {
    let _ = app.emit_to("main", events::SET_MAIN_PAGE_UPDATE, ());
}

#[tauri::command]
pub async fn perform_snapshot_sync(
    window: tauri::Window,
    auth_manager: tauri::State<'_, Arc<Mutex<AuthManager<FileStorage>>>>,
) -> Result<serde_json::Value, String> {
    crate::storage::snapshot::perform_snapshot_sync_app(
        window.app_handle(),
        Arc::clone(auth_manager.inner()),
    )
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn retry_pending_uploads_now(
    retry_service: tauri::State<'_, Arc<UploadRetryService>>,
) -> Result<String, String> {
    retry_service.trigger_retry_force().await;
    Ok("Pending upload retry triggered".to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn retry_pending_upload_item_now(
    id: String,
    retry_service: tauri::State<'_, Arc<UploadRetryService>>,
) -> Result<String, String> {
    let trimmed_id = id.trim();
    if trimmed_id.is_empty() {
        return Err("id is required".to_string());
    }

    retry_service.retry_pending_item_now(trimmed_id).await?;
    Ok(format!("Pending upload retry triggered for {trimmed_id}"))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_pending_upload_item(
    id: String,
    pending_store: tauri::State<'_, Arc<PendingStore>>,
    retry_service: tauri::State<'_, Arc<UploadRetryService>>,
) -> Result<String, String> {
    let trimmed_id = id.trim();
    if trimmed_id.is_empty() {
        return Err("id is required".to_string());
    }

    if retry_service.is_running() {
        return Err("retry process is running; wait until it finishes".to_string());
    }

    let exists = pending_store
        .list_pending()
        .into_iter()
        .any(|item| item.id == trimmed_id);
    if !exists {
        return Err(format!("pending item not found: {trimmed_id}"));
    }

    pending_store
        .delete_pending(trimmed_id)
        .map_err(|e| format!("failed to delete pending item: {e}"))?;
    Ok(format!("Pending upload deleted: {trimmed_id}"))
}

#[derive(Debug, Serialize)]
pub struct PendingUploadPreview {
    pub id: String,
    pub pending_type: String,
    pub target_url: String,
    pub file_label: Option<String>,
    pub content_type: Option<String>,
    pub byte_size: usize,
    pub kind: String,
    pub mime_type: String,
    pub content: String,
    pub truncated: bool,
    pub context_json: Option<String>,
}

const MAX_PENDING_IMAGE_PREVIEW_BYTES: usize = 10 * 1024 * 1024;
const MAX_PENDING_TEXT_PREVIEW_BYTES: usize = 128 * 1024;
const MAX_PENDING_JSON_PREVIEW_CHARS: usize = 256 * 1024;

fn detect_image_mime(
    bytes: &[u8],
    file_label: Option<&str>,
    content_type: Option<&str>,
) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Some("image/x-icon");
    }

    if let Some(ext) = file_label
        .and_then(|label| std::path::Path::new(label).extension())
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
    {
        match ext.as_str() {
            "png" => return Some("image/png"),
            "jpg" | "jpeg" => return Some("image/jpeg"),
            "gif" => return Some("image/gif"),
            "webp" => return Some("image/webp"),
            "bmp" => return Some("image/bmp"),
            "ico" => return Some("image/x-icon"),
            "svg" => return Some("image/svg+xml"),
            "avif" => return Some("image/avif"),
            _ => {}
        }
    }

    match content_type
        .map(|ct| ct.split(';').next().unwrap_or(ct).trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("image/png") => Some("image/png"),
        Some("image/jpeg" | "image/jpg") => Some("image/jpeg"),
        Some("image/gif") => Some("image/gif"),
        Some("image/webp") => Some("image/webp"),
        Some("image/bmp") => Some("image/bmp"),
        Some("image/x-icon" | "image/vnd.microsoft.icon") => Some("image/x-icon"),
        Some("image/svg+xml") => Some("image/svg+xml"),
        Some("image/avif") => Some("image/avif"),
        _ => None,
    }
}

fn extract_pending_file_hints(
    meta: &fusou_upload::pending_store::PendingMeta,
) -> (Option<String>, Option<String>, Option<String>) {
    let context_json = meta.context.as_deref().map(|raw| {
        serde_json::from_str::<serde_json::Value>(raw)
            .and_then(|val| serde_json::to_string_pretty(&val))
            .unwrap_or_else(|_| raw.to_string())
    });

    if let Some(raw) = meta.context.as_deref() {
        if let Ok(context) = serde_json::from_str::<UploadContext>(raw) {
            match context {
                UploadContext::Asset {
                    relative_path,
                    key,
                    content_type,
                    ..
                } => {
                    let label = if relative_path.trim().is_empty() {
                        Some(key)
                    } else {
                        Some(relative_path)
                    };
                    return (label, content_type, context_json);
                }
                UploadContext::Snapshot { .. } | UploadContext::Custom(_) => {}
            }
        }
    }

    let label = meta
        .headers
        .get("remote-path")
        .or_else(|| meta.headers.get("Remote-Path"))
        .cloned();
    let content_type = meta
        .headers
        .get("content-type")
        .or_else(|| meta.headers.get("Content-Type"))
        .cloned();
    (label, content_type, context_json)
}

fn truncate_utf8_chars(input: &str, max_chars: usize) -> (String, bool) {
    if input.chars().count() <= max_chars {
        return (input.to_string(), false);
    }
    let truncated: String = input.chars().take(max_chars).collect();
    (truncated, true)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_pending_upload_preview(
    id: String,
    pending_store: tauri::State<'_, Arc<PendingStore>>,
) -> Result<PendingUploadPreview, String> {
    let trimmed_id = id.trim();
    if trimmed_id.is_empty() {
        return Err("id is required".to_string());
    }

    let meta = pending_store
        .list_pending()
        .into_iter()
        .find(|item| item.id == trimmed_id)
        .ok_or_else(|| format!("pending item not found: {trimmed_id}"))?;

    let bytes = pending_store
        .read_data(&meta)
        .map_err(|e| format!("failed to read pending upload payload: {e}"))?;
    let byte_size = bytes.len();
    let pending_type = classify_pending_type(&meta.target_url, meta.context.as_deref());
    let (file_label, content_type, context_json) = extract_pending_file_hints(&meta);

    if let Some(image_mime) =
        detect_image_mime(&bytes, file_label.as_deref(), content_type.as_deref())
    {
        if byte_size <= MAX_PENDING_IMAGE_PREVIEW_BYTES {
            use base64::Engine as _;
            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return Ok(PendingUploadPreview {
                id: meta.id,
                pending_type,
                target_url: meta.target_url,
                file_label,
                content_type,
                byte_size,
                kind: "image".to_string(),
                mime_type: image_mime.to_string(),
                content: format!("data:{image_mime};base64,{encoded}"),
                truncated: false,
                context_json,
            });
        }
    }

    if let Ok(json_value) = serde_json::from_slice::<serde_json::Value>(&bytes) {
        let pretty = serde_json::to_string_pretty(&json_value)
            .unwrap_or_else(|_| String::from_utf8_lossy(&bytes).into_owned());
        let (content, truncated) = truncate_utf8_chars(&pretty, MAX_PENDING_JSON_PREVIEW_CHARS);
        return Ok(PendingUploadPreview {
            id: meta.id,
            pending_type,
            target_url: meta.target_url,
            file_label,
            content_type,
            byte_size,
            kind: "json".to_string(),
            mime_type: "application/json".to_string(),
            content,
            truncated,
            context_json,
        });
    }

    let truncated = byte_size > MAX_PENDING_TEXT_PREVIEW_BYTES;
    let slice = if truncated {
        &bytes[..MAX_PENDING_TEXT_PREVIEW_BYTES]
    } else {
        &bytes[..]
    };
    let content = String::from_utf8_lossy(slice).into_owned();
    let mime_type = content_type
        .clone()
        .unwrap_or_else(|| "text/plain".to_string());

    Ok(PendingUploadPreview {
        id: meta.id,
        pending_type,
        target_url: meta.target_url,
        file_label,
        content_type,
        byte_size,
        kind: "text".to_string(),
        mime_type,
        content,
        truncated,
        context_json,
    })
}

#[derive(Debug, Serialize)]
pub struct PendingRetryItemStatus {
    pub id: String,
    pub pending_type: String,
    pub attempt_count: u32,
    pub created_at: u64,
    pub last_attempt_at: Option<u64>,
    pub next_due_at: u64,
    pub seconds_until_next_due: u64,
    pub expires_at: u64,
}

#[derive(Debug, Serialize)]
pub struct PendingRetryStatus {
    pub total_pending: usize,
    pub due_now_count: usize,
    pub max_attempts: u32,
    pub interval_seconds: u64,
    pub ttl_seconds: u64,
    pub now_epoch_seconds: u64,
    pub next_due_at: Option<u64>,
    pub items: Vec<PendingRetryItemStatus>,
}

#[derive(Debug, Serialize)]
pub struct ShipGrowthSuppressionEntryStatus {
    pub key: String,
    pub expires_at_ms: u64,
    pub hash_prefix: String,
}

#[derive(Debug, Serialize)]
pub struct ShipGrowthSuppressionStatus {
    pub scope: Option<String>,
    pub entries: Vec<ShipGrowthSuppressionEntryStatus>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_pending_upload_retry_status(
    pending_store: tauri::State<'_, Arc<PendingStore>>,
) -> Result<PendingRetryStatus, String> {
    let configs = configs::get_user_configs_for_app();
    let retry = &configs.asset_sync.retry;
    let interval_seconds = retry.get_interval_seconds();
    let ttl_seconds = retry.get_ttl_seconds();
    let max_attempts = retry.get_max_attempts();
    let now = UploadRetryService::now_epoch_seconds();

    let pending_items = pending_store.list_pending();
    let mut due_now_count = 0usize;

    let mut items: Vec<PendingRetryItemStatus> = pending_items
        .into_iter()
        .map(|meta| {
            let next_due_at = UploadRetryService::next_due_epoch_seconds(&meta, interval_seconds);
            let seconds_until_next_due = next_due_at.saturating_sub(now);
            if seconds_until_next_due == 0 {
                due_now_count += 1;
            }

            let pending_type = classify_pending_type(&meta.target_url, meta.context.as_deref());

            PendingRetryItemStatus {
                id: meta.id,
                pending_type,
                attempt_count: meta.attempt_count,
                created_at: meta.created_at,
                last_attempt_at: meta.last_attempt_at,
                next_due_at,
                seconds_until_next_due,
                expires_at: meta.created_at.saturating_add(ttl_seconds),
            }
        })
        .collect();

    items.sort_by_key(|item| item.next_due_at);
    let next_due_at = items.first().map(|item| item.next_due_at);

    Ok(PendingRetryStatus {
        total_pending: items.len(),
        due_now_count,
        max_attempts,
        interval_seconds,
        ttl_seconds,
        now_epoch_seconds: now,
        next_due_at,
        items,
    })
}

fn classify_pending_type(target_url: &str, context_raw: Option<&str>) -> String {
    let Some(raw) = context_raw else {
        return classify_by_target(target_url);
    };

    let Ok(context) = serde_json::from_str::<UploadContext>(raw) else {
        return classify_by_target(target_url);
    };

    match context {
        UploadContext::Asset { .. } => "asset_upload".to_string(),
        UploadContext::Snapshot { .. } => "snapshot_upload".to_string(),
        UploadContext::Custom(value) => {
            let provider = value
                .get("provider")
                .and_then(|v| v.as_str())
                .filter(|v| !v.is_empty());
            let operation = value
                .get("operation")
                .and_then(|v| v.as_str())
                .filter(|v| !v.is_empty());

            match (provider, operation) {
                (Some(provider), Some(operation)) => format!("{provider}_{operation}"),
                (Some(provider), None) => format!("{provider}_custom"),
                (None, Some(operation)) => {
                    if operation == "upload" {
                        let target = target_url.trim();
                        if !target.is_empty() && target != "localfs" {
                            return format!("cloud_upload:{target}");
                        }
                    }
                    operation.to_string()
                }
                (None, None) => classify_by_target(target_url),
            }
        }
    }
}

fn classify_by_target(target_url: &str) -> String {
    let target = target_url.trim();
    if target.is_empty() {
        return "unknown".to_string();
    }
    if target == "localfs" {
        return "localfs_write".to_string();
    }
    if target.starts_with("http://") || target.starts_with("https://") {
        return "http_upload".to_string();
    }
    format!("cloud_upload:{target}")
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_ship_growth_suppression_status(
) -> Result<Option<ShipGrowthSuppressionStatus>, String> {
    Ok(
        crate::senders::ship_growth_sender::get_suppression_status().map(|status| {
            ShipGrowthSuppressionStatus {
                scope: status.scope,
                entries: status
                    .entries
                    .into_iter()
                    .map(|entry| ShipGrowthSuppressionEntryStatus {
                        key: entry.key,
                        expires_at_ms: entry.expires_at_ms,
                        hash_prefix: entry.hash.chars().take(12).collect(),
                    })
                    .collect(),
            }
        }),
    )
}

#[derive(Debug, Serialize)]
pub struct QuestTreeSuppressionEntryStatus {
    pub key: String,
    pub expires_at_ms: u64,
    pub hash_prefix: String,
}

#[derive(Debug, Serialize)]
pub struct QuestTreeSuppressionStatus {
    pub scope: Option<String>,
    pub entries: Vec<QuestTreeSuppressionEntryStatus>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_quest_tree_suppression_status(
) -> Result<Option<QuestTreeSuppressionStatus>, String> {
    Ok(
        crate::senders::quest_tree_sender::get_suppression_status().map(|status| {
            QuestTreeSuppressionStatus {
                scope: status.scope,
                entries: status
                    .entries
                    .into_iter()
                    .map(|entry| QuestTreeSuppressionEntryStatus {
                        key: entry.key,
                        expires_at_ms: entry.expires_at_ms,
                        hash_prefix: entry.hash.chars().take(12).collect(),
                    })
                    .collect(),
            }
        }),
    )
}

#[derive(Debug, Serialize)]
pub struct RemodelSuppressionEntryStatus {
    pub key: String,
    pub expires_at_ms: u64,
    pub hash_prefix: String,
}

#[derive(Debug, Serialize)]
pub struct RemodelSuppressionStatus {
    pub scope: Option<String>,
    pub entries: Vec<RemodelSuppressionEntryStatus>,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_remodel_suppression_status() -> Result<Option<RemodelSuppressionStatus>, String> {
    Ok(
        crate::senders::remodel_sender::get_suppression_status().map(|status| {
            RemodelSuppressionStatus {
                scope: status.scope,
                entries: status
                    .entries
                    .into_iter()
                    .map(|entry| RemodelSuppressionEntryStatus {
                        key: entry.key,
                        expires_at_ms: entry.expires_at_ms,
                        hash_prefix: entry.hash.chars().take(12).collect(),
                    })
                    .collect(),
            }
        }),
    )
}

// Removed: use notify::show via internal callers when needed.

/// Tauri command to get all stored logs
#[tauri::command]
pub fn get_all_logs() -> Vec<MessageVisitor> {
    crate::builder_setup::logger::get_all_logs_internal()
}

/// Enable or disable live `LOG_EVENT` streaming to the main WebView.
#[tauri::command]
pub fn set_log_stream_enabled(enabled: bool) {
    crate::builder_setup::logger::set_log_stream_enabled(enabled);
}

/// Get user's provider refresh token from Supabase (provider_tokens table).
/// Uses RLS (Row Level Security) via Authorization header for user identification.
#[tauri::command(rename_all = "snake_case")]
#[allow(clippy::used_underscore_binding)] // Preserves Tauri IPC argument name
pub async fn get_user_tokens(
    _provider_hint: String,
    auth_manager: tauri::State<'_, Arc<Mutex<AuthManager<FileStorage>>>>,
) -> Result<Option<String>, String> {
    let manager = {
        let guard = auth_manager
            .lock()
            .map_err(|e| format!("auth_manager lock poisoned: {e}"))?;
        guard.clone()
    };

    let provider = CloudProviderFactory::canonicalize_provider_name(&_provider_hint)
        .unwrap_or(GOOGLE_PROVIDER_KEY);

    manager
        .fetch_provider_token(provider)
        .await
        .map_err(|e| format!("Failed to fetch provider token: {e}"))
}

#[cfg(dev)]
#[tauri::command]
pub async fn open_debug_window(window: tauri::Window) {
    match window.get_webview_window("debug") {
        Some(debug_window) => {
            if let Err(e) = debug_window.show() {
                tracing::warn!("failed to show debug window: {}", e);
            }
        }
        None => {
            if let Err(e) = tauri::WebviewWindowBuilder::new(
                window.app_handle(),
                "debug",
                tauri::WebviewUrl::App("/debug".into()),
            )
            .fullscreen(false)
            .title("fusou-debug")
            .build()
            {
                tracing::warn!("failed to build debug window: {}", e);
            }
        }
    }
}

#[cfg(dev)]
#[tauri::command]
pub async fn close_debug_window(window: tauri::Window) {
    if let Some(debug_window) = window.get_webview_window("debug") {
        if let Err(e) = debug_window.close() {
            tracing::warn!("failed to close debug window: {}", e);
        }
    } else {
        tracing::warn!("no window labeled 'debug' found");
    }
}

use crate::error::AuthError;
use crate::storage::Storage;
use crate::types::{DatasetToken, DatasetTokenStore, Session};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use chrono::{DateTime, Duration, Utc};
use reqwest::Client;
use serde::Deserialize;
use std::sync::Arc;
use tokio::sync::Mutex;
use tracing;
use uuid::{Uuid, Variant};

const SUPABASE_URL_EMBED: Option<&str> = option_env!("PUBLIC_SUPABASE_URL");
const SUPABASE_PUBLISHABLE_KEY_EMBED: Option<&str> = option_env!("PUBLIC_SUPABASE_PUBLISHABLE_KEY");
// Fallback TTL when Supabase response omits expires_in (seconds)
const DEFAULT_ACCESS_TOKEN_TTL_SECS: i64 = 55 * 60; // 55 minutes to refresh before typical 60m expiry

fn masked_error_payload(input: &str) -> String {
    if cfg!(debug_assertions) {
        return input.to_string();
    }
    if input.trim().is_empty() {
        String::new()
    } else {
        "********".to_string()
    }
}

#[derive(Clone)]
pub struct AuthConfig {
    pub supabase_url: String,
    pub api_key: String,
    /// path for token requests (default: "/auth/v1/token")
    pub refresh_path: String,
    /// when token is expiring within this many seconds, proactively refresh
    pub refresh_margin_secs: i64,
}

impl Default for AuthConfig {
    fn default() -> Self {
        Self::dataset_only()
    }
}

impl AuthConfig {
    /// Configuration for dataset-token-only operation without Supabase credentials.
    #[must_use]
    pub fn dataset_only() -> Self {
        Self {
            supabase_url: String::new(),
            api_key: String::new(),
            refresh_path: "/auth/v1/token".to_string(),
            refresh_margin_secs: 30,
        }
    }

    /// Returns true when both Supabase URL and publishable/anon key are configured.
    #[must_use]
    pub fn has_supabase_config(&self) -> bool {
        !self.supabase_url.trim().is_empty() && !self.api_key.trim().is_empty()
    }
}

fn non_encrypted_non_empty(value: Option<String>) -> Option<String> {
    value.and_then(|v| {
        let trimmed = v.trim();
        if trimmed.is_empty() || trimmed.starts_with("encrypted:") {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

pub struct AuthManager<S: Storage + 'static> {
    config: Arc<AuthConfig>,
    storage: Arc<S>,
    client: Client,
    // mutex to ensure single-flight refresh
    refresh_lock: Arc<Mutex<()>>,
    // dataset_token cache shared across all clones of this manager
    dataset_token_cache: Arc<Mutex<DatasetTokenStore>>,
    // file path for persistent dataset_token storage (optional)
    dataset_token_path: Arc<std::sync::Mutex<Option<std::path::PathBuf>>>,
    // Current game member used to isolate dataset-token selection.
    active_api_member_id: Arc<std::sync::Mutex<Option<String>>>,
}

impl<S: Storage> Clone for AuthManager<S> {
    fn clone(&self) -> Self {
        Self {
            config: Arc::clone(&self.config),
            storage: Arc::clone(&self.storage),
            client: self.client.clone(),
            refresh_lock: Arc::clone(&self.refresh_lock),
            dataset_token_cache: Arc::clone(&self.dataset_token_cache),
            dataset_token_path: Arc::clone(&self.dataset_token_path),
            active_api_member_id: Arc::clone(&self.active_api_member_id),
        }
    }
}

impl<S: Storage> AuthManager<S> {
    pub fn new(config: AuthConfig, storage: Arc<S>) -> Self {
        Self {
            config: Arc::new(config),
            storage,
            client: Client::new(),
            refresh_lock: Arc::new(Mutex::new(())),
            dataset_token_cache: Arc::new(Mutex::new(DatasetTokenStore::default())),
            dataset_token_path: Arc::new(std::sync::Mutex::new(None)),
            active_api_member_id: Arc::new(std::sync::Mutex::new(None)),
        }
    }

    /// Create with optional persistent dataset_token storage path.
    pub fn new_with_dataset_token_path(
        config: AuthConfig,
        storage: Arc<S>,
        dataset_token_path: Option<std::path::PathBuf>,
    ) -> Self {
        Self {
            config: Arc::new(config),
            storage,
            client: Client::new(),
            refresh_lock: Arc::new(Mutex::new(())),
            dataset_token_cache: Arc::new(Mutex::new(DatasetTokenStore::default())),
            dataset_token_path: Arc::new(std::sync::Mutex::new(dataset_token_path)),
            active_api_member_id: Arc::new(std::sync::Mutex::new(None)),
        }
    }

    /// Set or update the dataset_token persistent storage path.
    pub fn set_dataset_token_path(&self, path: Option<std::path::PathBuf>) {
        if let Ok(mut guard) = self.dataset_token_path.lock() {
            *guard = path;
        }
    }

    /// Set the game member whose dataset token may be selected for uploads.
    pub fn set_active_api_member_id(&self, api_member_id: Option<&str>) {
        if let Ok(mut guard) = self.active_api_member_id.lock() {
            *guard = api_member_id
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
        }
    }

    async fn read_dataset_token_store_from_disk(
        &self,
    ) -> Result<(DatasetTokenStore, bool), AuthError> {
        let path = self
            .dataset_token_path
            .lock()
            .ok()
            .and_then(|guard| guard.clone());

        let Some(path) = path else {
            return Ok((DatasetTokenStore::default(), false));
        };

        match tokio::fs::read_to_string(&path).await {
            Ok(s) => {
                if let Ok(mut store) = serde_json::from_str::<DatasetTokenStore>(&s) {
                    let original_len = store.tokens.len();
                    store.tokens.retain(|dataset_id, token| {
                        is_valid_public_id(dataset_id)
                            && token.dataset_id.as_deref() == Some(dataset_id.as_str())
                    });
                    let dirty = store.tokens.len() != original_len;
                    return Ok((store, dirty));
                }

                if let Ok(single) = serde_json::from_str::<DatasetToken>(&s) {
                    let mut store = DatasetTokenStore::default();
                    if let Some(dataset_id) = single
                        .dataset_id
                        .clone()
                        .filter(|dataset_id| is_valid_public_id(dataset_id))
                    {
                        store.tokens.insert(dataset_id, single);
                        return Ok((store, false));
                    }
                    return Ok((store, true));
                }

                Ok((DatasetTokenStore::default(), false))
            }
            Err(e) => {
                if e.kind() == std::io::ErrorKind::NotFound {
                    Ok((DatasetTokenStore::default(), false))
                } else {
                    Err(AuthError::Other(e.to_string()))
                }
            }
        }
    }

    async fn persist_dataset_token_store(
        &self,
        store: &DatasetTokenStore,
    ) -> Result<(), AuthError> {
        let path = self
            .dataset_token_path
            .lock()
            .ok()
            .and_then(|guard| guard.clone());

        let Some(path) = path else {
            return Ok(());
        };

        let s = serde_json::to_string(store)?;
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| AuthError::Other(e.to_string()))?;
        }
        tokio::fs::write(&path, &s)
            .await
            .map_err(|e| AuthError::Other(e.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    /// Create an AuthManager configured only for v2 `dataset_token` operations without Supabase env vars.
    pub fn new_dataset_only(storage: Arc<S>) -> Self {
        Self::new(AuthConfig::dataset_only(), storage)
    }

    /// Create an AuthManager using optional Supabase env vars when present, falling back to dataset-token-only mode.
    /// Never fails when `PUBLIC_SUPABASE_URL` / `PUBLIC_SUPABASE_PUBLISHABLE_KEY` are absent.
    pub fn from_env_or_dataset_only(storage: Arc<S>) -> Self {
        let supabase_url = non_encrypted_non_empty(
            SUPABASE_URL_EMBED
                .map(str::to_string)
                .or_else(|| std::env::var("PUBLIC_SUPABASE_URL").ok()),
        );
        let api_key = non_encrypted_non_empty(
            SUPABASE_PUBLISHABLE_KEY_EMBED
                .map(str::to_string)
                .or_else(|| std::env::var("PUBLIC_SUPABASE_PUBLISHABLE_KEY").ok()),
        );

        let config = match (supabase_url, api_key) {
            (Some(supabase_url), Some(api_key)) => AuthConfig {
                supabase_url,
                api_key,
                ..AuthConfig::dataset_only()
            },
            _ => AuthConfig::dataset_only(),
        };

        Self::new(config, storage)
    }

    /// Returns true if legacy Supabase Auth/REST endpoints are configured.
    #[must_use]
    pub fn has_supabase_config(&self) -> bool {
        self.config.has_supabase_config()
    }

    /// Create an AuthManager by reading `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_PUBLISHABLE_KEY` from env.
    pub fn from_env(storage: Arc<S>) -> Result<Self, AuthError> {
        // Prefer compile-time optional embedded values (via `option_env!`).
        // If not present at compile time, fall back to runtime lookup.
        let supabase_url = non_encrypted_non_empty(
            SUPABASE_URL_EMBED
                .map(str::to_string)
                .or_else(|| std::env::var("PUBLIC_SUPABASE_URL").ok()),
        )
        .ok_or_else(|| AuthError::Other("PUBLIC_SUPABASE_URL not set".to_string()))?;

        let api_key = non_encrypted_non_empty(
            SUPABASE_PUBLISHABLE_KEY_EMBED
                .map(str::to_string)
                .or_else(|| std::env::var("PUBLIC_SUPABASE_PUBLISHABLE_KEY").ok()),
        )
        .ok_or_else(|| AuthError::Other("PUBLIC_SUPABASE_PUBLISHABLE_KEY not set".to_string()))?;

        let config = AuthConfig {
            supabase_url,
            api_key,
            ..AuthConfig::dataset_only()
        };

        Ok(Self::new(config, storage))
    }

    /// Return a valid access token, refreshing if needed.
    pub async fn get_access_token(&self) -> Result<String, AuthError> {
        // load session
        let Some(session) = self.storage.load_session().await? else {
            return Err(AuthError::NoSession);
        };

        // if expires_at is present and token is still valid -> return
        if let Some(exp) = session.expires_at {
            let now = Utc::now();
            let seconds_until_expiry = (exp - now).num_seconds();
            tracing::debug!("get_access_token: checking token validity, expires_at={}, now={}, seconds_until_expiry={}, refresh_margin={}", 
                exp, now, seconds_until_expiry, self.config.refresh_margin_secs);
            if now + Duration::seconds(self.config.refresh_margin_secs) < exp {
                tracing::debug!(
                    "get_access_token: using cached token (valid for {} more seconds)",
                    seconds_until_expiry
                );
                return Ok(session.access_token);
            }
            tracing::debug!(
                "get_access_token: token expiring soon (within {} seconds), will refresh",
                self.config.refresh_margin_secs
            );
        } else {
            tracing::debug!("get_access_token: no expires_at in session, will refresh");
        }

        // otherwise refresh
        let _guard = self.refresh_lock.lock().await;
        // double-check after acquiring lock
        let Some(session2) = self.storage.load_session().await? else {
            return Err(AuthError::NoSession);
        };

        // if another task refreshed while we were waiting
        if let Some(exp) = session2.expires_at {
            let now = Utc::now();
            let seconds_until_expiry = (exp - now).num_seconds();
            if now + Duration::seconds(self.config.refresh_margin_secs) < exp {
                tracing::debug!("get_access_token: another task refreshed while waiting, using that token (valid for {} seconds)", seconds_until_expiry);
                return Ok(session2.access_token);
            }
        }

        tracing::debug!("get_access_token: calling force_refresh");
        let refreshed = self.force_refresh(&session2).await?;
        tracing::info!("get_access_token: refresh completed");
        Ok(refreshed.access_token)
    }

    pub async fn is_authenticated(&self) -> bool {
        self.get_access_token().await.is_ok()
    }

    pub async fn save_session(&self, session: &Session) -> Result<(), AuthError> {
        self.storage.save_session(session).await
    }

    /// Load the stored session without mutating it (for health checks/diagnostics).
    pub async fn peek_session(&self) -> Result<Option<Session>, AuthError> {
        self.storage.load_session().await
    }

    pub async fn clear(&self) -> Result<(), AuthError> {
        self.storage.clear().await
    }

    /// Force refresh using the stored refresh_token. Returns saved session on success.
    pub async fn force_refresh(&self, current: &Session) -> Result<Session, AuthError> {
        if !self.config.has_supabase_config() {
            return Err(AuthError::Other(
                "Supabase auth is not configured".to_string(),
            ));
        }
        tracing::info!("supabase refresh started");
        if current.refresh_token.trim().is_empty() {
            return Err(AuthError::RefreshFailed("empty refresh token".to_string()));
        }

        // Supabase refresh endpoint requires the grant_type in the query string.
        // See: POST /auth/v1/token?grant_type=refresh_token
        let url = format!(
            "{}{}?grant_type=refresh_token",
            self.config.supabase_url, self.config.refresh_path
        );

        // Send refresh_token as JSON body; some GoTrue deployments expect JSON.
        let body = serde_json::json!({
            "refresh_token": current.refresh_token
        });

        let resp = self
            .client
            .post(&url)
            .header("apikey", &self.config.api_key)
            .header("Authorization", format!("Bearer {}", self.config.api_key))
            .json(&body)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            let masked_body = masked_error_payload(&text);
            tracing::warn!(status = %status, body = %masked_body, "supabase refresh request failed");

            // If the refresh token is invalid/expired/already used, clear and signal re-auth.
            if status == reqwest::StatusCode::BAD_REQUEST
                || status == reqwest::StatusCode::UNAUTHORIZED
            {
                tracing::warn!(
                    "refresh token invalid/expired; clearing session and requesting re-login"
                );
                let _ = self.storage.clear().await;
                return Err(AuthError::RequireReauth(
                    "refresh token invalid or already used; please sign in again".to_string(),
                ));
            }

            return Err(AuthError::RefreshFailed(format!("status {status}")));
        }

        let body: serde_json::Value = resp.json().await?;

        // extract tokens and expiry
        let access_token = body["access_token"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let refresh_token = body
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .map(std::string::ToString::to_string);

        // Supabase should always return a new refresh token on refresh. If missing, stop to avoid
        // reusing the old one (which may already be invalid) and force re-auth.
        let refresh_token = match refresh_token {
            Some(t) if !t.trim().is_empty() => t,
            _ => {
                tracing::warn!("refresh response missing refresh_token; clearing session and requiring re-login");
                let _ = self.storage.clear().await;
                return Err(AuthError::RequireReauth(
                    "refresh_token missing in response; please sign in again".to_string(),
                ));
            }
        };

        let expires_in = body.get("expires_in").and_then(serde_json::Value::as_i64);

        // If expires_in is missing, fall back to a conservative default to avoid hammering refresh.
        let expires_at: Option<DateTime<Utc>> = Some(
            Utc::now() + Duration::seconds(expires_in.unwrap_or(DEFAULT_ACCESS_TOKEN_TTL_SECS)),
        );

        let session = Session {
            access_token: access_token.clone(),
            refresh_token: refresh_token.clone(),
            expires_at,
            token_type: body["token_type"].as_str().map(std::string::ToString::to_string),
        };

        // persist
        self.storage.save_session(&session).await?;
        tracing::info!("supabase session refreshed successfully");

        Ok(session)
    }

    /// Attach bearer to the request builder after ensuring a valid token.
    pub async fn attach_bearer(
        &self,
        mut req: reqwest::RequestBuilder,
    ) -> Result<reqwest::RequestBuilder, AuthError> {
        let token = self.get_access_token().await?;
        req = req.bearer_auth(token);
        Ok(req)
    }

    /// Perform request with automatic refresh-on-401 and one retry.
    ///
    /// `make_request` is a closure that receives a `&reqwest::Client` and returns a `RequestBuilder`.
    /// This allows the function to rebuild the request for a retry after refresh.
    pub async fn request_with_refresh<F>(
        &self,
        make_request: F,
    ) -> Result<reqwest::Response, AuthError>
    where
        F: Fn(&Client) -> reqwest::RequestBuilder,
    {
        // build initial request
        let builder = make_request(&self.client);
        let req = self.attach_bearer(builder).await?;
        let resp = req.send().await?;
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            // attempt refresh once
            let _guard = self.refresh_lock.lock().await;
            // force refresh using stored session
            let s = self.storage.load_session().await?;
            let session = s.ok_or(AuthError::NoSession)?;
            let _ = self.force_refresh(&session).await?;
            // retry request by rebuilding it
            let builder2 = make_request(&self.client);
            let req2 = self.attach_bearer(builder2).await?;
            let resp2 = req2.send().await?;
            return Ok(resp2);
        }
        Ok(resp)
    }

    /// Fetch a provider's refresh token from Supabase provider_tokens table.
    /// Uses RLS (Row Level Security) via Authorization header for user identification.
    pub async fn fetch_provider_token(
        &self,
        provider_name: &str,
    ) -> Result<Option<String>, AuthError> {
        #[derive(Deserialize)]
        struct ProviderTokenRow {
            refresh_token: Option<String>,
        }

        if !self.config.has_supabase_config() {
            return Err(AuthError::Other(
                "Supabase auth is not configured".to_string(),
            ));
        }

        let access_token = self.get_access_token().await?;

        let url = format!("{}/rest/v1/provider_tokens", self.config.supabase_url);

        let response = self
            .client
            .get(&url)
            .header("apikey", &self.config.api_key)
            .header("Authorization", format!("Bearer {access_token}"))
            .query(&[
                // PostgREST requires the "eq." operator for filtering
                ("provider_name", format!("eq.{provider_name}")),
                ("select", "refresh_token".to_string()),
                ("limit", "1".to_string()),
            ])
            .send()
            .await
            .map_err(|e| AuthError::Other(format!("Failed to query provider tokens: {e}")))?;

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(AuthError::Other(format!(
                "Supabase query failed {status}: {body}"
            )));
        }

        let rows: Vec<ProviderTokenRow> = response
            .json()
            .await
            .map_err(|e| AuthError::Other(format!("Failed to parse provider tokens: {e}")))?;

        if let Some(row) = rows.into_iter().find_map(|r| r.refresh_token) {
            if row.trim().is_empty() {
                tracing::debug!("{} refresh token empty", provider_name);
                return Ok(None);
            }
            tracing::debug!("Successfully fetched {} refresh token", provider_name);
            return Ok(Some(row));
        }

        tracing::debug!("No {} tokens found for user", provider_name);
        Ok(None)
    }
}

// MultiSession管理のための拡張メソッド
impl<S: Storage> AuthManager<S> {
    async fn ensure_dataset_token_cache_loaded(&self, cache: &mut DatasetTokenStore) {
        if cache.loaded {
            return;
        }
        if let Ok((disk_store, _dirty)) = self.read_dataset_token_store_from_disk().await {
            for (dataset_id, token) in disk_store.tokens {
                cache.tokens.entry(dataset_id).or_insert(token);
            }
            cache.loaded = true;
        }
    }

    /// dataset_tokenを dataset_id 単位で保存する。
    pub async fn save_dataset_token(&self, token: &DatasetToken) -> Result<(), AuthError> {
        let Some(dataset_id) = token
            .dataset_id
            .clone()
            .filter(|dataset_id| is_valid_public_id(dataset_id))
        else {
            return Err(AuthError::Other(
                "dataset_token dataset_id must be a UUID v4 public_id".to_string(),
            ));
        };

        if let Some(active_member_id) = self
            .active_api_member_id
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
        {
            if token.api_member_id.as_deref() != Some(active_member_id.as_str()) {
                return Err(AuthError::Other(
                    "dataset_token belongs to a different game member".to_string(),
                ));
            }
        }

        let persist_result = {
            let mut cache = self.dataset_token_cache.lock().await;
            self.ensure_dataset_token_cache_loaded(&mut cache).await;
            cache.tokens.insert(dataset_id, token.clone());
            let res = self.persist_dataset_token_store(&cache).await;
            drop(cache);
            res
        };

        if let Err(e) = persist_result {
            tracing::warn!("Failed to persist dataset_token store: {}", e);
        }

        Ok(())
    }

    /// dataset_token ストアを全削除する。
    ///
    /// member_id 切替時など、旧 dataset_id のトークンを再利用したくない場面で使う。
    pub async fn clear_dataset_tokens(&self) -> Result<(), AuthError> {
        let persist_result = {
            let mut cache = self.dataset_token_cache.lock().await;
            cache.tokens.clear();
            cache.loaded = true;
            let res = self.persist_dataset_token_store(&cache).await;
            drop(cache);
            res
        };

        if let Err(e) = persist_result {
            tracing::warn!("Failed to persist cleared dataset_token store: {}", e);
        }

        Ok(())
    }

    /// Remove tokens belonging to one game member while preserving tokens for other members.
    /// Tokens without an owning member are removed because their ownership cannot be verified.
    pub async fn clear_dataset_tokens_for_member(
        &self,
        api_member_id: &str,
    ) -> Result<(), AuthError> {
        let api_member_id = api_member_id.trim();
        let persist_result = {
            let mut cache = self.dataset_token_cache.lock().await;
            self.ensure_dataset_token_cache_loaded(&mut cache).await;
            cache.tokens.retain(|_, token| {
                token
                    .api_member_id
                    .as_deref()
                    .is_some_and(|owner| owner != api_member_id)
            });
            let res = self.persist_dataset_token_store(&cache).await;
            drop(cache);
            res
        };

        if let Err(e) = persist_result {
            tracing::warn!("Failed to persist member-scoped dataset_token cleanup: {}", e);
        }

        Ok(())
    }

    fn has_dataset_token_path(&self) -> bool {
        self.dataset_token_path
            .lock()
            .ok()
            .is_some_and(|guard| guard.is_some())
    }

    /// 指定 dataset_id に紐づく dataset_token を読み込む。
    pub async fn load_dataset_token_for_dataset(
        &self,
        dataset_id: &str,
    ) -> Result<Option<DatasetToken>, AuthError> {
        if !is_valid_public_id(dataset_id) {
            return Ok(None);
        }

        let mut cache = self.dataset_token_cache.lock().await;
        if let Some(token) = cache.tokens.get(dataset_id) {
            return Ok(Some(token.clone()));
        }

        if !self.has_dataset_token_path() {
            return Ok(None);
        }

        let (mut store, dirty) = self.read_dataset_token_store_from_disk().await?;
        if dirty {
            self.persist_dataset_token_store(&store).await?;
        }
        store.loaded = true;
        *cache = store;
        Ok(cache.tokens.get(dataset_id).cloned())
    }

    /// Resolve the dataset_id to use for uploads.
    ///
    /// Priority:
    /// 1. `preferred_dataset_id` when explicitly provided (used by retry paths to keep the original dataset).
    /// 2. The non-expired dataset_id with the latest expiry in cache/disk store.
    pub async fn resolve_dataset_id_for_upload(
        &self,
        preferred_dataset_id: Option<&str>,
    ) -> Option<String> {
        if let Some(preferred) = preferred_dataset_id.map(str::trim).filter(|v| !v.is_empty()) {
            return is_valid_public_id(preferred).then(|| preferred.to_string());
        }

        let now = Utc::now();
        let active_api_member_id = self
            .active_api_member_id
            .lock()
            .ok()
            .and_then(|guard| guard.clone());

        let find_best = |store: &DatasetTokenStore| {
            store
                .tokens
                .iter()
                .filter(|(dataset_id, token)| {
                    is_valid_public_id(dataset_id)
                        && token.dataset_id.as_deref() == Some(dataset_id.as_str())
                        && active_api_member_id.as_deref().is_none_or(|member_id| {
                            token.api_member_id.as_deref() == Some(member_id)
                        })
                        && token.expires_at > now
                })
                .max_by_key(|(_, token)| token.expires_at)
                .map(|(dataset_id, _)| dataset_id.clone())
        };

        let mut cache = self.dataset_token_cache.lock().await;
        if let Some(dataset_id) = find_best(&cache) {
            return Some(dataset_id);
        }

        if !self.has_dataset_token_path() {
            return None;
        }

        let result = if let Ok((mut store, dirty)) = self.read_dataset_token_store_from_disk().await
        {
            if dirty {
                self.persist_dataset_token_store(&store).await.ok();
            }
            store.loaded = true;
            *cache = store;
            find_best(&cache)
        } else {
            None
        };
        drop(cache);
        result
    }

    /// Resolve a non-expired `DatasetToken` for upload or authenticated Worker API calls.
    ///
    /// If `preferred_dataset_id` is supplied and matches a non-expired token in the store,
    /// that token is returned. Otherwise falls back to the active member's latest valid token
    /// (preventing stale local fallback IDs from masking a newly issued `dataset_token`).
    pub async fn resolve_valid_dataset_token_for_upload(
        &self,
        preferred_dataset_id: Option<&str>,
    ) -> Option<DatasetToken> {
        if let Some(preferred) = preferred_dataset_id
            .map(str::trim)
            .filter(|v| !v.is_empty() && is_valid_public_id(v))
        {
            if let Ok(Some(token)) = self.load_dataset_token_for_dataset(preferred).await {
                if token.expires_at > Utc::now() {
                    return Some(token);
                }
            }
        }

        let dataset_id = self.resolve_dataset_id_for_upload(None).await?;
        let token = self
            .load_dataset_token_for_dataset(&dataset_id)
            .await
            .ok()
            .flatten()?;
        if token.expires_at <= Utc::now() {
            return None;
        }
        Some(token)
    }
}

// ============================================================
// v2 anonymous-sync (random UUID public_id + Ed25519 device key)
// ============================================================
//
// 旧 /anonymous-sync (v1) は廃止済み。現行フローは UUID v4 public_id を利用する。
// 現行v2ではサーバーが api_member_id の所有マッピングを一度だけ作成し、
// クライアントは署名済み token の UUID v4 public_id を利用する:
//   - クライアントは Ed25519 keypair を端末で生成・保管し、その公開鍵を register で
//     登録する。以降の refresh は challenge nonce への署名で端末鍵を確認する。
//
// 現在は v2 固定運用。クライアント側は `ensure_dataset_token_v2` を利用する。

use crate::device_key::DeviceKey;

/// /v2/register のレスポンス
#[derive(Debug, Deserialize)]
struct RegisterV2Response {
    device_id: String,
    dataset_token: String,
}

/// /v2/challenge のレスポンス
#[derive(Debug, Deserialize)]
struct ChallengeV2Response {
    nonce: String,
    #[serde(default)]
    #[allow(dead_code)]
    expires_at: Option<i64>,
}

/// /v2/refresh のレスポンス
#[derive(Debug, Deserialize)]
struct RefreshV2Response {
    dataset_token: String,
}

#[derive(Debug)]
struct RegisterV2RecoveryProof {
    device_id: String,
    nonce: String,
    sig: String,
}

#[derive(Debug, Deserialize)]
struct AnonymousSyncErrorResponse {
    error: String,
}

fn classify_anonymous_sync_error(status: reqwest::StatusCode, body: &str) -> Option<AuthError> {
    let parsed = serde_json::from_str::<AnonymousSyncErrorResponse>(body).ok()?;
    match (status, parsed.error.as_str()) {
        (reqwest::StatusCode::NOT_FOUND, "device_unknown_or_revoked" | "device_unknown") => {
            Some(AuthError::DeviceUnknownOrRevoked)
        }
        (reqwest::StatusCode::CONFLICT, "device_revoked") => Some(AuthError::DeviceRevoked),
        _ => None,
    }
}

fn is_valid_public_id(value: &str) -> bool {
    let Ok(uuid) = Uuid::parse_str(value.trim()) else {
        return false;
    };
    uuid.get_version_num() == 4 && uuid.get_variant() == Variant::RFC4122
}

#[derive(Debug, Deserialize)]
struct DatasetTokenClaims {
    dataset_id: String,
    device_id: String,
    exp: i64,
    typ: String,
    aud: String,
}

fn parse_dataset_token_metadata(token: &str) -> Result<(String, String, DateTime<Utc>), AuthError> {
    let mut segments = token.split('.');
    let _header = segments.next();
    let payload = segments.next().ok_or_else(|| {
        AuthError::Other("dataset_token payload is missing".to_string())
    })?;
    let _signature = segments.next().ok_or_else(|| {
        AuthError::Other("dataset_token signature is missing".to_string())
    })?;
    if segments.next().is_some() {
        return Err(AuthError::Other("dataset_token has invalid JWT shape".to_string()));
    }

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(payload)
        .map_err(|_| AuthError::Other("dataset_token payload is not base64url".to_string()))?;
    let claims: DatasetTokenClaims = serde_json::from_slice(&payload_bytes)?;
    if claims.typ != "dataset" || claims.aud != "fusou-upload" {
        return Err(AuthError::Other("dataset_token claims are invalid".to_string()));
    }

    let uuid = Uuid::parse_str(claims.dataset_id.trim())
        .map_err(|_| AuthError::Other("dataset_token dataset_id is not a UUID".to_string()))?;
    if uuid.get_version_num() != 4 || uuid.get_variant() != Variant::RFC4122 {
        return Err(AuthError::Other("dataset_token dataset_id is not a UUID v4".to_string()));
    }

    let device_uuid = Uuid::parse_str(claims.device_id.trim())
        .map_err(|_| AuthError::Other("dataset_token device_id is not a UUID".to_string()))?;
    if device_uuid.get_version_num() != 4 || device_uuid.get_variant() != Variant::RFC4122 {
        return Err(AuthError::Other("dataset_token device_id is not a UUID v4".to_string()));
    }

    let expires_at = DateTime::from_timestamp(claims.exp, 0)
        .ok_or_else(|| AuthError::Other("dataset_token exp is invalid".to_string()))?;
    if expires_at <= Utc::now() {
        return Err(AuthError::Other("dataset_token is expired".to_string()));
    }

    Ok((uuid.to_string(), device_uuid.to_string(), expires_at))
}

impl<S: Storage> AuthManager<S> {
    /// /v2/register を呼んで device_id を取得し、dataset_token を返す。
    /// 成功時は device_key.set_device_id() で確定値を書き戻す。
    ///
    /// 失敗時は device_key 側に値を書き込まないので、再試行できる。
    pub async fn register_device_v2(
        &self,
        api_member_id: &str,
        device_key: &mut DeviceKey,
    ) -> Result<DatasetToken, AuthError> {
        self.register_device_v2_inner(api_member_id, device_key, false, None)
            .await
    }

    async fn register_device_v2_after_server_reset(
        &self,
        api_member_id: &str,
        device_key: &mut DeviceKey,
    ) -> Result<DatasetToken, AuthError> {
        let device_id = device_key.device_id().ok_or_else(|| {
            AuthError::Other(
                "anonymous-sync v2 recovery called before device was registered".to_string(),
            )
        })?;
        let challenge = match self.fetch_challenge_v2(device_id).await {
            Ok(challenge) => challenge,
            Err(AuthError::DeviceUnknownOrRevoked) => {
                // A deleted server row cannot produce a recovery nonce. The
                // public member mapping still authenticates a fresh device
                // registration, while revoked rows remain non-recoverable.
                device_key.clear_device_id().await?;
                return self.register_device_v2(api_member_id, device_key).await;
            }
            Err(error) => return Err(error),
        };
        let api_member_id = api_member_id.trim();
        let message = format!(
            "register|{}|{}|{}",
            device_id, api_member_id, challenge.nonce
        );
        let recovery = RegisterV2RecoveryProof {
            device_id: device_id.to_string(),
            nonce: challenge.nonce,
            sig: device_key.sign_b64(message.as_bytes()),
        };
        self.register_device_v2_inner(api_member_id, device_key, true, Some(recovery))
            .await
    }

    async fn register_device_v2_inner(
        &self,
        api_member_id: &str,
        device_key: &mut DeviceKey,
        replace_existing_device_id: bool,
        recovery: Option<RegisterV2RecoveryProof>,
    ) -> Result<DatasetToken, AuthError> {
        let api_member_id = api_member_id.trim();
        validate_api_member_id(api_member_id)?;

        let url = configs::get_user_configs_for_app()
            .auth
            .get_anonymous_sync_v2_register_endpoint()
            .ok_or_else(|| {
                AuthError::Other("anonymous_sync_v2_register_endpoint not configured".to_string())
            })?;

        let mut body = serde_json::json!({
            "api_member_id": api_member_id,
            "device_pub": device_key.public_key_b64(),
        });
        if let Some(recovery) = recovery {
            body["recovery"] = serde_json::json!({
                "device_id": recovery.device_id,
                "nonce": recovery.nonce,
                "sig": recovery.sig,
            });
        }

        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            tracing::warn!(
                status = %status,
                body = %masked_error_payload(&text),
                "anonymous-sync v2 register failed"
            );
            if let Some(error) = classify_anonymous_sync_error(status, &text) {
                return Err(error);
            }
            return Err(AuthError::RefreshFailed(format!(
                "anonymous-sync v2 register failed: status {status}"
            )));
        }

        let parsed: RegisterV2Response = resp.json().await?;
        if !is_valid_public_id(&parsed.device_id) {
            return Err(AuthError::Other(
                "anonymous-sync v2 register returned an invalid device_id".to_string(),
            ));
        }

        let (dataset_id, token_device_id, expires_at) =
            parse_dataset_token_metadata(&parsed.dataset_token)?;
        if token_device_id != parsed.device_id {
            return Err(AuthError::Other(
                "anonymous-sync v2 register returned a mismatched device_id".to_string(),
            ));
        }

        // Persist the device only after the complete response has passed validation.
        if replace_existing_device_id {
            device_key
                .replace_device_id_after_server_reset(parsed.device_id.clone())
                .await?;
        } else {
            device_key.set_device_id(parsed.device_id.clone()).await?;
        }

        tracing::info!(
            device_id = %parsed.device_id,
            "anonymous-sync v2 register completed"
        );

        Ok(DatasetToken {
            token: parsed.dataset_token,
            expires_at,
            dataset_id: Some(dataset_id),
            api_member_id: None,
            device_id: Some(token_device_id),
        })
    }

    /// /v2/challenge を呼んで nonce を取得する。
    /// nonce はサーバー側 HMAC で 5 分単位のバケットに紐づき、refresh / revoke の
    /// メッセージ署名にそのまま使う。
    async fn fetch_challenge_v2(&self, device_id: &str) -> Result<ChallengeV2Response, AuthError> {
        let base = configs::get_user_configs_for_app()
            .auth
            .get_anonymous_sync_v2_challenge_endpoint()
            .ok_or_else(|| {
                AuthError::Other("anonymous_sync_v2_challenge_endpoint not configured".to_string())
            })?;

        let resp = self
            .client
            .get(&base)
            .query(&[("device_id", device_id)])
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            tracing::warn!(
                status = %status,
                body = %masked_error_payload(&text),
                "anonymous-sync v2 challenge failed"
            );
            if let Some(error) = classify_anonymous_sync_error(status, &text) {
                return Err(error);
            }
            return Err(AuthError::RefreshFailed(format!(
                "anonymous-sync v2 challenge failed: status {status}"
            )));
        }

        let parsed: ChallengeV2Response = resp.json().await?;
        Ok(parsed)
    }

    /// /v2/refresh を呼んで dataset_token を再発行する。
    /// device_key.device_id() が確定済みであることが前提。未登録なら
    /// 呼び出し元で先に register_device_v2 を呼ぶ。
    pub async fn refresh_dataset_token_v2(
        &self,
        api_member_id: &str,
        device_key: &DeviceKey,
    ) -> Result<DatasetToken, AuthError> {
        let api_member_id = api_member_id.trim();
        validate_api_member_id(api_member_id)?;

        let device_id = device_key.device_id().ok_or_else(|| {
            AuthError::Other(
                "refresh_dataset_token_v2 called before device is registered".to_string(),
            )
        })?;

        let challenge = self.fetch_challenge_v2(device_id).await?;
        // refresh メッセージ = nonce そのもの。サーバーは保存済み公開鍵で署名を検証する。
        let sig_b64 = device_key.sign_b64(challenge.nonce.as_bytes());

        let url = configs::get_user_configs_for_app()
            .auth
            .get_anonymous_sync_v2_refresh_endpoint()
            .ok_or_else(|| {
                AuthError::Other("anonymous_sync_v2_refresh_endpoint not configured".to_string())
            })?;

        let body = serde_json::json!({
            "device_id": device_id,
            "api_member_id": api_member_id,
            "nonce": challenge.nonce,
            "sig": sig_b64,
        });

        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            tracing::warn!(
                status = %status,
                body = %masked_error_payload(&text),
                "anonymous-sync v2 refresh failed"
            );
            if let Some(error) = classify_anonymous_sync_error(status, &text) {
                return Err(error);
            }
            return Err(AuthError::RefreshFailed(format!(
                "anonymous-sync v2 refresh failed: status {status}"
            )));
        }

        let parsed: RefreshV2Response = resp.json().await?;
        let (dataset_id, token_device_id, expires_at) =
            parse_dataset_token_metadata(&parsed.dataset_token)?;
        if token_device_id != device_id {
            return Err(AuthError::Other(
                "anonymous-sync v2 refresh returned a mismatched device_id".to_string(),
            ));
        }

        Ok(DatasetToken {
            token: parsed.dataset_token,
            expires_at,
            dataset_id: Some(dataset_id),
            api_member_id: None,
            device_id: Some(token_device_id),
        })
    }

    /// v2 のメイン入口。
    /// - device_key.device_id() が未確定なら register、確定済みなら challenge + refresh。
    /// - 既存 dataset_token が有効期限 1 日以上残っていればそのまま返す (v1 と同方針)。
    pub async fn ensure_dataset_token_v2(
        &self,
        api_member_id: &str,
        device_key: &mut DeviceKey,
        current_token: Option<&DatasetToken>,
    ) -> Result<DatasetToken, AuthError> {
        let api_member_id = api_member_id.trim();
        validate_api_member_id(api_member_id)?;

        let token_identity_mismatch = match current_token {
            Some(token) => match parse_dataset_token_metadata(&token.token) {
                Ok((dataset_id, token_device_id, _)) => {
                    token.dataset_id.as_deref() != Some(dataset_id.as_str())
                        || device_key.device_id() != Some(token_device_id.as_str())
                        || token.api_member_id.as_deref() != Some(api_member_id)
                }
                Err(_) => true,
            },
            None => false,
        };
        let needs_refresh = match current_token {
            Some(token) => {
                if token.expires_at <= Utc::now() + Duration::days(1) {
                    true
                } else {
                    token_identity_mismatch
                }
            }
            None => true,
        };
        if !needs_refresh {
            let mut token = current_token
                .expect("current_token is Some when needs_refresh is false")
                .clone();
            if token.device_id.is_none() {
                if let Ok((_, token_device_id, _)) = parse_dataset_token_metadata(&token.token) {
                    token.device_id = Some(token_device_id);
                }
            }
            return Ok(token);
        }

            if token_identity_mismatch && device_key.device_id().is_some() {
                device_key.clear_device_id().await?;
            }

        let result = if device_key.device_id().is_none() {
            tracing::info!("anonymous-sync v2: device not registered, calling /v2/register");
            self.register_device_v2(api_member_id, device_key).await
        } else {
            tracing::info!("anonymous-sync v2: device already registered, calling /v2/refresh");
            match self
                .refresh_dataset_token_v2(api_member_id, device_key)
                .await
            {
                Ok(token) => Ok(token),
                Err(AuthError::DeviceUnknownOrRevoked) => {
                    tracing::warn!(
                        "anonymous-sync v2: stored device is unavailable; attempting signed-key re-registration"
                    );
                    self.register_device_v2_after_server_reset(api_member_id, device_key)
                        .await
                }
                Err(error) => Err(error),
            }
        };

        result.map(|mut token| {
            token.api_member_id = Some(api_member_id.to_string());
            token
        })
    }

    /// /v2/login-ping を呼び出して、FUSOU-APP 経由のゲーム最終ログイン日時を記録する。
    /// 認証には既存の署名済み dataset_token のみを使用し、生の api_member_id は送信しない。
    pub async fn send_login_ping_v2(&self, dataset_token: &str) -> Result<(), AuthError> {
        let token = dataset_token.trim();
        if token.is_empty() {
            return Err(AuthError::Other("dataset_token is empty".to_string()));
        }

        let refresh_endpoint = configs::get_user_configs_for_app()
            .auth
            .get_anonymous_sync_v2_refresh_endpoint()
            .ok_or_else(|| {
                AuthError::Other("anonymous_sync_v2_refresh_endpoint not configured".to_string())
            })?;
        let endpoint = derive_anonymous_sync_v2_login_ping_endpoint(&refresh_endpoint)
            .ok_or_else(|| {
                AuthError::Other(
                    "failed to derive anonymous_sync_v2 login-ping endpoint".to_string(),
                )
            })?;

        let resp = self
            .client
            .post(&endpoint)
            .header("X-Dataset-Token", token)
            .json(&serde_json::json!({}))
            .timeout(std::time::Duration::from_secs(5))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            tracing::warn!(
                status = %status,
                body = %masked_error_payload(&text),
                "anonymous-sync v2 login-ping failed"
            );
            return Err(AuthError::Other(format!(
                "anonymous-sync v2 login-ping failed: status {status}"
            )));
        }

        tracing::debug!("anonymous-sync v2 login-ping recorded");
        Ok(())
    }
}

fn derive_anonymous_sync_v2_login_ping_endpoint(refresh_endpoint: &str) -> Option<String> {
    let trimmed = refresh_endpoint.trim().trim_end_matches('/');
    let prefix = trimmed.strip_suffix("/refresh")?;
    if prefix.is_empty() {
        return None;
    }
    Some(format!("{prefix}/login-ping"))
}

/// api_member_id を厳格検証する。KC は 10 桁前後の整数を返すため、
/// サーバー側バリデーション (`/^[0-9]{1,16}$/`) と同じ条件をクライアントでも適用する。
fn validate_api_member_id(value: &str) -> Result<(), AuthError> {
    if value.is_empty() {
        return Err(AuthError::Other(
            "api_member_id must be non-empty".to_string(),
        ));
    }
    if value.len() > 16 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AuthError::Other(
            "api_member_id must be 1..=16 ASCII digits".to_string(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_unknown_or_revoked_refresh_response_is_recoverable() {
        assert!(matches!(
            classify_anonymous_sync_error(
                reqwest::StatusCode::NOT_FOUND,
                r#"{"error":"device_unknown_or_revoked"}"#,
            ),
            Some(AuthError::DeviceUnknownOrRevoked)
        ));
        assert!(classify_anonymous_sync_error(
            reqwest::StatusCode::NOT_FOUND,
            r#"{"error":"route_not_found"}"#,
        )
        .is_none());
        assert!(matches!(
            classify_anonymous_sync_error(
                reqwest::StatusCode::NOT_FOUND,
                r#"{"error":"device_unknown"}"#,
            ),
            Some(AuthError::DeviceUnknownOrRevoked)
        ));
        assert!(classify_anonymous_sync_error(
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            r#"{"error":"device_unknown_or_revoked"}"#,
        )
        .is_none());
    }

    #[test]
    fn revoked_registration_is_not_treated_as_recoverable() {
        assert!(matches!(
            classify_anonymous_sync_error(
                reqwest::StatusCode::CONFLICT,
                r#"{"error":"device_revoked"}"#,
            ),
            Some(AuthError::DeviceRevoked)
        ));
    }

    #[tokio::test]
    async fn member_scoped_cleanup_preserves_other_members_tokens() {
        let manager = AuthManager::new(
            AuthConfig {
                supabase_url: "https://example.test".to_string(),
                api_key: "test-key".to_string(),
                refresh_path: "/auth/v1/token".to_string(),
                refresh_margin_secs: 30,
            },
            Arc::new(crate::storage::InMemoryStorage::new()),
        );
        let member_a_dataset = "11111111-1111-4111-8111-111111111111".to_string();
        let member_b_dataset = "22222222-2222-4222-8222-222222222222".to_string();
        let unowned_dataset = "33333333-3333-4333-8333-333333333333".to_string();

        {
            let mut cache = manager.dataset_token_cache.lock().await;
            cache.tokens.insert(
                member_a_dataset.clone(),
                DatasetToken {
                    token: "member-a-token".to_string(),
                    expires_at: Utc::now(),
                    dataset_id: Some(member_a_dataset.clone()),
                    api_member_id: Some("member-a".to_string()),
                    device_id: None,
                },
            );
            cache.tokens.insert(
                member_b_dataset.clone(),
                DatasetToken {
                    token: "member-b-token".to_string(),
                    expires_at: Utc::now(),
                    dataset_id: Some(member_b_dataset.clone()),
                    api_member_id: Some("member-b".to_string()),
                    device_id: None,
                },
            );
            cache.tokens.insert(
                unowned_dataset.clone(),
                DatasetToken {
                    token: "unowned-token".to_string(),
                    expires_at: Utc::now(),
                    dataset_id: Some(unowned_dataset.clone()),
                    api_member_id: None,
                    device_id: None,
                },
            );
        }

        manager
            .clear_dataset_tokens_for_member("member-a")
            .await
            .unwrap();

        let (has_a, has_b, has_unowned) = {
            let cache = manager.dataset_token_cache.lock().await;
            (
                cache.tokens.contains_key(&member_a_dataset),
                cache.tokens.contains_key(&member_b_dataset),
                cache.tokens.contains_key(&unowned_dataset),
            )
        };
        assert!(!has_a);
        assert!(has_b);
        assert!(!has_unowned);
    }

    async fn read_http_request(stream: &mut tokio::net::TcpStream) -> (String, String, String) {
        use tokio::io::AsyncReadExt;

        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let header_end = loop {
            let n = stream.read(&mut chunk).await.expect("read request chunk");
            assert!(n > 0, "unexpected EOF while reading HTTP headers");
            buf.extend_from_slice(&chunk[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };

        let header_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
        let mut lines = header_str.lines();
        let request_line = lines.next().unwrap_or_default().to_string();
        let content_length = lines
            .find_map(|line| {
                let (k, v) = line.split_once(':')?;
                if k.trim().eq_ignore_ascii_case("content-length") {
                    v.trim().parse::<usize>().ok()
                } else {
                    None
                }
            })
            .unwrap_or(0);

        while buf.len() < header_end + content_length {
            let n = stream.read(&mut chunk).await.expect("read request body");
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }

        let body = String::from_utf8_lossy(&buf[header_end..header_end + content_length]).to_string();
        (request_line, header_str.to_ascii_lowercase(), body)
    }

    #[tokio::test]
    async fn request_with_refresh_retries_after_401_and_decodes_gzip_refresh_response() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;
        use tokio::io::AsyncWriteExt;
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind listener");
        let addr = listener.local_addr().expect("local addr");

        let server = tokio::spawn(async move {
            // 1st request: GET /protected with stale token -> 401 Unauthorized
            let (mut s1, _) = listener.accept().await.expect("accept 1");
            let (req_line1, headers1, _) = read_http_request(&mut s1).await;
            assert!(req_line1.starts_with("GET /protected "));
            assert!(headers1.contains("authorization: bearer stale-access-token\r\n"));
            s1.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();

            // 2nd request: POST /auth/v1/token?grant_type=refresh_token -> 200 OK (gzip JSON)
            let (mut s2, _) = listener.accept().await.expect("accept 2");
            let (req_line2, headers2, body2) = read_http_request(&mut s2).await;
            assert!(req_line2.starts_with("POST /auth/v1/token?grant_type=refresh_token "));
            assert!(headers2.contains("apikey: test-publishable-key\r\n"));
            assert!(headers2.contains("accept-encoding:") && headers2.contains("gzip"));
            let parsed_refresh: serde_json::Value = serde_json::from_str(&body2).unwrap();
            assert_eq!(parsed_refresh["refresh_token"], "initial-refresh-token");

            let refresh_json = br#"{"access_token":"fresh-access-token","refresh_token":"rotated-refresh-token","expires_in":3600,"token_type":"bearer"}"#;
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(refresh_json).unwrap();
            let gzipped = encoder.finish().unwrap();

            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                gzipped.len()
            );
            s2.write_all(header.as_bytes()).await.unwrap();
            s2.write_all(&gzipped).await.unwrap();

            // 3rd request: retried GET /protected with fresh token -> 200 OK
            let (mut s3, _) = listener.accept().await.expect("accept 3");
            let (req_line3, headers3, _) = read_http_request(&mut s3).await;
            assert!(req_line3.starts_with("GET /protected "));
            assert!(headers3.contains("authorization: bearer fresh-access-token\r\n"));
            let ok_body = br#"{"ok":true}"#;
            let resp3 = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                ok_body.len()
            );
            s3.write_all(resp3.as_bytes()).await.unwrap();
            s3.write_all(ok_body).await.unwrap();
        });

        let storage = Arc::new(crate::storage::InMemoryStorage::new());
        storage
            .save_session(&Session {
                access_token: "stale-access-token".to_string(),
                refresh_token: "initial-refresh-token".to_string(),
                expires_at: Some(Utc::now() + Duration::minutes(30)),
                token_type: Some("bearer".to_string()),
            })
            .await
            .unwrap();

        let base_url = format!("http://{addr}");
        let manager = AuthManager::new(
            AuthConfig {
                supabase_url: base_url.clone(),
                api_key: "test-publishable-key".to_string(),
                refresh_path: "/auth/v1/token".to_string(),
                refresh_margin_secs: 30,
            },
            Arc::clone(&storage),
        );

        let protected_url = format!("{base_url}/protected");
        let resp = manager
            .request_with_refresh(|client| client.get(&protected_url))
            .await
            .expect("request_with_refresh should succeed");

        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let payload: serde_json::Value = resp.json().await.unwrap();
        assert_eq!(payload["ok"], true);

        let updated = storage.load_session().await.unwrap().expect("session saved");
        assert_eq!(updated.access_token, "fresh-access-token");
        assert_eq!(updated.refresh_token, "rotated-refresh-token");

        server.await.unwrap();
    }

    #[tokio::test]
    async fn force_refresh_clears_session_on_unauthorized_http_response() {
        use tokio::io::AsyncWriteExt;
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind listener");
        let addr = listener.local_addr().expect("local addr");

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.expect("accept");
            let (req_line, _, _) = read_http_request(&mut stream).await;
            assert!(req_line.starts_with("POST /auth/v1/token?grant_type=refresh_token "));
            let err_body = br#"{"error":"invalid_grant"}"#;
            let resp = format!(
                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                err_body.len()
            );
            stream.write_all(resp.as_bytes()).await.unwrap();
            stream.write_all(err_body).await.unwrap();
        });

        let storage = Arc::new(crate::storage::InMemoryStorage::new());
        storage
            .save_session(&Session {
                access_token: "expired-access".to_string(),
                refresh_token: "revoked-refresh".to_string(),
                expires_at: Some(Utc::now() - Duration::seconds(10)),
                token_type: Some("bearer".to_string()),
            })
            .await
            .unwrap();

        let manager = AuthManager::new(
            AuthConfig {
                supabase_url: format!("http://{addr}"),
                api_key: "test-publishable-key".to_string(),
                refresh_path: "/auth/v1/token".to_string(),
                refresh_margin_secs: 30,
            },
            Arc::clone(&storage),
        );

        let err = manager
            .get_access_token()
            .await
            .expect_err("expired session with 401 refresh must fail");
        assert!(matches!(err, AuthError::RequireReauth(_)));
        assert!(storage.load_session().await.unwrap().is_none());

        server.await.unwrap();
    }

    #[tokio::test]
    async fn save_and_member_cleanup_preserve_existing_tokens_on_disk() {
        let temp_dir = std::env::temp_dir().join(format!(
            "fusou-auth-token-persist-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let token_path = temp_dir.join("dataset_tokens.json");

        let config = AuthConfig {
            supabase_url: "https://example.test".to_string(),
            api_key: "test-key".to_string(),
            refresh_path: "/auth/v1/token".to_string(),
            refresh_margin_secs: 30,
        };
        let storage = Arc::new(crate::storage::InMemoryStorage::new());

        let dataset_a = "11111111-1111-4111-8111-111111111111".to_string();
        let dataset_b = "22222222-2222-4222-8222-222222222222".to_string();

        let manager_a = AuthManager::new_with_dataset_token_path(
            config.clone(),
            Arc::clone(&storage),
            Some(token_path.clone()),
        );
        manager_a
            .save_dataset_token(&DatasetToken {
                token: "tok-a".to_string(),
                expires_at: Utc::now() + Duration::hours(1),
                dataset_id: Some(dataset_a.clone()),
                api_member_id: Some("member-a".to_string()),
                device_id: None,
            })
            .await
            .unwrap();

        // New manager instance with empty in-memory cache saving another dataset token
        let manager_b = AuthManager::new_with_dataset_token_path(
            config.clone(),
            Arc::clone(&storage),
            Some(token_path.clone()),
        );
        manager_b
            .save_dataset_token(&DatasetToken {
                token: "tok-b".to_string(),
                expires_at: Utc::now() + Duration::hours(1),
                dataset_id: Some(dataset_b.clone()),
                api_member_id: Some("member-b".to_string()),
                device_id: None,
            })
            .await
            .unwrap();

        let verifier = AuthManager::new_with_dataset_token_path(
            config.clone(),
            Arc::clone(&storage),
            Some(token_path.clone()),
        );
        assert!(verifier
            .load_dataset_token_for_dataset(&dataset_a)
            .await
            .unwrap()
            .is_some());
        assert!(verifier
            .load_dataset_token_for_dataset(&dataset_b)
            .await
            .unwrap()
            .is_some());

        // New manager clearing member-a must keep member-b on disk
        let manager_c = AuthManager::new_with_dataset_token_path(config, storage, Some(token_path.clone()));
        manager_c.clear_dataset_tokens_for_member("member-a").await.unwrap();

        let (disk_store, _) = manager_c.read_dataset_token_store_from_disk().await.unwrap();
        assert!(!disk_store.tokens.contains_key(&dataset_a));
        assert!(disk_store.tokens.contains_key(&dataset_b));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn dataset_only_auth_manager_operates_without_supabase_config() {
        let storage = Arc::new(crate::storage::InMemoryStorage::new());
        let manager = AuthManager::new_dataset_only(Arc::clone(&storage));
        assert!(!manager.has_supabase_config());

        // Legacy Supabase-backed operations return clean errors instead of panicking or dialing empty URLs.
        let dummy_session = Session {
            access_token: "expired".to_string(),
            refresh_token: "refresh".to_string(),
            expires_at: Some(Utc::now() - Duration::minutes(5)),
            token_type: Some("bearer".to_string()),
        };
        assert!(manager.force_refresh(&dummy_session).await.is_err());
        assert!(manager.fetch_provider_token("google").await.is_err());

        // Valid dataset_token can still be saved and resolved for uploads.
        let dataset_id = "11111111-1111-4111-8111-111111111111".to_string();
        manager.set_active_api_member_id(Some("123456"));
        manager
            .save_dataset_token(&DatasetToken {
                token: "signed-dataset-jwt".to_string(),
                expires_at: Utc::now() + Duration::days(3),
                dataset_id: Some(dataset_id.clone()),
                api_member_id: Some("123456".to_string()),
                device_id: Some("22222222-2222-4222-8222-222222222222".to_string()),
            })
            .await
            .unwrap();

        let resolved = manager
            .resolve_valid_dataset_token_for_upload(None)
            .await
            .expect("valid dataset token should resolve");
        assert_eq!(resolved.dataset_id.as_deref(), Some(dataset_id.as_str()));
        assert_eq!(resolved.token, "signed-dataset-jwt");

        // Passing a stale/fallback UUID v4 that has no stored token must fall back to the valid token.
        let fallback_resolved = manager
            .resolve_valid_dataset_token_for_upload(Some("99999999-9999-4999-8999-999999999999"))
            .await
            .expect("fallback UUID without stored token must resolve active valid token");
        assert_eq!(
            fallback_resolved.dataset_id.as_deref(),
            Some(dataset_id.as_str())
        );
        assert_eq!(fallback_resolved.token, "signed-dataset-jwt");
    }

    #[test]
    fn derive_login_ping_endpoint_from_refresh_url() {
        assert_eq!(
            derive_anonymous_sync_v2_login_ping_endpoint(
                "https://fusou.dev/api/auth/anonymous-sync/v2/refresh"
            ),
            Some("https://fusou.dev/api/auth/anonymous-sync/v2/login-ping".to_string())
        );
        assert_eq!(
            derive_anonymous_sync_v2_login_ping_endpoint(
                "http://localhost:4321/api/auth/anonymous-sync/v2/refresh/"
            ),
            Some("http://localhost:4321/api/auth/anonymous-sync/v2/login-ping".to_string())
        );
        assert_eq!(
            derive_anonymous_sync_v2_login_ping_endpoint("/refresh"),
            None
        );
        assert_eq!(
            derive_anonymous_sync_v2_login_ping_endpoint("https://fusou.dev/api/other"),
            None
        );
    }
}

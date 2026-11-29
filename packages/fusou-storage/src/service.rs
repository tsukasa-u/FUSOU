use kc_api::database::table::{GetDataTableEncode, PortTableEncode};
use std::{future::Future, pin::Pin, sync::Arc};
use tokio::sync::{Mutex, OnceCell};

use crate::providers::{LocalFileSystemProvider, R2StorageProvider};
use fusou_upload::{PendingStore, UploadRetryService};

// Global singleton for StorageService to avoid repeated initialization
static STORAGE_SERVICE_INSTANCE: OnceCell<StorageService> = OnceCell::const_new();
static STORAGE_SERVICE_INIT_LOCK: OnceCell<Mutex<()>> = OnceCell::const_new();

pub type StorageFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug)]
pub enum StorageError {
    Io(std::io::Error),
    Operation(String),
    #[allow(dead_code)]
    Authentication,
}

impl std::fmt::Display for StorageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(err) => write!(f, "io error: {err}"),
            Self::Operation(reason) => write!(f, "{reason}"),
            Self::Authentication => write!(f, "authentication failed"),
        }
    }
}

impl std::error::Error for StorageError {}

impl From<std::io::Error> for StorageError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

pub trait StorageProvider: Send + Sync {
    fn name(&self) -> &'static str;

    /// Whether this provider participates in integration jobs.
    /// Providers should consider both their own capabilities (feature flags)
    /// and user config (e.g., allow_* gates) when deciding.
    fn supports_integration(&self) -> bool {
        true
    }

    fn write_get_data_table<'a>(
        &'a self,
        period_tag: &'a str,
        table: &'a GetDataTableEncode,
    ) -> StorageFuture<'a, Result<(), StorageError>>;

    fn write_port_table<'a>(
        &'a self,
        period_tag: &'a str,
        table: &'a PortTableEncode,
        maparea_id: i64,
        mapinfo_no: i64,
    ) -> StorageFuture<'a, Result<(), StorageError>>;

    fn integrate_port_table<'a>(
        &'a self,
        period_tag: &'a str,
    ) -> StorageFuture<'a, Result<(), StorageError>>;
}

static PORT_TABLE_ACCESS_GUARD: OnceCell<Mutex<()>> = OnceCell::const_new();

pub async fn acquire_port_table_guard() -> tokio::sync::MutexGuard<'static, ()> {
    PORT_TABLE_ACCESS_GUARD
        .get_or_init(|| async { Mutex::new(()) })
        .await
        .lock()
        .await
}

#[derive(Clone)]
pub struct StorageService {
    providers: Arc<[Arc<dyn StorageProvider>]>,
}

impl StorageService {
    /// Get or initialize the singleton StorageService instance.
    /// This ensures initialization happens only once, avoiding redundant logs and provider creation.
    pub async fn get_instance(
        pending_store: Arc<PendingStore>,
        retry_service: Arc<UploadRetryService>,
    ) -> Option<&'static Self> {
        if let Some(instance) = STORAGE_SERVICE_INSTANCE.get() {
            return Some(instance);
        }

        let _guard = STORAGE_SERVICE_INIT_LOCK
            .get_or_init(|| async { Mutex::new(()) })
            .await
            .lock()
            .await;

        if let Some(instance) = STORAGE_SERVICE_INSTANCE.get() {
            return Some(instance);
        }

        let service = Self::initialize(pending_store, retry_service)?;
        let _ = STORAGE_SERVICE_INSTANCE.set(service);
        STORAGE_SERVICE_INSTANCE.get()
    }

    /// Internal initialization - called only once by get_instance
    fn initialize(
        pending_store: Arc<PendingStore>,
        retry_service: Arc<UploadRetryService>,
    ) -> Option<Self> {
        let app_configs = configs::get_user_configs_for_app();
        let allow_auth = app_configs.auth.get_allow_auth();
        let database_config = app_configs.database;
        let mut providers: Vec<Arc<dyn StorageProvider>> = Vec::new();

        tracing::info!(
            "Initializing storage service: allow_auth={}, local={}, shared_cloud={}",
            allow_auth,
            database_config.get_allow_data_to_local(),
            database_config.get_allow_data_to_shared_cloud()
        );

        if database_config.get_allow_data_to_local() {
            tracing::debug!("Attempting to initialize local filesystem storage provider");
            match LocalFileSystemProvider::try_new(
                database_config.local.get_output_directory(),
                Arc::clone(&pending_store),
                Arc::clone(&retry_service),
            ) {
                Ok(provider) => {
                    tracing::info!("Local filesystem storage provider initialized");
                    providers.push(Arc::new(provider));
                }
                Err(err) => {
                    tracing::error!("Failed to initialize local storage provider: {err}");
                }
            }
        }

        // Add R2 storage provider only when authentication master switch and shared cloud sync are both enabled
        if allow_auth && database_config.get_allow_data_to_shared_cloud() {
            tracing::debug!("Attempting to initialize R2 storage provider");
            providers.push(Arc::new(R2StorageProvider::new(
                pending_store,
                retry_service,
            )));
            tracing::info!("R2 storage provider initialized");
        } else if database_config.get_allow_data_to_shared_cloud() && !allow_auth {
            tracing::info!(
                "R2 storage provider skipped because authentication is disabled (app.auth.allow_auth = false)"
            );
        }

        if providers.is_empty() {
            tracing::warn!("No storage providers initialized - storage disabled");
            None
        } else {
            tracing::info!(
                "Storage service initialized with {} provider(s)",
                providers.len()
            );
            Some(Self {
                providers: Arc::from(providers),
            })
        }
    }

    /// Legacy compatibility method - deprecated, use get_instance instead
    #[deprecated(
        note = "Use get_instance() for singleton pattern to avoid repeated initialization"
    )]
    pub fn resolve(
        pending_store: Arc<PendingStore>,
        retry_service: Arc<UploadRetryService>,
    ) -> Option<Self> {
        Self::initialize(pending_store, retry_service)
    }

    /// Returns true if at least one initialized provider supports integration jobs.
    pub fn any_provider_supports_integration(&self) -> bool {
        self.providers.iter().any(|p| p.supports_integration())
    }

    pub async fn write_get_data_table(&self, period_tag: &str, table: GetDataTableEncode) {
        let table = Arc::new(table);
        let period: Arc<str> = Arc::from(period_tag);
        let mut handles = Vec::with_capacity(self.providers.len());
        for provider in self.providers.iter() {
            let provider = Arc::clone(provider);
            let table_ref = Arc::clone(&table);
            let period_ref = Arc::clone(&period);
            let provider_name = provider.name();
            let handle = tokio::spawn(async move {
                if let Err(err) = provider
                    .write_get_data_table(&period_ref, &table_ref)
                    .await
                {
                    tracing::warn!(
                        "{provider_name} storage failed to write get_data_table: {err}"
                    );
                }
            });
            handles.push(handle);
        }
        for handle in handles {
            let _ = handle.await;
        }
    }

    pub async fn write_port_table(
        &self,
        period_tag: &str,
        table: PortTableEncode,
        maparea_id: i64,
        mapinfo_no: i64,
    ) -> bool {
        tracing::info!(
            "StorageService::write_port_table called: period={}, map={}-{}, provider_count={}",
            period_tag,
            maparea_id,
            mapinfo_no,
            self.providers.len()
        );

        let table = Arc::new(table);
        let period: Arc<str> = Arc::from(period_tag);
        let mut handles = Vec::with_capacity(self.providers.len());
        for provider in self.providers.iter() {
            let provider = Arc::clone(provider);
            let table_ref = Arc::clone(&table);
            let period_ref = Arc::clone(&period);
            let provider_name = provider.name();

            tracing::info!(
                "Dispatching write_port_table to provider: {provider_name} for map {maparea_id}-{mapinfo_no}"
            );

            let handle = tokio::spawn(async move {
                if let Err(err) = provider
                    .write_port_table(&period_ref, &table_ref, maparea_id, mapinfo_no)
                    .await
                {
                    tracing::warn!(
                        "{provider_name} storage failed to write port_table: {err}"
                    );
                    false
                } else {
                    tracing::info!(
                        "{provider_name} storage successfully wrote port_table for map {maparea_id}-{mapinfo_no}"
                    );
                    true
                }
            });
            handles.push(handle);
        }
        let mut any_success = false;
        for handle in handles {
            match handle.await {
                Ok(success) => {
                    any_success |= success;
                }
                Err(e) => {
                    tracing::error!("write_port_table task join error: {e}");
                }
            }
        }
        if !any_success {
            tracing::error!(
                "StorageService::write_port_table failed for all providers: period={period_tag}, map={maparea_id}-{mapinfo_no}"
            );
        }
        any_success
    }

    pub async fn integrate_port_table(&self, period_tag: &str) {
        let period: Arc<str> = Arc::from(period_tag);
        let mut handles = Vec::with_capacity(self.providers.len());
        for provider in self.providers.iter() {
            let provider_name = provider.name();

            // Enable integration only when the provider indicates support
            // (provider internally considers feature flags and config gates).
            if !provider.supports_integration() {
                tracing::debug!(
                    "Skipping integration for provider {provider_name} (supports_integration=false)",
                );
                continue;
            }

            let provider = Arc::clone(provider);
            let period_ref = Arc::clone(&period);
            let handle = tokio::spawn(async move {
                if let Err(err) = provider.integrate_port_table(&period_ref).await {
                    tracing::warn!(
                        "{provider_name} storage failed to integrate port_table: {err}"
                    );
                }
            });
            handles.push(handle);
        }
        for handle in handles {
            let _ = handle.await;
        }
    }
}

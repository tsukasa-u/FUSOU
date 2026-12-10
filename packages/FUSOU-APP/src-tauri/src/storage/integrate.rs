use crate::{
    auth::period_tag,
    storage::service::{acquire_port_table_guard, StorageService},
};
use fusou_upload::{PendingStore, UploadRetryService};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

// Prevent concurrent integration jobs from running
static INTEGRATION_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

pub fn integrate_port_table(
    pending_store: Arc<PendingStore>,
    retry_service: Arc<UploadRetryService>,
) {
    // Quick check to prevent redundant integration jobs
    if INTEGRATION_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        tracing::info!("Integration already in progress, skipping this trigger");
        return;
    }

    tokio::task::spawn(async move {
        let Some(storage_service) =
            StorageService::get_instance(pending_store, retry_service).await
        else {
            INTEGRATION_IN_PROGRESS.store(false, Ordering::SeqCst);
            return;
        };

        let _guard = acquire_port_table_guard().await;

        tracing::info!("Start to integrate port table in cloud storage");

        let Some(pariod_tag) = period_tag::get_period_tag().await else {
            tracing::warn!("integrate: kc-period tag is unavailable; skipping port table integration to protect data integrity");
            INTEGRATION_IN_PROGRESS.store(false, Ordering::SeqCst);
            return;
        };
        match tokio::time::timeout(
            tokio::time::Duration::from_secs(3600), // 1 hour timeout
            storage_service.integrate_port_table(&pariod_tag),
        )
        .await
        {
            Ok(()) => {
                tracing::info!("Finished integrate port table tasks");
            }
            Err(_) => {
                tracing::error!("Integration timeout after 1 hour");
            }
        }

        INTEGRATION_IN_PROGRESS.store(false, Ordering::SeqCst);
    });
}

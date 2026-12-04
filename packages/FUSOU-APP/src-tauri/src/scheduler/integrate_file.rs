use crate::builder_setup::bidirectional_channel::get_scheduler_integrate_bidirectional_channel;
use crate::storage::integrate;
use crate::storage::service::StorageService;
use fusou_upload::{PendingStore, UploadRetryService};
use proxy_https::{bidirectional_channel, proxy_server_https::setup_default_crypto_provider};
use std::sync::Arc;
use tokio_cron_scheduler::{JobBuilder, JobScheduler};

pub fn start_scheduler(pending_store: Arc<PendingStore>, retry_service: Arc<UploadRetryService>) {
    let configs = configs::get_user_configs_for_app();
    let db_config = configs.database;

    let scheduler_cron = db_config.get_integration_schedule_cron();

    tokio::spawn(async move {
        // Initialize storage service and check if any provider supports integration.
        if let Some(service) = StorageService::get_instance(Arc::clone(&pending_store), Arc::clone(&retry_service))
            .await {
            if !service.any_provider_supports_integration() {
                tracing::info!("No providers support integration; scheduler will not start");
                return;
            }
        } else {
            tracing::info!("No storage providers initialized; scheduler will not start");
            return;
        }

        let job = match JobBuilder::new()
            .with_timezone(chrono_tz::Asia::Tokyo)
            .with_cron_job_type()
            .with_schedule(&scheduler_cron)
        {
            Ok(builder) => match builder
                .with_run_async(Box::new(move |uuid, mut l| {
                    let pending_store = Arc::clone(&pending_store);
                    let retry_service = Arc::clone(&retry_service);
                    Box::pin(async move {
                        let next_tick = l.next_tick_for_job(uuid).await;
                        match next_tick {
                            Ok(Some(ts)) => {
                                tracing::info!("Storage integration job running at {ts:?}");
                                integrate::integrate_port_table(pending_store, retry_service);
                            }
                            _ => {
                                tracing::warn!(
                                    "Could not get next tick for storage integration job"
                                );
                            }
                        }
                    })
                }))
                .build()
            {
                Ok(job) => job,
                Err(e) => {
                    tracing::error!("Failed to build job: {e}");
                    return;
                }
            },
            Err(e) => {
                tracing::error!("Failed to create job builder: {e}");
                return;
            }
        };

        let sched = match JobScheduler::new().await {
            Ok(sched) => sched,
            Err(e) => {
                tracing::error!("Failed to create new JobScheduler: {}", e);
                return;
            }
        };
        if let Err(e) = sched.add(job).await {
            tracing::error!("Failed to add job to scheduler: {}", e);
        }
        if let Err(e) = sched.start().await {
            tracing::error!("Failed to start scheduler: {}", e);
        }

        // Is this necessary?
        setup_default_crypto_provider();

        let slave = get_scheduler_integrate_bidirectional_channel().clone_slave();
        loop {
            tokio::select! {
                recv_msg = slave.recv() => {
                    match recv_msg {
                        None => {
                            tracing::warn!("Received None message");
                        },
                        Some(bidirectional_channel::StatusInfo::SHUTDOWN { status, message }) => {
                            tracing::info!("Received shutdown message: {} {}", status, message);
                            let _ = slave.send(bidirectional_channel::StatusInfo::SHUTDOWN {
                                status: "SHUTTING DOWN".to_string(),
                                message: "Integrate scheduler is shutting down".to_string(),
                            }).await;
                            break;
                        },
                        Some(bidirectional_channel::StatusInfo::HEALTH { status, message }) => {
                            tracing::info!("Received health message: {} {}", status, message);
                            let _ = slave.send(bidirectional_channel::StatusInfo::HEALTH {
                                status: "RUNNING".to_string(),
                                message: "Integrate scheduler is running".to_string(),
                            }).await;
                        },
                        _ => {}
                    }
                },
                _ = tokio::signal::ctrl_c() => {
                    break;
                },
            }
        }
    });
}

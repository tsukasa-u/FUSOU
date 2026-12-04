use chrono::{TimeZone, Utc};
use chrono_tz::Asia::Tokyo;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;
use time::macros::format_description;
use tracing::{Event, Subscriber};
use tracing_appender::non_blocking::WorkerGuard;
use tracing_appender::rolling::{RollingFileAppender, Rotation};
use tracing_subscriber::filter::LevelFilter;
use tracing_subscriber::fmt::time::LocalTime;
use tracing_subscriber::layer::{Context, Layer, SubscriberExt};
use tracing_subscriber::registry;

use crate::util::get_ROAMING_DIR;

static GUARD_WORKER: OnceLock<WorkerGuard> = OnceLock::new();

static LOG_FILE_NAME: OnceLock<String> = OnceLock::new();

// Global ring-buffer log storage (O(1) eviction instead of O(N) Vec::drain)
static LOG_STORAGE: OnceLock<Mutex<VecDeque<MessageVisitor>>> = OnceLock::new();

// Only emit live LOG_EVENT IPC payloads while the Logs viewer is mounted
static LOG_STREAM_ENABLED: AtomicBool = AtomicBool::new(false);

const MAX_LOGS: usize = 2000; // Maximum number of logs to keep in memory

pub fn set_log_stream_enabled(enabled: bool) {
    LOG_STREAM_ENABLED.store(enabled, Ordering::Release);
}

pub fn get_log_file_name() -> String {
    LOG_FILE_NAME
        .get()
        .cloned()
        .unwrap_or_else(|| "fusou-app.log".to_string())
}

#[derive(Default, Clone, serde::Serialize)]
pub struct MessageVisitor {
    #[serde(skip_serializing_if = "Option::is_none")]
    datetime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    level: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_type: Option<String>,
}

impl tracing::field::Visit for MessageVisitor {
    fn record_debug(&mut self, field: &tracing::field::Field, value: &dyn std::fmt::Debug) {
        match field.name() {
            "method" => self.method = Some(format!("{value:?}")),
            "uri" => self.uri = Some(format!("{value:?}")),
            "status" => self.status = Some(format!("{value:?}")),
            "content_type" => self.content_type = Some(format!("{value:?}")),
            "message" => self.message = Some(format!("{value:?}")),
            _ => {}
        }
    }
}

pub struct FrontendSenderLayer {
    app_handle: tauri::AppHandle,
}

impl<S> Layer<S> for FrontendSenderLayer
where
    S: Subscriber + for<'a> registry::LookupSpan<'a>,
{
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let metadata = event.metadata();
        let level = metadata.level();
        let target = metadata.target();

        let mut visitor = MessageVisitor::default();
        event.record(&mut visitor);

        let utc: chrono::NaiveDateTime = Utc::now().naive_utc();
        let jst: chrono::DateTime<chrono_tz::Tz> = Tokyo.from_utc_datetime(&utc);
        // let formatted = jst.format("%Y-%m-%dT%H:%M:%S.%3f%z").to_string();
        let formatted = jst.format("%Y-%m-%dT%H:%M:%S.%3f").to_string();

        visitor.datetime = Some(formatted);
        visitor.level = Some(level.to_string());
        visitor.target = Some(target.to_string());
        #[cfg(debug_assertions)]
        {
            visitor.metadata = Some(format!("{metadata:?}"));
        }

        // Only clone when the Logs viewer is actively streaming; otherwise move directly into storage.
        let emit_payload = LOG_STREAM_ENABLED
            .load(Ordering::Acquire)
            .then(|| visitor.clone());

        // Store log in memory BEFORE emitting so get_all_logs() snapshots never miss an emitted event.
        if let Some(storage) = LOG_STORAGE.get() {
            if let Ok(mut logs) = storage.lock() {
                if logs.len() >= MAX_LOGS {
                    logs.pop_front();
                }
                logs.push_back(visitor);
            }
        }

        if let Some(payload) = emit_payload {
            self.app_handle
                .emit_to(
                    crate::window::host::MAIN_WEBVIEW_LABEL,
                    crate::events::LOG_EVENT,
                    &payload,
                )
                .ok();
        }
    }
}

/// Internal function to get all stored logs (called by tauri command)
pub fn get_all_logs_internal() -> Vec<MessageVisitor> {
    LOG_STORAGE
        .get()
        .and_then(|storage| storage.lock().ok())
        .map(|logs| logs.iter().cloned().collect())
        .unwrap_or_default()
}

pub fn setup(app: &tauri::App) {
    // Initialize log storage
    let _ = LOG_STORAGE.set(Mutex::new(VecDeque::with_capacity(MAX_LOGS)));

    let log_path = get_ROAMING_DIR().join("log");
    let log_file_name = format!("fusou-app-v{}.log", app.package_info().version);
    let _ = LOG_FILE_NAME.set(log_file_name);

    let file_appender = RollingFileAppender::new(
        Rotation::NEVER,
        log_path,
        LOG_FILE_NAME.get().map_or("fusou-app.log", String::as_str),
    );
    let (non_blocking_appender, guard) = tracing_appender::non_blocking(file_appender);
    let _ = GUARD_WORKER.set(guard);

    let timer = LocalTime::new(format_description!(
        "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:6][offset_hour sign:mandatory]:[offset_minute]"
    ));

    let file_layer = tracing_subscriber::fmt::layer()
        .with_timer(timer.clone())
        .with_writer(non_blocking_appender)
        .with_level(true)
        .with_file(true)
        .with_line_number(true)
        .with_target(true)
        .log_internal_errors(true)
        .with_ansi(false)
        .with_filter(LevelFilter::WARN);

    let console_layer = tracing_subscriber::fmt::layer()
        .with_timer(timer)
        .pretty()
        .with_file(false)
        .with_line_number(false)
        .with_target(true)
        .compact()
        .with_filter(LevelFilter::INFO);

    let frontend_layer = (FrontendSenderLayer {
        app_handle: app.handle().clone(),
    })
    .with_filter(LevelFilter::INFO);

    let registry = tracing_subscriber::registry()
        .with(file_layer)
        .with(console_layer)
        .with(frontend_layer);

    let _ = tracing::subscriber::set_global_default(registry);
}

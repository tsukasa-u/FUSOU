use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::Duration,
};

const INTERVAL: Duration = Duration::from_millis(25);

fn current_rss_bytes() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let mut fields = status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))?
        .split_whitespace();
    let kib = fields.next()?.parse::<u64>().ok()?;
    (fields.next()? == "kB").then_some(())?;
    kib.checked_mul(1024)
}

pub(crate) struct RssStage(Option<ActiveStage>);

struct ActiveStage {
    stage: &'static str,
    start: Option<u64>,
    sampler: Option<(Arc<AtomicBool>, JoinHandle<Option<u64>>)>,
}

impl RssStage {
    pub(crate) fn start(stage: &'static str) -> Self {
        if !cfg!(target_os = "linux")
            || std::env::var_os("FUSOU_TESTPLAY_STAGE_RSS").as_deref()
                != Some(std::ffi::OsStr::new("1"))
        {
            return Self(None);
        }

        let start = current_rss_bytes();
        let sampler = if stage == "before_exchange" {
            None
        } else {
            let stop = Arc::new(AtomicBool::new(false));
            let signal = Arc::clone(&stop);
            thread::Builder::new()
                .name("tlsn-stage-rss".into())
                .spawn(move || {
                    let mut peak = None;
                    while !signal.load(Ordering::Acquire) {
                        peak = peak.max(current_rss_bytes());
                        thread::park_timeout(INTERVAL);
                    }
                    peak
                })
                .ok()
                .map(|worker| (stop, worker))
        };
        Self(Some(ActiveStage {
            stage,
            start,
            sampler,
        }))
    }

    pub(crate) fn finish(&mut self, outcome: &'static str) {
        let Some(ActiveStage {
            stage,
            start,
            sampler,
        }) = self.0.take()
        else {
            return;
        };
        let end = current_rss_bytes();
        let sampled = sampler.and_then(|(stop, worker)| {
            stop.store(true, Ordering::Release);
            worker.thread().unpark();
            worker.join().ok().flatten()
        });
        let sample_interval_ms = (stage != "before_exchange").then_some(INTERVAL.as_millis());
        let value = serde_json::json!({
            "event": "testplay_stage_rss",
            "stage": stage,
            "outcome": outcome,
            "rssStartBytes": start,
            "rssEndBytes": end,
            "rssPeakBytes": start.max(end).max(sampled),
            "sampleIntervalMs": sample_interval_ms
        });
        // Fixed fields only. Diagnostic I/O must not fail the proof or cleanup.
        use std::io::Write;
        let _ = writeln!(std::io::stderr().lock(), "{value}");
    }
}

impl Drop for RssStage {
    fn drop(&mut self) {
        self.finish("interrupted");
    }
}

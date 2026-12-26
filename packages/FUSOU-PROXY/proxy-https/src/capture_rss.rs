use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread::{self, JoinHandle},
    time::Duration,
};

const INTERVAL: Duration = Duration::from_millis(25);

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RssSample {
    total_bytes: u64,
    anon_bytes: Option<u64>,
    file_bytes: Option<u64>,
    shmem_bytes: Option<u64>,
    capture_recorder_capacity_bytes: usize,
}

fn current_rss() -> Option<RssSample> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let bytes = |name: &str| {
        let mut fields = status
            .lines()
            .find_map(|line| line.strip_prefix(name))?
            .split_whitespace();
        let kib = fields.next()?.parse::<u64>().ok()?;
        (fields.next()? == "kB").then_some(())?;
        kib.checked_mul(1024)
    };
    Some(RssSample {
        total_bytes: bytes("VmRSS:")?,
        anon_bytes: bytes("RssAnon:"),
        file_bytes: bytes("RssFile:"),
        shmem_bytes: bytes("RssShmem:"),
        capture_recorder_capacity_bytes: crate::capture_io::recorder_capacity_bytes(),
    })
}

fn peak_sample(samples: impl IntoIterator<Item = Option<RssSample>>) -> Option<RssSample> {
    samples
        .into_iter()
        .flatten()
        .max_by_key(|sample| sample.total_bytes)
}

pub(crate) struct RssStage(Option<ActiveStage>);

struct ActiveStage {
    stage: &'static str,
    start: Option<RssSample>,
    sampler: Option<(Arc<AtomicBool>, JoinHandle<Option<RssSample>>)>,
}

impl RssStage {
    pub(crate) fn checkpoint(stage: &'static str) {
        Self::sample(stage, false).finish("completed");
    }

    pub(crate) fn start(stage: &'static str) -> Self {
        Self::sample(stage, true)
    }

    fn sample(stage: &'static str, continuous: bool) -> Self {
        if !cfg!(target_os = "linux")
            || std::env::var_os("FUSOU_TESTPLAY_STAGE_RSS").as_deref()
                != Some(std::ffi::OsStr::new("1"))
        {
            return Self(None);
        }

        let start = current_rss();
        let sampler = if continuous {
            let stop = Arc::new(AtomicBool::new(false));
            let signal = Arc::clone(&stop);
            thread::Builder::new()
                .name("tlsn-stage-rss".into())
                .spawn(move || {
                    let mut peak = None;
                    while !signal.load(Ordering::Acquire) {
                        peak = peak_sample([peak, current_rss()]);
                        thread::park_timeout(INTERVAL);
                    }
                    peak
                })
                .ok()
                .map(|worker| (stop, worker))
        } else {
            None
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
        let end = current_rss();
        let sample_interval_ms = sampler.as_ref().map(|_| INTERVAL.as_millis());
        let sampled = sampler.and_then(|(stop, worker)| {
            stop.store(true, Ordering::Release);
            worker.thread().unpark();
            worker.join().ok().flatten()
        });
        let peak = peak_sample([start, sampled, end]);
        let value = serde_json::json!({
            "event": "testplay_stage_rss",
            "stage": stage,
            "outcome": outcome,
            "rssStartBytes": start.map(|sample| sample.total_bytes),
            "rssEndBytes": end.map(|sample| sample.total_bytes),
            "rssPeakBytes": peak.map(|sample| sample.total_bytes),
            "rssBreakdown": { "start": start, "peak": peak, "end": end },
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

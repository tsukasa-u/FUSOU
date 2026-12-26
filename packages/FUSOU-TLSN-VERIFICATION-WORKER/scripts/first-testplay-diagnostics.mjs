import { constants, fdatasyncSync, writeFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDiagnosticUtc, projectBrowserDiagnostic } from "./first-testplay-browser-diagnostics.mjs";

const RUN_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const MAX_LINES = 2048;
const MAX_TUNNEL_LINES = 1024;
const MAX_BROWSER_DENIAL_LINES = 128;
const MAX_LINE_LENGTH = 16_384;
const MAX_JOURNAL_BYTES = 1024 * 1024;
const TRANSPORT_STAGES = new Set([
  "notary_tcp_connect", "notary_admission", "game_tcp_connect", "mpc_configuration",
  "prover_stream_setup", "game_tls_handshake", "request_buffer_write", "game_response_read",
  "http_first_plaintext", "http_headers_complete", "http_body_complete",
  "game_response_parse", "prover_stream_close", "prover_finalization", "transcript_proof",
  "prover_close", "notary_driver_close", "notary_attestation_send", "notary_attestation_read",
]);
const SDK_CAPTURE_STAGES = new Map([
  ["TLSN MPC handshake completed", ["game_tls_handshake", "completed"]],
  ["TLSN MPC handshake failed", ["game_tls_handshake", "failed"]],
  ["TLSN first origin application record received online", ["first_encrypted_response_online", "completed"]],
  ["TLSN first origin application record deferred", ["first_encrypted_response_deferred", "completed"]],
  ["TLSN origin TCP read reached EOF", ["origin_tcp_read_eof", "completed"]],
  ["TLSN deferred response decryption started", ["deferred_response_decryption", "started"]],
  ["TLSN deferred response decryption completed", ["deferred_response_decryption", "completed"]],
  ["TLSN deferred response decryption failed", ["deferred_response_decryption", "failed"]],
]);
const CAPTURE_EVENTS = [
  ["capture_busy", "TLSN capture unavailable while a prior capture is active"],
  ["capture_not_prepared", "TLSN capture is not prepared; forwarding require_info"],
  ["request_framing_ineligible", "TLSN capture requires a bounded Content-Length"],
  ["capture_admission_busy", "TLSN capture admission was claimed concurrently"],
  ["capture_ingress_unavailable", "TLSN ingress capacity unavailable"],
  ["capture_preparation_failed", "TLSN binding preparation failed"],
  ["fallback_before_send", "TLSN attempt unavailable before origin send"],
  ["fallback_before_send", "TLSN capture unavailable before origin send"],
  ["fallback_before_send", "TLSN exchange could not start before origin send"],
  ["fallback_before_send", "TLSN request serialization failed before origin send"],
  ["fallback_not_sent", "TLSN origin request was not sent; using ordinary proxy"],
  ["capture_outcome_unknown", "Experimental TLSN capture failed after origin outcome became ambiguous"],
  ["proof_failed", "TLSN proof pipeline failed after browser response"],
  ["proof_completed", "TLSN proof pipeline completed"],
  ["verification_started", "TLSN Worker verification started"],
  ["verification_failed", "TLSN Presentation, Worker verification, or signed Result validation failed"],
  ["verification_deferred", "TLSN Presentation verification deferred"],
  ["verification_completed", "TLSN Presentation, Worker verification, and signed Result validation completed"],
  ["result_delivery_started", "TLSN Result delivery started"],
  ["result_delivery_failed", "TLSN Result finalization or local delivery failed"],
  ["result_delivered", "TLSN Result finalization and local delivery completed"],
  ["capture_stopped", "TLSN proof pipeline stopped without retry"],
  ["cleanup_unconfirmed", "TLSN owned tasks did not finish within cleanup budget"],
  ["capture_stopped_before_response", "TLSN capture stopped before browser response"],
  ["origin_response_received", "TLSN protocol exchange response received"],
  ["mpc_configuration_failed", "TLSN Origin request could not be sent"],
  ["tls_setup_failed", "TLSN Origin TLS certificate validation or handshake failed"],
  ["transcript_proof_completed", "TLSN transcript proof generation completed"],
  ["notary_attestation_verified", "TLSN Notary attestation exchange and validation completed"],
  ["presentation_handoff_completed", "TLSN Presentation serialization and handoff completed"],
  ["capture_finished", "TLSN capture finished after origin response"],
];
const FAILURE_REASONS = [
  ["exchange_deadline", "TLSN absolute exchange deadline exceeded"],
  ["exchange_cancelled", "TLSN transport cancelled"],
  ["exchange_cancelled", "TLSN exchange cancelled"],
  ["notary_connect_failed", "TLSN Notary connection failed before origin transport"],
  ["notary_admission_failed", "TLSN Notary Session grant admission failed before origin transport"],
  ["notary_pin_mismatch", "TLSN Notary admission signature did not match the pinned key"],
  ["origin_connect_failed", "TLSN origin connection failed"],
  ["origin_write_unconfirmed", "TLSN origin write failed; Game Server receipt is UNKNOWN"],
  ["origin_trust_unavailable", "platform TLS trust store is unavailable or invalid"],
  ["origin_tls_failed", "TLSN TLS validation or handshake failed"],
  ["origin_response_failed", "TLSN origin response read failed"],
  ["attestation_limit", "TLSN Notary attestation exceeds the explicit local byte limit"],
];
const TERMINAL_STATES = new Set([
  "prover_finalization_failed", "transcript_commit_failed", "prove_failed",
  "attestation_request_failed", "notary_failed", "attestation_validation_failed",
  "presentation_failed", "proof_failed", "presentation_verification_failed",
  "verification_deferred", "worker_unavailable", "trigger_verification_failed",
  "worker_verification_failed", "result_signing_failed", "artifact_delivery_failed",
  "result_ready", "result_delivered", "cancelled", "deadline_exceeded", "unattested",
  "cleanup_unconfirmed",
]);

function projectTransportStage(at, scopes, text) {
  const message = text.split(" version: HTTP/", 1)[0];
  if (message.startsWith("TLSN capture stage,")) {
    const sequence = /(?:^|, )exchange_sequence: ([1-9][0-9]{0,14})(?=,|$)/u.exec(message)?.[1];
    const stage = /(?:^|, )capture_stage: "?([a-z_]+)"?(?=,|$)/u.exec(message)?.[1];
    const outcome = /(?:^|, )capture_outcome: "?(started|completed|failed|interrupted)"?(?=,|$)/u
      .exec(message)?.[1];
    const elapsed = /(?:^|, )elapsed_ms: ([0-9]{1,15})(?=,| |$)/u.exec(message)?.[1];
    if (!sequence || !TRANSPORT_STAGES.has(stage) || !outcome || elapsed === undefined) return null;
    return {
      event: "capture_transport_stage", at, exchangeSequence: Number(sequence),
      stage, outcome, elapsedMs: Number(elapsed),
    };
  }
  const sdkStage = SDK_CAPTURE_STAGES.get(message.split(" exchange_sequence: ", 1)[0]);
  // Compact tracing writes the innermost span's fields after the outer HTTP span.
  const sequence = /(?:^|:)capture_exchange\{exchange_sequence=([1-9][0-9]{0,14})\}/u.exec(scopes)?.[1] ??
    (/(?:^|:)capture_exchange:$/u.test(scopes)
      ? / exchange_sequence: ([1-9][0-9]{0,14})$/u.exec(text)?.[1]
      : undefined);
  return sdkStage && sequence ? {
    event: "capture_transport_stage", at, exchangeSequence: Number(sequence),
    stage: sdkStage[0], outcome: sdkStage[1],
  } : null;
}

const TUNNEL_LAYERS = new Set(["browser_game_relay", "app_proxy_bridge", "app_game_loopback", "host_origin_broker"]);
const TUNNEL_PHASES = new Set(["opened", "peer_connected", "first_end"]);
const TCP_ERRORS = new Set([
  "ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETDOWN",
  "ENETUNREACH", "ENOENT", "EPIPE", "ETIMEDOUT", "other",
]);

export function projectGameTunnelDiagnostic(value) {
  if (value?.event !== "testplay_game_tunnel" || !TUNNEL_LAYERS.has(value.layer) ||
      !TUNNEL_PHASES.has(value.phase) || !Number.isSafeInteger(value.tunnelSequence) ||
      value.tunnelSequence < 1) return null;
  const { event, layer, phase, tunnelSequence, at, elapsedMs, side, signal, error,
    clientBytesRead, upstreamBytesRead } = value;
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  return {
    event, layer, phase, tunnelSequence,
    ...(isDiagnosticUtc(at) ? { at } : {}),
    ...(count(elapsedMs) ? { elapsedMs } : {}),
    ...(["client", "upstream"].includes(side) ? { side } : {}),
    ...(["end", "close", "error"].includes(signal) ? { signal } : {}),
    ...(TCP_ERRORS.has(error) ? { error } : {}),
    ...(count(clientBytesRead) ? { clientBytesRead } : {}),
    ...(count(upstreamBytesRead) ? { upstreamBytesRead } : {}),
  };
}

const BROWSER_DENIAL_REASONS = new Set([
  "connect_required", "invalid_authority", "invalid_host", "invalid_port",
  "host_not_approved", "port_not_approved", "premature_tunnel_data", "route_closed",
  "dns_failed", "unsafe_resolution", "connect_failed", "tunnel_unavailable",
  "request_too_large", "request_invalid", "request_rejected", "tunnel_failed",
]);

export function projectBrowserHttpsDenied(value) {
  if (value?.event !== "testplay_browser_https_denied" ||
      typeof value.host !== "string" || !/^[a-z0-9.-]{1,253}$/u.test(value.host) ||
      !BROWSER_DENIAL_REASONS.has(value.reason)) return null;
  return { event: value.event, host: value.host, reason: value.reason };
}

const RSS_STAGES = new Set(["app_ready", "app_before_start", "app_game_route_ready", "app_browser_ready",
  "before_exchange", "mpc_allocated", "mpc_key_exchange_prepared", "mpc_ghash_prepared",
  "mpc_vm_prepared", "mpc_vm_flushed", "mpc_configuration", "mpc_after_trim", "prover_stream_allocated", "transcript_proof",
  "worker_post", "candidate_save"]);

export function projectStageRss(value) {
  if (value?.event !== "testplay_stage_rss" || !RSS_STAGES.has(value.stage) ||
      !["completed", "failed", "interrupted"].includes(value.outcome) ||
      ![null, 25].includes(value.sampleIntervalMs)) return null;
  const { event, stage, outcome, rssStartBytes, rssEndBytes, rssPeakBytes, sampleIntervalMs } = value;
  if (![rssStartBytes, rssEndBytes, rssPeakBytes].every((bytes) =>
    bytes === null || (Number.isSafeInteger(bytes) && bytes > 0)) ||
    (rssPeakBytes ?? 0) < Math.max(rssStartBytes ?? 0, rssEndBytes ?? 0)) return null;
  const projected = { event, stage, outcome, rssStartBytes, rssEndBytes, rssPeakBytes, sampleIntervalMs };
  if (value.rssBreakdown === undefined) return projected;
  if (!value.rssBreakdown || typeof value.rssBreakdown !== "object") return null;
  const rssBreakdown = {};
  for (const [point, total] of [["start", rssStartBytes], ["peak", rssPeakBytes], ["end", rssEndBytes]]) {
    const sample = value.rssBreakdown[point];
    if (total === null && sample === null) {
      rssBreakdown[point] = null;
      continue;
    }
    if (total === null || sample?.totalBytes !== total) return null;
    const { anonBytes, fileBytes, shmemBytes } = sample;
    if (![anonBytes, fileBytes, shmemBytes].every((bytes) =>
      bytes === null || (Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= total))) return null;
    rssBreakdown[point] = { totalBytes: total, anonBytes, fileBytes, shmemBytes };
    const { captureRecorderCapacityBytes } = sample;
    if (captureRecorderCapacityBytes !== undefined) {
      if (!Number.isSafeInteger(captureRecorderCapacityBytes) || captureRecorderCapacityBytes < 0) return null;
      rssBreakdown[point].captureRecorderCapacityBytes = captureRecorderCapacityBytes;
    }
  }
  return { ...projected, rssBreakdown };
}

function projectAppLine(line) {
  if (line.startsWith('{"event":"testplay_')) {
    try {
      const structured = JSON.parse(line);
      if (structured.event === "testplay_process_peak_rss" &&
          ["prover", "notary"].includes(structured.role) &&
          (structured.peakRssBytes === null ||
            (Number.isSafeInteger(structured.peakRssBytes) && structured.peakRssBytes > 0))) {
        return { event: structured.event, role: structured.role, peakRssBytes: structured.peakRssBytes };
      }
      return projectStageRss(structured) ?? projectBrowserDiagnostic(structured) ?? projectGameTunnelDiagnostic(structured) ??
        projectBrowserHttpsDenied(structured);
    } catch {
      return null;
    }
  }
  if (line.trim() === "Runtime Config validity ended; the approved game route is closed.") {
    return { event: "game_route_expired" };
  }
  const match = /^\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,9}(?:Z|[+-]\d{2}:\d{2}))\s+(?:DEBUG|INFO|WARN|ERROR)\s+((?:[\w]+(?:\{[^}\r\n]*\})?:)*)\s*(proxy_https::(?:proxy_server_https|experimental_tlsn|real_tlsn)|fusou_tlsn_capture): ([^\r\n]*)$/u
    .exec(line.replace(/\x1b\[[0-9;]*m/gu, ""));
  if (!match) return null;
  const [, at, scopes, target, text] = match;
  if (target === "fusou_tlsn_capture") return projectTransportStage(at, scopes, text);
  const message = text.split(" version: HTTP/", 1)[0];
  if (/^method: POST, uri: \/kcsapi\/api_get_member\/require_info, content_type:/u.test(message)) {
    return { event: "require_info_post_observed", at };
  }
  const response = /^status: ([1-5][0-9]{2}) [^,]+, uri: \/kcsapi\/api_get_member\/require_info, content_type:/u
    .exec(message);
  if (response) return { event: "require_info_response_observed", at, status: Number(response[1]) };

  const post = /^TLSN Worker POST completed, request_body_bytes: ([1-9][0-9]{0,8}), request_encoding: "(identity|gzip)", response_status: ([1-5][0-9]{2})$/u.exec(message);
  if (target === "proxy_https::real_tlsn" && post) {
    return { event: "worker_verification_post", at, bodyBytes: Number(post[1]), encoding: post[2], status: Number(post[3]) };
  }

  const entry = CAPTURE_EVENTS.find(([, prefix]) =>
    message === prefix || message.startsWith(prefix + ",") || message.startsWith(prefix + ";") ||
    message.startsWith(prefix + " "));
  if (!entry) return null;
  const event = entry[0];
  const terminal = /(?:^|, )capture_execution_state: "?([a-z_]+)"?(?=,|$)/u.exec(message)?.[1];
  const connection = /(?:^|, )connection_id: ([0-9]{1,15})(?=,|$)/u.exec(message)?.[1];
  const status = /(?:^|, )response_status: ([1-5][0-9]{2})(?=,|$)/u.exec(message)?.[1];
  const reason = ["capture_outcome_unknown", "fallback_not_sent", "proof_failed"].includes(event)
    ? FAILURE_REASONS.find(([, phrase]) => message.includes(`error: ${phrase}`))?.[0]
    : undefined;
  return {
    event, at,
    ...(connection ? { connectionId: Number(connection) } : {}),
    ...(reason ? { reason } : {}),
    ...(event === "origin_response_received" && status ? { status: Number(status) } : {}),
    ...(["capture_finished", "capture_stopped_before_response"].includes(event) &&
      TERMINAL_STATES.has(terminal) ? { state: terminal } : {}),
  };
}

export async function summarizeTestplayOriginJournal(profileDirectory) {
  const pathname = join(profileDirectory, "xdg-data/fusou/tlsn-origin-send-journal.jsonl");
  let file;
  try {
    file = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0 ||
        info.size > MAX_JOURNAL_BYTES) return { state: "unavailable" };
    const raw = await file.readFile("utf8");
    if (raw && !raw.endsWith("\n")) return { state: "unavailable" };
    const attempts = new Map();
    const outcomes = { send_started: 0, not_sent: 0, unknown: 0, response_received: 0 };
    for (const row of raw.split("\n").slice(0, -1)) {
      const value = JSON.parse(row);
      if (value.schema_version !== 1 || !/^[0-9a-f]{64}$/u.test(value.attempt_id ?? "")) {
        return { state: "unavailable" };
      }
      const previous = attempts.get(value.attempt_id);
      if (value.event === "send_intent" && previous === undefined) {
        attempts.set(value.attempt_id, "send_started");
      } else if (value.event === "outcome" && previous === "send_started" &&
          value.outcome !== "send_started" && Object.hasOwn(outcomes, value.outcome)) {
        attempts.set(value.attempt_id, value.outcome);
      } else {
        return { state: "unavailable" };
      }
    }
    for (const outcome of attempts.values()) outcomes[outcome] += 1;
    return { state: "observed", intentCount: attempts.size, outcomes };
  } catch (error) {
    return { state: error.code === "ENOENT" ? "absent" : "unavailable" };
  } finally {
    await file?.close().catch(() => {});
  }
}

async function assertPrivateDirectory(pathname) {
  const info = await lstat(pathname);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) ||
      await realpath(pathname) !== pathname) {
    throw new Error("Testplay diagnostics directory must be private and free of symlinks");
  }
}

export async function createTestplayDiagnostics(configPath, runId) {
  if (!RUN_ID.test(runId)) throw new Error("Invalid testplay diagnostics run ID");
  const configDirectory = dirname(configPath);
  await assertPrivateDirectory(configDirectory);
  const root = join(configDirectory, "diagnostics");
  await mkdir(root, { mode: 0o700, recursive: true });
  await assertPrivateDirectory(root);
  const runDirectory = join(root, runId);
  let directory = runDirectory;
  try {
    await mkdir(runDirectory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    await assertPrivateDirectory(runDirectory);
    directory = await mkdtemp(join(runDirectory, "retry-"));
  }
  const stream = await open(join(directory, "capture-events.jsonl"), "ax", 0o600);
  const counts = {};
  const transportStages = new Map();
  const browserRequests = new Map();
  const tunnelEnds = [];
  const workerVerificationPosts = [];
  const stageRss = [];
  const processPeakRssBytes = { prover: null, notary: null };
  const browserObserverStates = new Set();
  let omittedTunnelEvents = 0;
  let omittedBrowserHttpsDenials = 0;
  let lastCaptureEvent = null;
  let lastCaptureState = null;
  let lastFailureReason = null;
  let streamState = "not_started";
  let logState = "complete";
  let written = 0;
  let closed = false;

  function record(event, fields = {}) {
    if (closed || logState !== "complete") return;
    if (event === "testplay_game_tunnel" && (counts[event] ?? 0) >= MAX_TUNNEL_LINES) {
      omittedTunnelEvents += 1;
      return;
    }
    if (event === "testplay_browser_https_denied" && (counts[event] ?? 0) >= MAX_BROWSER_DENIAL_LINES) {
      omittedBrowserHttpsDenials += 1;
      return;
    }
    if (written >= MAX_LINES) {
      logState = "limit_reached";
      return;
    }
    try {
      const at = fields.at ?? new Date().toISOString();
      writeFileSync(stream.fd, `${JSON.stringify({ event, ...fields, at })}\n`);
      fdatasyncSync(stream.fd);
      written += 1;
      counts[event] = (counts[event] ?? 0) + 1;
      if (event === "capture_transport_stage") {
        const { exchangeSequence, stage, outcome, at } = fields;
        const stages = transportStages.get(exchangeSequence) ?? {};
        stages[stage] = { outcome, at, ...(fields.elapsedMs === undefined ? {} : { elapsedMs: fields.elapsedMs }) };
        transportStages.set(exchangeSequence, stages);
      } else if (event === "testplay_browser_request") {
        const { browserRequest, route, phase, ...details } = fields;
        const request = browserRequests.get(browserRequest) ?? { browserRequest, route };
        browserRequests.set(browserRequest, {
          ...request, ...details, at, phase,
          ...(phase === "started" ? { startedAt: at } : {}),
          ...(phase === "response_headers" ? { responseAt: at } : {}),
        });
      } else if (event === "testplay_stage_rss") {
        stageRss.push({ ...fields, at });
      } else if (event === "worker_verification_post") {
        workerVerificationPosts.push(fields);
      } else if (event === "testplay_process_peak_rss") {
        processPeakRssBytes[fields.role] = fields.peakRssBytes;
      } else if (event === "testplay_browser_observer") {
        browserObserverStates.add(fields.state);
      } else if (event === "testplay_game_tunnel" && fields.phase === "first_end") {
        tunnelEnds.push(fields);
      }
    } catch {
      logState = "write_failed";
    }
  }

  function observeOutput(child) {
    streamState = "incomplete";
    const readers = [[child.stdout, process.stdout], [child.stderr, process.stderr]].map(([source, destination]) => {
      let pending = "";
      let oversized = false;
      const line = (suffix) => {
        if (!oversized && pending.length + suffix.length <= MAX_LINE_LENGTH) {
          const observed = projectAppLine(pending + suffix);
          if (observed) {
            const { event, ...fields } = observed;
            if (CAPTURE_EVENTS.some(([name]) => name === event)) {
              lastCaptureEvent = event;
              if (observed.state) lastCaptureState = observed.state;
              if (observed.reason) lastFailureReason = observed.reason;
            }
            record(event, fields);
          }
        }
        pending = "";
        oversized = false;
      };
      source.setEncoding("utf8");
      source.on("data", (chunk) => {
        const parts = chunk.split("\n");
        for (const entry of parts.slice(0, -1)) line(entry);
        const tail = parts.at(-1);
        if (pending.length + tail.length > MAX_LINE_LENGTH) {
          pending = "";
          oversized = true;
        } else if (!oversized) {
          pending += tail;
        }
      });
      source.pipe(destination, { end: false });
      return new Promise((resolve) => {
        source.once("end", () => { line(""); resolve(true); });
        source.once("error", () => resolve(false));
        source.once("close", () => resolve(false));
      });
    });
    return Promise.all(readers).then((statuses) => {
      if (statuses.every(Boolean)) streamState = "drained";
    });
  }

  return {
    record,
    observeOutput,
    async finish(summary) {
      closed = true;
      await stream.close();
      const temporary = join(directory, "summary.partial");
      await writeFile(temporary, `${JSON.stringify({
        schemaVersion: 1, runId, logState, streamState, counts,
        lastCaptureEvent, lastCaptureState, lastFailureReason,
        transportExchanges: [...transportStages].map(([exchangeSequence, stages]) => ({
          exchangeSequence, stages,
        })),
        processPeakRssBytes, workerVerificationPosts, stageRss,
        browserObserverStates: [...browserObserverStates],
        browserRequests: [...browserRequests.values()],
        tunnelEnds,
        omittedTunnelEvents,
        omittedBrowserHttpsDenials,
        ...summary,
      }, null, 2)}\n`, { mode: 0o600, flag: "wx", flush: true });
      await rename(temporary, join(directory, "summary.json"));
    },
    directory,
    runId,
  };
}

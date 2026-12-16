import { setTimeout as delay } from "node:timers/promises";

const GAME_API = "/kcsapi/api_get_member/require_info";
const FRAME_DOCUMENT = "/kcs2/index.php";
const MAX_TRACKED_REQUESTS = 64;
const MAX_PROTOCOL_FRAME = 2 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 4_000;

const CHROME_ERRORS = new Set([
  "ERR_ABORTED", "ERR_TIMED_OUT", "ERR_CONNECTION_TIMED_OUT", "ERR_CONNECTION_CLOSED",
  "ERR_CONNECTION_RESET", "ERR_CONNECTION_REFUSED", "ERR_CONNECTION_ABORTED",
  "ERR_CONNECTION_FAILED", "ERR_EMPTY_RESPONSE", "ERR_FAILED", "ERR_HTTP2_PROTOCOL_ERROR",
  "ERR_TUNNEL_CONNECTION_FAILED", "ERR_PROXY_CONNECTION_FAILED", "ERR_NAME_NOT_RESOLVED",
  "ERR_ADDRESS_UNREACHABLE", "ERR_INTERNET_DISCONNECTED", "ERR_NETWORK_CHANGED",
  "ERR_SSL_PROTOCOL_ERROR", "ERR_CERT_AUTHORITY_INVALID", "ERR_CERT_DATE_INVALID",
  "ERR_CERT_COMMON_NAME_INVALID", "ERR_BLOCKED_BY_CLIENT", "ERR_BLOCKED_BY_RESPONSE",
]);
const BLOCKED_REASONS = new Set(["csp", "mixed-content", "origin", "inspector", "integrity", "content-type"]);
const ROUTES = new Set(["require_info", "game_frame"]);
const PHASES = new Set(["started", "response_headers", "completed", "failed", "redirected", "target_detached"]);
const OBSERVER_STATES = new Set([
  "ready", "setup_failed", "target_attach_failed", "pipe_closed", "frame_too_large", "request_limit_reached",
  "navigation_failed", "navigation_unconfirmed",
]);
const statusCode = (value) => Number.isInteger(value) && value >= 100 && value <= 599;
const sequenceNumber = (value) => Number.isSafeInteger(value) && value > 0;
const elapsedTime = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 86_400_000;
export const isDiagnosticUtc = (value) => typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value);

// The protocol contains credentials. Return a new object containing only fixed
// labels and small numeric/boolean fields, never any part of the original URL.
export function projectBrowserDiagnostic(value) {
  if (value?.event === "testplay_browser_observer" && OBSERVER_STATES.has(value.state)) {
    return { event: value.event, state: value.state };
  }
  if (value?.event !== "testplay_browser_request" || !sequenceNumber(value.browserRequest) ||
      !ROUTES.has(value.route) || !PHASES.has(value.phase)) return null;
  const { event, browserRequest, route, phase, at, elapsedMs, status, error, cancelled, blocked, cors } = value;
  return {
    event, browserRequest, route, phase,
    ...(isDiagnosticUtc(at) ? { at } : {}),
    ...(elapsedTime(elapsedMs) ? { elapsedMs } : {}),
    ...(statusCode(status) ? { status } : {}),
    ...(CHROME_ERRORS.has(error) || error === "other" ? { error } : {}),
    ...(typeof cancelled === "boolean" ? { cancelled } : {}),
    ...(BLOCKED_REASONS.has(blocked) || blocked === "other" ? { blocked } : {}),
    ...(cors === true ? { cors: true } : {}),
  };
}

export function createBrowserRequestObserver({ target, targetPort, report }) {
  const requests = new Map();
  let nextId = 1;
  let limitReported = false;
  function reportRequest(request, phase, details) {
    const elapsed = details?.elapsedMs;
    const at = phase === "started" || elapsedTime(elapsed)
      ? new Date(request.wallStart + (elapsed ?? 0)).toISOString()
      : new Date().toISOString();
    report(projectBrowserDiagnostic({
      event: "testplay_browser_request", browserRequest: request.id,
      route: request.route, phase, at, ...details,
    }));
  }
  return (message) => {
    const { method, params, sessionId } = message;
    if (!params) return;
    if (method === "Target.detachedFromTarget") {
      for (const [id, request] of requests) {
        if (request.sessionId === params.sessionId) {
          reportRequest(request, "target_detached");
          requests.delete(id);
        }
      }
      return;
    }
    if (typeof params.requestId !== "string" || typeof sessionId !== "string") return;
    const key = `${sessionId}/${params.requestId}`;
    const request = requests.get(key);
    const elapsedMs = request && Number.isFinite(params.timestamp)
      ? Math.round((params.timestamp - request.started) * 1000)
      : undefined;
    if (method === "Network.requestWillBeSent") {
      if (request) {
        reportRequest(request, "redirected", { elapsedMs, status: params.redirectResponse?.status });
        requests.delete(key);
      }
      let uri;
      try {
        uri = new URL(params.request?.url);
      } catch {
        return;
      }
      if (uri.protocol !== "https:" || uri.hostname !== target || Number(uri.port || 443) !== targetPort) return;
      const route = uri.pathname === GAME_API && params.request?.method === "POST" ? "require_info"
        : uri.pathname === FRAME_DOCUMENT && params.request?.method === "GET" ? "game_frame"
          : null;
      if (!route || !Number.isFinite(params.timestamp)) return;
      if (requests.size >= MAX_TRACKED_REQUESTS) {
        if (!limitReported) report({ event: "testplay_browser_observer", state: "request_limit_reached" });
        limitReported = true;
        return;
      }
      const wallMs = Math.round(params.wallTime * 1000);
      const now = Date.now();
      const wallStart = Math.abs(wallMs - now) < 60_000 ? wallMs : now;
      const entry = { route, id: nextId++, sessionId, started: params.timestamp, wallStart };
      requests.set(key, entry);
      reportRequest(entry, "started");
    } else if (request && method === "Network.responseReceived") {
      reportRequest(request, "response_headers", { elapsedMs, status: params.response?.status });
    } else if (request && method === "Network.loadingFailed") {
      const code = /^net::(ERR_[A-Z0-9_]+)$/u.exec(params.errorText ?? "")?.[1];
      reportRequest(request, "failed", {
        elapsedMs, cancelled: params.canceled === true,
        error: CHROME_ERRORS.has(code) ? code : "other",
        ...(params.blockedReason ? { blocked: BLOCKED_REASONS.has(params.blockedReason) ? params.blockedReason : "other" } : {}),
        ...(params.corsErrorStatus ? { cors: true } : {}),
      });
      requests.delete(key);
    } else if (request && method === "Network.loadingFinished") {
      reportRequest(request, "completed", { elapsedMs });
      requests.delete(key);
    }
  };
}

export async function startBrowserRequestDiagnostics({ browser, target, targetPort, initialUrl, report }) {
  const writable = browser.stdio[3];
  const readable = browser.stdio[4];
  const observe = createBrowserRequestObserver({ target, targetPort, report });
  const pending = new Map();
  let nextCommand = 1;
  let ended = false;
  let primarySession;
  let resolvePrimary;
  const primaryReady = new Promise((resolve) => { resolvePrimary = resolve; });

  function disconnect() {
    if (ended) return;
    ended = true;
    for (const command of pending.values()) command.reject(new Error("Chromium diagnostic pipe closed"));
    pending.clear();
    report({ event: "testplay_browser_observer", state: "pipe_closed" });
    resolvePrimary(null);
  }

  function send(method, params, sessionId) {
    if (ended) return Promise.reject(new Error("Chromium diagnostic pipe closed"));
    const id = nextCommand++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Chromium diagnostic command timed out"));
      }, COMMAND_TIMEOUT_MS);
      pending.set(id, {
        resolve(result) { clearTimeout(timer); resolve(result); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
      writable.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  }

  const autoAttach = {
    autoAttach: true, flatten: true, waitForDebuggerOnStart: true,
    filter: [{ type: "page" }, { type: "iframe" }, { exclude: true }],
  };
  async function attach(event) {
    const { sessionId, targetInfo, waitingForDebugger } = event.params;
    let enabled = false;
    try {
      await send("Network.enable", { maxPostDataSize: 0 }, sessionId);
      await send("Target.setAutoAttach", autoAttach, sessionId);
      enabled = true;
    } catch {
      report({ event: "testplay_browser_observer", state: "target_attach_failed" });
    } finally {
      if (waitingForDebugger) {
        await send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
      }
    }
    if (enabled && !event.sessionId && targetInfo?.type === "page" && !primarySession) {
      primarySession = sessionId;
      resolvePrimary(sessionId);
    }
  }

  function onFrame(frame) {
    let message;
    try {
      message = JSON.parse(frame.toString("utf8"));
    } catch {
      return;
    }
    if (message?.id) {
      const command = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) command?.reject(new Error("Chromium diagnostic command rejected"));
      else command?.resolve(message.result);
    } else if (message?.method === "Target.attachedToTarget" && message.params?.sessionId) {
      void attach(message);
    } else if (message?.method) {
      observe(message);
    }
  }

  let bytes = Buffer.alloc(0);
  let discardFrame = false;
  readable.on("data", (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, start)) {
      const part = chunk.subarray(start, end);
      if (!discardFrame && bytes.length + part.length <= MAX_PROTOCOL_FRAME) {
        onFrame(Buffer.concat([bytes, part]));
      } else {
        report({ event: "testplay_browser_observer", state: "frame_too_large" });
      }
      bytes = Buffer.alloc(0);
      discardFrame = false;
      start = end + 1;
    }
    const tail = chunk.subarray(start);
    if (bytes.length + tail.length > MAX_PROTOCOL_FRAME) {
      discardFrame = true;
      bytes = Buffer.alloc(0);
    } else if (!discardFrame) {
      bytes = Buffer.concat([bytes, tail]);
    }
  });
  for (const pipe of [readable, writable]) {
    pipe.once("error", disconnect);
    pipe.once("close", disconnect);
  }

  let sessionId;
  try {
    await send("Target.setAutoAttach", autoAttach);
    sessionId = await Promise.race([primaryReady, delay(COMMAND_TIMEOUT_MS, null, { ref: false })]);
    if (!sessionId) throw new Error("Chromium request diagnostics did not attach");
  } catch (error) {
    report({ event: "testplay_browser_observer", state: "setup_failed" });
    throw error;
  }
  report({ event: "testplay_browser_observer", state: "ready" });
  // This is the same single navigation the launcher used to supply in argv.
  // Diagnostics do not reload, replay, or intercept any requests.
  void send("Page.navigate", { url: initialUrl }, sessionId).then((result) => {
    if (result?.errorText) report({ event: "testplay_browser_observer", state: "navigation_failed" });
  }, () => {
    report({ event: "testplay_browser_observer", state: "navigation_unconfirmed" });
  });
}

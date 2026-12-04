(() => {
if (window.__fusouInitScriptLoaded) return;
window.__fusouInitScriptLoaded = true;

const isTopWindow = () => {
  try {
    return window.self === window.top;
  } catch (e) {
    return false;
  }
};
const isAllowedGameMessageOrigin = (origin) => {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "https:" || parsed.port) return false;
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === "dmm.com" ||
      hostname.endsWith(".dmm.com") ||
      hostname === "kancolle-server.com" ||
      hostname.endsWith(".kancolle-server.com")
    );
  } catch (_) {
    return false;
  }
};
const isTop = isTopWindow();

const isLinuxPlatform =
  window.__fusouPlatform === "linux" ||
  (!window.__fusouPlatform &&
    typeof navigator !== "undefined" &&
    /Linux/i.test(navigator.userAgent || "") &&
    !/Windows/i.test(navigator.userAgent || ""));
// Windows WebView2 lacks a per-webview fractional volume API (only boolean SetIsMuted),
// so smooth 0%-100% control requires intercepting WebAudio and HTMLMediaElement in JS.
// Linux uses OS-level PipeWire/PulseAudio stream volume instead and skips prototype patching.
const enableAudioInterception = !isLinuxPlatform;

let fusouCurrentVolume =
  typeof window.__fusouInitialVolume === "number" &&
  Number.isFinite(window.__fusouInitialVolume)
    ? Math.max(0, Math.min(1, window.__fusouInitialVolume))
    : 1.0;
let fusouIsMuted = Boolean(window.__fusouInitialMuted);

/* =========================================================================
 * Web Audio API & HTML5 Media Interception (Windows WebView2 Volume Control)
 * Must be installed immediately before any game scripts run.
 * Uses WeakRef + FinalizationRegistry so completed/discarded Audio & GainNode
 * instances are never pinned in memory.
 * ========================================================================= */
const createWeakRegistry = () => {
  const hasWeakRef = typeof WeakRef === "function";
  const itemToRef = new WeakMap();
  const refs = new Set();
  const finalizer =
    hasWeakRef && typeof FinalizationRegistry === "function"
      ? new FinalizationRegistry((ref) => {
          refs.delete(ref);
        })
      : null;

  return {
    add(item) {
      if (!item || typeof item !== "object") return;
      if (itemToRef.has(item)) return;
      const entry = hasWeakRef ? new WeakRef(item) : item;
      itemToRef.set(item, entry);
      refs.add(entry);
      if (finalizer) {
        try {
          finalizer.register(item, entry, entry);
        } catch (_) {}
      }
    },
    forEachAlive(fn) {
      for (const entry of refs) {
        const value = hasWeakRef ? entry.deref() : entry;
        if (!value) {
          refs.delete(entry);
          continue;
        }
        if (fn(value) === false) {
          refs.delete(entry);
          itemToRef.delete(value);
          if (finalizer) {
            try {
              finalizer.unregister(entry);
            } catch (_) {}
          }
        }
      }
    },
  };
};

const activeFusouGainNodes = createWeakRegistry();
const activeFusouMediaElements = createWeakRegistry();
let nativeMediaVolumeDescriptor = null;

try {
  nativeMediaVolumeDescriptor = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    "volume"
  );
} catch (e) {}

const setElementNativeVolume = (el, vol, muted) => {
  try {
    const clamped = Math.max(0, Math.min(1, vol));
    if (nativeMediaVolumeDescriptor && nativeMediaVolumeDescriptor.set) {
      nativeMediaVolumeDescriptor.set.call(el, clamped);
    } else {
      el.volume = clamped;
    }
    el.muted = muted;
  } catch (e) {}
};

const setupWebAudioInterception = () => {
  const OriginalAudioContext =
    window.AudioContext || window.webkitAudioContext;
  if (!OriginalAudioContext || OriginalAudioContext.__fusouPatched) return;

  const origConnect = AudioNode.prototype.connect;

  const getOrCreateMasterGain = (ctx) => {
    if (!ctx) return null;
    if (ctx.__fusouMasterGain) return ctx.__fusouMasterGain;
    try {
      const masterGain = ctx.createGain();
      const effVol = fusouIsMuted ? 0 : fusouCurrentVolume;
      try {
        masterGain.gain.setValueAtTime(effVol, ctx.currentTime);
      } catch (_) {}
      masterGain.gain.value = effVol;

      // Connect masterGain to the true hardware destination before masking ctx.destination
      origConnect.call(masterGain, ctx.destination);

      ctx.__fusouMasterGain = masterGain;
      activeFusouGainNodes.add(masterGain);
      return masterGain;
    } catch (err) {
      console.warn("[fusou] audio patching error:", err);
      return null;
    }
  };

  function PatchedAudioContext(...args) {
    const ctx = new OriginalAudioContext(...args);
    try {
      const masterGain = getOrCreateMasterGain(ctx);
      if (masterGain) {
        // Mask the destination property so all connections to ctx.destination route through masterGain
        try {
          Object.defineProperty(ctx, "destination", {
            get: () => masterGain,
            configurable: true,
            enumerable: true,
          });
        } catch (_) {}
      }
    } catch (e) {
      console.warn("[fusou] audio context patching error:", e);
    }
    return ctx;
  }

  PatchedAudioContext.prototype = OriginalAudioContext.prototype;
  PatchedAudioContext.prototype.constructor = PatchedAudioContext;
  PatchedAudioContext.__fusouPatched = true;

  try {
    Object.getOwnPropertyNames(OriginalAudioContext).forEach((prop) => {
      if (!(prop in PatchedAudioContext)) {
        try {
          Object.defineProperty(
            PatchedAudioContext,
            prop,
            Object.getOwnPropertyDescriptor(OriginalAudioContext, prop)
          );
        } catch (e) {}
      }
    });
  } catch (e) {}

  window.AudioContext = PatchedAudioContext;
  if (window.webkitAudioContext) {
    window.webkitAudioContext = PatchedAudioContext;
  }

  // Backup interceptor on AudioNode.prototype.connect for direct destination connections
  try {
    if (!AudioNode.prototype.__fusouConnectPatched) {
      AudioNode.prototype.connect = function (dest, ...rest) {
        try {
          const ctx = this.context || (dest && dest.context);
          const isDestination =
            (dest && ctx && dest === ctx.destination) ||
            (dest &&
              typeof AudioDestinationNode !== "undefined" &&
              dest instanceof AudioDestinationNode) ||
            (dest &&
              dest.constructor &&
              dest.constructor.name === "AudioDestinationNode");

          if (isDestination && ctx) {
            const masterGain = getOrCreateMasterGain(ctx);
            if (masterGain && this !== masterGain) {
              return origConnect.call(this, masterGain, ...rest);
            }
          }
        } catch (e) {}
        return origConnect.call(this, dest, ...rest);
      };
      AudioNode.prototype.__fusouConnectPatched = true;
    }
  } catch (e) {}
};

const setupMediaElementInterception = () => {
  // 1. Monkeypatch HTMLMediaElement.prototype.play to track all elements (even in-memory new Audio())
  try {
    const origPlay = HTMLMediaElement.prototype.play;
    if (!HTMLMediaElement.prototype.__fusouPlayPatched) {
      HTMLMediaElement.prototype.play = function (...args) {
        try {
          activeFusouMediaElements.add(this);
          const base =
            typeof this.__fusouBaseVolume === "number"
              ? this.__fusouBaseVolume
              : typeof this.volume === "number"
                ? this.volume
                : 1.0;
          this.__fusouBaseVolume = base;
          const effVol = fusouIsMuted ? 0 : fusouCurrentVolume * base;
          setElementNativeVolume(this, effVol, fusouIsMuted);
        } catch (e) {}
        return origPlay.apply(this, args);
      };
      HTMLMediaElement.prototype.__fusouPlayPatched = true;
    }
  } catch (e) {}

  // 2. Monkeypatch HTMLMediaElement.prototype.volume descriptor to scale relative volumes
  try {
    if (
      nativeMediaVolumeDescriptor &&
      !nativeMediaVolumeDescriptor.__fusouPatched
    ) {
      Object.defineProperty(HTMLMediaElement.prototype, "volume", {
        get: function () {
          return typeof this.__fusouBaseVolume === "number"
            ? this.__fusouBaseVolume
            : nativeMediaVolumeDescriptor.get.call(this);
        },
        set: function (val) {
          activeFusouMediaElements.add(this);
          const base = Number(val);
          this.__fusouBaseVolume = isNaN(base)
            ? 1.0
            : Math.max(0, Math.min(1, base));
          const effVol = fusouIsMuted
            ? 0
            : fusouCurrentVolume * this.__fusouBaseVolume;
          return nativeMediaVolumeDescriptor.set.call(
            this,
            Math.max(0, Math.min(1, effVol))
          );
        },
        configurable: true,
        enumerable: true,
      });
      nativeMediaVolumeDescriptor.__fusouPatched = true;
    }
  } catch (e) {}

  // 3. Monkeypatch window.Audio constructor so new Audio() is tracked immediately
  try {
    const OriginalAudio = window.Audio;
    if (OriginalAudio && !OriginalAudio.__fusouPatched) {
      function PatchedAudio(...args) {
        const audio = new OriginalAudio(...args);
        try {
          activeFusouMediaElements.add(audio);
          audio.__fusouBaseVolume = 1.0;
          const effVol = fusouIsMuted ? 0 : fusouCurrentVolume;
          setElementNativeVolume(audio, effVol, fusouIsMuted);
        } catch (e) {}
        return audio;
      }
      PatchedAudio.prototype = OriginalAudio.prototype;
      PatchedAudio.prototype.constructor = PatchedAudio;
      PatchedAudio.__fusouPatched = true;
      window.Audio = PatchedAudio;
    }
  } catch (e) {}
};

if (enableAudioInterception) {
  setupWebAudioInterception();
  setupMediaElementInterception();
}

// KanColle's kcs_cda.js expects event.data to be a string and executes event.data.split("\t")
// Sending raw JavaScript objects will throw TypeError: event.data.split is not a function.
// Therefore, we MUST serialize all fusou cross-frame IPC messages to JSON strings.
const safePostMessage = (targetWindow, payload) => {
  try {
    if (!targetWindow || typeof targetWindow.postMessage !== "function") return;
    const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
    targetWindow.postMessage(serialized, "*");
  } catch (e) {}
};

// Apply volume to all Web Audio master gain nodes, media elements, and SoundJS in this frame
const applyVolumeToPage = (volume, muted) => {
  if (typeof volume === "number") {
    fusouCurrentVolume = Math.max(0, Math.min(1, volume));
  }
  if (typeof muted === "boolean") {
    fusouIsMuted = muted;
  }
  const effectiveVolume = fusouIsMuted ? 0 : fusouCurrentVolume;

  const applyToMedia = (el) => {
    try {
      if (enableAudioInterception) {
        const base =
          typeof el.__fusouBaseVolume === "number" ? el.__fusouBaseVolume : 1.0;
        const targetVol = fusouIsMuted ? 0 : fusouCurrentVolume * base;
        setElementNativeVolume(el, targetVol, fusouIsMuted);
      } else {
        el.volume = effectiveVolume;
        el.muted = fusouIsMuted;
      }
    } catch (_) {}
  };

  // 1. Web Audio API Master Gain Nodes
  if (enableAudioInterception) {
    activeFusouGainNodes.forEachAlive((gainNode) => {
      try {
        if (gainNode.context && gainNode.context.state === "closed") {
          return false;
        }
        try {
          gainNode.gain.setValueAtTime(
            effectiveVolume,
            gainNode.context.currentTime
          );
        } catch (_) {}
        gainNode.gain.value = effectiveVolume;
      } catch (_) {
        return false;
      }
    });

    // 2. Tracked HTML5 Media Elements (including in-memory new Audio() instances)
    activeFusouMediaElements.forEachAlive(applyToMedia);
  }

  // 3. DOM HTMLMediaElements (<audio>, <video>)
  try {
    document.querySelectorAll("audio, video").forEach(applyToMedia);
  } catch (_) {}

  // 4. KanColle SoundJS / CreateJS fallback
  try {
    if (window.createjs && window.createjs.Sound) {
      try {
        window.createjs.Sound.volume = effectiveVolume;
      } catch (_) {}
      try {
        if (typeof window.createjs.Sound.setVolume === "function") {
          window.createjs.Sound.setVolume(effectiveVolume);
        }
      } catch (_) {}
      try {
        window.createjs.Sound.muted = fusouIsMuted;
      } catch (_) {}
      try {
        if (typeof window.createjs.Sound.setMute === "function") {
          window.createjs.Sound.setMute(fusouIsMuted);
        }
      } catch (_) {}
      try {
        if (
          window.createjs.Sound.activePlugin &&
          window.createjs.Sound.activePlugin.gainNode &&
          window.createjs.Sound.activePlugin.gainNode.gain
        ) {
          window.createjs.Sound.activePlugin.gainNode.gain.value =
            effectiveVolume;
        }
      } catch (_) {}
    }
  } catch (_) {}
};

// Apply volume once DOM/resources finish loading instead of polling every second.
// All Web Audio contexts and HTMLMediaElements are already intercepted synchronously at creation/play.
if (enableAudioInterception) {
  window.addEventListener(
    "DOMContentLoaded",
    () => applyVolumeToPage(fusouCurrentVolume, fusouIsMuted),
    { once: true }
  );
  window.addEventListener(
    "load",
    () => applyVolumeToPage(fusouCurrentVolume, fusouIsMuted),
    { once: true }
  );
}

if (!isTop) {
  // =========================================================================
  // SUBFRAME EXECUTION PATH (osapi.dmm.com / KanColle kcs2 / index.php)
  // =========================================================================
  let hasSyncedVolumeFromTop = false;
  let syncTimer = null;
  const stopSyncTimer = () => {
    if (syncTimer !== null) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
  };

  // Message listener for cross-frame coordination in subframe
  window.addEventListener("message", (e) => {
    if (!isAllowedGameMessageOrigin(e.origin)) return;

    let data = e.data;
    if (typeof data === "string") {
      if (data.includes("fusou-")) {
        try {
          data = JSON.parse(data);
        } catch (_) {
          return;
        }
      } else {
        return;
      }
    }
    if (!data || typeof data !== "object") return;

    // Handle volume change broadcast from parent/top
    if (data.type === "fusou-set-volume") {
      hasSyncedVolumeFromTop = true;
      stopSyncTimer();
      applyVolumeToPage(data.volume, data.muted);

      // Relay downward once per unique child frame (e.g. osapi.dmm.com -> kcs2)
      const relayed = new Set();
      try {
        const len = window.frames ? window.frames.length : 0;
        for (let i = 0; i < len; i++) {
          const child = window.frames[i];
          if (child && !relayed.has(child)) {
            relayed.add(child);
            safePostMessage(child, data);
          }
        }
      } catch (_) {}
      try {
        if (typeof document.querySelectorAll === "function") {
          document.querySelectorAll("iframe").forEach((f) => {
            if (f && f.contentWindow && !relayed.has(f.contentWindow)) {
              relayed.add(f.contentWindow);
              safePostMessage(f.contentWindow, data);
            }
          });
        }
      } catch (_) {}
    }

    // Intermediate frame relays registration upwards
    if (data.type === "fusou-register-frame") {
      if (window.top && window.top !== window) {
        safePostMessage(window.top, data);
      }
    }

    // Intermediate frame responds to child volume queries once synced from top
    if (data.type === "fusou-get-volume" && hasSyncedVolumeFromTop && e.source) {
      safePostMessage(e.source, {
        type: "fusou-set-volume",
        volume: fusouCurrentVolume,
        muted: fusouIsMuted,
      });
    }
  });

  // Register this subframe with top window and fetch current volume once.
  // Stops retrying immediately after the first sync (or after max attempts) to avoid
  // an infinite cross-frame postMessage loop.
  let syncAttempts = 0;
  const MAX_SYNC_ATTEMPTS = 12;

  const syncWithTop = () => {
    if (hasSyncedVolumeFromTop || syncAttempts >= MAX_SYNC_ATTEMPTS) {
      stopSyncTimer();
      return;
    }
    syncAttempts += 1;
    try {
      if (window.top && window.top !== window) {
        safePostMessage(window.top, { type: "fusou-register-frame" });
      }
      if (
        window.parent &&
        window.parent !== window &&
        window.parent !== window.top
      ) {
        safePostMessage(window.parent, { type: "fusou-get-volume" });
      }
    } catch (_) {}
  };
  syncWithTop();
  if (!hasSyncedVolumeFromTop) {
    syncTimer = setInterval(syncWithTop, 1000);
  }

  // Forward keyboard shortcuts from subframe to top window
  const forwardShortcut = (action) => {
    if (window.top && window.top !== window) {
      safePostMessage(window.top, { type: "fusou-shortcut", action });
    }
  };

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "F5") {
        event.preventDefault();
        event.stopPropagation();
        forwardShortcut("reload");
      } else if (
        event.key?.toLowerCase() === "r" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        forwardShortcut("force-refresh");
      } else if (
        event.key?.toLowerCase() === "s" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        forwardShortcut("screenshot");
      }
    },
    { capture: true }
  );

  // Ensure scrollbars are suppressed inside game iframe
  const suppressScrollbars = () => {
    if (document.getElementById("fusou-scrollbar-styles")) return;
    const target = document.head || document.documentElement || document.body;
    if (!target) return;
    const style = document.createElement("style");
    style.id = "fusou-scrollbar-styles";
    style.textContent = `
      * { scrollbar-width: none !important; -ms-overflow-style: none !important; }
      *::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
    `;
    target.appendChild(style);
  };
  suppressScrollbars();
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", suppressScrollbars);
  }

  // Subframe initialization complete!
  return;
}

// =========================================================================
// TOP WINDOW EXECUTION PATH (play.games.dmm.com)
// =========================================================================

function requestNativeShortcut(action) {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== "function") {
    console.error("Native shortcut handler is unavailable.");
    return;
  }

  invoke("external_window_shortcut", { action }).catch((error) => {
    if (
      action === "screenshot" &&
      typeof window.__fusouFinishScreenshot === "function"
    ) {
      window.__fusouFinishScreenshot();
    }
    console.error("Failed to handle external %s shortcut:", action, error);
  });
}

// Set of direct window proxies for all child/nested frames (maintained by top window)
const registeredFusouFrames = new Set();

function postMessageRecursive(win, msg, visited, depth = 0) {
  if (!win || depth > 6 || visited.has(win)) return;
  visited.add(win);
  safePostMessage(win, msg);

  try {
    const len = win.frames ? win.frames.length : 0;
    for (let i = 0; i < len; i++) {
      try {
        postMessageRecursive(win.frames[i], msg, visited, depth + 1);
      } catch (_) {}
    }
  } catch (_) {}

  try {
    if (win.document && typeof win.document.querySelectorAll === "function") {
      const iframes = win.document.querySelectorAll("iframe");
      iframes.forEach((frame) => {
        try {
          if (frame && frame.contentWindow) {
            postMessageRecursive(frame.contentWindow, msg, visited, depth + 1);
          }
        } catch (_) {}
      });
    }
  } catch (_) {}
}

function broadcastToAllFrames(msg) {
  const visited = new Set([window]);
  registeredFusouFrames.forEach((frameProxy) => {
    try {
      if (frameProxy && frameProxy.closed) {
        registeredFusouFrames.delete(frameProxy);
        return;
      }
      if (frameProxy && !visited.has(frameProxy)) {
        visited.add(frameProxy);
        safePostMessage(frameProxy, msg);
      }
    } catch (_) {
      registeredFusouFrames.delete(frameProxy);
    }
  });
  try {
    const len = window.frames ? window.frames.length : 0;
    for (let i = 0; i < len; i++) {
      try {
        postMessageRecursive(window.frames[i], msg, visited, 1);
      } catch (_) {}
    }
  } catch (_) {}
  try {
    const gameFrame = document.getElementById("game_frame");
    if (gameFrame && gameFrame.contentWindow) {
      postMessageRecursive(gameFrame.contentWindow, msg, visited, 1);
    }
  } catch (_) {}
}

window.__fusouSetVolume = (volume, muted, fromRust = false) => {
  if (typeof volume === "number") {
    fusouCurrentVolume = Math.max(0, Math.min(1, volume));
  }
  if (typeof muted === "boolean") {
    fusouIsMuted = muted;
  }
  const volPercent = Math.round(fusouCurrentVolume * 100);

  try {
    localStorage.setItem("fusou-external-volume", volPercent.toString());
    localStorage.setItem(
      "fusou-external-muted",
      fusouIsMuted ? "true" : "false"
    );
  } catch (_) {}

  if (typeof updateVolumeUI === "function") {
    updateVolumeUI(volPercent, fusouIsMuted);
  }
  if (!fromRust) {
    requestNativeShortcut(`volume:${fusouCurrentVolume}:${fusouIsMuted}`);
  }

  applyVolumeToPage(fusouCurrentVolume, fusouIsMuted);

  broadcastToAllFrames({
    type: "fusou-set-volume",
    volume: fusouCurrentVolume,
    muted: fusouIsMuted,
  });
};

window.addEventListener("message", (e) => {
  if (!isAllowedGameMessageOrigin(e.origin)) return;

  let data = e.data;
  if (typeof data === "string") {
    if (data.includes("fusou-")) {
      try {
        data = JSON.parse(data);
      } catch (_) {
        return;
      }
    } else {
      return;
    }
  }
  if (!data || typeof data !== "object") return;

  if (data.type === "fusou-register-frame") {
    if (e.source) {
      registeredFusouFrames.add(e.source);
      safePostMessage(e.source, {
        type: "fusou-set-volume",
        volume: fusouCurrentVolume,
        muted: fusouIsMuted,
      });
    }
  }

  if (data.type === "fusou-get-volume") {
    if (e.source) {
      safePostMessage(e.source, {
        type: "fusou-set-volume",
        volume: fusouCurrentVolume,
        muted: fusouIsMuted,
      });
    }
  }

  if (data.type === "fusou-shortcut") {
    if (data.action === "screenshot" && typeof window.__fusouPrepareScreenshot === "function") {
      window.__fusouPrepareScreenshot();
    }
    requestNativeShortcut(data.action);
  }
});

const GAME_FRAME_HEIGHT = 720;
const GAME_FRAME_WIDTH = 1200;
const isDocked = Boolean(window.__fusouDocked);
const TITLEBAR_HEIGHT = isDocked ? 0 : 32;
let oldUrl = "";
let isInitialized = false;
let areShortcutsBound = false;
let titlebarAbortController = null;
let dockedResizeEdges = { top: false, bottom: true, left: true, right: false };

const FUSOU_LOGO_SVG = `
<svg viewBox="0 0 1000 1000" width="16" height="16" xmlns="http://www.w3.org/2000/svg" style="display:inline-block; vertical-align:middle; flex-shrink:0; pointer-events:none;">
  <rect x="150" y="73" width="750" height="225" rx="75" fill="#B5D95A" />
  <rect x="150" y="388" width="450" height="225" rx="75" fill="#96C54E" />
  <rect x="150" y="703" width="225" height="225" rx="75" fill="#76B142" />
</svg>
`;

const SCREENSHOT_SVG = `
<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <path stroke-linecap="round" stroke-linejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
  <path stroke-linecap="round" stroke-linejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
</svg>
`;

const SCREENSHOT_LOADING_SVG = `
<svg class="fusou-screenshot-spinner" width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <circle cx="12" cy="12" r="9" stroke-opacity="0.25" />
  <path stroke-linecap="round" d="M21 12a9 9 0 00-9-9" />
</svg>
`;

const RELOAD_SVG = `
<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
</svg>
`;

const SPEAKER_MUTED_SVG = `
<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="#ef4444" stroke-width="2" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <path stroke-linecap="round" stroke-linejoin="round" d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
  <path stroke-linecap="round" stroke-linejoin="round" d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
</svg>
`;

const SPEAKER_LOW_SVG = `
<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <path stroke-linecap="round" stroke-linejoin="round" d="M15.536 8.464a5 5 0 010 7.072m-4.243-8.486L7.586 11H6a1 1 0 00-1 1v0a1 1 0 001 1h1.586l3.707 3.95c.63.67 1.707.225 1.707-.707V7.757c0-.932-1.077-1.378-1.707-.707z" />
</svg>
`;

const SPEAKER_HIGH_SVG = `
<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <path stroke-linecap="round" stroke-linejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
</svg>
`;

const MINIMIZE_SVG = `
<svg width="12" height="12" viewBox="0 0 12 12" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <rect fill="currentColor" width="10" height="1" x="1" y="6" />
</svg>
`;

const MAXIMIZE_SVG = `
<svg width="12" height="12" viewBox="0 0 12 12" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <rect fill="none" stroke="currentColor" stroke-width="1" width="9" height="9" x="1.5" y="1.5" />
</svg>
`;

const RESTORE_SVG = `
<svg width="12" height="12" viewBox="0 0 12 12" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <rect fill="none" stroke="currentColor" stroke-width="1" width="7" height="7" x="3.5" y="1.5" />
  <polyline fill="none" stroke="currentColor" stroke-width="1" points="1.5,4 1.5,10.5 8,10.5" />
</svg>
`;

const CLOSE_SVG = `
<svg width="12" height="12" viewBox="0 0 12 12" style="display:inline-block; vertical-align:middle; pointer-events:none;">
  <line x1="2" y1="2" x2="10" y2="10" stroke="currentColor" stroke-width="1.2" />
  <line x1="10" y1="2" x2="2" y2="10" stroke="currentColor" stroke-width="1.2" />
</svg>
`;

const ensureScrollbarSuppressionStyles = () => {
  if (document.getElementById("fusou-scrollbar-styles")) return;
  const target = document.head || document.documentElement || document.body;
  if (!target) return;
  const style = document.createElement("style");
  style.id = "fusou-scrollbar-styles";
  style.textContent = `
    * {
      scrollbar-width: none !important;
      -ms-overflow-style: none !important;
    }
    *::-webkit-scrollbar,
    html::-webkit-scrollbar,
    body::-webkit-scrollbar,
    iframe::-webkit-scrollbar,
    ::-webkit-scrollbar,
    ::-webkit-scrollbar-track,
    ::-webkit-scrollbar-thumb,
    ::-webkit-scrollbar-corner,
    ::-webkit-resizer {
      display: none !important;
      width: 0 !important;
      height: 0 !important;
      background: transparent !important;
    }
  `;
  target.appendChild(style);
};

ensureScrollbarSuppressionStyles();

const ensureTitlebarStyles = () => {
  if (!isTopWindow()) {
    ensureScrollbarSuppressionStyles();
    return;
  }
  ensureScrollbarSuppressionStyles();
  if (document.getElementById("fusou-titlebar-styles")) return;
  const target = document.head || document.documentElement || document.body;
  if (!target) return;
  const style = document.createElement("style");
  style.id = "fusou-titlebar-styles";
  style.textContent = `
    /* Base window transparency & full 100vw x 100vh container */
    html {
      width: 100vw !important;
      height: 100vh !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      background-color: transparent !important;
      background: transparent !important;
    }
    body {
      box-sizing: border-box !important;
      width: 100vw !important;
      height: 100vh !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      background-color: transparent !important;
      background: transparent !important;
    }

    /* Clip entire window surface strictly to 10px rounded rectangle in separate mode */
    ${
      isDocked
        ? `
    html, body {
      clip-path: none !important;
      background-color: #ffffff !important;
      background: #ffffff !important;
    }
    html.fusou-game-mode,
    html.fusou-game-mode body {
      background-color: #0e0e11 !important;
      background: #0e0e11 !important;
      overflow: hidden !important;
    }
    `
        : `
    html:not(.is-maximized):not(.fusou-screenshot-mode) {
      clip-path: inset(0 round 10px) !important;
    }
    html:not(.is-maximized):not(.fusou-screenshot-mode) body {
      clip-path: inset(0 round 10px) !important;
    }
    `
    }
    html.is-maximized,
    html.is-maximized body,
    html.fusou-screenshot-mode,
    html.fusou-screenshot-mode body {
      clip-path: none !important;
    }

    /* Prevent DMM white container/background bleeding into transparent corners */
    #w,
    #main-ntg,
    #root {
      background: transparent !important;
      background-color: transparent !important;
      border: none !important;
      box-shadow: none !important;
      margin: 0 !important;
      padding: 0 !important;
    }

    /* Subtle window outline frame (10px rounded corners) */
    #fusou-window-frame {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      bottom: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      pointer-events: none !important;
      box-sizing: border-box !important;
      z-index: 2147483647 !important;
      border: 1px solid rgba(0, 0, 0, 0.18) !important;
      border-radius: 10px !important;
    }
    html.fusou-game-mode #fusou-window-frame {
      border: 1px solid rgba(255, 255, 255, 0.15) !important;
    }
    html.is-maximized #fusou-window-frame,
    html.fusou-screenshot-mode #fusou-window-frame {
      border-radius: 0px !important;
      border: none !important;
      display: none !important;
    }

    /* Non-game default canvas background (white with bottom 10px rounded corners) */
    #fusou-canvas-bg {
      position: fixed !important;
      top: ${TITLEBAR_HEIGHT}px !important;
      left: 0 !important;
      right: 0 !important;
      bottom: 0 !important;
      width: 100vw !important;
      height: calc(100vh - ${TITLEBAR_HEIGHT}px) !important;
      background-color: #ffffff !important;
      pointer-events: none !important;
      box-sizing: border-box !important;
      z-index: -1000 !important;
    }
    html:not(.is-maximized):not(.fusou-screenshot-mode) #fusou-canvas-bg {
      border-top-left-radius: 0px !important;
      border-top-right-radius: 0px !important;
      border-bottom-left-radius: 10px !important;
      border-bottom-right-radius: 10px !important;
    }
    html.is-maximized #fusou-canvas-bg,
    html.fusou-screenshot-mode #fusou-canvas-bg {
      border-radius: 0px !important;
      clip-path: none !important;
    }
    html.fusou-game-mode #fusou-canvas-bg {
      display: none !important;
    }

    /* Non-game pages (login, terms, etc): natural layout with titlebar clearance */
    body:not(.fusou-game-mode) {
      padding-top: ${TITLEBAR_HEIGHT}px !important;
      overflow: auto !important;
    }
    html:not(.is-maximized):not(.fusou-screenshot-mode) body:not(.fusou-game-mode) {
      border-top-left-radius: 0px !important;
      border-top-right-radius: 0px !important;
      border-bottom-left-radius: 10px !important;
      border-bottom-right-radius: 10px !important;
    }
    html.is-maximized body:not(.fusou-game-mode),
    html.fusou-screenshot-mode body:not(.fusou-game-mode) {
      border-radius: 0px !important;
      clip-path: none !important;
    }

    /* Game Content Container (equivalent to fusou-app .window-content-container) */
    #area-game,
    .fusou-game-container {
      position: fixed !important;
      top: ${TITLEBAR_HEIGHT}px !important;
      left: 0 !important;
      right: 0 !important;
      bottom: 0 !important;
      width: 100vw !important;
      height: calc(100vh - ${TITLEBAR_HEIGHT}px) !important;
      margin: 0 !important;
      padding: 0 !important;
      background-color: #0e0e11 !important;
      background: #0e0e11 !important;
      overflow: hidden !important;
      z-index: 1000 !important;
      box-sizing: border-box !important;
      border: none !important;
      border-radius: 0px !important;
      clip-path: none !important;
      isolation: isolate !important;
      contain: paint !important;
    }

    /* Game frame placed inside game container */
    #area-game #game_frame,
    .fusou-game-container #game_frame {
      position: absolute !important;
      top: 0;
      left: 0;
      margin: 0 !important;
      padding: 0 !important;
      border: none !important;
      outline: none !important;
      width: ${GAME_FRAME_WIDTH}px !important;
      height: ${GAME_FRAME_HEIGHT}px !important;
      transform-origin: 0 0 !important;
      background-color: #0e0e11 !important;
      background: #0e0e11 !important;
      border-radius: 0px !important;
      clip-path: none !important;
    }

    /* Hide unnecessary DMM clutter in game mode so they never bleed white rectangles */
    .fusou-game-mode #ntg-recommend,
    .fusou-game-mode #foot,
    .fusou-game-mode #header,
    .fusou-game-mode .dmm-ntgnavi,
    .fusou-game-mode aside,
    .fusou-game-mode footer {
      display: none !important;
    }

    #fusou-titlebar {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      height: ${TITLEBAR_HEIGHT}px !important;
      background-color: #27272a !important;
      background-color: oklch(27% 0.006 286.033) !important;
      color: #f1f5f9 !important;
      color: oklch(97.807% 0.029 256.847) !important;
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      padding: 0 10px !important;
      z-index: 2147483647 !important;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
      font-size: 12px !important;
      user-select: none !important;
      -webkit-user-select: none !important;
      border: none !important;
      border-bottom: none !important;
      box-sizing: border-box !important;
      cursor: default !important;
      -webkit-app-region: drag !important;
    }
    html:not(.is-maximized) #fusou-titlebar {
      border-top-left-radius: 10px !important;
      border-top-right-radius: 10px !important;
      border-bottom-left-radius: 0px !important;
      border-bottom-right-radius: 0px !important;
    }
    html.is-maximized #fusou-titlebar {
      border-radius: 0px !important;
    }
    #fusou-titlebar * {
      box-sizing: border-box !important;
    }
    #fusou-titlebar button,
    #fusou-titlebar input,
    #fusou-inline-volume {
      -webkit-app-region: no-drag !important;
      cursor: pointer !important;
    }
    .fusou-tool-group {
      display: flex !important;
      align-items: center !important;
      gap: 4px !important;
    }
    .fusou-tool-btn {
      height: 24px !important;
      min-height: 24px !important;
      padding: 0 6px !important;
      border-radius: 4px !important;
      border: none !important;
      background: transparent !important;
      color: #e5e7eb !important;
      cursor: pointer !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      gap: 4px !important;
      font-size: 12px !important;
      font-family: inherit !important;
      transition: all 0.15s ease !important;
      box-sizing: border-box !important;
    }
    .fusou-tool-btn:hover {
      background: rgba(255, 255, 255, 0.1) !important;
      color: #ffffff !important;
    }
    .fusou-tool-btn.fusou-active {
      background: rgba(255, 255, 255, 0.15) !important;
    }
        @keyframes fusou-screenshot-spin {
          to { transform: rotate(360deg); }
        }
        .fusou-screenshot-spinner {
          animation: fusou-screenshot-spin 0.8s linear infinite !important;
        }
    .fusou-win-controls {
      display: flex !important;
      align-items: center !important;
      height: 100% !important;
      margin-right: -10px !important;
    }
    .fusou-win-btn {
      width: 40px !important;
      height: ${TITLEBAR_HEIGHT}px !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      border: none !important;
      background: transparent !important;
      color: #e5e7eb !important;
      cursor: pointer !important;
      padding: 0 !important;
      margin: 0 !important;
      transition: background 0.15s ease, color 0.15s ease !important;
    }
    .fusou-win-btn:hover {
      background: rgba(255, 255, 255, 0.1) !important;
      color: #ffffff !important;
    }
    .fusou-win-btn:active {
      background: rgba(255, 255, 255, 0.15) !important;
    }
    .fusou-win-close:hover {
      background: #ef4444 !important;
      color: #ffffff !important;
    }
    .fusou-win-close:active {
      background: #dc2626 !important;
    }

    /* Always-visible compact inline volume bar matching combined-chrome */
    #fusou-inline-volume {
      display: inline-flex !important;
      align-items: center !important;
      gap: 5px !important;
      height: 24px !important;
      padding: 0 6px 0 3px !important;
      border-radius: 6px !important;
      background-color: rgba(255, 255, 255, 0.06) !important;
      border: 1px solid rgba(255, 255, 255, 0.1) !important;
      box-sizing: border-box !important;
    }
    #fusou-vol-mute-btn {
      width: 20px !important;
      height: 20px !important;
      padding: 0 !important;
      border: none !important;
      border-radius: 4px !important;
      background: transparent !important;
      color: #e5e7eb !important;
      cursor: pointer !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      transition: background 0.15s ease, color 0.15s ease !important;
    }
    #fusou-vol-mute-btn:hover {
      background: rgba(255, 255, 255, 0.12) !important;
      color: #ffffff !important;
    }
    #fusou-vol-slider {
      -webkit-appearance: none !important;
      appearance: none !important;
      width: 76px !important;
      height: 14px !important;
      background: transparent !important;
      cursor: pointer !important;
      margin: 0 !important;
      padding: 0 !important;
      border: none !important;
    }
    #fusou-vol-slider.is-muted {
      opacity: 0.5 !important;
    }
    #fusou-vol-slider:focus {
      outline: none !important;
    }
    #fusou-vol-slider::-webkit-slider-runnable-track {
      width: 100% !important;
      height: 5px !important;
      background-color: rgba(255, 255, 255, 0.15) !important;
      border-radius: 9999px !important;
    }
    #fusou-vol-slider::-webkit-slider-thumb {
      -webkit-appearance: none !important;
      appearance: none !important;
      width: 12px !important;
      height: 12px !important;
      border-radius: 50% !important;
      background-color: #96C54E !important;
      border: 2px solid #1d1c1c !important;
      margin-top: -3.5px !important;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4) !important;
      transition: transform 0.1s ease !important;
    }
    #fusou-vol-slider::-webkit-slider-thumb:hover {
      transform: scale(1.1) !important;
    }
    #fusou-vol-text {
      font-size: 10px !important;
      width: 28px !important;
      text-align: right !important;
      font-variant-numeric: tabular-nums !important;
      opacity: 0.85 !important;
      pointer-events: none !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
};

const updateMaximizeIcon = () => {
  const maxBtn = document.getElementById("fusou-win-max-btn");
  const isMax =
    window.outerWidth >= screen.availWidth - 4 &&
    window.outerHeight >= screen.availHeight - 4;
  if (isMax) {
    document.documentElement.classList.add("is-maximized");
  } else {
    document.documentElement.classList.remove("is-maximized");
  }
  if (!maxBtn) return;
  maxBtn.innerHTML = isMax ? RESTORE_SVG : MAXIMIZE_SVG;
  maxBtn.title = isMax ? "Restore" : "Maximize";
};

let isUserDraggingSlider = false;
let volumeDebounceTimer = null;
let lastNonZeroVolume = 100;

const updateVolumeUI = (vol, muted) => {
  const clampedVol = Math.max(0, Math.min(100, Math.round(vol)));
  if (clampedVol > 0) {
    lastNonZeroVolume = clampedVol;
  }
  const volText = document.getElementById("fusou-vol-text");
  const volIcon = document.getElementById("fusou-vol-icon");
  const volSlider = document.getElementById("fusou-vol-slider");
  const muteBtn = document.getElementById("fusou-vol-mute-btn");

  if (volText) {
    volText.textContent = muted ? "0%" : `${clampedVol}%`;
  }
  if (volSlider) {
    if (!isUserDraggingSlider) {
      volSlider.value = String(clampedVol);
    }
    volSlider.classList.toggle("is-muted", muted);
  }
  if (muteBtn) {
    const label = muted ? "Unmute Audio" : "Mute Audio";
    muteBtn.title = label;
    muteBtn.setAttribute("aria-label", label);
  }
  if (volIcon) {
    if (muted || clampedVol === 0) {
      volIcon.innerHTML = SPEAKER_MUTED_SVG;
    } else if (clampedVol > 50) {
      volIcon.innerHTML = SPEAKER_HIGH_SVG;
    } else {
      volIcon.innerHTML = SPEAKER_LOW_SVG;
    }
  }
};

const ensureDockedResizeHandles = () => {
  if (!isTopWindow() || !isDocked) return;
  const parent = document.body || document.documentElement;
  if (!parent) return;

  const { left, right, bottom } = dockedResizeEdges;
  const edgeKey = `${left ? 1 : 0}:${right ? 1 : 0}:${bottom ? 1 : 0}`;

  let container = document.getElementById("fusou-docked-resize-handles");
  if (
    container &&
    container.isConnected &&
    container.dataset.fusouEdgeKey === edgeKey
  ) {
    return;
  }

  if (!container) {
    container = document.createElement("div");
    container.id = "fusou-docked-resize-handles";
    container.style.cssText =
      "position:fixed; inset:0; pointer-events:none; z-index:2147483645;";
    parent.appendChild(container);
  } else if (!container.isConnected) {
    parent.appendChild(container);
  }

  container.dataset.fusouEdgeKey = edgeKey;
  container.innerHTML = "";

  const addHandle = (direction, css) => {
    const el = document.createElement("div");
    el.style.cssText = `position:fixed; pointer-events:auto; background:transparent; ${css}`;
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      requestNativeShortcut(`resize:${direction}`);
    });
    container.appendChild(el);
  };

  if (bottom) {
    addHandle("South", "bottom:0; left:8px; right:8px; height:4px; cursor:ns-resize;");
  }
  if (left) {
    addHandle("West", "left:0; top:0; bottom:8px; width:4px; cursor:ew-resize;");
  }
  if (right) {
    addHandle("East", "right:0; top:0; bottom:8px; width:4px; cursor:ew-resize;");
  }
  if (bottom && left) {
    addHandle("SouthWest", "bottom:0; left:0; width:8px; height:8px; cursor:nesw-resize;");
  }
  if (bottom && right) {
    addHandle("SouthEast", "bottom:0; right:0; width:8px; height:8px; cursor:nwse-resize;");
  }
};

window.__fusouSetDockEdges = (edges) => {
  if (!edges || typeof edges !== "object") return;
  dockedResizeEdges = {
    top: Boolean(edges.top),
    bottom: Boolean(edges.bottom),
    left: Boolean(edges.left),
    right: Boolean(edges.right),
  };
  ensureDockedResizeHandles();
};

let splitterOverlayEl = null;
let splitterDragRaf = 0;
let pendingSplitterCoords = null;

window.__fusouSetSplitterDragging = (active, axis) => {
  if (!isTopWindow() || !isDocked) return;
  const parent = document.body || document.documentElement;
  if (!parent) return;

  if (!active) {
    if (splitterDragRaf) {
      cancelAnimationFrame(splitterDragRaf);
      splitterDragRaf = 0;
    }
    pendingSplitterCoords = null;
    if (splitterOverlayEl && splitterOverlayEl.parentNode) {
      splitterOverlayEl.parentNode.removeChild(splitterOverlayEl);
    }
    splitterOverlayEl = null;
    return;
  }

  if (!splitterOverlayEl) {
    const overlay = document.createElement("div");
    overlay.id = "fusou-splitter-capture-overlay";
    overlay.style.cssText = `position:fixed; inset:0; z-index:2147483647; background:transparent; cursor:${
      axis === "vertical" ? "row-resize" : "col-resize"
    }; user-select:none; touch-action:none;`;

    overlay.addEventListener("pointermove", (e) => {
      pendingSplitterCoords = { x: e.screenX, y: e.screenY };
      if (!splitterDragRaf) {
        splitterDragRaf = requestAnimationFrame(() => {
          splitterDragRaf = 0;
          if (pendingSplitterCoords) {
            requestNativeShortcut(
              `splitter-move:${pendingSplitterCoords.x}:${pendingSplitterCoords.y}`,
            );
          }
        });
      }
    });

    const finishDrag = () => {
      requestNativeShortcut("splitter-end");
      window.__fusouSetSplitterDragging(false);
    };
    overlay.addEventListener("pointerup", finishDrag);
    overlay.addEventListener("pointercancel", finishDrag);
    parent.appendChild(overlay);
    splitterOverlayEl = overlay;
  } else {
    splitterOverlayEl.style.cursor =
      axis === "vertical" ? "row-resize" : "col-resize";
  }
};

let dockedVolumeInitialized = false;

const initDockedVolume = () => {
  if (dockedVolumeInitialized) return;
  dockedVolumeInitialized = true;

  // In combined (docked) mode, the unified chrome titlebar + Rust state is the
  // single source of truth for volume/mute. Never overwrite chrome with stale
  // DMM-origin localStorage; apply the initial volume injected by Rust and
  // broadcast it to nested game iframes as they mount.
  const broadcastCurrentVolume = () => {
    applyVolumeToPage(fusouCurrentVolume, fusouIsMuted);
    broadcastToAllFrames({
      type: "fusou-set-volume",
      volume: fusouCurrentVolume,
      muted: fusouIsMuted,
    });
  };

  broadcastCurrentVolume();
  setTimeout(broadcastCurrentVolume, 500);
  setTimeout(broadcastCurrentVolume, 2000);
};

const ensureWindowFrameElements = () => {
  if (!isTopWindow() || isDocked) return;
  const parent = document.body || document.documentElement;
  if (!parent) return;

  if (!document.getElementById("fusou-window-frame")) {
    const frame = document.createElement("div");
    frame.id = "fusou-window-frame";
    parent.appendChild(frame);
  }

  if (!document.getElementById("fusou-canvas-bg")) {
    const bg = document.createElement("div");
    bg.id = "fusou-canvas-bg";
    parent.appendChild(bg);
  }
};

const injectTitlebar = () => {
  if (!isTopWindow()) return;
  ensureTitlebarStyles();
  if (isDocked) {
    ensureDockedResizeHandles();
    initDockedVolume();
    return;
  }
  ensureWindowFrameElements();

  if (document.getElementById("fusou-titlebar")) return;
  const parent = document.body || document.documentElement;
  if (!parent) return;

  const titlebar = document.createElement("div");
  titlebar.id = "fusou-titlebar";
  titlebar.setAttribute("data-tauri-drag-region", "");

  titlebar.addEventListener("mousedown", (e) => {
    if (
      e.target.closest("button") ||
      e.target.closest("#fusou-inline-volume") ||
      e.target.closest("input")
    ) {
      return;
    }
    if (e.button === 0) {
      requestNativeShortcut("start-dragging");
    }
  });

  titlebar.addEventListener("dblclick", (e) => {
    if (
      e.target.closest("button") ||
      e.target.closest("#fusou-inline-volume") ||
      e.target.closest("input")
    ) {
      return;
    }
    requestNativeShortcut("toggle-maximize");
    setTimeout(updateMaximizeIcon, 100);
    setTimeout(updateMaximizeIcon, 300);
  });

  // Left: Brand & Logo
  const leftGroup = document.createElement("div");
  leftGroup.setAttribute("data-tauri-drag-region", "");
  leftGroup.style.cssText =
    "display:flex; align-items:center; gap:8px; cursor:default;";
  leftGroup.innerHTML = `${FUSOU_LOGO_SVG}<span data-tauri-drag-region style="font-weight:700; letter-spacing:0.05em; font-size:11px; opacity:0.9;">FUSOU</span>`;

  // Center: Action & utility buttons
  const toolGroup = document.createElement("div");
  toolGroup.className = "fusou-tool-group";

  const screenshotBtn = document.createElement("button");
  screenshotBtn.type = "button";
  screenshotBtn.className = "fusou-tool-btn";
  screenshotBtn.dataset.fusouScreenshotAction = "true";
  screenshotBtn.title = "Capture Screenshot (External Window)";
  screenshotBtn.innerHTML = SCREENSHOT_SVG;
  screenshotBtn.onclick = () => {
    if (screenshotBtn.classList.contains("fusou-active")) return;
    screenshotBtn.style.transform = "scale(0.95)";
    setTimeout(() => {
      screenshotBtn.style.transform = "";
    }, 250);
    if (typeof window.__fusouPrepareScreenshot === "function") {
      window.__fusouPrepareScreenshot();
    }
    requestNativeShortcut("screenshot");
  };

  const reloadBtn = document.createElement("button");
  reloadBtn.type = "button";
  reloadBtn.className = "fusou-tool-btn";
  reloadBtn.title = "Reload External Window (F5)";
  reloadBtn.innerHTML = RELOAD_SVG;
  reloadBtn.onclick = () => {
    reloadBtn.style.transform = "rotate(180deg)";
    setTimeout(() => {
      reloadBtn.style.transform = "";
    }, 500);
    requestNativeShortcut("reload");
  };

  // Inline volume bar (unified with combined-chrome)
  const volumeContainer = document.createElement("div");
  volumeContainer.id = "fusou-inline-volume";
  volumeContainer.setAttribute("data-tauri-drag-region", "false");
  volumeContainer.addEventListener("mousedown", (e) => e.stopPropagation());
  volumeContainer.addEventListener("dblclick", (e) => e.stopPropagation());

  const muteBtn = document.createElement("button");
  muteBtn.id = "fusou-vol-mute-btn";
  muteBtn.type = "button";
  muteBtn.title = "Mute Audio";
  muteBtn.setAttribute("aria-label", "Mute Audio");
  muteBtn.innerHTML = `<span id="fusou-vol-icon" style="display:inline-flex; align-items:center;">${SPEAKER_HIGH_SVG}</span>`;

  const slider = document.createElement("input");
  slider.id = "fusou-vol-slider";
  slider.type = "range";
  slider.min = "0";
  slider.max = "100";
  slider.value = "100";
  slider.setAttribute("aria-label", "Game volume");

  const volText = document.createElement("span");
  volText.id = "fusou-vol-text";
  volText.textContent = "100%";

  volumeContainer.appendChild(muteBtn);
  volumeContainer.appendChild(slider);
  volumeContainer.appendChild(volText);

  toolGroup.appendChild(screenshotBtn);
  toolGroup.appendChild(reloadBtn);
  toolGroup.appendChild(volumeContainer);

  // Right: Window controls
  const windowControls = document.createElement("div");
  windowControls.className = "fusou-win-controls";

  const minBtn = document.createElement("button");
  minBtn.type = "button";
  minBtn.className = "fusou-win-btn";
  minBtn.title = "Minimize";
  minBtn.innerHTML = MINIMIZE_SVG;
  minBtn.onclick = () => requestNativeShortcut("minimize");

  const maxBtn = document.createElement("button");
  maxBtn.type = "button";
  maxBtn.id = "fusou-win-max-btn";
  maxBtn.className = "fusou-win-btn";
  maxBtn.title = "Maximize";
  maxBtn.innerHTML = MAXIMIZE_SVG;
  maxBtn.onclick = () => {
    requestNativeShortcut("toggle-maximize");
    setTimeout(updateMaximizeIcon, 100);
    setTimeout(updateMaximizeIcon, 300);
  };

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "fusou-win-btn fusou-win-close";
  closeBtn.title = "Close";
  closeBtn.innerHTML = CLOSE_SVG;
  closeBtn.onclick = () => requestNativeShortcut("close");

  windowControls.appendChild(minBtn);
  windowControls.appendChild(maxBtn);
  windowControls.appendChild(closeBtn);

  titlebar.appendChild(leftGroup);
  titlebar.appendChild(toolGroup);
  titlebar.appendChild(windowControls);

  parent.appendChild(titlebar);

  // Initialize and bind inline volume controls
  let savedVol = null;
  let savedMuted = null;
  try {
    savedVol = localStorage.getItem("fusou-external-volume");
    savedMuted = localStorage.getItem("fusou-external-muted");
  } catch (_) {}
  const initVol =
    savedVol !== null && Number.isFinite(Number(savedVol))
      ? Math.max(0, Math.min(100, Math.round(Number(savedVol))))
      : 100;
  const initMuted = savedMuted === "true";
  if (initVol > 0) {
    lastNonZeroVolume = initVol;
  }

  fusouCurrentVolume = initVol / 100;
  fusouIsMuted = initMuted;
  updateVolumeUI(initVol, initMuted);
  applyVolumeToPage(fusouCurrentVolume, fusouIsMuted);
  requestNativeShortcut(`volume:${fusouCurrentVolume}:${fusouIsMuted}`);
  broadcastToAllFrames({
    type: "fusou-set-volume",
    volume: fusouCurrentVolume,
    muted: fusouIsMuted,
  });

  const startDrag = () => {
    isUserDraggingSlider = true;
  };
  const stopDrag = () => {
    if (!isUserDraggingSlider || !slider.isConnected) return;
    isUserDraggingSlider = false;
    if (volumeDebounceTimer) {
      clearTimeout(volumeDebounceTimer);
      volumeDebounceTimer = null;
    }
    const v = Math.max(0, Math.min(100, Math.round(Number(slider.value))));
    if (v > 0) {
      lastNonZeroVolume = v;
    }
    fusouCurrentVolume = v / 100;
    fusouIsMuted = v === 0;
    window.__fusouSetVolume(fusouCurrentVolume, fusouIsMuted);
  };

  if (titlebarAbortController) {
    titlebarAbortController.abort();
  }
  titlebarAbortController =
    typeof AbortController === "function" ? new AbortController() : null;
  const windowListenerOpts = titlebarAbortController
    ? { signal: titlebarAbortController.signal }
    : undefined;

  slider.addEventListener("mousedown", startDrag);
  slider.addEventListener("touchstart", startDrag, { passive: true });
  window.addEventListener("mouseup", stopDrag, windowListenerOpts);
  window.addEventListener("touchend", stopDrag, windowListenerOpts);

  slider.oninput = (e) => {
    isUserDraggingSlider = true;
    const v = Math.max(0, Math.min(100, Math.round(Number(e.target.value))));
    if (v > 0) {
      lastNonZeroVolume = v;
    }
    fusouCurrentVolume = v / 100;
    fusouIsMuted = v === 0;
    try {
      localStorage.setItem("fusou-external-volume", v.toString());
      localStorage.setItem(
        "fusou-external-muted",
        fusouIsMuted ? "true" : "false",
      );
    } catch (_) {}

    updateVolumeUI(v, fusouIsMuted);
    applyVolumeToPage(fusouCurrentVolume, fusouIsMuted);
    broadcastToAllFrames({
      type: "fusou-set-volume",
      volume: fusouCurrentVolume,
      muted: fusouIsMuted,
    });

    if (volumeDebounceTimer) clearTimeout(volumeDebounceTimer);
    volumeDebounceTimer = setTimeout(() => {
      requestNativeShortcut(`volume:${fusouCurrentVolume}:${fusouIsMuted}`);
    }, 30);
  };

  slider.onchange = () => {
    stopDrag();
  };

  muteBtn.onclick = () => {
    const nextMuted = !fusouIsMuted;
    const currentPercent = Math.round(fusouCurrentVolume * 100);
    const targetPercent =
      !nextMuted && currentPercent <= 0
        ? Math.max(10, lastNonZeroVolume || 50)
        : currentPercent;
    if (targetPercent > 0) {
      lastNonZeroVolume = targetPercent;
    }
    window.__fusouSetVolume(targetPercent / 100, nextMuted);
  };

  updateMaximizeIcon();
};

const adjustGameFrameScale = (
  frame = document.getElementById("game_frame"),
) => {
  if (!frame) return;
  const availableWidth = window.innerWidth;
  const availableHeight = Math.max(1, window.innerHeight - TITLEBAR_HEIGHT);
  if (availableWidth <= 0) return;
  if (isDocked) {
    const scale = Math.min(
      availableWidth / GAME_FRAME_WIDTH,
      availableHeight / GAME_FRAME_HEIGHT,
    );
    const offsetX = Math.max(0, (availableWidth - GAME_FRAME_WIDTH * scale) / 2);
    const offsetY = Math.max(0, (availableHeight - GAME_FRAME_HEIGHT * scale) / 2);
    frame.style.setProperty("left", `${offsetX}px`, "important");
    frame.style.setProperty("top", `${offsetY}px`, "important");
    frame.style.setProperty("transform", `scale(${scale}, ${scale})`, "important");
  } else {
    const scale = availableWidth / GAME_FRAME_WIDTH;
    frame.style.setProperty("left", "0px", "important");
    frame.style.setProperty("top", "0px", "important");
    frame.style.setProperty("transform", `scale(${scale}, ${scale})`, "important");
  }
};

let isApplyingLayout = false;

const applyLayout = () => {
  if (!isTopWindow()) return;
  if (isApplyingLayout) return;
  isApplyingLayout = true;
  try {
    injectTitlebar();

    const gameFrame = document.getElementById("game_frame");

    if (!gameFrame) {
      // Non-game page (Login, terms, maintenance): restore natural layout
      if (document.documentElement.classList.contains("fusou-game-mode")) {
        document.documentElement.classList.remove("fusou-game-mode");
      }
      if (document.body && document.body.classList.contains("fusou-game-mode")) {
        document.body.classList.remove("fusou-game-mode");
      }

      // Restore any hidden navigation elements if present
      const rootElement = document.getElementById("root");
      if (rootElement) {
        ["header", "footer", "aside"].forEach((tag) => {
          const element = rootElement.getElementsByTagName(tag)[0];
          if (element && element.style.display === "none") {
            element.style.display = "";
          }
        });

        const ulElements = rootElement.getElementsByTagName("ul");
        for (let i = 0; i < ulElements.length; i++) {
          if (ulElements[i].style.display === "none") {
            ulElements[i].style.display = "";
          }
        }
      }
      return;
    }

    // Game mode page (#game_frame exists)
    if (!document.documentElement.classList.contains("fusou-game-mode")) {
      document.documentElement.classList.add("fusou-game-mode");
    }
    if (document.body && !document.body.classList.contains("fusou-game-mode")) {
      document.body.classList.add("fusou-game-mode");
    }

    // Assign fusou-game-container class to gameFrame parent (matches fusou-app layout)
    const container =
      gameFrame.parentElement &&
      gameFrame.parentElement !== document.body &&
      gameFrame.parentElement !== document.documentElement
        ? gameFrame.parentElement
        : gameFrame;
    if (
      container !== gameFrame &&
      !container.classList.contains("fusou-game-container")
    ) {
      container.classList.add("fusou-game-container");
    }

    // Hide extra DMM outer navigation bars in game mode
    const rootElement = document.getElementById("root");
    if (rootElement) {
      ["header", "footer", "aside"].forEach((tag) => {
        const element = rootElement.getElementsByTagName(tag)[0];
        if (element && element.style.display !== "none") {
          element.style.setProperty("display", "none", "important");
        }
      });

      const ulElements = rootElement.getElementsByTagName("ul");
      for (let i = 0; i < ulElements.length; i++) {
        if (ulElements[i].style.display !== "none") {
          ulElements[i].style.setProperty("display", "none", "important");
        }
      }
    }

    if (gameFrame.style.position !== "absolute") {
      gameFrame.style.position = "absolute";
      gameFrame.style.margin = "0";
      gameFrame.style.padding = "0";
      gameFrame.style.border = "none";
      gameFrame.style.outline = "none";
      gameFrame.style.top = "0";
      gameFrame.style.left = "0";
      gameFrame.style.transformOrigin = "0 0";
      gameFrame.style.width = `${GAME_FRAME_WIDTH}px`;
      gameFrame.style.height = `${GAME_FRAME_HEIGHT}px`;
      gameFrame.setAttribute("scrolling", "no");
    }

    adjustGameFrameScale(gameFrame);
  } finally {
    isApplyingLayout = false;
  }
};

let layoutFramePending = false;
const scheduleApplyLayout = () => {
  if (layoutFramePending) return;
  layoutFramePending = true;
  const run = () => {
    layoutFramePending = false;
    applyLayout();
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run);
  } else {
    setTimeout(run, 16);
  }
};

const observer = new MutationObserver(() => {
  if (oldUrl !== location.href) {
    window.dispatchEvent(new CustomEvent("urlChange"));
    oldUrl = location.href;
  }

  scheduleApplyLayout();
});

const initialize = () => {
  if (!isTopWindow()) return;
  injectTitlebar();
  if (isInitialized || !document.body) return;

  isInitialized = true;
  oldUrl = location.href;

  observer.observe(document.body, {
    subtree: true,
    childList: true,
  });

  applyLayout();
};

if (isTopWindow() && (document.body || document.documentElement)) {
  injectTitlebar();
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", initialize);
} else {
  initialize();
}

window.addEventListener("load", initialize);
window.addEventListener("resize", () => {
  if (isTopWindow()) {
    adjustGameFrameScale();
    if (!isDocked) {
      updateMaximizeIcon();
    }
  }
});
window.addEventListener("scroll", () => {
  if (
    isTopWindow() &&
    (!isDocked || document.documentElement.classList.contains("fusou-game-mode")) &&
    (window.scrollX !== 0 || window.scrollY !== 0)
  ) {
    window.scrollTo(0, 0);
  }
});
window.addEventListener("urlChange", applyLayout);

if (isTopWindow()) {
  const titlebarPersistenceTimer = setInterval(() => {
    injectTitlebar();
  }, 250);
  setTimeout(() => clearInterval(titlebarPersistenceTimer), 15000);
}

const forceRenderRefresh = () => {
  const element = document.body ?? document.documentElement;
  if (!element) return;

  const previousDisplay = element.style.display;
  element.style.display = "none";
  void element.offsetHeight; // Force reflow
  element.style.display = previousDisplay || "";
};

window.__fusouForceRenderRefresh = forceRenderRefresh;

let screenshotModeTimeout = 0;
let screenshotBusyTimeout = 0;

const setScreenshotButtonBusy = (busy) => {
  const button = document.querySelector("[data-fusou-screenshot-action]");
  if (!button) return;

  button.classList.toggle("fusou-active", busy);
  button.disabled = busy;
  button.setAttribute("aria-busy", String(busy));
  button.setAttribute(
    "aria-label",
    busy ? "Capturing screenshot" : "Capture screenshot",
  );
  button.innerHTML = busy ? SCREENSHOT_LOADING_SVG : SCREENSHOT_SVG;
  button.title = busy
    ? "Capturing screenshot..."
    : "Capture Screenshot (External Window)";
};

window.__fusouRestoreScreenshotMode = () => {
  if (screenshotModeTimeout) {
    clearTimeout(screenshotModeTimeout);
    screenshotModeTimeout = 0;
  }
  document.documentElement.classList.remove("fusou-screenshot-mode");
  if (document.body) {
    document.body.classList.remove("fusou-screenshot-mode");
  }
};

window.__fusouFinishScreenshot = () => {
  window.__fusouRestoreScreenshotMode();
  if (screenshotBusyTimeout) {
    clearTimeout(screenshotBusyTimeout);
    screenshotBusyTimeout = 0;
  }
  setScreenshotButtonBusy(false);
};

window.__fusouPrepareScreenshot = () => {
  document.documentElement.classList.add("fusou-screenshot-mode");
  if (document.body) {
    document.body.classList.add("fusou-screenshot-mode");
  }
  setScreenshotButtonBusy(true);
  void document.documentElement.offsetHeight;

  if (screenshotModeTimeout) clearTimeout(screenshotModeTimeout);
  screenshotModeTimeout = window.setTimeout(
    () => window.__fusouRestoreScreenshotMode(),
    1000,
  );
  if (screenshotBusyTimeout) clearTimeout(screenshotBusyTimeout);
  screenshotBusyTimeout = window.setTimeout(
    () => window.__fusouFinishScreenshot(),
    30000,
  );
};

const stopKeyEvent = (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === "function") {
    event.stopImmediatePropagation();
  }
};

const shortcutActions = [
  {
    id: "reload",
    match: (event) => event.key === "F5",
    run: () => requestNativeShortcut("reload"),
  },
  {
    id: "force-refresh",
    match: (event) => {
      const key = event.key?.toLowerCase();
      return (
        key === "r" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey
      );
    },
    run: () => requestNativeShortcut("force-refresh"),
  },
  {
    id: "screenshot",
    match: (event) => {
      const key = event.key?.toLowerCase();
      return (
        key === "s" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey
      );
    },
    run: () => {
      if (typeof window.__fusouPrepareScreenshot === "function") {
        window.__fusouPrepareScreenshot();
      }
      requestNativeShortcut("screenshot");
    },
  },
];

const onShortcutKeydown = (event) => {
  const action = shortcutActions.find((entry) => entry.match(event));
  if (!action) return;

  stopKeyEvent(event);
  action.run();
};

const bindShortcutHandlers = () => {
  if (areShortcutsBound) return;

  window.addEventListener("keydown", onShortcutKeydown, {
    capture: true,
  });
  areShortcutsBound = true;
};

bindShortcutHandlers();
})();

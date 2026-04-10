"use client";

import { useRef, useCallback, useEffect, useState } from "react";

// ─── Persistence ──────────────────────────────────────────────────────────────

/**
 * localStorage key for persisting microphone permission across sessions.
 * Namespaced to avoid collisions with other site keys.
 */
const MIC_PERMISSION_KEY = "gs-mic-permission";

/**
 * Subset of MicState values that are meaningful to persist.
 * 'idle' / 'requesting' / 'stopped' are transient and not stored.
 */
export type PersistedPermission = "granted" | "denied" | "unavailable" | "error";

/** SSR-safe localStorage read — returns null outside browser. */
function readStoredPermission(): PersistedPermission | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MIC_PERMISSION_KEY);
    if (
      raw === "granted" ||
      raw === "denied" ||
      raw === "unavailable" ||
      raw === "error"
    ) {
      return raw;
    }
  } catch {
    // SecurityError if cookies/storage blocked
  }
  return null;
}

/** SSR-safe localStorage write — silently ignores errors. */
function writeStoredPermission(value: PersistedPermission | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null) {
      window.localStorage.removeItem(MIC_PERMISSION_KEY);
    } else {
      window.localStorage.setItem(MIC_PERMISSION_KEY, value);
    }
  } catch {
    // QuotaExceededError or SecurityError — silently ignore
  }
}

// ─── Types ─────────────────────────────────────────────────────────────────────

/**
 * Microphone permission / activation state machine.
 *
 *   idle        — no request made yet; microphone has never been touched
 *   requesting  — getUserMedia is in-flight (browser permission dialog showing)
 *   granted     — stream acquired, AudioContext running, analyser active
 *   denied      — user explicitly denied mic access (NotAllowedError)
 *   unavailable — no input device found (NotFoundError / hardware absent)
 *   error       — unexpected error (browser bug, insecure context, etc.)
 *   stopped     — was granted but user explicitly toggled off via stopMic()
 *
 * State transitions:
 *   idle → requesting (via requestMic)
 *   requesting → granted | denied | unavailable | error
 *   granted → stopped (via stopMic / toggleMic)
 *   stopped → requesting (via requestMic / toggleMic again)
 *   denied  → requesting (user may grant in browser settings, then retry)
 *   error   → requesting (transient errors may resolve on retry)
 */
export type MicState =
  | "idle"
  | "requesting"
  | "granted"
  | "denied"
  | "unavailable"
  | "error"
  | "stopped";

/**
 * Callbacks fired on microphone state transitions.
 * All are optional — omit any you don't need.
 */
export interface MicCallbacks {
  /** Fired after the stream is acquired and the analyser is live. */
  onGrant?: (analyser: AnalyserNode) => void;
  /**
   * Fired when access is denied or the device is unavailable.
   * @param reason - human-readable explanation suitable for dev logging
   * @param state  - the precise MicState ('denied' | 'unavailable' | 'error')
   */
  onDeny?: (reason: string, state: Exclude<MicState, "idle" | "requesting" | "granted" | "stopped">) => void;
  /** Fired when an active mic is stopped (stream tracks closed). */
  onStop?: () => void;
}

/**
 * Handle returned by useMicrophone.
 */
export interface MicHandle {
  /**
   * Current permission / activation state.
   * Read via ref — does NOT trigger re-renders for performance.
   * Check stateRef.current in your render loop.
   */
  stateRef: React.RefObject<MicState>;

  /**
   * Reactive mirror of stateRef — triggers re-renders.
   * Consume in React components / UI layers. Avoid in hot render loops
   * (use stateRef.current there instead).
   */
  state: MicState;

  /**
   * True if a previous session stored a "granted" permission in localStorage.
   * Use this flag to auto-request mic on the next user gesture without
   * showing a redundant prompt — the browser will typically grant silently.
   *
   * Reactive — triggers re-render when the persisted value is resolved on mount.
   */
  wasGrantedPreviously: boolean;

  /** The AnalyserNode — non-null only when stateRef.current === 'granted'. */
  analyserRef: React.RefObject<AnalyserNode | null>;

  /** Pre-allocated frequency data buffer. Valid while stateRef === 'granted'. */
  dataRef: React.RefObject<Uint8Array<ArrayBuffer> | null>;

  /**
   * Request microphone access.
   *
   * MUST be called from within a user gesture handler (pointerdown, keydown,
   * click, touchstart) — browsers block getUserMedia outside gesture context.
   *
   * Safe to call multiple times:
   *   - If already requesting/granted → no-op
   *   - If stopped/denied/error → retries
   */
  requestMic: () => void;

  /**
   * Immediately stop the microphone stream and release all resources.
   * Fires onStop callback.
   * Safe to call when mic is not active — no-op.
   */
  stopMic: () => void;

  /**
   * Toggle microphone on/off.
   *   - If idle/stopped/denied/error → calls requestMic()
   *   - If requesting → no-op (already in flight)
   *   - If granted → calls stopMic()
   */
  toggleMic: () => void;
}

// ─── Hook ──────────────────────────────────────────────────────────────────────

/**
 * useMicrophone — Microphone access state machine with graceful degradation.
 *
 * Designed for the Gray-Scott reaction-diffusion simulation:
 *   - Permission request MUST be triggered from a user gesture (browser policy)
 *   - All failures are silent (no UI — simulation continues without mic)
 *   - AudioContext is suspended until permission is granted (Safari policy)
 *   - Stream tracks are stopped on cleanup to release the OS-level resource
 *
 * Usage:
 * ```tsx
 * const mic = useMicrophone({
 *   onGrant: (analyser) => { analyserRef.current = analyser; },
 *   onDeny:  (reason, state) => { console.warn('[mic]', reason); },
 * });
 *
 * // Inside a pointer handler (must be a user gesture):
 * mic.requestMic();
 *
 * // In render loop — read amplitude without triggering re-renders:
 * if (mic.stateRef.current === 'granted' && mic.analyserRef.current) {
 *   mic.analyserRef.current.getByteFrequencyData(mic.dataRef.current!);
 *   // ... compute amplitude from dataRef
 * }
 * ```
 */
export function useMicrophone(callbacks: MicCallbacks = {}): MicHandle {
  // Stable callback refs — avoid stale-closure issues without needing
  // to list callbacks as dependencies of requestMic/stopMic/toggleMic.
  const onGrantRef = useRef(callbacks.onGrant);
  const onDenyRef  = useRef(callbacks.onDeny);
  const onStopRef  = useRef(callbacks.onStop);

  // Keep callback refs in sync with latest values
  useEffect(() => { onGrantRef.current = callbacks.onGrant; });
  useEffect(() => { onDenyRef.current  = callbacks.onDeny; });
  useEffect(() => { onStopRef.current  = callbacks.onStop; });

  // ── State (refs — no re-renders) ──────────────────────────────────────────
  const stateRef:    React.RefObject<MicState>         = useRef<MicState>("idle");
  const analyserRef: React.RefObject<AnalyserNode | null> = useRef<AnalyserNode | null>(null);
  const dataRef: React.RefObject<Uint8Array<ArrayBuffer> | null> = useRef<Uint8Array<ArrayBuffer> | null>(null);

  // ── Reactive state (triggers re-renders — for UI consumption) ─────────────
  const [state, setState] = useState<MicState>("idle");

  /**
   * Whether a previous session stored "granted" in localStorage.
   * Initialized synchronously from localStorage on first render (client-only).
   * Allows callers to auto-request mic on next gesture without prompting.
   */
  const [wasGrantedPreviously, setWasGrantedPreviously] = useState<boolean>(
    () => readStoredPermission() === "granted"
  );

  /**
   * Unified state setter: keeps ref and reactive state in sync,
   * and persists durable permission outcomes to localStorage.
   */
  const setMicState = useCallback((next: MicState) => {
    stateRef.current = next;
    setState(next);

    // Persist outcomes that are meaningful across sessions
    if (
      next === "granted" ||
      next === "denied" ||
      next === "unavailable" ||
      next === "error"
    ) {
      writeStoredPermission(next);

      // Update wasGrantedPreviously reactively so consumers re-render
      if (next === "granted") {
        setWasGrantedPreviously(true);
      }
    }
    // 'idle' / 'requesting' / 'stopped' are transient — do not persist
  }, []);

  // Internal resources — need strong refs to clean up
  const streamRef       = useRef<MediaStream | null>(null);
  const audioCtxRef     = useRef<AudioContext | null>(null);
  const sourceRef       = useRef<MediaStreamAudioSourceNode | null>(null);

  // ── stopMic ───────────────────────────────────────────────────────────────

  const stopMic = useCallback(() => {
    const wasGranted = stateRef.current === "granted";

    // Stop all stream tracks — releases OS mic indicator light
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;

    // Disconnect and close AudioContext
    sourceRef.current?.disconnect();
    sourceRef.current = null;

    if (audioCtxRef.current) {
      // Close asynchronously — non-blocking; we don't need to await it
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }

    analyserRef.current = null;
    dataRef.current = null;

    // 'stopped' is transient — does NOT overwrite persisted "granted" in
    // localStorage. The user toggled off for this session but previously
    // granted; on next mount wasGrantedPreviously will still be true so
    // the caller can silently re-request on next gesture.
    setMicState("stopped");

    if (wasGranted) {
      onStopRef.current?.();
    }

    if (process.env.NODE_ENV === "development") {
      console.log("[useMicrophone] Stopped.");
    }
  }, [setMicState]);

  // ── requestMic ────────────────────────────────────────────────────────────

  const requestMic = useCallback(() => {
    // Guard: already requesting or actively running — no-op
    if (
      stateRef.current === "requesting" ||
      stateRef.current === "granted"
    ) {
      return;
    }

    // Guard: mediaDevices API unavailable (non-HTTPS, old browser, SSR, etc.)
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      const reason =
        "navigator.mediaDevices.getUserMedia not available " +
        "(non-HTTPS context, old browser, or SSR)";
      setMicState("unavailable");
      onDenyRef.current?.(reason, "unavailable");
      if (process.env.NODE_ENV === "development") {
        console.warn("[useMicrophone]", reason);
      }
      return;
    }

    setMicState("requesting");

    if (process.env.NODE_ENV === "development") {
      console.log("[useMicrophone] Requesting microphone access…");
    }

    navigator.mediaDevices
      .getUserMedia({ audio: true, video: false })
      .then((stream) => {
        // ── Success path ────────────────────────────────────────────────────
        //
        // AudioContext must be created AFTER getUserMedia resolves to guarantee
        // the user gesture context is still active (required by Safari/Chrome
        // autoplay policy for AudioContext.resume()).
        //
        // We start the context in the 'running' state by creating it during the
        // getUserMedia callback, which is still within the same user-gesture
        // microtask boundary on most browsers.
        const ctx = new AudioContext();

        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();

        // FFT size 256 → 128 frequency bins, ~2.7ms latency @ 44.1kHz.
        // Sufficient for amplitude-envelope reactivity (not pitch detection).
        // Smaller than 512 for lower per-frame CPU cost.
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.8; // temporal smoothing (0=none, 1=max)

        source.connect(analyser);
        // Do NOT connect to ctx.destination — we don't want audio output,
        // only analysis. Connecting to destination would produce mic feedback.

        // Persist resources
        streamRef.current   = stream;
        audioCtxRef.current = ctx;
        sourceRef.current   = source;
        analyserRef.current = analyser;
        dataRef.current     = new Uint8Array(analyser.frequencyBinCount) as Uint8Array<ArrayBuffer>;

        setMicState("granted");

        onGrantRef.current?.(analyser);

        if (process.env.NODE_ENV === "development") {
          console.log(
            "[useMicrophone] Granted.",
            `AudioContext state: ${ctx.state}`,
            `FFT bins: ${analyser.frequencyBinCount}`,
            `Sample rate: ${ctx.sampleRate}Hz`
          );
        }

        // Handle stream track ending externally (e.g. user revokes in browser UI)
        stream.getTracks().forEach((track) => {
          track.addEventListener("ended", () => {
            if (process.env.NODE_ENV === "development") {
              console.log("[useMicrophone] Track ended externally — stopping.");
            }
            stopMic();
          });
        });
      })
      .catch((err: unknown) => {
        // ── Failure path — classify error type ─────────────────────────────
        //
        // DOMException names from the getUserMedia spec:
        //   NotAllowedError  — user denied, or site lacks permission
        //   NotFoundError    — no mic device found
        //   NotReadableError — hardware/OS-level error (device in use, etc.)
        //   OverconstrainedError — our constraints can't be satisfied
        //   AbortError       — some problem prevented the stream from being used
        //   SecurityError    — insecure context (http://) or policy block
        //   TypeError        — malformed constraint (should never happen here)

        let nextState: MicState = "error";
        let reason = "Unknown microphone error";

        if (err instanceof DOMException) {
          switch (err.name) {
            case "NotAllowedError":
            case "PermissionDeniedError": // legacy alias
              nextState = "denied";
              reason = `Microphone permission denied (${err.name})`;
              break;

            case "NotFoundError":
            case "DevicesNotFoundError": // legacy alias
              nextState = "unavailable";
              reason = `No microphone device found (${err.name})`;
              break;

            case "NotReadableError":
            case "TrackStartError": // legacy alias
              nextState = "unavailable";
              reason = `Microphone hardware error — device may be in use (${err.name})`;
              break;

            case "OverconstrainedError":
              nextState = "error";
              reason = `Audio constraints unsatisfiable (${err.name})`;
              break;

            case "SecurityError":
              nextState = "unavailable";
              reason = `Microphone blocked by security policy (${err.name}) — requires HTTPS`;
              break;

            default:
              nextState = "error";
              reason = `Microphone error: ${err.name} — ${err.message}`;
          }
        } else if (err instanceof Error) {
          reason = `Microphone error: ${err.message}`;
        }

        setMicState(nextState);
        onDenyRef.current?.(reason, nextState as Exclude<MicState, "idle" | "requesting" | "granted" | "stopped">);

        if (process.env.NODE_ENV === "development") {
          console.warn("[useMicrophone]", reason, err);
        }
      });
  }, [stopMic, setMicState]);

  // ── toggleMic ─────────────────────────────────────────────────────────────

  const toggleMic = useCallback(() => {
    const state = stateRef.current;
    if (state === "granted") {
      stopMic();
    } else if (state !== "requesting") {
      requestMic();
    }
    // state === 'requesting' → no-op (request in flight)
  }, [requestMic, stopMic]);

  // ── Cleanup on unmount ────────────────────────────────────────────────────

  useEffect(() => {
    return () => {
      // Release all resources when the component using this hook unmounts.
      // This fires the stream.stop() regardless of current state.
      streamRef.current?.getTracks().forEach((t) => t.stop());
      sourceRef.current?.disconnect();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
      }
    };
  }, []);

  return {
    stateRef,
    state,
    wasGrantedPreviously,
    analyserRef,
    dataRef,
    requestMic,
    stopMic,
    toggleMic,
  };
}

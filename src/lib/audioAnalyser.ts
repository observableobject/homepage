/**
 * audioAnalyser.ts — Real-time audio level analysis for the Gray-Scott simulation.
 *
 * Wraps a Web Audio API AnalyserNode and computes a normalized 0-1 loudness
 * value from the raw PCM time-domain signal. Designed to be called once per
 * animation frame from the simulation render loop — zero allocations per call.
 *
 * ## Why time-domain, not frequency?
 *
 * getByteTimeDomainData() gives actual PCM waveform samples (0-255, centered
 * at 128). RMS computed over these samples is a physically accurate measure of
 * signal power — the same quantity that maps to perceived loudness (dBFS).
 *
 * getByteFrequencyData() gives magnitude-spectrum bins already weighted by the
 * FFT window and smoothed by the AnalyserNode's smoothingTimeConstant. It is
 * better for spectral visualization, but slightly laggy and shaped by FFT
 * windowing artifacts — less suited for tight amplitude-reactive simulation.
 *
 * ## Normalization strategy
 *
 * Raw PCM bytes are in [0, 255], centered at 128 (silence = 128).
 * RMS of the deviation from 128 is in [0, 128].
 * We divide by 128 to normalize to [0, 1].
 *
 * A peak of 1.0 means clipping-level signal. Typical speech sits around
 * 0.05–0.3. We apply a gentle power-curve (γ = 0.5, i.e. sqrt) to boost
 * sensitivity in the quiet range, making quiet sounds more reactive while
 * not saturating at loud sounds.
 *
 * ## Usage (in render loop — zero allocations):
 *
 * ```ts
 * const analyser = new AudioLevelAnalyser(analyserNode);
 *
 * // In render loop:
 * const level = analyser.getLevel();   // 0.0 – 1.0
 * uniforms.uMicLevel = level;
 * ```
 */

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Power-curve exponent applied after linear normalization.
 *
 * 0.5 = sqrt — boosts soft sounds, compresses loud ones. This mimics
 * perceptual loudness scaling (A-weighting curves approximate sqrt at mid
 * frequencies). Range: (0, 1] — lower values = more sensitive to quiet audio.
 */
const GAMMA = 0.5;

/**
 * Simple one-pole IIR smoothing factor applied to the output level.
 *
 * This is SEPARATE from AnalyserNode.smoothingTimeConstant (which smooths
 * the FFT internally). This adds a second stage of temporal smoothing to the
 * final scalar output, preventing single-frame spikes from causing jarring
 * visual jumps in the simulation.
 *
 * Formula per frame: level = SMOOTH * prevLevel + (1 - SMOOTH) * rawLevel
 *
 * 0.75 ≈ ~4-frame half-life at 60fps (67ms), tuned for biological feel:
 * fast enough to track spoken syllables (~100ms), slow enough to avoid flicker.
 */
const OUTPUT_SMOOTH = 0.75;

// ─── AudioLevelAnalyser class ─────────────────────────────────────────────────

/**
 * AudioLevelAnalyser — Efficient per-frame RMS level extractor.
 *
 * Owns the time-domain scratch buffer. Zero allocations in the hot path.
 * Safe to create once on mic grant and discard on mic stop.
 */
export class AudioLevelAnalyser {
  private readonly analyser: AnalyserNode;
  private readonly timeDomainBuf: Uint8Array<ArrayBuffer>;
  private smoothedLevel: number = 0;

  /**
   * @param analyserNode  The AnalyserNode from useMicrophone (already connected
   *                      to the mic source). Do not connect to ctx.destination.
   */
  constructor(analyserNode: AnalyserNode) {
    this.analyser = analyserNode;
    // Allocate once — same size as time-domain frame (= fftSize samples)
    this.timeDomainBuf = new Uint8Array(analyserNode.fftSize);
  }

  /**
   * getLevel() — Compute normalized loudness for the current audio frame.
   *
   * Call once per animation frame. Writes into the pre-allocated buffer,
   * computes RMS, applies gamma correction and temporal smoothing.
   *
   * @returns Normalized loudness in [0, 1]. 0 = silence, 1 = clipping.
   *          Value is temporally smoothed — suitable for direct use as a
   *          uniform without further filtering.
   */
  getLevel(): number {
    // Pull latest time-domain PCM into scratch buffer (no allocation)
    this.analyser.getByteTimeDomainData(this.timeDomainBuf);

    // RMS over all samples (center-offset: silence = 128)
    let sumSq = 0;
    const n = this.timeDomainBuf.length;
    for (let i = 0; i < n; i++) {
      const s = (this.timeDomainBuf[i] - 128) / 128; // normalized [-1, 1]
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / n); // [0, 1]

    // Gamma correction: boost quiet signal perceptually
    const curved = Math.pow(rms, GAMMA);

    // Temporal smoothing — damps single-frame spikes
    this.smoothedLevel = OUTPUT_SMOOTH * this.smoothedLevel + (1 - OUTPUT_SMOOTH) * curved;

    return this.smoothedLevel;
  }

  /**
   * reset() — Zero the smoothed state.
   * Call when the simulation resets or mic is re-granted after a stop.
   */
  reset(): void {
    this.smoothedLevel = 0;
  }

  /**
   * peek() — Read the last computed level without triggering a new analysis.
   * Useful for UI components that render at a different cadence than the sim loop.
   */
  peek(): number {
    return this.smoothedLevel;
  }
}

// ─── Pure utility functions ───────────────────────────────────────────────────

/**
 * computeRMS() — Stateless RMS computation from a raw time-domain byte buffer.
 *
 * Pure function with no side effects. Useful for testing or one-shot analysis.
 * Does NOT apply smoothing — returns instantaneous RMS in [0, 1].
 *
 * @param buf  Uint8Array from AnalyserNode.getByteTimeDomainData()
 * @returns    Normalized RMS in [0, 1]
 */
export function computeRMS(buf: Uint8Array): number {
  if (buf.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < buf.length; i++) {
    const s = (buf[i] - 128) / 128;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / buf.length);
}

/**
 * normalizeLevel() — Apply gamma correction to a linear RMS value.
 *
 * @param rms    Linear RMS in [0, 1]
 * @param gamma  Power curve exponent (default GAMMA = 0.5)
 * @returns      Perceptually scaled level in [0, 1]
 */
export function normalizeLevel(rms: number, gamma = GAMMA): number {
  return Math.pow(Math.max(0, Math.min(1, rms)), gamma);
}

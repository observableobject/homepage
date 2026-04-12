"use client";

/**
 * WarpEntryDistortion.tsx — Viewport-level barrel distortion + chromatic
 * aberration for the hyperspace warp ENTRY phase.
 *
 * Sub-AC 2b-ii: Keyed to the ENTRY phase progress value from useWarpTransition
 * (0 → 1 over WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY] = 400 ms, easeOutCubic).
 *
 * ─── Effects ──────────────────────────────────────────────────────────────────
 *
 *   1. Barrel distortion (CSS perspective + scale)
 *      Applied via CSS transform on the html root element:
 *        perspective(BARREL_PERSPECTIVE_PX) scale(1 + t * BARREL_SCALE_PEAK)
 *      Creates a "zoom-toward-viewer" lens effect that reads as barrel
 *      distortion in the context of a rapid warp onset.
 *
 *   2. Chromatic aberration (SVG feOffset on R/B channels)
 *      An inline SVG defines filter #warp-entry-ca which splits the red and
 *      blue channels by ±(t × CA_PEAK_PX) horizontally and a small amount
 *      vertically.  Applied as `filter: url(#warp-entry-ca)` on the html
 *      element alongside the barrel transform.
 *      The green channel is unshifted (anchor), giving the classic RGB-split
 *      fringing on high-contrast edges.
 *
 * ─── Root-element targeting ────────────────────────────────────────────────
 *
 *   Both effects are applied to `document.documentElement` (<html>).
 *   For a full-viewport app with no scroll, <html> is the viewport — applying
 *   filter or transform to it is visually identical to a true viewport
 *   post-process.  The fixed-position children remain visually correct because
 *   <html> is the initial containing block; its dimensions equal the viewport.
 *
 * ─── Lifecycle ────────────────────────────────────────────────────────────────
 *
 *   1. Mount: renders hidden SVG with filter defs; no side-effects on html.
 *   2. Sector entry event fires → start ENTRY-phase rAF loop.
 *   3. rAF loop:
 *        t = easeOutCubic(elapsed / ENTRY_DURATION)
 *        → mutate feOffset dx/dy attributes directly (no React state)
 *        → set html style.filter + style.transform
 *   4. Loop ends at t = 1 (ENTRY complete) → clear html style.filter + .transform
 *   5. Unmount: cancel any in-flight rAF, clear html styles, clean up subscription.
 *
 * ─── Performance ──────────────────────────────────────────────────────────────
 *
 *   - Zero cost when idle: no filter, no transform on html.
 *   - Active only for 400 ms per sector crossing.
 *   - SVG filter nodes are mutated imperatively in the rAF loop — no React
 *     re-renders, no GC pressure.
 */

import { useEffect, useRef } from "react";
import {
  subscribeWarpStart,
  warpTraversalVector,
  type WarpSectorContext,
} from "@/lib/warpGridNav";
import {
  WarpPhase,
  WARP_PHASE_DURATIONS_MS,
  DEFAULT_WARP_EASING_CONFIG,
} from "@/lib/warpPhase";

// ─── Distortion constants ─────────────────────────────────────────────────────

/**
 * Peak chromatic aberration channel separation in CSS pixels.
 *
 * Red channel shifts in the traversal direction by this amount; blue shifts
 * in the opposite direction.  Green is unshifted (anchor).
 *
 * The shift is aligned with the warp traversal vector (direction of travel)
 * rather than always being horizontal — diagonal sector hops produce diagonal
 * CA, rightward hops produce horizontal CA, etc.
 *
 * 4 px at 1× DPR ≈ 2 px on a retina display — subtle but intentional.
 */
const CA_PEAK_PX = 4;

/**
 * CSS perspective depth for the barrel-distortion approximation (px).
 *
 * Lower values = more extreme perspective foreshortening.
 * 500px is subtle at normal scale — the distortion strengthens as
 * BARREL_SCALE_PEAK pushes the scene toward the viewer.
 */
const BARREL_PERSPECTIVE_PX = 500;

/**
 * Peak scale factor added on top of 1.0 during ENTRY.
 *
 * Combined with perspective(), produces a "zoom toward viewer" that reads as
 * outward barrel distortion.  0.05 = 5% scale-up at peak entry progress.
 */
const BARREL_SCALE_PEAK = 0.05;

/**
 * Maximum transform-origin offset percentage for the barrel distortion.
 *
 * When the traversal direction is pure horizontal or vertical, the barrel
 * zoom origin shifts by this many percent toward the direction of travel,
 * creating a visual "pulled toward that edge" feel.  15% is subtle at the
 * 5% peak scale of BARREL_SCALE_PEAK.
 */
const BARREL_ORIGIN_OFFSET_PCT = 15;

// ─── Component ────────────────────────────────────────────────────────────────

// ─── Props ────────────────────────────────────────────────────────────────────

export interface WarpEntryDistortionProps {
  /**
   * Origin/destination context for the current warp transition.
   *
   * Supplied by FluidScene from its `subscribeWarpStart` subscriber and passed
   * down as React state.  Available throughout the ENTRY animation so that
   * direction-dependent effects (e.g. streak angle, palette gradient) can be
   * driven by the traversal vector `(toCol − fromCol, toRow − fromRow)`.
   *
   * `null` between transitions (IDLE phase).
   */
  sectorContext?: WarpSectorContext | null;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * WarpEntryDistortion — mounts an invisible SVG filter and animates viewport-
 * level barrel distortion + chromatic aberration during the ENTRY phase.
 *
 * Renders a single zero-size hidden `<svg>` element containing the filter
 * definition.  All visual work is done imperatively in a rAF loop.
 *
 * Mount anywhere inside the FluidScene tree — the filter is referenced by ID
 * from `document.documentElement.style.filter`, not by DOM hierarchy.
 *
 * @param sectorContext  Origin/destination sector pair for the active warp.
 *                       Passed from FluidScene so direction-dependent visual
 *                       effects can be driven by the traversal vector.
 */
export function WarpEntryDistortion({ sectorContext = null }: WarpEntryDistortionProps) {
  /** SVG element containing the filter <defs>. */
  const svgRef         = useRef<SVGSVGElement>(null);
  /** feOffset for the red channel — dx/dy mutated each rAF tick. */
  const redOffsetRef   = useRef<SVGFEOffsetElement>(null);
  /** feOffset for the blue channel — dx/dy mutated each rAF tick. */
  const blueOffsetRef  = useRef<SVGFEOffsetElement>(null);
  /** Active rAF handle. 0 = no frame scheduled. */
  const rafRef         = useRef<number>(0);
  /** Whether an ENTRY animation is currently running. */
  const activeRef      = useRef<boolean>(false);
  /**
   * Ref-tracked mirror of the `sectorContext` prop.
   *
   * Updated synchronously both from the `subscribeWarpStart` callback (which
   * fires at the same tick the animation begins) and from a `useEffect` when
   * the React prop propagates.  The subscription update ensures the context is
   * always current on the first rAF tick, even if the React render cycle has
   * not completed yet.
   */
  const contextRef = useRef<WarpSectorContext | null>(sectorContext ?? null);

  // Keep contextRef in sync with the prop across re-renders.
  useEffect(() => {
    contextRef.current = sectorContext ?? null;
  }, [sectorContext]);

  useEffect(() => {
    const duration = WARP_PHASE_DURATIONS_MS[WarpPhase.ENTRY];
    const easing   = DEFAULT_WARP_EASING_CONFIG[WarpPhase.ENTRY];

    /**
     * Clear all distortion effects from the html element.
     * Called at the end of the animation and on unmount.
     */
    function clearEffects(): void {
      const root = document.documentElement;
      root.style.filter          = "";
      root.style.transform       = "";
      root.style.transformOrigin = "";
      root.style.willChange      = "";
    }

    /**
     * Apply distortion at normalized progress t ∈ [0, 1].
     *
     * Updates:
     *   - SVG feOffset dx/dy for R and B channels (chromatic aberration,
     *     direction-aligned with the warp traversal vector)
     *   - html CSS transform (barrel distortion approximation, origin offset
     *     in the direction of travel)
     *   - html CSS filter reference to the SVG filter
     *
     * When `contextRef.current` is available, the chromatic aberration axis
     * and barrel-distortion origin are aligned with the traversal direction so
     * the effect reads as motion along the actual flight path.  When the
     * context is null (e.g. very first tick before the React prop arrives) the
     * effect falls back to a horizontal split — still visually correct, just
     * not direction-personalised.
     */
    function applyEffects(t: number): void {
      // ── Compute normalised traversal direction from sector context ────────
      //
      // nx, ny ∈ [-1, 1] — unit vector along the traversal direction.
      // Fallback: rightward (nx=1, ny=0) if context hasn't arrived yet.
      let nx = 1;
      let ny = 0;
      const ctx = contextRef.current;
      if (ctx) {
        const { dx, dy } = warpTraversalVector(ctx);
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        nx = dx / len;
        ny = dy / len;
      }

      // ── Chromatic aberration: shift R and B along the traversal vector ────
      //
      // Red shifts in the +direction, blue in the −direction (complementary
      // pair). Using the same magnitude (CA_PEAK_PX) for both x and y so that
      // diagonal hops and axis-aligned hops feel equally strong.
      const caMag  = CA_PEAK_PX * t;
      const caXRed = (caMag * nx).toFixed(2);
      const caYRed = (caMag * ny).toFixed(2);

      const redOffset  = redOffsetRef.current;
      const blueOffset = blueOffsetRef.current;

      if (redOffset) {
        redOffset.setAttribute("dx",  caXRed);   // red: +direction
        redOffset.setAttribute("dy",  caYRed);
      }
      if (blueOffset) {
        blueOffset.setAttribute("dx", (-caMag * nx).toFixed(2)); // blue: −direction
        blueOffset.setAttribute("dy", (-caMag * ny).toFixed(2));
      }

      // ── Barrel distortion: CSS perspective + scale on root element ────────
      //
      // The transform-origin is shifted in the direction of travel by up to
      // BARREL_ORIGIN_OFFSET_PCT percent, creating a "pulled toward that edge"
      // zoom feel rather than a symmetric outward expansion from centre.
      const scale  = 1 + BARREL_SCALE_PEAK * t;
      const originX = 50 + nx * BARREL_ORIGIN_OFFSET_PCT * t;
      const originY = 50 + ny * BARREL_ORIGIN_OFFSET_PCT * t;
      const root   = document.documentElement;

      root.style.transformOrigin = `${originX.toFixed(2)}% ${originY.toFixed(2)}%`;
      root.style.transform       =
        `perspective(${BARREL_PERSPECTIVE_PX}px) scale(${scale.toFixed(4)})`;
      root.style.filter          = "url(#warp-entry-ca)";
      // Promote to compositor layer for smooth animation
      root.style.willChange      = "transform, filter";
    }

    /**
     * Subscribe to warp-start events and run the ENTRY-phase animation.
     *
     * `subscribeWarpStart` fires at the IDLE→ENTRY boundary — the same moment
     * as physical sector crossing — and delivers the full origin/destination
     * context (fromCol, fromRow, toCol, toRow).  This replaces the earlier
     * `subscribeSectorEntry` subscription which fired at the same time but
     * carried no context.
     *
     * The context is captured into `contextRef` here (synchronously, before the
     * first rAF tick) so it is always current when the animation loop reads it,
     * even if the React prop has not yet propagated through the render cycle.
     *
     * Each sector crossing cancels any in-flight animation and restarts from t=0.
     * Uses the same ENTRY duration and easing as useWarpTransition so the
     * distortion is perfectly synchronised with the rocket's blur + scale effects.
     */
    const unsub = subscribeWarpStart((fromCol, fromRow, toCol, toRow) => {
      // Capture context synchronously — before the React prop update propagates
      contextRef.current = { fromCol, fromRow, toCol, toRow };

      // Cancel any previous animation
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }

      activeRef.current = true;
      let startTime     = -1;

      const tick = (now: number): void => {
        if (!activeRef.current) return;

        // Capture start time on first tick (avoids queuing jitter)
        if (startTime < 0) startTime = now;

        const elapsed = now - startTime;
        const rawT    = Math.min(1, duration > 0 ? elapsed / duration : 1);
        const easedT  = easing(rawT);

        applyEffects(easedT);

        if (rawT < 1) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          // ENTRY phase complete — clear all distortion
          clearEffects();
          activeRef.current = false;
          rafRef.current    = 0;
        }
      };

      rafRef.current = requestAnimationFrame(tick);
    });

    // ── Cleanup ─────────────────────────────────────────────────────────────
    return () => {
      unsub();
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      activeRef.current = false;
      clearEffects();
    };
  }, []); // no deps — all values are module-level constants or stable refs

  // ── Render — hidden SVG filter definition ─────────────────────────────────
  //
  // filterUnits="userSpaceOnUse" and primitiveUnits="userSpaceOnUse" ensure
  // dx/dy values on feOffset are in screen pixels, matching CA_PEAK_PX directly.
  //
  // x/y/width/height with generous overflow so shifted channels don't clip at
  // the viewport edges (especially important for feOffset at full intensity).
  //
  // color-interpolation-filters="sRGB" matches the fluid canvas's sRGB output
  // so channel-split colours are perceptually accurate after compositing.
  //
  return (
    <svg
      ref={svgRef}
      style={{
        position: "absolute",
        width:    0,
        height:   0,
        overflow: "hidden",
        // Prevent any layout impact — this SVG is purely a filter definition host
        pointerEvents: "none",
        visibility:    "hidden",
      }}
      aria-hidden="true"
    >
      <defs>
        <filter
          id="warp-entry-ca"
          // Generous overflow allows feOffset to shift channels without clipping
          x="-10%"
          y="-10%"
          width="120%"
          height="120%"
          colorInterpolationFilters="sRGB"
        >
          {/*
            ── Chromatic aberration: isolate R / G / B channels ──────────────
            Each feColorMatrix zeros out two channels, leaving only one.
            Alpha is preserved (last row: 0 0 0 1 0) so compositing is clean.

            Red channel: R → R, G→0, B→0
          */}
          <feColorMatrix
            in="SourceGraphic"
            type="matrix"
            values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
            result="r-channel"
          />
          {/* Green channel: G → G, R→0, B→0 (unshifted anchor) */}
          <feColorMatrix
            in="SourceGraphic"
            type="matrix"
            values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
            result="g-channel"
          />
          {/* Blue channel: B → B, R→0, G→0 */}
          <feColorMatrix
            in="SourceGraphic"
            type="matrix"
            values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
            result="b-channel"
          />

          {/*
            ── feOffset: shift R and B channels in opposite horizontal directions
            dx/dy values are updated each rAF tick by the animation loop.
            At rest (idle): dx=0 dy=0 → zero-cost passthrough.
          */}
          <feOffset
            ref={redOffsetRef}
            in="r-channel"
            dx="0"
            dy="0"
            result="r-shifted"
          />
          <feOffset
            ref={blueOffsetRef}
            in="b-channel"
            dx="0"
            dy="0"
            result="b-shifted"
          />

          {/*
            ── Composite: screen-blend the three channels back together ──────
            Screen blend: result = 1 − (1−A)(1−B) — combines bright areas of
            each channel without darkening.  This is the standard technique for
            recombining isolated channels after spatial shifts.
          */}
          <feBlend
            in="r-shifted"
            in2="g-channel"
            mode="screen"
            result="rg"
          />
          <feBlend
            in="rg"
            in2="b-shifted"
            mode="screen"
          />
        </filter>
      </defs>
    </svg>
  );
}

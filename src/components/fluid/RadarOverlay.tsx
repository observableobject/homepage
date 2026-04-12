"use client";

/**
 * RadarOverlay.tsx — Directional arrow radar HUD
 *
 * Fixed-position SVG overlay that renders directional arrows pointing from the
 * rocket's current sector toward each named content sector (About, Work, Contact)
 * using the shortest wrapped path on the 5×5 toroidal grid.
 *
 * ## Behaviour
 *
 *   - Arrows update on every sector-entry event (typically 1-2 s between crossings).
 *   - Arrow for a content sector disappears when the rocket is already in that sector.
 *   - If all arrows would disappear (impossible with 3 content sectors — at most one
 *     destination active at a time) the component renders nothing.
 *   - Fully hidden by DockOverlay (z:50) during content viewing and by WarpCanvas
 *     (z:30) during sector-crossing animations — no extra logic needed.
 *
 * ## Direction math
 *
 *   Each arrow angle = atan2(dy, dx) where dx/dy are the shortest-path wrapped
 *   sector deltas from `computeRadarArrows` (see radarArrows.ts).
 *   Angle 0 = right, π/2 = down (screen-space Y grows downward).
 *
 * ## Layer position
 *
 *   z-index auto  → FluidCanvas (WebGL fluid sim)
 *   z-index  5    → LandmarkCanvas
 *   z-index 10    → RocketOverlay (SVG rocket)
 *   z-index 20    → RadarOverlay  ← this component
 *   z-index 25    → SectorLabel
 *   z-index 28    → OverlayGLCanvas
 *   z-index 30    → WarpCanvas        (hides radar during warp)
 *   z-index 35    → WarpExitMaterialize
 *   z-index 50    → DockOverlay       (hides radar during content viewing)
 *
 * ## Extensibility
 *
 *   `RADAR_CONFIG.mode` controls the display mode.  v1 only renders 'arrow'.
 *   Add future modes (mini-map, distance rings) by extending `RadarMode` in
 *   radarConfig.ts and branching here on `RADAR_CONFIG.mode`.
 *
 * @module
 */

import React, { useEffect, useState } from "react";
import {
  getCurrentSector,
  subscribeSectorEntry,
} from "@/lib/sectorTransitionStore";
import { computeRadarArrows, type RadarArrowData } from "@/lib/radarArrows";
import { RADAR_CONFIG } from "@/lib/radarConfig";
import type { ContentSectorKey } from "@/lib/sectorSeed";

// ─── Display labels ────────────────────────────────────────────────────────────

/** Human-readable labels rendered at each arrow tip. */
const SECTOR_LABEL: Record<ContentSectorKey, string> = {
  about:   "ABOUT",
  work:    "WORK",
  contact: "CONTACT",
};

// ─── Z-index ───────────────────────────────────────────────────────────────────

/**
 * Stacking order: above rocket (10), below warp canvas (30) and dock overlay (50).
 * This means the radar is naturally hidden during warp transitions and content viewing
 * without any explicit visibility logic.
 */
const RADAR_Z_INDEX = 20;

// ─── SVG geometry helpers ──────────────────────────────────────────────────────

/** Arrow shaft half-angle in radians (30°). */
const ARROWHEAD_HALF_ANGLE = Math.PI / 6;

/** Arrowhead leg length in CSS pixels. */
const ARROWHEAD_LEG_PX = 5;

/**
 * Compute SVG path data for one directional arrow.
 *
 * The arrow is composed of:
 *   - A shaft line from `insetR` to `tipR` at the given angle.
 *   - An open arrowhead (two short legs) at the tip.
 *
 * @param cx       SVG center x.
 * @param cy       SVG center y.
 * @param angle    Arrow direction in radians (0=right, π/2=down).
 * @param insetR   Inner radius where the shaft begins (avoids center dot).
 * @param tipR     Outer radius where the arrowhead tip is.
 * @returns        Object with shaft endpoints and arrowhead points.
 */
function arrowGeometry(
  cx: number,
  cy: number,
  angle: number,
  insetR: number,
  tipR: number,
) {
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  // Shaft
  const x1 = cx + cosA * insetR;
  const y1 = cy + sinA * insetR;
  const x2 = cx + cosA * tipR;
  const y2 = cy + sinA * tipR;

  // Arrowhead legs — two points angled back from the tip
  const leftAngle  = angle + Math.PI - ARROWHEAD_HALF_ANGLE;
  const rightAngle = angle + Math.PI + ARROWHEAD_HALF_ANGLE;
  const ahx1 = x2 + Math.cos(leftAngle)  * ARROWHEAD_LEG_PX;
  const ahy1 = y2 + Math.sin(leftAngle)  * ARROWHEAD_LEG_PX;
  const ahx2 = x2 + Math.cos(rightAngle) * ARROWHEAD_LEG_PX;
  const ahy2 = y2 + Math.sin(rightAngle) * ARROWHEAD_LEG_PX;

  return { x1, y1, x2, y2, ahx1, ahy1, ahx2, ahy2 };
}

// ─── Corner positioning ────────────────────────────────────────────────────────

/**
 * Convert `RADAR_CONFIG.position` to CSS fixed-position style properties.
 * Uses `env(safe-area-inset-*)` for mobile notch / home-indicator clearance.
 */
function cornerStyle(
  position: typeof RADAR_CONFIG.position,
  marginPx: number,
): React.CSSProperties {
  const m = `max(${marginPx}px, calc(env(safe-area-inset-EDGE, 0px) + ${marginPx}px))`;

  switch (position) {
    case 'bottom-right':
      return {
        bottom: `max(${marginPx}px, calc(env(safe-area-inset-bottom, 0px) + ${marginPx}px))`,
        right:  `max(${marginPx}px, calc(env(safe-area-inset-right, 0px)  + ${marginPx}px))`,
      };
    case 'top-right':
      return {
        top:   `max(${marginPx}px, calc(env(safe-area-inset-top, 0px)   + ${marginPx}px))`,
        right: `max(${marginPx}px, calc(env(safe-area-inset-right, 0px)  + ${marginPx}px))`,
      };
    case 'bottom-left':
      return {
        bottom: `max(${marginPx}px, calc(env(safe-area-inset-bottom, 0px) + ${marginPx}px))`,
        left:   `max(${marginPx}px, calc(env(safe-area-inset-left, 0px)   + ${marginPx}px))`,
      };
    case 'top-left':
      return {
        top:  `max(${marginPx}px, calc(env(safe-area-inset-top, 0px)   + ${marginPx}px))`,
        left: `max(${marginPx}px, calc(env(safe-area-inset-left, 0px)   + ${marginPx}px))`,
      };
    default:
      return { bottom: marginPx, right: marginPx };
  }
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * RadarOverlay — directional arrow radar HUD.
 *
 * Renders as a fixed-position SVG in a screen corner.  Subscribes to
 * sector-entry events from `sectorTransitionStore`; re-renders on every
 * sector crossing (infrequent — typically once per 1-2 seconds of flight).
 *
 * All rendering is SVG — no Canvas, no WebGL, no rAF loop.
 */
export function RadarOverlay() {
  // ── Sector state ─────────────────────────────────────────────────────────
  // Lazy initializer reads the current sector synchronously on first render.
  const [sector, setSector] = useState<readonly [number, number]>(
    () => getCurrentSector(),
  );

  useEffect(() => {
    return subscribeSectorEntry((col, row) => {
      setSector([col, row] as const);
    });
  }, []);

  // ── Config guard ──────────────────────────────────────────────────────────
  if (!RADAR_CONFIG.enabled) return null;

  // ── Compute arrow directions ───────────────────────────────────────────────
  const [currentCol, currentRow] = sector;
  const allArrows = computeRadarArrows(currentCol, currentRow);
  const visibleArrows = allArrows.filter((a) => !a.atDestination);

  // If somehow all arrows are suppressed — nothing to render.
  if (visibleArrows.length === 0) return null;

  // ── Geometry ──────────────────────────────────────────────────────────────
  const R         = RADAR_CONFIG.ringRadiusPx;
  const insetR    = R * RADAR_CONFIG.arrowInsetFraction;
  const tipR      = R;                              // arrow tip at ring edge
  const labelR    = R + RADAR_CONFIG.labelOffsetPx; // label center past ring

  // SVG must contain: ring at R, labels at labelR ± half text width.
  // Reserve extra padding beyond labelR for text overflow.
  const TEXT_OVERFLOW_PX = 24;
  const svgHalf  = labelR + TEXT_OVERFLOW_PX;
  const svgSize  = svgHalf * 2;
  const cx = svgHalf; // SVG center x
  const cy = svgHalf; // SVG center y

  return (
    <div
      aria-hidden="true"
      style={{
        position:      "fixed",
        ...cornerStyle(RADAR_CONFIG.position, RADAR_CONFIG.marginPx),
        zIndex:        RADAR_Z_INDEX,
        pointerEvents: "none",
        userSelect:    "none",
        WebkitUserSelect: "none" as React.CSSProperties["WebkitUserSelect"],
        opacity:       RADAR_CONFIG.opacity,
        // Smooth opacity transition when arrows appear/disappear
        transition:    "opacity 0.4s ease",
        touchAction:   "none",
        WebkitTapHighlightColor: "transparent",
      }}
    >
      <svg
        width={svgSize}
        height={svgSize}
        viewBox={`0 0 ${svgSize} ${svgSize}`}
        style={{ display: "block", overflow: "visible" }}
        aria-hidden="true"
      >
        {/* Faint outer ring — provides a visual anchor for the arrows */}
        {RADAR_CONFIG.showRing && (
          <circle
            cx={cx}
            cy={cy}
            r={R}
            fill="none"
            stroke="rgba(255,255,255,0.15)"
            strokeWidth={0.75}
          />
        )}

        {/* Centre dot */}
        <circle
          cx={cx}
          cy={cy}
          r={1.5}
          fill="rgba(255,255,255,0.3)"
        />

        {/* Directional arrows */}
        {visibleArrows.map((arrow) => {
          const { key, angle } = arrow;
          const geo = arrowGeometry(cx, cy, angle, insetR, tipR);

          // Label anchor: adjust text-anchor based on horizontal direction
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const lx = cx + cosA * labelR;
          const ly = cy + sinA * labelR;

          // text-anchor: left of right edge → start; right of left edge → end; else middle
          const textAnchor: "start" | "middle" | "end" =
            cosA > 0.3 ? "start" : cosA < -0.3 ? "end" : "middle";

          // dominantBaseline: above → auto; below → hanging; else middle
          const dominantBaseline: "auto" | "middle" | "hanging" =
            sinA < -0.3 ? "auto" : sinA > 0.3 ? "hanging" : "middle";

          return (
            <g key={key}>
              {/* Shaft */}
              <line
                x1={geo.x1}
                y1={geo.y1}
                x2={geo.x2}
                y2={geo.y2}
                stroke="rgba(255,255,255,0.8)"
                strokeWidth={1}
                strokeLinecap="round"
              />

              {/* Open arrowhead (two legs) */}
              <line
                x1={geo.x2}
                y1={geo.y2}
                x2={geo.ahx1}
                y2={geo.ahy1}
                stroke="rgba(255,255,255,0.8)"
                strokeWidth={1}
                strokeLinecap="round"
              />
              <line
                x1={geo.x2}
                y1={geo.y2}
                x2={geo.ahx2}
                y2={geo.ahy2}
                stroke="rgba(255,255,255,0.8)"
                strokeWidth={1}
                strokeLinecap="round"
              />

              {/* Label */}
              {RADAR_CONFIG.showLabels && (
                <text
                  x={lx}
                  y={ly}
                  textAnchor={textAnchor}
                  dominantBaseline={dominantBaseline}
                  fontSize={7}
                  fontWeight={600}
                  fill="rgba(255,255,255,0.65)"
                  fontFamily="ui-monospace, 'SF Mono', 'Cascadia Code', monospace"
                  letterSpacing="0.06em"
                >
                  {SECTOR_LABEL[key]}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

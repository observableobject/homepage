"use client";

/**
 * VirtualJoystick — Mobile touch joystick overlay for rocket ship control.
 *
 * DOM structure:
 *   <div> outer wrapper (fixed, bottom-right, safe-area aware)
 *     <div> outer ring  (circle, palette-accented border)
 *       <div> inner knob (smaller circle, draggable within ring bounds)
 *     </div>
 *   </div>
 *
 * Visibility: rendered only on touch devices (hover:none + pointer:coarse).
 * Uses the same useTouchDevice() detection pattern as MobileHUD.
 *
 * Positioning: fixed bottom-right, does NOT overlap MobileHUD (bottom-center).
 *
 * Output: calls onMove(dx, dy) with values in [-1, +1] representing the knob
 * displacement relative to ring centre. dx=+1 means full right, dy=+1 means
 * full down (screen coordinates). onRelease() fires when touch ends.
 *
 * Palette: reads from paletteStore, updates accent color on P key cycle.
 */

import { useRef, useEffect, useState, useCallback } from "react";
import {
  subscribeSectorAccent,
  getSectorAccent,
} from "@/lib/sectorAccentStore";
import type { PaletteColor } from "@/lib/sectorPalette";

// ─── Constants ────────────────────────────────────────────────────────────────

/** Outer ring diameter in CSS pixels. */
export const RING_SIZE = 132;

/** Inner knob (thumb nub) diameter in CSS pixels. */
export const KNOB_SIZE = 50;

/** Maximum knob travel from ring centre (px). Slightly less than ring radius
 *  so the knob never clips outside the ring border. */
export const MAX_TRAVEL = (RING_SIZE - KNOB_SIZE) / 2 - 4;

/** Z-index for the joystick overlay — matches MobileHUD stacking layer. */
export const JOYSTICK_Z_INDEX = 20;

// ─── Opacity constants ────────────────────────────────────────────────────────
// Named so designers can tune active/idle states without hunting magic numbers.

/** Ring border opacity when idle (no touch active). */
export const RING_BORDER_OPACITY_IDLE = 0.20;
/** Ring border opacity when a touch is active. */
export const RING_BORDER_OPACITY_ACTIVE = 0.55;

/** Ring background opacity when idle. */
export const RING_BG_OPACITY_IDLE = 0.08;
/** Ring background opacity when a touch is active. */
export const RING_BG_OPACITY_ACTIVE = 0.18;

/** Knob (thumb nub) border opacity when idle. */
export const KNOB_BORDER_OPACITY_IDLE = 0.30;
/** Knob (thumb nub) border opacity when a touch is active. */
export const KNOB_BORDER_OPACITY_ACTIVE = 0.70;

/** Knob (thumb nub) background opacity when idle. */
export const KNOB_BG_OPACITY_IDLE = 0.06;
/** Knob (thumb nub) background opacity when a touch is active. */
export const KNOB_BG_OPACITY_ACTIVE = 0.15;

/** Centre-dot opacity (always slightly visible as a static reference point). */
export const CENTRE_DOT_OPACITY = 0.3;

/** Inner knob dot opacity when idle. */
export const KNOB_DOT_OPACITY_IDLE = 0.7;
/** Inner knob dot opacity when a touch is active. */
export const KNOB_DOT_OPACITY_ACTIVE = 1.0;

// ─── Touch-device detection ───────────────────────────────────────────────────
//
// Same approach as MobileHUD: CSS media query (hover:none) + (pointer:coarse).
// Evaluated in useEffect to avoid SSR hydration mismatch.

function useTouchDevice(): boolean {
  const [isTouch, setIsTouch] = useState<boolean>(false);

  useEffect(() => {
    const mq = window.matchMedia("(hover: none) and (pointer: coarse)");
    setIsTouch(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsTouch(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  return isTouch;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface VirtualJoystickProps {
  /** Called every frame while joystick is active. dx/dy ∈ [-1, +1]. */
  onMove: (dx: number, dy: number) => void;
  /** Called when touch ends — rocket should coast/drift. */
  onRelease: () => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * VirtualJoystick renders only on touch devices (hover:none + pointer:coarse).
 * Returns null on desktop — zero cost.
 */
export function VirtualJoystick({ onMove, onRelease }: VirtualJoystickProps) {
  const isTouch = useTouchDevice();
  const [accent, setAccent] = useState<PaletteColor>(getSectorAccent);

  // Knob offset from ring centre in CSS pixels [x, y].
  const [knobOffset, setKnobOffset] = useState<[number, number]>([0, 0]);

  // Tracks active touch identifier to ignore secondary touches.
  const activeTouchId = useRef<number | null>(null);

  // Ring element ref — used to read ring centre for delta calculation.
  const ringRef = useRef<HTMLDivElement>(null);

  // Subscribe to sector accent changes.
  useEffect(() => subscribeSectorAccent(({ accent: a }) => setAccent(a)), []);

  // Inject joystick keyframe styles once (active pulse, knob press scale).
  useEffect(() => {
    const STYLE_ID = "virtual-joystick-styles";
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      @keyframes joystick-ring-pulse {
        0%   { box-shadow: 0 0 0 0px var(--joystick-accent-glow); }
        70%  { box-shadow: 0 0 0 8px transparent; }
        100% { box-shadow: 0 0 0 0px transparent; }
      }
      .joystick-ring--active {
        animation: joystick-ring-pulse 0.6s ease forwards;
      }
      .joystick-knob {
        -webkit-tap-highlight-color: transparent;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        transition: transform 0.06s ease;
      }
      .joystick-knob--pressed {
        transform: scale(0.88) !important;
      }
    `;
    document.head.appendChild(style);
  }, []);

  // ─── Touch handlers ──────────────────────────────────────────────────────

  /**
   * Compute normalised (dx, dy) from a touch clientX/Y relative to ring centre.
   * Clamps magnitude to MAX_TRAVEL, normalises to [-1, +1].
   */
  const computeDelta = useCallback(
    (clientX: number, clientY: number): [number, number, number, number] => {
      const ring = ringRef.current;
      if (!ring) return [0, 0, 0, 0];

      const rect = ring.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;

      let rawX = clientX - cx;
      let rawY = clientY - cy;

      // Clamp to circle of radius MAX_TRAVEL
      const dist = Math.sqrt(rawX * rawX + rawY * rawY);
      if (dist > MAX_TRAVEL) {
        const scale = MAX_TRAVEL / dist;
        rawX *= scale;
        rawY *= scale;
      }

      const normX = rawX / MAX_TRAVEL; // [-1, +1]
      const normY = rawY / MAX_TRAVEL; // [-1, +1]  (+y = down = screen down)

      return [rawX, rawY, normX, normY];
    },
    []
  );

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      // Ignore if a touch is already tracked.
      if (activeTouchId.current !== null) return;

      // Prevent tap highlight / scroll on initial contact.
      e.preventDefault();

      const touch = e.changedTouches[0];
      activeTouchId.current = touch.identifier;

      const [rawX, rawY, normX, normY] = computeDelta(
        touch.clientX,
        touch.clientY
      );
      setKnobOffset([rawX, rawY]);
      onMove(normX, normY);
    },
    [computeDelta, onMove]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (activeTouchId.current === null) return;

      // Find our tracked touch.
      let touch: React.Touch | null = null;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === activeTouchId.current) {
          touch = e.changedTouches[i];
          break;
        }
      }
      if (!touch) return;

      e.preventDefault(); // Prevent scroll while joysticking.

      const [rawX, rawY, normX, normY] = computeDelta(
        touch.clientX,
        touch.clientY
      );
      setKnobOffset([rawX, rawY]);
      onMove(normX, normY);
    },
    [computeDelta, onMove]
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (activeTouchId.current === null) return;

      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === activeTouchId.current) {
          activeTouchId.current = null;
          setKnobOffset([0, 0]);
          onRelease();
          break;
        }
      }
    },
    [onRelease]
  );

  // ─── Render ──────────────────────────────────────────────────────────────

  // Only render on touch devices.
  if (!isTouch) return null;

  const r = Math.round(accent.r * 255);
  const g = Math.round(accent.g * 255);
  const b = Math.round(accent.b * 255);

  const isActive = activeTouchId.current !== null;

  const ringBorderColor = `rgba(${r}, ${g}, ${b}, ${isActive ? RING_BORDER_OPACITY_ACTIVE : RING_BORDER_OPACITY_IDLE})`;
  const ringBg = `rgba(0, 0, 0, ${isActive ? RING_BG_OPACITY_ACTIVE : RING_BG_OPACITY_IDLE})`;
  const knobColor = `rgba(${r}, ${g}, ${b}, ${isActive ? KNOB_BORDER_OPACITY_ACTIVE : KNOB_BORDER_OPACITY_IDLE})`;
  const knobBg = `rgba(${r}, ${g}, ${b}, ${isActive ? KNOB_BG_OPACITY_ACTIVE : KNOB_BG_OPACITY_IDLE})`;

  const [kx, ky] = knobOffset;

  return (
    // Outer wrapper — fixed bottom-right, safe-area aware.
    // zIndex 20 matches MobileHUD so they sit on the same stacking layer.
    <div
      aria-hidden="true"
      style={{
        position: "fixed",
        bottom: "max(1.5rem, calc(env(safe-area-inset-bottom, 0px) + 1rem))",
        right: "max(1.5rem, calc(env(safe-area-inset-right, 0px) + 1rem))",
        // CSS custom property for the pulse animation colour.
        // @ts-expect-error — CSS custom property assignment
        "--joystick-accent-glow": `rgba(${r}, ${g}, ${b}, 0.5)`,
        zIndex: JOYSTICK_Z_INDEX,
      }}
    >
      {/* Outer ring — touch target covers the whole joystick area */}
      <div
        ref={ringRef}
        className={isActive ? "joystick-ring--active" : undefined}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        style={{
          position: "relative",
          width: RING_SIZE,
          height: RING_SIZE,
          borderRadius: "50%",
          border: `1.5px solid ${ringBorderColor}`,
          background: ringBg,
          backdropFilter: "blur(8px)",
          WebkitBackdropFilter: "blur(8px)",
          transition:
            "border-color 0.35s ease, background 0.35s ease",
          // Crosshair guide lines (subtle, lo-fi aesthetic)
          boxSizing: "border-box",
          touchAction: "none",
          // Centre-cross drawn via pseudo-elements is not possible in inline styles.
          // The guide lines are omitted here — the knob position is sufficient feedback.
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "none",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      >
        {/* Subtle centre dot — visual anchor for ring centre */}
        <div
          style={{
            position: "absolute",
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: `rgba(${r}, ${g}, ${b}, ${CENTRE_DOT_OPACITY})`,
            pointerEvents: "none",
          }}
        />

        {/* Inner draggable knob — translates with touch offset */}
        <div
          className={`joystick-knob${isActive ? " joystick-knob--pressed" : ""}`}
          style={{
            position: "absolute",
            width: KNOB_SIZE,
            height: KNOB_SIZE,
            borderRadius: "50%",
            border: `1.5px solid ${knobColor}`,
            background: knobBg,
            // Translate by knob offset (clamped to MAX_TRAVEL)
            transform: `translate(${kx}px, ${ky}px)`,
            transition: isActive
              ? "border-color 0.2s ease, background 0.2s ease"
              : "transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1), border-color 0.35s ease, background 0.35s ease",
            pointerEvents: "none", // Ring handles all touch events
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {/* Knob inner dot — lo-fi vector aesthetic */}
          <div
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: knobColor,
              opacity: isActive ? KNOB_DOT_OPACITY_ACTIVE : KNOB_DOT_OPACITY_IDLE,
              transition: "background 0.35s ease, opacity 0.2s ease",
            }}
          />
        </div>
      </div>
    </div>
  );
}

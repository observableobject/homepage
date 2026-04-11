"use client";

import { useEffect, useState } from "react";
import {
  subscribeDriftSpeed,
  getDriftSpeedIndex,
  DRIFT_SPEED_COUNT,
  DRIFT_SPEED_LABELS,
  type DriftSpeedIndex,
} from "@/lib/driftSpeedStore";
import {
  subscribePalette,
  getPaletteIndex,
  PALETTE_ACCENTS,
  type PaletteIndex,
} from "@/lib/paletteStore";

// ─── Types ────────────────────────────────────────────────────────────────────

interface MobileHUDProps {
  /** Increase drift speed one step (mirrors F key). */
  onFaster: () => void;
  /** Decrease drift speed one step (mirrors S key). */
  onSlower: () => void;
  /** Cycle to next palette (mirrors P key). */
  onPalette: () => void;
}

// ─── Touch-device detection ───────────────────────────────────────────────────
//
// Uses CSS media query (hover: none) and (pointer: coarse) — the most reliable
// cross-browser signal for capacitive touch screens.  navigator.maxTouchPoints
// alone returns > 0 on Windows laptops with touch panels; the media query
// excludes those by also requiring coarse pointer (finger, not stylus/mouse).
//
// Evaluated in useEffect to avoid SSR mismatch.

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

// ─── HUD overlay ─────────────────────────────────────────────────────────────

/**
 * MobileHUD — Touch-device simulation control overlay.
 *
 * Renders only on touch devices (hover:none + pointer:coarse).
 * Positioned at bottom-center above the safe-area inset.
 * Mirrors the F / P / S keyboard shortcuts for mobile users.
 *
 * Button layout (left → right): Slower (S) | Palette (P) | Faster (F)
 *
 * Each button:
 *  - 56×56px minimum touch target (WCAG 2.5.5)
 *  - Frosted-glass background (backdrop-filter: blur)
 *  - Palette-accent border + label color that updates with the active palette
 *  - Disabled state when speed is already at min/max
 *  - touchAction: "manipulation" — suppresses 300ms click delay
 */
export function MobileHUD({ onFaster, onSlower, onPalette }: MobileHUDProps) {
  const isTouch = useTouchDevice();
  const [speedIdx, setSpeedIdx] = useState<DriftSpeedIndex>(getDriftSpeedIndex);
  const [paletteIdx, setPaletteIdx] = useState<PaletteIndex>(getPaletteIndex);

  useEffect(() => subscribeDriftSpeed(setSpeedIdx), []);
  useEffect(() => subscribePalette(setPaletteIdx), []);

  // Inject HUD keyframe styles once
  useEffect(() => {
    const STYLE_ID = "mobile-hud-styles";
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .hud-btn {
        -webkit-tap-highlight-color: transparent;
        touch-action: manipulation;
        user-select: none;
        -webkit-user-select: none;
      }
      .hud-btn:active:not(:disabled) {
        transform: scale(0.92);
        transition: transform 0.08s ease;
      }
    `;
    document.head.appendChild(style);
  }, []);

  // Only render on touch devices
  if (!isTouch) return null;

  const accent = PALETTE_ACCENTS[paletteIdx];
  const { r, g, b } = accent;

  return (
    <div
      role="toolbar"
      aria-label="Simulation controls"
      style={{
        position: "fixed",
        bottom: "max(1.5rem, calc(env(safe-area-inset-bottom, 0px) + 1rem))",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 20,
        display: "flex",
        gap: "0.625rem",
        alignItems: "center",
        pointerEvents: "auto",
      }}
    >
      {/* S — decrease speed */}
      <HudButton
        keyLabel="S"
        subtitle={speedIdx === 0 ? "min" : DRIFT_SPEED_LABELS[speedIdx - 1]}
        accentRGB={[r, g, b]}
        disabled={speedIdx === 0}
        onPress={onSlower}
        ariaLabel="Slower (S key)"
      />

      {/* P — cycle palette */}
      <HudButton
        keyLabel="P"
        subtitle={`${paletteIdx + 1}`}
        accentRGB={[r, g, b]}
        disabled={false}
        onPress={onPalette}
        ariaLabel="Cycle palette (P key)"
        prominent
      />

      {/* F — increase speed */}
      <HudButton
        keyLabel="F"
        subtitle={speedIdx === DRIFT_SPEED_COUNT - 1 ? "max" : DRIFT_SPEED_LABELS[speedIdx + 1]}
        accentRGB={[r, g, b]}
        disabled={speedIdx === DRIFT_SPEED_COUNT - 1}
        onPress={onFaster}
        ariaLabel="Faster (F key)"
      />
    </div>
  );
}

// ─── Individual button ────────────────────────────────────────────────────────

interface HudButtonProps {
  /** Keyboard key label (single uppercase letter). */
  keyLabel: string;
  /** Small descriptive line below the key label. */
  subtitle: string;
  /** Palette accent RGB tuple [r, g, b] 0–255. */
  accentRGB: [number, number, number];
  disabled: boolean;
  onPress: () => void;
  ariaLabel: string;
  /** Slightly larger centre button for palette. */
  prominent?: boolean;
}

function HudButton({
  keyLabel,
  subtitle,
  accentRGB,
  disabled,
  onPress,
  ariaLabel,
  prominent = false,
}: HudButtonProps) {
  const [r, g, b] = accentRGB;

  const accentFull = `rgba(${r}, ${g}, ${b}, 0.9)`;
  const accentBorder = `rgba(${r}, ${g}, ${b}, 0.55)`;
  const disabledColor = "rgba(255,255,255,0.18)";
  const disabledBorder = "rgba(255,255,255,0.12)";

  const size = prominent ? 60 : 54;

  return (
    <button
      className="hud-btn"
      onClick={onPress}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-disabled={disabled}
      style={{
        width: size,
        height: size,
        borderRadius: 14,
        border: `1.5px solid ${disabled ? disabledBorder : accentBorder}`,
        background: "rgba(0, 0, 0, 0.50)",
        backdropFilter: "blur(10px)",
        WebkitBackdropFilter: "blur(10px)",
        color: disabled ? disabledColor : accentFull,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        cursor: disabled ? "default" : "pointer",
        padding: 0,
        outline: "none",
        fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        transition: "border-color 0.35s ease, color 0.35s ease, transform 0.08s ease",
        WebkitTapHighlightColor: "transparent",
        touchAction: "manipulation",
        userSelect: "none",
      }}
    >
      {/* Key letter */}
      <span
        style={{
          fontSize: prominent ? 20 : 18,
          fontWeight: 700,
          lineHeight: 1,
          letterSpacing: "0.04em",
        }}
      >
        {keyLabel}
      </span>
      {/* Subtitle hint */}
      <span
        style={{
          fontSize: 9,
          lineHeight: 1,
          letterSpacing: "0.06em",
          opacity: disabled ? 0.4 : 0.65,
          fontFamily: "system-ui, -apple-system, sans-serif",
          fontWeight: 400,
        }}
      >
        {subtitle}
      </span>
    </button>
  );
}

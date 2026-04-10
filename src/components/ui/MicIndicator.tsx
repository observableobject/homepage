"use client";

import { useEffect, useState, useRef } from "react";
import {
  subscribePalette,
  getPaletteIndex,
  PALETTE_ACCENTS,
  type PaletteIndex,
} from "@/lib/paletteStore";
import type { MicState } from "@/hooks/useMicrophone";

interface MicIndicatorProps {
  /** Current microphone state from useMicrophone hook */
  micState: MicState;
}

/**
 * MicIndicator — Unobtrusive microphone-active badge.
 *
 * Appears only when the mic stream is live (state === 'granted').
 * Completely absent from the DOM when mic is inactive, denied, or idle.
 *
 * Visual design:
 *   - Tiny pulsing dot (6px) with a soft halo ring
 *   - Positioned top-right, away from EmailIcon (bottom-center)
 *   - Color tracks the active simulation palette via paletteStore
 *   - Low opacity by default — does not compete with the simulation
 *   - No text, no labels — purely iconic
 *
 * The pulse animation uses two layers:
 *   1. Inner dot: solid accent color, subtle breathe scale (1→1.15→1)
 *   2. Outer ring: expanding translucent halo that fades out, like sonar
 *
 * Both are CSS-animated via injected keyframes (no external stylesheet needed).
 * The halo echoes the organic, cellular quality of the simulation itself.
 */
export function MicIndicator({ micState }: MicIndicatorProps) {
  const [paletteIdx, setPaletteIdx] = useState<PaletteIndex>(getPaletteIndex);
  const [visible, setVisible] = useState(false);
  const mountedRef = useRef(false);

  // Subscribe to palette changes so the indicator stays in sync with the sim
  useEffect(() => {
    const unsub = subscribePalette((idx) => setPaletteIdx(idx));
    return unsub;
  }, []);

  // Fade in / fade out based on mic state — small delay on fade-out so
  // the animation doesn't snap away abruptly when the user toggles off.
  useEffect(() => {
    if (micState === "granted") {
      setVisible(true);
      mountedRef.current = true;
    } else {
      // Delay removal so CSS opacity transition plays before display:none
      const id = window.setTimeout(() => setVisible(false), 600);
      return () => window.clearTimeout(id);
    }
  }, [micState]);

  // Inject keyframe styles once (only client-side, only once per page load)
  useEffect(() => {
    const STYLE_ID = "mic-indicator-keyframes";
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      @keyframes mic-dot-breathe {
        0%   { transform: scale(1);    opacity: 0.85; }
        50%  { transform: scale(1.18); opacity: 1.0;  }
        100% { transform: scale(1);    opacity: 0.85; }
      }
      @keyframes mic-halo-expand {
        0%   { transform: scale(1);   opacity: 0.55; }
        100% { transform: scale(2.8); opacity: 0;    }
      }
    `;
    document.head.appendChild(style);
  }, []);

  // Never render anything until the mic has been granted at least once
  if (!visible && !mountedRef.current) return null;

  const accent = PALETTE_ACCENTS[paletteIdx];
  const { r, g, b } = accent;

  // Opacity: full when granted, fading out when stopping
  const isActive = micState === "granted";
  const containerOpacity = isActive ? 1 : 0;

  return (
    <div
      aria-hidden="true"
      role="presentation"
      style={{
        position: "fixed",
        top: "clamp(1.25rem, 3.5vh, 2rem)",
        right: "clamp(1.25rem, 3.5vw, 2rem)",
        zIndex: 10,
        width: 20,
        height: 20,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
        opacity: containerOpacity,
        transition: "opacity 0.6s ease",
      }}
    >
      {/* Halo ring — expands and fades like sonar */}
      <span
        style={{
          position: "absolute",
          width: 10,
          height: 10,
          borderRadius: "50%",
          background: `rgba(${r}, ${g}, ${b}, 0.35)`,
          animation: isActive
            ? "mic-halo-expand 2.2s cubic-bezier(0.4, 0, 0.6, 1) infinite"
            : "none",
          transformOrigin: "center center",
        }}
      />

      {/* Core dot — solid, gently breathing */}
      <span
        style={{
          position: "relative",
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: `rgba(${r}, ${g}, ${b}, 0.9)`,
          boxShadow: `0 0 6px 1px rgba(${r}, ${g}, ${b}, 0.45)`,
          animation: isActive
            ? "mic-dot-breathe 2.2s ease-in-out infinite"
            : "none",
          transformOrigin: "center center",
        }}
      />
    </div>
  );
}

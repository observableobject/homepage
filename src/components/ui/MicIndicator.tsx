"use client";

import { useEffect, useState, useRef } from "react";
import {
  subscribeSectorAccent,
  getSectorAccent,
} from "@/lib/sectorAccentStore";
import type { PaletteColor } from "@/lib/sectorPalette";
import type { MicState } from "@/hooks/useMicrophone";

interface MicIndicatorProps {
  /** Current microphone state from useMicrophone hook */
  micState: MicState;
  /**
   * Called when the user explicitly clicks the mic icon.
   * Must be wired to mic.toggleMic() — this is the ONLY place mic is activated.
   */
  onToggle: () => void;
}

/**
 * MicIndicator — Always-visible microphone toggle button.
 *
 * Default state: gray microphone icon, no animation, no permission prompt.
 * Active state: palette-colored pulsing dot with sonar halo.
 *
 * Mic permission is ONLY requested via explicit click of this icon.
 * Arbitrary page clicks do NOT trigger any mic prompt.
 *
 * Accessibility: role="button", aria-label, keyboard-activatable.
 */
export function MicIndicator({ micState, onToggle }: MicIndicatorProps) {
  const [accent, setAccent] = useState<PaletteColor>(getSectorAccent);
  const animatingOutRef = useRef(false);
  const [renderActive, setRenderActive] = useState(false);

  // Subscribe to sector accent changes so the indicator stays in sync
  useEffect(() => {
    return subscribeSectorAccent(({ accent: a }) => setAccent(a));
  }, []);

  // Track whether we should show the active pulse animation
  useEffect(() => {
    if (micState === "granted") {
      animatingOutRef.current = false;
      setRenderActive(true);
    } else {
      animatingOutRef.current = true;
      const id = window.setTimeout(() => {
        animatingOutRef.current = false;
        setRenderActive(false);
      }, 600);
      return () => window.clearTimeout(id);
    }
  }, [micState]);

  // Inject keyframe styles once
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
      .mic-btn {
        position: fixed;
        top: clamp(1.25rem, 3.5vh, 2rem);
        right: clamp(1.25rem, 3.5vw, 2rem);
        z-index: 10;
        width: 28px;
        height: 28px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        background: none;
        border: none;
        padding: 0;
        outline: none;
        -webkit-tap-highlight-color: transparent;
      }
      .mic-btn:focus-visible .mic-ring {
        box-shadow: 0 0 0 2px rgba(255,255,255,0.5);
      }
    `;
    document.head.appendChild(style);
  }, []);

  const isActive = micState === "granted";
  const isDenied = micState === "denied";
  const isRequesting = micState === "requesting";

  const r = Math.round(accent.r * 255);
  const g = Math.round(accent.g * 255);
  const b = Math.round(accent.b * 255);

  // Color: palette accent when active/requesting, muted gray otherwise
  const dotColor = isActive
    ? `rgba(${r}, ${g}, ${b}, 0.9)`
    : isDenied
    ? "rgba(180, 60, 60, 0.6)"
    : isRequesting
    ? `rgba(${r}, ${g}, ${b}, 0.5)`
    : "rgba(160, 160, 160, 0.45)";

  const haloColor = isActive
    ? `rgba(${r}, ${g}, ${b}, 0.35)`
    : isRequesting
    ? `rgba(${r}, ${g}, ${b}, 0.2)`
    : "transparent";

  const dotGlow = isActive
    ? `0 0 6px 1px rgba(${r}, ${g}, ${b}, 0.45)`
    : isDenied
    ? "0 0 4px 1px rgba(180,60,60,0.3)"
    : "none";

  // Subtle tooltip/title text
  const title = isActive
    ? "Microphone active — click to disable"
    : isDenied
    ? "Microphone denied — click to retry"
    : isRequesting
    ? "Requesting microphone…"
    : "Enable microphone";

  return (
    <button
      className="mic-btn"
      onClick={onToggle}
      title={title}
      aria-label={title}
      aria-pressed={isActive}
    >
      {/* Halo ring — only visible when active or requesting */}
      <span
        style={{
          position: "absolute",
          width: 10,
          height: 10,
          borderRadius: "50%",
          background: haloColor,
          animation:
            renderActive && isActive
              ? "mic-halo-expand 2.2s cubic-bezier(0.4, 0, 0.6, 1) infinite"
              : isRequesting
              ? "mic-halo-expand 1.4s cubic-bezier(0.4, 0, 0.6, 1) infinite"
              : "none",
          transformOrigin: "center center",
          opacity: isActive ? 1 : isRequesting ? 0.7 : 0,
          transition: "opacity 0.4s ease",
        }}
      />

      {/* Mic SVG icon — visible at all times */}
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        style={{
          position: "relative",
          transition: "opacity 0.4s ease",
          opacity: isActive ? 0 : 1,
          pointerEvents: "none",
        }}
        aria-hidden="true"
      >
        {isDenied ? (
          // Mic with strikethrough when denied
          <>
            <path
              d="M12 1a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V4a3 3 0 0 1 3-3z"
              stroke="rgba(180,60,60,0.6)"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M19 10v1a7 7 0 0 1-14 0v-1M12 19v4M8 23h8"
              stroke="rgba(180,60,60,0.6)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line
              x1="3"
              y1="3"
              x2="21"
              y2="21"
              stroke="rgba(180,60,60,0.7)"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </>
        ) : (
          // Normal mic icon
          <>
            <path
              d="M12 1a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V4a3 3 0 0 1 3-3z"
              stroke={isRequesting ? `rgba(${r},${g},${b},0.7)` : "rgba(160,160,160,0.55)"}
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M19 10v1a7 7 0 0 1-14 0v-1M12 19v4M8 23h8"
              stroke={isRequesting ? `rgba(${r},${g},${b},0.7)` : "rgba(160,160,160,0.55)"}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}
      </svg>

      {/* Core dot — solid, gently breathing when active */}
      <span
        style={{
          position: "absolute",
          width: 6,
          height: 6,
          borderRadius: "50%",
          background: dotColor,
          boxShadow: dotGlow,
          animation:
            renderActive && isActive
              ? "mic-dot-breathe 2.2s ease-in-out infinite"
              : "none",
          transformOrigin: "center center",
          opacity: isActive ? 1 : 0,
          transition: "opacity 0.4s ease",
        }}
      />
    </button>
  );
}

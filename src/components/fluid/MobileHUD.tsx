"use client";

import { useEffect, useRef, useState } from "react";
import {
  subscribePalette,
  getPaletteIndex,
  PALETTE_ACCENTS,
  type PaletteIndex,
} from "@/lib/paletteStore";

/** Duration (ms) for a long press to be recognized. */
const LONG_PRESS_MS = 2000;

interface MobileHUDProps {
  /** Cycle to next palette (mirrors P key). */
  onPalette: () => void;
  /** Toggle physics panel (2-second long press). */
  onLongPress?: () => void;
}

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

/**
 * MobileHUD — Touch-device palette control button, top-left.
 * Renders only on touch devices. Mirrors the P keyboard shortcut.
 */
export function MobileHUD({ onPalette, onLongPress }: MobileHUDProps) {
  const isTouch = useTouchDevice();
  const [paletteIdx, setPaletteIdx] = useState<PaletteIndex>(getPaletteIndex);

  // Long-press tracking
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggered = useRef(false);

  useEffect(() => subscribePalette(setPaletteIdx), []);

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

  if (!isTouch) return null;

  const accent = PALETTE_ACCENTS[paletteIdx];
  const { r, g, b } = accent;
  const accentFull = `rgba(${r}, ${g}, ${b}, 0.85)`;

  const handleTouchStart = () => {
    longPressTriggered.current = false;
    if (onLongPress) {
      longPressTimer.current = setTimeout(() => {
        longPressTriggered.current = true;
        onLongPress();
      }, LONG_PRESS_MS);
    }
  };

  const cancelLongPress = () => {
    if (longPressTimer.current !== null) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handleClick = () => {
    // If long press fired, swallow the click — don't cycle palette.
    if (longPressTriggered.current) {
      longPressTriggered.current = false;
      return;
    }
    onPalette();
  };

  return (
    <button
      className="hud-btn"
      onClick={handleClick}
      onTouchStart={handleTouchStart}
      onTouchEnd={cancelLongPress}
      onTouchCancel={cancelLongPress}
      aria-label="Cycle palette (P key)"
      style={{
        position: "fixed",
        bottom: "max(1.2rem, calc(env(safe-area-inset-bottom, 0px) + 0.9rem))",
        left: "max(1rem, calc(env(safe-area-inset-left, 0px) + 0.75rem))",
        zIndex: 20,
        width: 36,
        height: 36,
        borderRadius: "50%",
        border: "none",
        background: "transparent",
        color: accentFull,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        padding: 0,
        outline: "none",
        fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        transition: "color 0.35s ease, transform 0.08s ease",
        WebkitTapHighlightColor: "transparent",
        touchAction: "manipulation",
        userSelect: "none",
        pointerEvents: "auto",
      }}
    >
      <span style={{ fontSize: 14, fontWeight: 700, lineHeight: 1, letterSpacing: "0.04em" }}>
        P
      </span>
    </button>
  );
}

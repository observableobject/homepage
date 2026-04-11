"use client";

import { useEffect, useState } from "react";
import {
  subscribePalette,
  getPaletteIndex,
  PALETTE_ACCENTS,
  type PaletteIndex,
} from "@/lib/paletteStore";

interface MobileHUDProps {
  /** Cycle to next palette (mirrors P key). */
  onPalette: () => void;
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
export function MobileHUD({ onPalette }: MobileHUDProps) {
  const isTouch = useTouchDevice();
  const [paletteIdx, setPaletteIdx] = useState<PaletteIndex>(getPaletteIndex);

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

  return (
    <button
      className="hud-btn"
      onClick={onPalette}
      aria-label="Cycle palette (P key)"
      style={{
        position: "fixed",
        top: "max(0.9rem, calc(env(safe-area-inset-top, 0px) + 0.65rem))",
        left: "max(0.9rem, calc(env(safe-area-inset-left, 0px) + 0.65rem))",
        zIndex: 20,
        width: 36,
        height: 36,
        borderRadius: "50%",
        border: "none",
        background: `rgba(${r}, ${g}, ${b}, 0.18)`,
        backdropFilter: "blur(8px)",
        WebkitBackdropFilter: "blur(8px)",
        color: accentFull,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        padding: 0,
        outline: "none",
        fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        transition: "background 0.35s ease, color 0.35s ease, transform 0.08s ease",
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

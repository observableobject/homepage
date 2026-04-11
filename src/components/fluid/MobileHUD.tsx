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
  const accentFull = `rgba(${r}, ${g}, ${b}, 0.9)`;
  const accentBorder = `rgba(${r}, ${g}, ${b}, 0.55)`;

  return (
    <button
      className="hud-btn"
      onClick={onPalette}
      aria-label="Cycle palette (P key)"
      style={{
        position: "fixed",
        top: "max(1rem, calc(env(safe-area-inset-top, 0px) + 0.75rem))",
        left: "max(1rem, calc(env(safe-area-inset-left, 0px) + 0.75rem))",
        zIndex: 20,
        width: 48,
        height: 48,
        borderRadius: 12,
        border: `1.5px solid ${accentBorder}`,
        background: "rgba(0, 0, 0, 0.50)",
        backdropFilter: "blur(10px)",
        WebkitBackdropFilter: "blur(10px)",
        color: accentFull,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        cursor: "pointer",
        padding: 0,
        outline: "none",
        fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        transition: "border-color 0.35s ease, color 0.35s ease, transform 0.08s ease",
        WebkitTapHighlightColor: "transparent",
        touchAction: "manipulation",
        userSelect: "none",
        pointerEvents: "auto",
      }}
    >
      <span style={{ fontSize: 18, fontWeight: 700, lineHeight: 1, letterSpacing: "0.04em" }}>
        P
      </span>
      <span style={{ fontSize: 9, lineHeight: 1, letterSpacing: "0.06em", opacity: 0.65, fontFamily: "system-ui, sans-serif" }}>
        {paletteIdx + 1}
      </span>
    </button>
  );
}

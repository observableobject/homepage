"use client";

import { useState, useCallback, useEffect } from "react";
import {
  subscribePalette,
  getPaletteIndex,
  PALETTE_ACCENTS,
  type PaletteIndex,
} from "@/lib/paletteStore";

const MAILTO = "mailto:vince@vincentfrascello.com";

/**
 * Minimal, ethereal email icon — the only interactive content element.
 * Renders as a translucent overlay anchored to the bottom-center of the viewport.
 * Subtle hover animation keeps it mysterious yet discoverable.
 *
 * Accent color inherits from the active Gray-Scott palette via paletteStore:
 *   0 = Geidi Prime   → warm steel-gray accent
 *   1 = Faded Acid    → dusty chartreuse accent (default)
 *   2 = Abyssal       → electric bioluminescent cyan accent
 *
 * Color transitions mirror the simulation's 2-second palette cross-fade
 * so the icon feels synchronized with the chemistry.
 */
function useTouchDevice(): boolean {
  const [isTouch, setIsTouch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(hover: none) and (pointer: coarse)");
    setIsTouch(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsTouch(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);
  return isTouch;
}

export function EmailIcon() {
  const [isHovered, setIsHovered] = useState(false);
  const [paletteIdx, setPaletteIdx] = useState<PaletteIndex>(getPaletteIndex);
  const isTouch = useTouchDevice();

  // Subscribe to palette changes from the simulation loop
  useEffect(() => {
    const unsub = subscribePalette((idx) => setPaletteIdx(idx));
    return unsub;
  }, []);

  const handleMouseEnter = useCallback(() => setIsHovered(true), []);
  const handleMouseLeave = useCallback(() => setIsHovered(false), []);

  const accent = PALETTE_ACCENTS[paletteIdx];
  const { r, g, b } = accent;

  // ── Derived style values ────────────────────────────────────────────────────
  // Background: near-black frosted glass, very faint accent tint
  const bgHovered = `rgba(${r}, ${g}, ${b}, 0.18)`;
  const bgResting = `rgba(${r}, ${g}, ${b}, 0.08)`;

  // Border: accent at low opacity, lifts on hover
  const borderHovered = `1px solid rgba(${r}, ${g}, ${b}, 0.55)`;
  const borderResting = `1px solid rgba(${r}, ${g}, ${b}, 0.22)`;

  // Icon stroke: accent color, slightly more opaque
  const iconColorHovered = `rgba(${r}, ${g}, ${b}, 1.0)`;
  const iconColorResting = `rgba(${r}, ${g}, ${b}, 0.65)`;

  // Glow: accent-tinted drop shadow
  const shadowHovered = `0 4px 24px rgba(${r}, ${g}, ${b}, 0.35), 0 0 0 1px rgba(${r}, ${g}, ${b}, 0.15) inset`;
  const shadowResting = `0 2px 12px rgba(${r}, ${g}, ${b}, 0.12)`;

  return (
    <a
      href={MAILTO}
      aria-label="Contact"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      style={{
        position: "fixed",
        ...(isTouch
          ? {
              top: "max(0.9rem, calc(env(safe-area-inset-top, 0px) + 0.65rem))",
              right: "max(0.9rem, calc(env(safe-area-inset-right, 0px) + 0.65rem))",
              bottom: "auto",
              left: "auto",
              transform: isHovered ? "translateY(-2px)" : "none",
            }
          : {
              bottom: "clamp(2rem, 5vh, 3.5rem)",
              left: "50%",
              transform: `translate(-50%, ${isHovered ? "-2px" : "0px"})`,
            }),
        zIndex: 10,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 48,
        height: 48,
        borderRadius: "50%",
        background: isHovered ? bgHovered : bgResting,
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        border: isHovered ? borderHovered : borderResting,
        boxShadow: isHovered ? shadowHovered : shadowResting,
        cursor: "pointer",
        // Transition covers position, background, border, shadow, and color.
        // Duration matches palette cross-fade (2s) so the icon stays in sync
        // with the simulation's palette transition timing.
        transition:
          "transform 0.4s cubic-bezier(0.23, 1, 0.32, 1), " +
          "background 2s ease, " +
          "border-color 2s ease, " +
          "box-shadow 2s ease, " +
          "color 2s ease",
        textDecoration: "none",
        color: isHovered ? iconColorHovered : iconColorResting,
      }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={20}
        height={20}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{
          transition: "opacity 0.4s cubic-bezier(0.23, 1, 0.32, 1)",
          opacity: isHovered ? 1 : 0.7,
        }}
        aria-hidden="true"
      >
        {/* Envelope body */}
        <rect x="2" y="4" width="20" height="16" rx="2" />
        {/* Envelope flap lines */}
        <polyline points="22,4 12,13 2,4" />
      </svg>
    </a>
  );
}

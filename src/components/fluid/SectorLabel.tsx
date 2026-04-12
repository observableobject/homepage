"use client";

/**
 * SectorLabel — Minimal sector identity label for content sectors.
 *
 * Displays the sector name (ABOUT / WORK / CONTACT) with the active sector's
 * palette accent color. Renders only for named content sectors; returns null
 * for the home sector (no text, maximum minimalism per spec).
 *
 * Colors are sourced from:
 *   1. CSS custom properties (--sector-accent, etc.) set by sectorAccentStore
 *   2. Inline style overrides for opacity/transition variants
 *
 * Sub-AC 7b-iii: wired to sectorAccentStore for palette-driven color.
 * Future ACs will add entrance/exit animations and dock affordance hints.
 */

import { useEffect, useState } from "react";
import {
  subscribeSectorAccent,
  getSectorAccentPayload,
  type SectorAccentPayload,
} from "@/lib/sectorAccentStore";
import type { ContentSectorKey } from "@/lib/sectorSeed";

// ─── Display names ────────────────────────────────────────────────────────────

const SECTOR_DISPLAY: Record<ContentSectorKey, string> = {
  about:   "ABOUT",
  work:    "WORK",
  contact: "CONTACT",
};

// ─── Props ────────────────────────────────────────────────────────────────────

export interface SectorLabelProps {
  /**
   * Content sector key — determines what label text to show.
   * Pass null for non-content sectors (component renders nothing).
   */
  contentKey: ContentSectorKey | null;
  /**
   * Whether the label is visible (e.g. fade in after warp transition).
   * Controls opacity — allows parent to orchestrate entrance timing.
   */
  visible?: boolean;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * SectorLabel — palette-accented sector identity indicator.
 *
 * Positioned top-center of the viewport, below safe-area inset.
 * Intentionally minimal: uppercase monospace label, no background, no chrome.
 */
export function SectorLabel({ contentKey, visible = true }: SectorLabelProps) {
  const [accentPayload, setAccentPayload] = useState<SectorAccentPayload>(
    getSectorAccentPayload
  );

  useEffect(() => {
    return subscribeSectorAccent(setAccentPayload);
  }, []);

  // Home sector and non-content sectors: render nothing.
  if (!contentKey) return null;

  const { accent } = accentPayload;
  const ar = Math.round(accent.r * 255);
  const ag = Math.round(accent.g * 255);
  const ab = Math.round(accent.b * 255);

  const label = SECTOR_DISPLAY[contentKey];

  return (
    <div
      aria-label={`Sector: ${label}`}
      style={{
        // ── Position ──────────────────────────────────────────────────────
        position: "fixed",
        top: "max(1.5rem, calc(env(safe-area-inset-top, 0px) + 1.2rem))",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 25,

        // ── Typography ────────────────────────────────────────────────────
        fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        fontSize: "0.6rem",
        fontWeight: 600,
        letterSpacing: "0.35em",
        textTransform: "uppercase",
        whiteSpace: "nowrap",

        // ── Palette-driven color ──────────────────────────────────────────
        // Use CSS custom properties set by sectorAccentStore; fall back to
        // inline computed values for components that pre-date the store.
        color: `rgba(${ar}, ${ag}, ${ab}, 0.75)`,

        // ── Visibility ────────────────────────────────────────────────────
        opacity: visible ? 1 : 0,
        transition: "opacity 0.6s ease, color 0.8s ease",

        // ── Interaction ───────────────────────────────────────────────────
        pointerEvents: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      {label}
    </div>
  );
}

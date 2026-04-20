"use client";

/**
 * DockOverlay — Fluid-dissolve dock/undock transition overlay.
 *
 * Rendered as a full-screen veil that fades in when the rocket docks into a
 * content sector and fades out when the rocket undocks (flies away).
 *
 * Color is driven entirely by the active sector's palette accent so that each
 * content destination has a unique visual identity.
 *
 * ## Lifecycle events
 *
 * This component emits events to `dockLifecycleStore` so that external
 * systems (simulation pausing, rocket input gating, analytics) can coordinate
 * with the animation without coupling to the component directly:
 *
 *   - `transitionStart('open')`    — phase prop changes to `'docking'`
 *   - `transitionComplete('open')` — CSS opacity transition ends while docking
 *   - `transitionStart('close')`   — phase prop changes to `'undocking'`
 *   - `transitionComplete('close')`— CSS opacity transition ends while undocking
 *
 * ## CSS transition sequencing
 *
 * To ensure both open and close animations play fully to completion, the
 * component delegates phase advancement back to the parent via
 * `onPhaseTransitionEnd`:
 *
 *   docking   → CSS transition ends → onPhaseTransitionEnd() → parent sets 'docked'
 *   undocking → CSS transition ends → onPhaseTransitionEnd() → parent sets 'idle'
 *
 * ## State machine
 *
 *   idle      ─► docking   (rocket enters content sector)
 *   docking   ─► docked    (CSS opacity transition completes)
 *   docked    ─► undocking (rocket requests undock)
 *   undocking ─► idle      (CSS opacity transition completes)
 */

import { useEffect, useRef, useState } from "react";
import {
  subscribeSectorAccent,
  getSectorAccentPayload,
  type SectorAccentPayload,
} from "@/lib/sectorAccentStore";
import {
  _emitTransitionStart,
  _emitTransitionComplete,
  setDockContentKey,
} from "@/lib/dockLifecycleStore";

// ─── Types ────────────────────────────────────────────────────────────────────

export type DockPhase = "idle" | "docking" | "docked" | "undocking";

// ─── Props ────────────────────────────────────────────────────────────────────

export interface DockOverlayProps {
  /** Current dock phase — controls veil opacity and interaction blocking. */
  phase: DockPhase;
  /** Active content key — forwarded to dockLifecycleStore for external subscribers. */
  contentKey?: string | null;
  /** Content to render in the docked full-screen view. */
  children?: React.ReactNode;
  /** Called when undock is requested (back-navigation affordance). */
  onUndockRequest?: () => void;
  /**
   * Called when a CSS opacity transition ends inside the overlay.
   *
   * The parent uses this to advance the phase state machine:
   *   - While `phase === 'docking'`   → parent should set phase to `'docked'`
   *   - While `phase === 'undocking'` → parent should set phase to `'idle'`
   *
   * Receives the current phase at the time the transition ended so the parent
   * can make the correct state decision without stale-closure risk.
   */
  onPhaseTransitionEnd?: (phase: DockPhase) => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * DockOverlay — full-screen palette-accented content veil.
 *
 * Renders nothing (returns null) while phase is 'idle' — zero overhead
 * when the user is navigating between empty sectors.
 */
export function DockOverlay({
  phase,
  contentKey,
  children,
  onUndockRequest,
  onPhaseTransitionEnd,
}: DockOverlayProps) {
  const [accentPayload, setAccentPayload] = useState<SectorAccentPayload>(
    getSectorAccentPayload
  );

  // Track the previous phase so we can detect *entries* into docking/undocking.
  const prevPhaseRef = useRef<DockPhase>("idle");

  useEffect(() => {
    return subscribeSectorAccent(setAccentPayload);
  }, []);

  // ── Lifecycle event emission ────────────────────────────────────────────────
  //
  // Emit transitionStart when we enter docking or undocking.  useEffect runs
  // after the render that produced the new phase value, so the DOM update that
  // triggers the CSS transition has already been committed.
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;

    if (phase === "docking" && prev !== "docking") {
      setDockContentKey(contentKey ?? null);
      _emitTransitionStart("open");
    } else if (phase === "undocking" && prev !== "undocking") {
      _emitTransitionStart("close");
    } else if (phase === "idle" && prev !== "idle") {
      setDockContentKey(null);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Keep a ref to the current phase for use inside the transitionEnd handler
  // (avoids stale closure over the phase prop).
  const phaseRef = useRef<DockPhase>(phase);
  phaseRef.current = phase;

  // Escape key → undock (AC3).
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && phaseRef.current === "docked") {
        onUndockRequest?.();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onUndockRequest]);

  // Idle: render nothing — zero DOM overhead while exploring free sectors.
  if (phase === "idle") return null;

  const { accent, bg } = accentPayload;
  const ar = Math.round(accent.r * 255);
  const ag = Math.round(accent.g * 255);
  const ab = Math.round(accent.b * 255);
  const br = Math.round(bg.r * 255);
  const bgG = Math.round(bg.g * 255);
  const bb = Math.round(bg.b * 255);

  // Overlay opacity driven by phase.
  const overlayOpacity =
    phase === "docking"   ? 0   :   // fade in (CSS transition handles it)
    phase === "docked"    ? 1   :
    phase === "undocking" ? 0   : 0; // fade out

  // Background: near-black sector tint with accent glow at corners.
  const overlayBg = `
    radial-gradient(
      ellipse 70% 55% at 50% 50%,
      rgba(${ar}, ${ag}, ${ab}, 0.06) 0%,
      rgba(${br}, ${bgG}, ${bb}, 0.97) 60%
    )
  `.trim();

  // Top accent bar — thin line in accent color, mimics dock UI chrome.
  const accentBorder = `rgba(${ar}, ${ag}, ${ab}, 0.30)`;

  /**
   * Handle CSS transition completion on the overlay div.
   *
   * Only fires for 'opacity' transitions (the div also transitions other
   * properties — we guard against duplicates with the property check).
   *
   * Delegates the phase advance back to the parent via `onPhaseTransitionEnd`
   * so the parent can update React state from the correct owner.  Then emits
   * the `transitionComplete` lifecycle event for external subscriber
   * coordination.
   */
  function handleTransitionEnd(e: React.TransitionEvent<HTMLDivElement>) {
    // Ignore bubbled events from child elements or non-opacity transitions.
    if (e.target !== e.currentTarget) return;
    if (e.propertyName !== "opacity") return;

    const current = phaseRef.current;

    // Advance the phase state machine via parent callback.
    onPhaseTransitionEnd?.(current);

    // Emit lifecycle event.
    if (current === "docking") {
      _emitTransitionComplete("open");
    } else if (current === "undocking") {
      _emitTransitionComplete("close");
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Content view"
      onTransitionEnd={handleTransitionEnd}
      style={{
        // ── Layout ────────────────────────────────────────────────────────
        position: "fixed",
        inset: "5%",
        zIndex: 50,
        borderRadius: "12px",

        // ── Background ────────────────────────────────────────────────────
        background: overlayBg,
        border: `1px solid ${accentBorder}`,

        // ── Palette-driven glow ───────────────────────────────────────────
        // Subtle accent shimmer at the top edge.
        boxShadow: `inset 0 1px 40px rgba(${ar}, ${ag}, ${ab}, 0.08), 0 0 60px rgba(${ar}, ${ag}, ${ab}, 0.08)`,

        // ── Visibility / transition ───────────────────────────────────────
        opacity: overlayOpacity,
        transition: "opacity 0.65s cubic-bezier(0.4, 0, 0.2, 1)",

        // ── Interaction ───────────────────────────────────────────────────
        // Block pointer events only when fully docked.
        pointerEvents: phase === "docked" ? "auto" : "none",
        overflowY: "auto",
        WebkitOverflowScrolling: "touch",
      }}
    >
      {/* ── Inner content container ──────────────────────────────────────── */}
      <div
        style={{
          position: "relative",
          minHeight: "100%",
          padding: "3rem 1.5rem 2rem",
          maxWidth: 680,
          margin: "0 auto",
          // Accent-tinted text color for content rendered inside.
          color: `rgba(${ar}, ${ag}, ${ab}, 0.85)`,
          fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        }}
      >
        {children}
      </div>

      {/* ── X icon top-left — primary undock affordance (AC3) ───────────── */}
      {phase === "docked" && (
        <button
          onClick={onUndockRequest}
          aria-label="Close and fly back out"
          style={{
            position: "absolute",
            top: "0.75rem",
            right: "0.75rem",
            zIndex: 51,
            width: 36,
            height: 36,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: `rgba(${br}, ${bgG}, ${bb}, 0.6)`,
            border: `1px solid rgba(${ar}, ${ag}, ${ab}, 0.25)`,
            borderRadius: "50%",
            color: `rgba(${ar}, ${ag}, ${ab}, 0.55)`,
            cursor: "pointer",
            pointerEvents: "auto",
            transition: "color 0.15s ease, border-color 0.15s ease, background 0.15s ease",
            WebkitTapHighlightColor: "transparent",
            backdropFilter: "blur(4px)",
            WebkitBackdropFilter: "blur(4px)",
          }}
          onMouseEnter={(e) => {
            const btn = e.currentTarget;
            btn.style.color = `rgba(${ar}, ${ag}, ${ab}, 0.9)`;
            btn.style.borderColor = `rgba(${ar}, ${ag}, ${ab}, 0.5)`;
            btn.style.background = `rgba(${br}, ${bgG}, ${bb}, 0.85)`;
          }}
          onMouseLeave={(e) => {
            const btn = e.currentTarget;
            btn.style.color = `rgba(${ar}, ${ag}, ${ab}, 0.55)`;
            btn.style.borderColor = `rgba(${ar}, ${ag}, ${ab}, 0.25)`;
            btn.style.background = `rgba(${br}, ${bgG}, ${bb}, 0.6)`;
          }}
        >
          {/* × glyph */}
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <line x1="1" y1="1" x2="13" y2="13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            <line x1="13" y1="1" x2="1" y2="13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
          </svg>
        </button>
      )}
    </div>
  );
}

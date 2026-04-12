"use client";

/**
 * PhysicsPanel.tsx — Secret runtime physics tuning panel.
 *
 * Toggled by:
 *   Desktop : D key (handled in FluidScene.tsx keydown handler)
 *   Mobile  : 2-second long press on the P button (handled in MobileHUD.tsx)
 *
 * Reads physics state from physicsStore; writes back via updatePhysics().
 * Palette-accented to match the active simulation aesthetic.
 * Renders null when closed — zero overhead when hidden.
 */

import { useEffect, useState } from "react";
import {
  physicsConstants,
  subscribePhysics,
  subscribePhysicsPanel,
  updatePhysics,
  resetPhysics,
  isPanelOpen,
  type PhysicsConstants,
} from "@/lib/physicsStore";
import {
  subscribeSectorAccent,
  getSectorAccent,
} from "@/lib/sectorAccentStore";
import type { PaletteColor } from "@/lib/sectorPalette";

// ─── Slider definitions ───────────────────────────────────────────────────────

interface SliderDef {
  key: keyof PhysicsConstants;
  label: string;
  min: number;
  max: number;
  step: number;
}

const SLIDERS: SliderDef[] = [
  { key: "drag",      label: "DRAG",      min: 0,    max: 2.0,  step: 0.01  },
  { key: "thrust",    label: "THRUST",    min: 0,    max: 0.5,  step: 0.005 },
  { key: "maxSpeed",  label: "MAX_SPD",   min: 0.1,  max: 3.0,  step: 0.05  },
  { key: "rotation",  label: "ROTATION",  min: 0.01, max: 0.2,  step: 0.005 },
  { key: "fidelity",  label: "FIDELITY",  min: 0,    max: 3.0,  step: 0.1   },
];

// ─── Component ────────────────────────────────────────────────────────────────

export function PhysicsPanel() {
  const [open, setOpen] = useState<boolean>(isPanelOpen);
  const [constants, setConstants] = useState<PhysicsConstants>({
    ...physicsConstants,
  });
  const [accent, setAccent] = useState<PaletteColor>(getSectorAccent);

  useEffect(() => subscribePhysicsPanel(setOpen), []);
  useEffect(() => subscribePhysics(setConstants), []);
  useEffect(() => subscribeSectorAccent(({ accent: a }) => setAccent(a)), []);

  // Inject slider thumb accent styles once
  useEffect(() => {
    const STYLE_ID = "physics-panel-styles";
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .physics-slider {
        -webkit-appearance: none;
        appearance: none;
        width: 100%;
        height: 2px;
        border-radius: 1px;
        outline: none;
        cursor: pointer;
      }
      .physics-slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        cursor: pointer;
        border: none;
      }
      .physics-slider::-moz-range-thumb {
        width: 12px;
        height: 12px;
        border-radius: 50%;
        cursor: pointer;
        border: none;
      }
    `;
    document.head.appendChild(style);
  }, []);

  if (!open) return null;

  const r = Math.round(accent.r * 255);
  const g = Math.round(accent.g * 255);
  const b = Math.round(accent.b * 255);
  const accentRgb   = `rgb(${r}, ${g}, ${b})`;
  const accentMid   = `rgba(${r}, ${g}, ${b}, 0.35)`;
  const accentFaint = `rgba(${r}, ${g}, ${b}, 0.12)`;
  const accentTrack = `rgba(${r}, ${g}, ${b}, 0.20)`;

  return (
    <div
      style={{
        position: "fixed",
        left: "max(4.5rem, calc(env(safe-area-inset-left, 0px) + 4rem))",
        bottom: "max(1.2rem, calc(env(safe-area-inset-bottom, 0px) + 0.9rem))",
        zIndex: 30,
        background: "rgba(0, 0, 0, 0.82)",
        border: `1px solid ${accentMid}`,
        borderRadius: 8,
        padding: "10px 14px 12px",
        minWidth: 210,
        fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        fontSize: 10,
        color: accentRgb,
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        pointerEvents: "auto",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 10,
          letterSpacing: "0.12em",
          opacity: 0.65,
        }}
      >
        <span style={{ fontSize: 9 }}>PHYSICS //</span>
        <button
          onClick={resetPhysics}
          style={{
            background: accentFaint,
            border: `1px solid ${accentMid}`,
            color: accentRgb,
            cursor: "pointer",
            fontFamily: "inherit",
            fontSize: 8,
            padding: "2px 7px",
            borderRadius: 3,
            letterSpacing: "0.08em",
            opacity: 0.75,
            WebkitTapHighlightColor: "transparent",
          }}
        >
          RESET
        </button>
      </div>

      {/* Sliders */}
      {SLIDERS.map(({ key, label, min, max, step }) => {
        const val = constants[key];
        const pct = ((val - min) / (max - min)) * 100;

        return (
          <div key={key} style={{ marginBottom: 9 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginBottom: 4,
                letterSpacing: "0.07em",
                opacity: 0.6,
                fontSize: 9,
              }}
            >
              <span>{label}</span>
              <span style={{ opacity: 0.85, fontSize: 9 }}>{val.toFixed(3)}</span>
            </div>
            <div style={{ position: "relative" }}>
              {/* Filled track segment */}
              <div
                style={{
                  position: "absolute",
                  top: "50%",
                  left: 0,
                  width: `${pct}%`,
                  height: 2,
                  background: accentMid,
                  borderRadius: 1,
                  transform: "translateY(-50%)",
                  pointerEvents: "none",
                }}
              />
              <input
                type="range"
                className="physics-slider"
                min={min}
                max={max}
                step={step}
                value={val}
                onChange={(e) =>
                  updatePhysics({ [key]: parseFloat(e.target.value) })
                }
                style={{
                  background: accentTrack,
                  accentColor: accentRgb,
                  position: "relative",
                  zIndex: 1,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

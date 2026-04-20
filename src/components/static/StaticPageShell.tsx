import type { ReactNode } from "react";
import Link from "next/link";

// Default accent: warm cream matching the default palette (home sector fallback)
const ACCENT = { r: 244, g: 220, b: 160 };
const BG = { r: 10, g: 5, b: 8 };

const ar = ACCENT.r, ag = ACCENT.g, ab = ACCENT.b;
const br = BG.r, bgG = BG.g, bb = BG.b;

const overlayBg = `radial-gradient(ellipse 70% 55% at 50% 50%, rgba(${ar},${ag},${ab},0.06) 0%, rgba(${br},${bgG},${bb},0.97) 60%)`;
const accentBorder = `rgba(${ar},${ag},${ab},0.30)`;
const accentColor = `rgba(${ar},${ag},${ab},0.85)`;
const accentFaint = `rgba(${ar},${ag},${ab},0.45)`;

interface StaticPageShellProps {
  children: ReactNode;
}

export function StaticPageShell({ children }: StaticPageShellProps) {
  return (
    <main
      style={{
        minHeight: "100dvh",
        background: `rgba(${br},${bgG},${bb},1)`,
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        padding: "5vh 5vw",
        fontFamily: "ui-monospace, 'SF Mono', 'Cascadia Code', monospace",
        color: accentColor,
        overflowY: "auto",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 600,
          background: overlayBg,
          border: `1px solid ${accentBorder}`,
          borderRadius: 12,
          boxShadow: `inset 0 1px 40px rgba(${ar},${ag},${ab},0.08), 0 0 60px rgba(${ar},${ag},${ab},0.08)`,
          padding: "3rem 2rem 2.5rem",
          position: "relative",
        }}
      >
        {/* Back link */}
        <Link
          href="/"
          style={{
            position: "absolute",
            top: "1rem",
            left: "1.25rem",
            fontSize: "0.65rem",
            letterSpacing: "0.15em",
            textTransform: "uppercase",
            color: accentFaint,
            textDecoration: "none",
            opacity: 0.6,
          }}
        >
          ←
        </Link>

        {children}
      </div>
    </main>
  );
}

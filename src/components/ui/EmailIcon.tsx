"use client";

import { useState, useCallback } from "react";

const MAILTO = "mailto:vince@vincentfrascello.com";

/**
 * Minimal, ethereal email icon — the only interactive content element.
 * Renders as a translucent overlay anchored to the bottom-center of the viewport.
 * Subtle hover animation keeps it mysterious yet discoverable.
 */
export function EmailIcon() {
  const [isHovered, setIsHovered] = useState(false);

  const handleMouseEnter = useCallback(() => setIsHovered(true), []);
  const handleMouseLeave = useCallback(() => setIsHovered(false), []);

  return (
    <a
      href={MAILTO}
      aria-label="Contact"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      style={{
        position: "fixed",
        bottom: "clamp(2rem, 5vh, 3.5rem)",
        left: "50%",
        transform: `translate(-50%, ${isHovered ? "-2px" : "0px"})`,
        zIndex: 10,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 48,
        height: 48,
        borderRadius: "50%",
        background: isHovered
          ? "rgba(255, 255, 255, 0.55)"
          : "rgba(255, 255, 255, 0.25)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        border: isHovered
          ? "1px solid rgba(180, 190, 220, 0.4)"
          : "1px solid rgba(180, 190, 220, 0.2)",
        boxShadow: isHovered
          ? "0 4px 24px rgba(180, 190, 220, 0.25), 0 0 0 1px rgba(255,255,255,0.3) inset"
          : "0 2px 12px rgba(180, 190, 220, 0.12)",
        cursor: "pointer",
        transition: "all 0.4s cubic-bezier(0.23, 1, 0.32, 1)",
        textDecoration: "none",
        color: isHovered ? "rgba(42, 42, 58, 0.85)" : "rgba(42, 42, 58, 0.5)",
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

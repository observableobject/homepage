"use client";

import { useState, useCallback } from "react";
import { QRCodeSVG } from "qrcode.react";
import { CONTACTS } from "@/content/contacts";
import { useTouchDevice } from "@/hooks/useTouchDevice";

interface ContactListProps {
  /** RGB accent (0–255 each). Defaults to warm cream palette fallback. */
  accent?: { r: number; g: number; b: number };
}

const DEFAULT_ACCENT = { r: 244, g: 220, b: 160 };

function ContactRow({
  label,
  href,
  display,
  qrValue,
  accent,
  isTouch,
}: {
  label: string;
  href: string;
  display: string;
  qrValue: string;
  accent: { r: number; g: number; b: number };
  isTouch: boolean;
}) {
  const [qrVisible, setQrVisible] = useState(false);
  const { r, g, b } = accent;
  const rgb = `${r},${g},${b}`;

  const showQr = useCallback(() => setQrVisible(true),  []);
  const hideQr = useCallback(() => setQrVisible(false), []);

  const isExternal = href.startsWith("http");

  const QR_SIZE = 64;
  const QR_COL  = QR_SIZE + 16;

  return (
    <a
      href={href}
      target={isExternal ? "_blank" : undefined}
      rel="noopener noreferrer"
      onMouseEnter={isTouch ? undefined : showQr}
      onMouseLeave={isTouch ? undefined : hideQr}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.75rem",
        padding: "0.85rem 0.85rem",
        borderRadius: 8,
        border: `1px solid rgba(${rgb},${qrVisible ? "0.40" : "0.15"})`,
        background: `rgba(${rgb},${qrVisible ? "0.07" : "0.03"})`,
        textDecoration: "none",
        color: "inherit",
        transition: "border-color 0.2s, background 0.2s",
        cursor: "pointer",
        minHeight: isTouch ? undefined : QR_COL,
      }}
    >
      {/* Left: label + display */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "0.35rem" }}>
        <span style={{ fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", opacity: 0.45 }}>
          {label}
        </span>
        <span style={{ fontSize: "0.88rem", opacity: 0.75, letterSpacing: "0.01em", wordBreak: "break-all" }}>
          {display}
        </span>
      </div>

      {/* Right: QR column — always present on desktop, fades in on hover */}
      {!isTouch && (
        <div
          style={{
            width: QR_COL,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            opacity: qrVisible ? 1 : 0,
            transition: "opacity 0.2s ease",
          }}
        >
          <div style={{ padding: 6, borderRadius: 7, background: "rgba(255,255,255,0.05)", border: `1px solid rgba(${rgb},0.12)` }}>
            <QRCodeSVG
              value={qrValue}
              size={QR_SIZE}
              bgColor="transparent"
              fgColor={`rgba(${r},${g},${b},0.88)`}
              level="M"
            />
          </div>
        </div>
      )}
    </a>
  );
}

export function ContactList({ accent = DEFAULT_ACCENT }: ContactListProps) {
  const isTouch = useTouchDevice();

  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem", width: "100%" }}>
        {CONTACTS.map((c) => (
          <ContactRow
            key={c.label}
            label={c.label}
            href={c.href()}
            display={c.display()}
            qrValue={c.href()}
            accent={accent}
            isTouch={isTouch}
          />
        ))}
      </div>
    </>
  );
}

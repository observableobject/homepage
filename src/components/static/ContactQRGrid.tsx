"use client";

import { QRCodeSVG } from "qrcode.react";

const ACCENT = { r: 244, g: 220, b: 160 };
const ar = ACCENT.r, ag = ACCENT.g, ab = ACCENT.b;

function a(email: string): string { return email; }

const contacts = [
  {
    label: "Email",
    href: () => `mailto:${["vince","@","vincentfrascello",".","com"].join("")}`,
    qr:   () => `mailto:${["vince","@","vincentfrascello",".","com"].join("")}`,
    display: () => ["vince","@","vincentfrascello",".","com"].join(""),
  },
  {
    label: "Phone US",
    href:    () => `tel:${["+1","330","860","3175"].join("")}`,
    qr:      () => `tel:${["+1","330","860","3175"].join("")}`,
    display: () => ["+1","330","860","3175"].join(""),
  },
  {
    label: "Phone AU",
    href:    () => `tel:${["+61","0481","583","358"].join("")}`,
    qr:      () => `tel:${["+61","0481","583","358"].join("")}`,
    display: () => ["+61","0481","583","358"].join(""),
  },
  {
    label: "Signal",
    href:    () => `https://signal.me/#p/${["+61","0481583358"].join("")}`,
    qr:      () => `https://signal.me/#p/${["+61","0481583358"].join("")}`,
    display: () => "Signal · AU number",
  },
  {
    label: "LinkedIn",
    href:    () => "https://linkedin.com/in/vincentfrascello",
    qr:      () => "https://linkedin.com/in/vincentfrascello",
    display: () => "vincentfrascello",
  },
  {
    label: "Instagram",
    href:    () => "https://instagram.com/vincestagrammed",
    qr:      () => "https://instagram.com/vincestagrammed",
    display: () => "@vincestagrammed",
  },
];

// suppress unused warning
void a;

export function ContactQRGrid() {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, 1fr)",
        gap: "0.75rem",
        marginTop: "1.5rem",
      }}
    >
      {contacts.map((c) => (
        <a
          key={c.label}
          href={c.href()}
          target={c.href().startsWith("http") ? "_blank" : undefined}
          rel="noopener noreferrer"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "0.5rem",
            padding: "0.85rem 0.6rem 0.65rem",
            borderRadius: 10,
            border: `1px solid rgba(${ar},${ag},${ab},0.18)`,
            background: `rgba(${ar},${ag},${ab},0.04)`,
            textDecoration: "none",
            color: "inherit",
            transition: "border-color 0.25s, background 0.25s",
            cursor: "pointer",
          }}
          onMouseEnter={(e) => {
            const el = e.currentTarget as HTMLAnchorElement;
            el.style.borderColor = `rgba(${ar},${ag},${ab},0.45)`;
            el.style.background = `rgba(${ar},${ag},${ab},0.10)`;
          }}
          onMouseLeave={(e) => {
            const el = e.currentTarget as HTMLAnchorElement;
            el.style.borderColor = `rgba(${ar},${ag},${ab},0.18)`;
            el.style.background = `rgba(${ar},${ag},${ab},0.04)`;
          }}
        >
          <div style={{ padding: 4, borderRadius: 6, background: "rgba(255,255,255,0.06)" }}>
            <QRCodeSVG
              value={c.qr()}
              size={80}
              bgColor="transparent"
              fgColor={`rgba(${ar},${ag},${ab},0.9)`}
              level="M"
            />
          </div>
          <span style={{ fontSize: "0.58rem", letterSpacing: "0.12em", textTransform: "uppercase", opacity: 0.5 }}>
            {c.label}
          </span>
          <span style={{ fontSize: "0.62rem", opacity: 0.35, letterSpacing: "0.03em", wordBreak: "break-all", textAlign: "center" }}>
            {c.display()}
          </span>
        </a>
      ))}
    </div>
  );
}

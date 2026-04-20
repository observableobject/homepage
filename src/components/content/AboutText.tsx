import { ABOUT } from "@/content/about";

export function AboutText() {
  return (
    <div style={{ maxWidth: 480, display: "flex", flexDirection: "column", gap: "1.25rem", textAlign: "center" }}>
      <h1 style={{ fontSize: "1.1rem", fontWeight: 600, letterSpacing: "0.02em", margin: 0, opacity: 0.95 }}>
        {ABOUT.heading}
      </h1>
      {ABOUT.paragraphs.map((p, i) => (
        <p key={i} style={{ fontSize: "0.82rem", lineHeight: 1.75, opacity: 0.72, margin: 0 }}>
          {p}
        </p>
      ))}
      <p style={{ fontSize: "0.78rem", lineHeight: 1.6, opacity: 0.45, margin: "0.25rem 0 0", letterSpacing: "0.05em" }}>
        {ABOUT.footer}
      </p>
    </div>
  );
}

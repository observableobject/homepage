import type { Metadata } from "next";
import { StaticPageShell } from "@/components/static/StaticPageShell";

export const metadata: Metadata = {
  title: "Work — Vincent Frascello",
  description:
    "Selected work by Vincent Frascello — mobile apps, AI systems, backend infrastructure.",
};

export default function WorkPage() {
  return (
    <StaticPageShell>
      <h1
        style={{
          fontSize: "0.65rem",
          fontWeight: 600,
          letterSpacing: "0.4em",
          textTransform: "uppercase",
          opacity: 0.45,
          margin: "0 0 2rem",
          textAlign: "center",
        }}
      >
        Work
      </h1>

      <p
        style={{
          fontSize: "0.8rem",
          lineHeight: 1.75,
          opacity: 0.45,
          textAlign: "center",
          letterSpacing: "0.08em",
        }}
      >
        · · ·
      </p>
    </StaticPageShell>
  );
}

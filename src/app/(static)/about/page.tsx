import type { Metadata } from "next";
import { StaticPageShell } from "@/components/static/StaticPageShell";
import { AboutText } from "@/components/content/AboutText";

export const metadata: Metadata = {
  title: "Vincent Frascello",
  description:
    "Engineer by trade, photographer by obsession. 17 years of production systems — from pharmaceutical plants to consumer apps used by millions.",
};

export default function AboutPage() {
  return (
    <StaticPageShell>
      <AboutText />
    </StaticPageShell>
  );
}

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "🚀",
  description: "Resume",
};

/**
 * Resume page placeholder.
 * Will eventually display an interactive resume or downloadable PDF.
 */
export default function ResumePage() {
  return (
    <main className="placeholder-page">
      <p className="placeholder-text">· · ·</p>
    </main>
  );
}

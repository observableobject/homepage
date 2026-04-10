import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "vf — about",
  description: "About Vincent Frascello",
};

/**
 * About page placeholder.
 * Will eventually contain bio, philosophy, and background.
 */
export default function AboutPage() {
  return (
    <main className="placeholder-page">
      <p className="placeholder-text">· · ·</p>
    </main>
  );
}

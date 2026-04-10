import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "",
  description: "Vincent Frascello — designer & developer",
  icons: {
    icon: "/favicon.ico",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f8f9fc",
};

/**
 * RootLayout — Minimal shell optimized for fast FCP.
 *
 * Performance choices:
 * - System font stack (no web font downloads blocking render)
 * - Minimal inline CSS on body (background color renders instantly)
 * - No blocking scripts in head
 * - Static generation ensures zero TTFB from server
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className="antialiased"
        style={{
          // Inline critical background color so FCP paint is the correct color
          // even before CSS stylesheet loads — prevents white flash
          background: "#f8f9fc",
        }}
      >
        {children}
      </body>
    </html>
  );
}

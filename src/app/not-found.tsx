import Link from "next/link";
import { routes } from "@/lib/routes";

/**
 * Custom 404 page — maintains the ethereal, minimal aesthetic.
 * Provides a subtle link back to the homepage without breaking immersion.
 *
 * Server Component: no interactivity needed (hover is CSS-only).
 */
export default function NotFound() {
  return (
    <main
      className="flex flex-col items-center justify-center gap-6"
      style={{
        background: "var(--background)",
        minHeight: "100dvh",
      }}
    >
      <p
        style={{
          fontSize: "0.6rem",
          letterSpacing: "0.4em",
          textTransform: "uppercase",
          opacity: 0.18,
          color: "var(--foreground)",
          fontFamily: "system-ui, -apple-system, sans-serif",
          userSelect: "none",
        }}
      >
        nothing here
      </p>
      <Link
        href={routes.home}
        className="not-found-link"
        style={{
          fontSize: "0.55rem",
          letterSpacing: "0.3em",
          textTransform: "uppercase",
          opacity: 0.12,
          color: "var(--foreground)",
          fontFamily: "system-ui, -apple-system, sans-serif",
          textDecoration: "none",
          transition: "opacity 0.6s ease",
        }}
      >
        return
      </Link>
    </main>
  );
}

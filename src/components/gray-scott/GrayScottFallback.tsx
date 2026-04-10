"use client";

/**
 * GrayScottFallback — CSS-only background shown when WebGL2 is unavailable.
 *
 * Mimics the dark, organic feel of the Gray-Scott simulation using layered
 * radial gradients — no JavaScript animation, zero runtime cost.
 * Renders instantly (FCP-safe).
 */
export function GrayScottFallback() {
  return (
    <div
      aria-hidden="true"
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100dvh",
        background: `
          radial-gradient(ellipse 70% 55% at 30% 60%, rgba(15, 25, 45, 0.9) 0%, transparent 65%),
          radial-gradient(ellipse 55% 70% at 75% 35%, rgba(10, 30, 35, 0.85) 0%, transparent 60%),
          radial-gradient(ellipse 80% 80% at 50% 50%, rgba(8, 15, 28, 0.95) 0%, rgba(5, 10, 20, 1) 100%)
        `,
        overflow: "hidden",
      }}
    >
      {/* Organic blob shapes via CSS — suggest biological structure */}
      <div
        style={{
          position: "absolute",
          top: "20%",
          left: "15%",
          width: "40vw",
          height: "35vh",
          borderRadius: "60% 40% 55% 45% / 45% 55% 40% 60%",
          background:
            "radial-gradient(ellipse at 40% 50%, rgba(30, 80, 70, 0.18) 0%, transparent 70%)",
          filter: "blur(60px)",
        }}
      />
      <div
        style={{
          position: "absolute",
          bottom: "25%",
          right: "20%",
          width: "35vw",
          height: "40vh",
          borderRadius: "45% 55% 40% 60% / 60% 40% 55% 45%",
          background:
            "radial-gradient(ellipse at 60% 45%, rgba(20, 60, 80, 0.15) 0%, transparent 70%)",
          filter: "blur(50px)",
        }}
      />
    </div>
  );
}

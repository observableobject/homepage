import { LazyScene } from "@/components/scene/LazyScene";
import { EmailIcon } from "@/components/ui/EmailIcon";

/**
 * HomePage — Ethereal holding page for vincentfrascello.com
 *
 * Performance strategy (< 3s FCP):
 * - The page shell (CSS background + email icon) renders immediately as FCP
 * - LazyScene dynamically imports Three.js/R3F after initial paint
 * - Static generation (SSG) eliminates server rendering latency
 * - Three.js is code-split into a separate chunk (~300KB)
 */
export default function HomePage() {
  return (
    <main className="relative w-full h-screen" style={{ height: '100dvh' }}>
      <LazyScene />
      <EmailIcon />
    </main>
  );
}

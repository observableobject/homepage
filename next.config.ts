import type { NextConfig } from "next";

/**
 * Next.js configuration — optimized for performance (< 3s FCP)
 *
 * Key performance decisions:
 * - Static export (SSG) → zero server latency, CDN-cacheable
 * - Three.js transpile → ensures tree-shaking works on ESM source
 * - Package import optimization → only bundles used Three.js modules
 * - Compression handled by Vercel CDN (Brotli/gzip)
 */
const nextConfig: NextConfig = {
  output: "export",
  images: {
    unoptimized: true,
  },
  transpilePackages: ["three"],

  // Optimize heavy package imports — tree-shake Three.js submodules
  // so only used exports are included in the bundle
  experimental: {
    optimizePackageImports: [
      "three",
      "@react-three/fiber",
      "@react-three/drei",
    ],
  },

  // Production-only: enable source maps for debugging but don't ship them
  productionBrowserSourceMaps: false,

  // Powered-by header wastes bytes
  poweredByHeader: false,

  // Strict React mode for development (no perf impact in production)
  reactStrictMode: true,

  // Note: HTTP caching headers are configured in vercel.json
  // since they're not supported with output: "export"
};

export default nextConfig;

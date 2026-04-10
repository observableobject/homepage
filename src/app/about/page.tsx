"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * About page — redirects to homepage.
 * Vercel handles this as a 302 redirect via vercel.json.
 * This client-side fallback covers local dev and non-Vercel deploys.
 */
export default function AboutPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/");
  }, [router]);
  return null;
}

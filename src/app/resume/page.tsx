"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Resume page — redirects to homepage.
 * Vercel handles this as a 302 redirect via vercel.json.
 * This client-side fallback covers local dev and non-Vercel deploys.
 */
export default function ResumePage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/");
  }, [router]);
  return null;
}

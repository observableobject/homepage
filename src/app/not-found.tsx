"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Custom 404 — auto-redirects to homepage.
 * All unknown routes resolve here and bounce back to /.
 */
export default function NotFound() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/");
  }, [router]);
  return null;
}

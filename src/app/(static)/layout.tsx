"use client";

import { useEffect, type ReactNode } from "react";

export default function StaticLayout({ children }: { children: ReactNode }) {
  useEffect(() => {
    document.body.classList.add("static-page");
    return () => document.body.classList.remove("static-page");
  }, []);

  return <>{children}</>;
}

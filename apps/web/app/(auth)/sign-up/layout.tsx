import type { Metadata } from "next";
import { createMetadata } from "@/lib/seo";

// /sign-up/** (phase-11 plan S12, S13): noindex (the X-Robots-Tag header comes from next.config.js).
export const metadata: Metadata = createMetadata({
  title: "Create Your Account",
  description: "Create your ReplayChess account.",
  path: "/sign-up",
  noIndex: true,
});

export default function SignUpLayout({ children }: { children: React.ReactNode }) {
  return children;
}

import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";

// Before the document's components, as before: their own stylesheets (the toaster's) come after the globals.
import "./globals.css";
import { RootDocument, metadata as rootMetadata, viewport as rootViewport } from "./_p11/root.p11-off";
import { LegacyWelcome } from "@/components/launch/LegacyWelcome";
import { LAUNCH_EDGE } from "@/lib/launch/switch";

// next/font/google names the families literally 'Geist' and 'Geist Mono', so the
// existing inline fontFamily: "'Geist'" styles resolve (SPEC D8). app/fonts/*.woff
// stay for global-error.tsx.
const geistSans = Geist({ subsets: ["latin"], variable: "--font-geist-sans", display: "swap" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap" });

const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: ["400"],
  style: ["normal", "italic"],
  variable: "--font-instrument-serif",
  display: "swap",
});

// The document itself is a Phase 11 variant point (interface check R0.1, R0.3): ./_p11/root.p11-off.tsx is today's
// tree, unchanged; a build with NEXT_PUBLIC_PUBLIC_V3=on compiles ./_p11/root.p11-on.tsx in its place (Clerk and
// TanStack leave the root, plan D2). config/build/p11.mjs swaps the module; lib/p11/variants.check.ts keeps the two
// files' exports identical.
export const viewport = rootViewport;
export const metadata = rootMetadata;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // P13: only a NEXT_PUBLIC_LAUNCH_EDGE=on build mounts the welcome (the switch is inlined). Off, RootDocument gets
  // `children` exactly as before P13: a `[children, null]` pair adds bytes to every page's RSC flight (regression
  // round 1: /train/weakness 12,290 B over P6's 12,288 B budget).
  const content = LAUNCH_EDGE ? (
    <>
      {children}
      <LegacyWelcome />
    </>
  ) : (
    children
  );
  return <RootDocument fontClassName={`${geistSans.variable} ${geistMono.variable} ${instrumentSerif.variable}`}>{content}</RootDocument>;
}

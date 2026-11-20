// /too-many-requests frame, NEXT_PUBLIC_PUBLIC_V3 OFF (the default): today's marketing Navbar and Footer, unchanged.
// Variant point (interface check R0.3): a build with the switch on compiles ./TooManyRequestsFrame.p11-on.tsx instead
// (config/build/p11.mjs), so neither build carries the other's chrome.
import { Footer } from "@/app/components/Footer";
import { Navbar } from "@/app/components/Navbar";

export function TooManyRequestsFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-cb-bg text-cb-text">
      <Navbar />
      <main className="flex flex-1 flex-col items-center justify-center px-4 pt-28 pb-16 sm:px-8 sm:pt-32">{children}</main>
      <Footer />
    </div>
  );
}

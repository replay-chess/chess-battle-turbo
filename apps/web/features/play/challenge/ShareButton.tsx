"use client";
// Share… (phase-09 plan §4.4): the Web Share API sheet with "{name} challenges you to a 5+3 game on ReplayChess" and
// the link. Hidden where `navigator.share` is missing (most desktop browsers). A dismissed sheet is not an error.
import { useEffect, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SHARE_COPY } from "./challenge-copy";

export function ShareButton({ url, text, onShared, primary = false }: { url: string; text: string; onShared?: () => void; primary?: boolean }) {
  const [can, setCan] = useState(false);
  useEffect(() => {
    setCan(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);
  if (!can) return null;
  return (
    <Button
      variant={primary ? "primary" : "secondary"}
      block={primary}
      iconStart={<Upload aria-hidden="true" />}
      data-testid="challenge-share-native"
      onClick={async () => {
        try {
          await navigator.share({ title: "ReplayChess challenge", text, url });
          onShared?.();
        } catch {
          // Dismissed or refused: nothing to report.
        }
      }}
    >
      {SHARE_COPY.share}
    </Button>
  );
}

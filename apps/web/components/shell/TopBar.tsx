"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { BackTarget } from "@/lib/nav/destinations";
import { inAppNavCount } from "@/lib/shell/nav-history";
import type { ShellUser } from "@/lib/shell/types";
import { AccountMenu } from "./AccountMenu";
import { Brand } from "./Brand";
import { TOPBAR_TITLE_ID } from "./topbar-ids";

/** The element a screen portals its top-bar title into (see `TopBarTitle`). */
export { TOPBAR_TITLE_ID };

/**
 * Phone and iPad-portrait top bar (the ViewportStage CSS shows it in tab-bar
 * mode only). Detail routes swap the brand for Back.
 */
export function TopBar({
  user,
  back,
  demo = false,
  preview = false,
  onBack,
}: {
  user: ShellUser;
  back: BackTarget | null;
  demo?: boolean;
  /** Gallery previews: hrefs become hashes. */
  preview?: boolean;
  onBack?: () => void;
}) {
  const router = useRouter();

  return (
    <header
      data-testid="shell-topbar"
      className="flex h-full items-center gap-2 bg-cb-bg px-4 text-cb-text tablet-portrait:gap-2.5 tablet-portrait:border-b tablet-portrait:border-cb-border tablet-portrait:px-6"
    >
      {back ? (
        <Link
          href={preview ? `#${back.key}` : back.href}
          data-testid="shell-back"
          aria-label={`Back to ${back.label}`}
          className="-ml-2 inline-flex min-h-11 min-w-fit flex-1 items-center gap-1 px-2 text-ui font-medium focus-visible:-outline-offset-2 [-webkit-tap-highlight-color:transparent]"
          onClick={(e) => {
            onBack?.();
            if (!preview && inAppNavCount() > 0) {
              e.preventDefault();
              router.back();
            }
          }}
        >
          <ChevronLeft aria-hidden="true" size={20} className="shrink-0" />
          {/* fix-r4 (staging 2026-12-15 m7: "M…" for My Games at 360/390, "Legends" and "Position" cut to a letter):
              Back keeps its whole label (min-w-fit on the link) up to 7rem, and the title slot gives way instead. */}
          <span className="max-w-28 truncate">{back.label}</span>
        </Link>
      ) : (
        <Brand
          href={preview ? "#play" : undefined}
          className="flex-1 gap-2 tablet-portrait:gap-2.5"
          logoClassName="size-7 tablet-portrait:size-[30px]"
          wordmarkClassName="flex-1"
        />
      )}
      {/* Title slot: a detail screen (the game's "Blitz 5+3 · unrated") portals its header text here (TopBarTitle). It
          takes what Back's label and the 44 px avatar button leave (fix-r3 gave it priority over the label: at 55 %
          "VS ENGINE 400 · UNRAT…" (360) was cut while "‹ Play" kept room it did not need; fix-r4: that left Back a
          single letter, so Back now keeps its label, up to 7rem, and a long title gives way in the slot). */}
      <div id={TOPBAR_TITLE_ID} data-testid="shell-topbar-title" className="min-w-0 max-w-[calc(100%-5.25rem)] shrink truncate empty:hidden" />
      {/* The avatar button is a 44 × 44 px box of its own (fix-r3, staging 2026-12-04 m8: 32 × 32 on phones, only its
          tap area was 44), the 32 px avatar centred in it; -mr-1.5 keeps the avatar's edge where it was. */}
      <AccountMenu
        user={user}
        demo={demo || preview}
        variant="sheet"
        trigger={
          <button
            type="button"
            data-testid="shell-account-avatar"
            className="tap-target -mr-1.5 inline-flex size-11 shrink-0 items-center justify-center rounded-full [-webkit-tap-highlight-color:transparent]"
          >
            {/* Named by text, not aria-label: the initials are visible, so axe label-content-name-mismatch would flag a label. */}
            <span className="sr-only">Account Menu</span>
            <Avatar name={user.name} src={user.avatarUrl} size={32} variant="neutral" />
          </button>
        }
      />
    </header>
  );
}

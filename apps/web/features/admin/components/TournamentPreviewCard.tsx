"use client";
// "Players will see" (phase-12 plan §4.14; board V4AdminTournamentCreate `aside`): the first position's board, the name
// (or "Untitled tournament"), "Blitz 5+3 · 60-minute arena · up to 32 players · 5 positions", and the outcome banners of
// the create flow: `created` "Created. It is in the Upcoming tab now." + [Open Lobby] → `/t/{slug}`; `error` "Failed to
// create tournament. Nothing was published." (role=alert). Edit mode passes neither.
import Link from "next/link";
import { MiniBoard } from "@/components/board/MiniBoard";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { previewLine, type TournamentFormState } from "./tournament-model";

export const CREATED_COPY = "Created. It is in the Upcoming tab now.";
/** fix-r16 item 4: an invite-only arena is never listed, so it is not "in the Upcoming tab". */
export const CREATED_INVITE_COPY = "Created. It is not listed: share the invite link from its lobby.";
export const CREATE_FAILED_COPY = "Failed to create tournament. Nothing was published.";
/** The board's empty square when nothing is picked yet. */
const EMPTY_FEN = "8/8/8/8/8/8/8/8 w - - 0 1";

export type TournamentPreviewCardProps = {
  form: Pick<TournamentFormState, "name" | "clock" | "durationMinutes" | "maxPlayers" | "positions"> &
    Partial<Pick<TournamentFormState, "visibility">>;
  /** After a create: the room path the banner links to. */
  createdPath?: string | null;
  failed?: boolean;
  /** Edit mode: an error banner of its own (e.g. "changed elsewhere"). */
  children?: React.ReactNode;
};

export function TournamentPreviewCard({ form, createdPath, failed, children }: TournamentPreviewCardProps) {
  const first = form.positions[0];
  const fen = first?.fen ?? EMPTY_FEN;
  // Black to move in the first position: show it from Black's side, as the arena does.
  const orientation = fen.split(" ")[1] === "b" ? "b" : "w";
  return (
    <aside
      aria-label="Players will see"
      data-testid="tournament-preview"
      className="flex max-h-full min-h-0 flex-col gap-3 self-start overflow-y-auto border border-cb-border bg-cb-surface p-4.5 vh700:gap-2 vh700:p-3.5 admin-stack:self-stretch"
    >
      <p className="text-overline">Players will see</p>
      <div className="mx-auto w-full max-w-[300px] vh760:max-w-[220px] vh640:max-w-[180px]">
        <MiniBoard
          fen={fen}
          orientation={orientation}
          size={300}
          label={first ? `First position: ${first.label}` : "No position picked yet"}
          className="aspect-square h-auto w-full"
          testId="tournament-preview-board"
        />
      </div>
      <h2 className="m-0 font-serif text-[1.5rem] leading-[1.1] font-normal break-words text-cb-text" data-testid="tournament-preview-name">
        {form.name.trim() || "Untitled tournament"}
      </h2>
      <p className="m-0 text-[0.875rem] text-cb-text-secondary" data-testid="tournament-preview-line">
        {previewLine(form)}
      </p>
      {createdPath ? (
        <Banner
          tone="good"
          data-testid="tournament-created"
          action={
            <Button asChild variant="text">
              <Link href={createdPath}>Open Lobby</Link>
            </Button>
          }
        >
          {form.visibility === "invite" ? CREATED_INVITE_COPY : CREATED_COPY}
        </Banner>
      ) : null}
      {failed ? (
        <Banner tone="bad" live="assertive" data-testid="tournament-create-failed">
          {CREATE_FAILED_COPY}
        </Banner>
      ) : null}
      {children}
    </aside>
  );
}

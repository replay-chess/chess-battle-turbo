// The 404 page's body (phase-11 plan §4 S16 "States"; boards V3Error404 `signed_out` / `signed_in` / `missing_game`,
// V3iPhoneError404, V3iPadPError404). Presentational and server-safe: the path line, the search and the "pick up where
// you left off" block come in as slots (client islands), so the same body serves the static root 404, the in-shell
// 404 after notFound(), the entity 404s and the dev demo.
//
//   page (signed_out / signed_in)  mono "404 · <path>", "Page Not Found", the search, Go home · How coaching works ·
//                                  Help center ("Go home" is / signed out, /home in the shell)
//   missing_game                   mono "Game · /game/<ref>", "Game Not Found", Go to my games · New game · Help center
//                                  (the same answer for a game that does not exist and one the viewer may not see)
import Link from "next/link";
import { MKT_BTN_PRIMARY, MKT_BTN_SECONDARY, MKT_BTN_TEXT } from "@/components/marketing/styles";
import { ERROR_ACTIONS, ERROR_H1, ERROR_P, ErrorLayout } from "./ErrorLayout";
import { FALLEN_KING_404_LABEL, FallenKing } from "./FallenKing";

export type NotFoundKind = "page" | "missing_game";

export const NOT_FOUND_COPY = {
  page: {
    h1: "Page Not Found",
    body: "The link may be old or mistyped. Search below, or head back to your training.",
  },
  missing_game: {
    h1: "Game Not Found",
    body: "This game doesn’t exist or is no longer available. If a friend sent the link, it may have been cancelled before it started.",
  },
} as const;

export function NotFoundBody({
  kind,
  pathLine,
  search,
  homeHref = "/",
  after,
  "data-testid": testId = "not-found",
}: {
  kind: NotFoundKind;
  /** The mono line: <NotFoundPath prefix="404" /> (or fixed text in the demo). */
  pathLine: React.ReactNode;
  /** The search (page 404s only). */
  search?: React.ReactNode;
  homeHref?: string;
  /** The iPad portrait "Or pick up where you left off" block. */
  after?: React.ReactNode;
  "data-testid"?: string;
}) {
  const copy = NOT_FOUND_COPY[kind];
  return (
    <ErrorLayout width="wide" data-testid={testId}>
      <FallenKing label={FALLEN_KING_404_LABEL} />
      {pathLine}
      <h1 className={ERROR_H1}>{copy.h1}</h1>
      <p className={`${ERROR_P} ${kind === "page" ? "max-w-[440px]" : "max-w-[460px]"}`}>{copy.body}</p>
      {kind === "page" ? search : null}
      <div className={ERROR_ACTIONS}>
        {kind === "page" ? (
          <>
            <Link href={homeHref} prefetch={false} className={MKT_BTN_PRIMARY} data-testid="not-found-home">
              Go home
            </Link>
            <Link href="/#how" prefetch={false} className={MKT_BTN_SECONDARY}>
              How coaching works
            </Link>
          </>
        ) : (
          <>
            <Link href="/games" prefetch={false} className={MKT_BTN_PRIMARY} data-testid="not-found-games">
              Go to my games
            </Link>
            <Link href="/play" prefetch={false} className={MKT_BTN_SECONDARY}>
              New game
            </Link>
          </>
        )}
        <Link href="/help" prefetch={false} className={MKT_BTN_TEXT}>
          Help center
        </Link>
      </div>
      {after}
    </ErrorLayout>
  );
}

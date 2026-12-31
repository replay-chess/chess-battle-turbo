// The legacy play pages (play-hub-v3 off) on a 409 already_in_game from the legacy routes (fix-b, staging M7): a
// toast with the server's sentence and, when the game is the member's own, Return to Game. Returns whether it handled
// the body (the pages swallowed these errors silently before).
import { toast } from "sonner";

type Body = { error?: unknown; details?: { reason?: unknown; gameRef?: unknown } } | null | undefined;

export function alreadyInGameRef(body: Body): string | null | undefined {
  if (body?.details?.reason !== "already_in_game") return undefined;
  return typeof body.details.gameRef === "string" ? body.details.gameRef : null;
}

export function toastAlreadyInGame(body: Body, go: (href: string) => void): boolean {
  const ref = alreadyInGameRef(body);
  if (ref === undefined) return false;
  const message = typeof body?.error === "string" && body.error ? body.error : "Finish your current game first.";
  toast.error(message, ref ? { action: { label: "Return to Game", onClick: () => go(`/game/${ref}`) } } : undefined);
  return true;
}

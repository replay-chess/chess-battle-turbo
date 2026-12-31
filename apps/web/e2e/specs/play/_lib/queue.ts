// Shared steps of the queue specs (phase-09 plan §12.4 `queue-*.spec.ts`). They run in the serial `play-queue` project
// (playwright.config.ts QUEUE_SPECS, workers 1), so two searches of different specs never meet in one bucket, and each
// spec uses its own users (B–G). The match-found screen lasts about two seconds on the fast socket, so every page
// records the queue screen's states as they happen (an init script with a MutationObserver) and the specs assert on
// that log as well as on the live DOM.
import type { BrowserContext, Page } from "@playwright/test";
import { queueConfigFor, type QueueConfig } from "@repo/game-core/matchmaking/config";
import { endStaleLiveGames, dbFixtureUnavailable } from "../../../fixtures/db";
import type { SocketKind } from "../../../fixtures/socket-server";
import { letterEmail } from "../../../fixtures/users";

/**
 * The socket the fast queue specs talk to: the fast fixture socket (CI, `bin/e2e.sh run`), or, with
 * `E2E_QUEUE_SOCKET=main`, the app's own real-timing socket (a run against an already running stack, where starting a
 * second socket server on the shared database would restore, and time out, the live games other runs are playing).
 * The specs read their deadlines from the matching matchmaking config, so they assert the same behaviour either way.
 */
export const QUEUE_SOCKET: SocketKind = process.env.E2E_QUEUE_SOCKET === "main" ? "main" : "fast";
export const QUEUE_CFG: Readonly<QueueConfig> = queueConfigFor(QUEUE_SOCKET === "fast" ? "fast" : "real");

export type QueueLogEntry = {
  t: number;
  state: string | null;
  match: string | null;
  opponent: string | null;
  line: string | null;
  merged: boolean;
  /** `data-start` once the join ack came: "legend" or "start" (the matchmaker's actual start). */
  start: string | null;
  url: string;
};

const RECORDER = `(() => {
  if (window.__rcQueueRecorder) return;
  window.__rcQueueRecorder = true;
  const log = (window.__rcQueueLog = []);
  let last = "";
  const text = (id) => { const e = document.querySelector('[data-testid="' + id + '"]'); return e ? e.textContent : null; };
  const scan = () => {
    const s = document.querySelector('[data-testid="queue-screen"]');
    if (!s) return;
    const m = document.querySelector('[data-testid="match-found"]');
    const entry = {
      state: s.getAttribute("data-state"),
      match: m ? m.getAttribute("data-match") : null,
      opponent: text("match-opponent"),
      line: text("match-line"),
      merged: !!document.querySelector('[data-testid="match-merged"]'),
      start: s.getAttribute("data-start"),
    };
    const key = JSON.stringify(entry);
    if (key === last) return;
    last = key;
    log.push(Object.assign({ t: Date.now(), url: location.pathname + location.search }, entry));
  };
  new MutationObserver(scan).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state", "data-match", "data-start"] });
})();`;

/** Installs the queue-state recorder on every page of the context (before any navigation). */
export async function recordQueue(context: BrowserContext): Promise<void> {
  await context.addInitScript({ content: RECORDER });
}

export async function queueLog(page: Page): Promise<QueueLogEntry[]> {
  return page.evaluate(() => ((window as unknown as { __rcQueueLog?: unknown[] }).__rcQueueLog ?? []) as never);
}

/**
 * The server phases of game `ref` as this seat's socket saw them, in order: the `game:join` ack's state, every
 * `game:phase`, and "ended" for `game:ended`. The phase the game opened in is kept even if it ends later (an unplayed
 * game is aborted when its first-move window closes: 30 s, 3 s on the fast socket).
 */
export function serverPhases(frames: readonly string[], ref: string): string[] {
  const out: string[] = [];
  for (const f of frames) {
    try {
      const ack = /^43\d*(\[.*)$/s.exec(f);
      if (ack) {
        const [body] = JSON.parse(ack[1]!) as [{ state?: { ref?: string; phase?: string } }];
        if (body?.state?.ref === ref && body.state.phase) out.push(body.state.phase);
        continue;
      }
      if (f.startsWith('42["game:phase",')) {
        const [, p] = JSON.parse(f.slice(2)) as [string, { ref?: string; phase?: string }];
        if (p.ref === ref && p.phase) out.push(p.phase);
      } else if (f.startsWith('42["game:ended",')) {
        const [, p] = JSON.parse(f.slice(2)) as [string, { ref?: string }];
        if (p.ref === ref) out.push("ended");
      }
    } catch {
      // not a frame of this game
    }
  }
  return out;
}

/** `/play/online?tc=5%2B3&pos=legend` (fix-r25: Online is always a random colour; the page takes no colour). */
export function queueUrl(tc: string, pos: "legend" | "start" = "legend"): string {
  return `/play/online?${new URLSearchParams({ tc, pos }).toString()}`;
}

/** Every `/api/matchmaking/*` request the page makes (the socket matchmaker never needs one). */
export function watchMatchmakingRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/matchmaking")) seen.push(r.url());
  });
  return seen;
}

/** The signed-in viewer's display name (GET /api/me). */
export async function viewerName(page: Page): Promise<string> {
  const res = await page.request.get("/api/me");
  const body = (await res.json()) as { data?: { user?: { name?: string } } };
  const name = body.data?.user?.name;
  if (!name) throw new Error(`GET /api/me gave no user name (${res.status()})`);
  return name;
}

/**
 * An interrupted earlier run can leave these users in a live game, and the queue page then (rightly) sends them to it.
 * Ends those games through P2's own abort writer (the e2e database fixture; loopback databases only).
 */
export async function clearLiveGames(letters: readonly string[]): Promise<void> {
  if (!dbFixtureUnavailable()) await endStaleLiveGames(letters.map((l) => letterEmail(l)));
}

/** The game ref of a `/game/<ref>` URL. */
export function gameRefOf(url: string): string {
  const ref = new URL(url).pathname.split("/game/")[1];
  if (!ref) throw new Error(`not a game URL: ${url}`);
  return ref;
}

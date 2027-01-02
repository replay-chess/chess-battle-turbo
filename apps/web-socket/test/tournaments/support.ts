// Shared pieces of the P12 arena unit tests (no database): a fake clock for the timers, schedule items, participant
// rows, and a stub of the web's internal tournament routes (INT-9/10/11) that records every call. Not a test file.
// The Postgres-backed behaviour is test/tournaments.int.test.ts.
import type { LiveGameRecordWire, PairingResult, PairingsBody, ScheduleItem } from "@repo/contracts/internal/tournaments";
import type { InternalFinalizeData, InternalStartData } from "@repo/contracts/internal/tournaments";
import type { ParticipantRecord, ParticipantsLoad } from "@repo/db/tournaments";
import { liveGameRecordToWire } from "@repo/db/tournaments";
import type { TournamentWeb } from "../../src/tournaments/internalClient";
import type { TournamentStore } from "../../src/tournaments/TournamentRuntime";
import type { Clock, TimerHandle } from "../../src/tournaments/TournamentScheduler";
import { createSocketServer, type SocketServerHandle } from "../../src/app";
import type { QueueStore } from "../../src/queue/store";
import { SILENT_LOGGER, createMemoryMetrics } from "../../src/ports";
import { INITIAL_FEN, MemoryPersistence, closeAllClients, record, ref, testEnv, testTiming, type User } from "../helpers";

/** Timers run only when the test advances the clock; `advance` runs every due timer in time order. */
export class FakeClock implements Clock {
  private seq = 0;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  constructor(public t = Date.UTC(2026, 11, 6, 18, 0, 0)) {}

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): TimerHandle {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers.delete(handle as number);
  }

  get pending(): number {
    return this.timers.size;
  }

  /** Moves time forward by `ms`, firing due timers in order (and letting their promise chains settle). */
  async advance(ms: number): Promise<void> {
    const target = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.timers) {
        if (entry[1].at > target) continue;
        if (!next || entry[1].at < next[1].at || (entry[1].at === next[1].at && entry[0] < next[0])) next = entry;
      }
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = Math.max(this.t, next[1].at);
      next[1].fn();
      await settle();
    }
    this.t = target;
    await settle();
  }
}

/** Lets pending promise chains run (a few macrotask turns). */
export async function settle(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

export const SLUG = "sunday-fischer-cup-7q2";
export const ITALIAN_FEN = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3";

let idSeq = 500;
export function scheduleItem(patch: Partial<ScheduleItem> & { startsAtMs?: number; endsAtMs?: number | null } = {}): ScheduleItem {
  const { startsAtMs, endsAtMs, ...rest } = patch;
  const startsAt = startsAtMs ?? Date.UTC(2026, 11, 6, 19, 0, 0);
  const endsAt = endsAtMs === undefined ? (rest.status === "active" ? startsAt + 60 * 60_000 : null) : endsAtMs;
  idSeq++;
  return {
    v: 1,
    slug: SLUG,
    ref: ref(),
    id: String(idSeq),
    status: "lobby",
    name: "Sunday Fischer Cup",
    startsAt: new Date(startsAt).toISOString(),
    endsAt: endsAt === null ? null : new Date(endsAt).toISOString(),
    lobbyOpensAt: new Date(startsAt - 60 * 60_000).toISOString(),
    lateJoinUntil: endsAt === null ? null : new Date(endsAt - 10 * 60_000).toISOString(),
    durationMinutes: 60,
    positions: [
      { order: 0, fen: ITALIAN_FEN, label: "Italian Game" },
      { order: 1, fen: INITIAL_FEN, label: "Starting position" },
    ],
    clock: { preset: "5+3", initialSeconds: 300, incrementSeconds: 3 },
    pool: "blitz",
    maxGameSec: 1_110,
    startDelays: 0,
    participantCount: 2,
    maxParticipants: 64,
    ...rest,
  };
}

let pid = 900n;
export function participant(u: User, patch: Partial<ParticipantRecord> = {}): ParticipantRecord {
  pid += 1n;
  return {
    participantId: pid,
    userId: u.id,
    userRef: u.ref,
    username: null,
    name: u.name,
    displayName: null,
    avatarUrl: null,
    ratingAtJoin: 1500,
    joinOrder: Number(pid % 1000n),
    score: 0,
    games: 0,
    w: 0,
    d: 0,
    l: 0,
    streak: 0,
    fire: false,
    whiteCount: 0,
    blackCount: 0,
    lastOpponentRef: null,
    ...patch,
  };
}

/** A participant store over in-memory rows (unit tests only; the int test reads Postgres). */
export class MemoryTournamentStore implements TournamentStore {
  loads = 0;
  /** fix-r16 item 1: the arena's visibility as the store reads it. */
  inviteOnly = false;
  constructor(
    public rows: ParticipantRecord[] = [],
    public version = 0,
  ) {}
  async loadParticipants(): Promise<ParticipantsLoad> {
    this.loads++;
    return { version: this.version, participantCount: this.rows.length, rows: this.rows.map((r) => ({ ...r })), inviteOnly: this.inviteOnly };
  }
  async loadParticipant(_id: bigint, userRef: string): Promise<ParticipantsLoad> {
    this.loads++;
    return {
      version: this.version,
      participantCount: this.rows.length,
      rows: this.rows.filter((r) => r.userRef === userRef).map((r) => ({ ...r })),
      inviteOnly: this.inviteOnly,
    };
  }
}

/** The web's INT-9/10/11 as a stub: records calls; INT-10 answers ok with a TOURNAMENT game record unless told otherwise. */
export class StubWeb implements TournamentWeb {
  readonly calls: { op: string; slug?: string; body?: unknown }[] = [];
  items: ScheduleItem[] = [];
  users = new Map<string, User>();
  /** Per call: a result per pair, or a thrown error. */
  pairingPlan: ((pairs: PairingsBody["pairs"]) => PairingResult[] | Error) | null = null;
  /** When set, INT-10 answers only once this settles (a batch in flight across a timer). */
  pairingGate: Promise<void> | null = null;
  startAnswer: InternalStartData | Error = { outcome: "noop", status: "lobby" };
  finalizeAnswer: InternalFinalizeData | Error = { finalVersion: 0, podium: [] };
  tournament: { id: bigint; ref: string; name: string } | null = null;

  /** Thrown by the next INT-9 calls while set (fix-r16 item 5: a 401 at boot). */
  scheduleError: Error | null = null;

  async schedule(): Promise<ScheduleItem[]> {
    this.calls.push({ op: "schedule" });
    if (this.scheduleError) throw this.scheduleError;
    return this.items;
  }

  async pairings(slug: string, pairs: PairingsBody["pairs"]): Promise<PairingResult[]> {
    this.calls.push({ op: "pairings", slug, body: pairs });
    if (this.pairingGate) await this.pairingGate;
    const planned = this.pairingPlan?.(pairs);
    if (planned instanceof Error) throw planned;
    if (planned) return planned;
    return pairs.map((p) => ({ clientPairId: p.clientPairId, ok: true as const, game: this.gameFor(p.whiteRef, p.blackRef) }));
  }

  async start(slug: string, at: Date): Promise<InternalStartData> {
    this.calls.push({ op: "start", slug, body: at.toISOString() });
    if (this.startAnswer instanceof Error) throw this.startAnswer;
    return this.startAnswer;
  }

  async finalize(slug: string, at: Date, forced: boolean): Promise<InternalFinalizeData> {
    this.calls.push({ op: "finalize", slug, body: { forced } });
    if (this.finalizeAnswer instanceof Error) throw this.finalizeAnswer;
    return this.finalizeAnswer;
  }

  count(op: string): number {
    return this.calls.filter((c) => c.op === op).length;
  }

  gameFor(whiteRef: string, blackRef: string): LiveGameRecordWire {
    const w = this.users.get(whiteRef)!;
    const b = this.users.get(blackRef)!;
    const r = record({ white: w, black: b, mode: "TOURNAMENT", startingFen: ITALIAN_FEN, studySeconds: 30, initialTimeSeconds: 300, incrementSeconds: 3 });
    return liveGameRecordToWire({ ...r, tournament: this.tournament });
  }
}

/** A transport failure as the client raises it (transient). */
export function transportError(): Error & { transient: boolean } {
  return Object.assign(new Error("network"), { transient: true });
}

export interface ArenaServer {
  url: string;
  handle: SocketServerHandle;
  /** The games `game:join` can load. */
  persistence: MemoryPersistence;
  metrics: ReturnType<typeof createMemoryMetrics>;
  close(): Promise<void>;
}

/** An in-process socket server with the arena engine on, a stub web, in-memory participants and a fake timer clock. */
export async function startArenaServer(opts: {
  web: StubWeb;
  store?: MemoryTournamentStore | null;
  clock?: Clock;
  env?: Record<string, string | undefined>;
  queueStore?: QueueStore | null;
}): Promise<ArenaServer> {
  const metrics = createMemoryMetrics();
  const persistence = new MemoryPersistence();
  const handle = createSocketServer({
    env: testEnv({ TOURNAMENT_ENGINE: "on", ...opts.env }),
    persistence,
    metrics,
    log: SILENT_LOGGER,
    timing: testTiming(),
    drainTimeoutMs: 1_000,
    tournamentWeb: opts.web,
    tournamentStore: opts.store === undefined ? new MemoryTournamentStore() : opts.store,
    ...(opts.clock ? { tournamentClock: opts.clock } : {}),
    ...(opts.queueStore !== undefined ? { queueStore: opts.queueStore } : {}),
  });
  const port = await handle.listen(0, "127.0.0.1");
  return {
    url: `http://127.0.0.1:${port}`,
    handle,
    persistence,
    metrics,
    close: async () => {
      closeAllClients();
      await handle.shutdown();
    },
  };
}

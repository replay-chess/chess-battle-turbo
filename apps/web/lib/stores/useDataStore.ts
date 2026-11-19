// The legacy /play page's legend and opening pickers (the page P9's Play hub replaces; this store goes with it).
//
// P8 (FIX-1): both lists come from ONE read, `GET /api/legacy/pickers`, which returns exactly what the pickers listed
// before P8 — every active, visible legend and every active opening, variants included — so the legacy page behaves as
// it did whatever the state of the P8 flags and backfills (the catalogue's D8-15 visibility, slug and portrait rules
// apply to the new Learn pages only). The store no longer persists to localStorage (the CDN and the browser cache hold
// the JSON); the old key is removed once. A request the browser cut because the page is being left is not an error.
// P9 merge note: when P9 deletes the legacy /play page, delete this store, the route and its contract with it.
import { create } from "zustand";
import { devtools } from "zustand/middleware";
import type { LegacyPickersData } from "@repo/contracts/http/catalog";
import { isApiError } from "@/lib/api/errors";
import { fetchLegacyPickers } from "@/lib/api/queries/catalog";
import { logger } from "@/lib/logger";

export interface StoreLegend {
  id: string;
  name: string;
  era: string;
  profilePhotoUrl: string | null;
  description: string;
  playingStyle: string | null;
}

export interface StoreOpening {
  id: string;
  eco: string;
  name: string;
}

interface DataState {
  legends: StoreLegend[];
  openings: StoreOpening[];
  legendsFetchedAt: number | null;
  openingsFetchedAt: number | null;
  legendsLoading: boolean;
  openingsLoading: boolean;

  fetchLegends: (force?: boolean) => Promise<void>;
  fetchOpenings: (force?: boolean) => Promise<void>;
}

/** The localStorage key the store persisted under before P8; removed once so no stale catalogue lingers. */
const LEGACY_STORAGE_KEY = "chess-data-store";
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (in memory)

function isStale(fetchedAt: number | null): boolean {
  if (!fetchedAt) return true;
  return Date.now() - fetchedAt > TTL_MS;
}

function dropLegacyPersistence(): void {
  try {
    globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // storage blocked: nothing was persisted there either
  }
}

/** The pickers' lists from the legacy read (the shapes are the store's own). */
export function toStoreLists(data: LegacyPickersData): { legends: StoreLegend[]; openings: StoreOpening[] } {
  return {
    legends: data.legends.map((l) => ({
      id: l.id,
      name: l.name,
      era: l.era,
      profilePhotoUrl: l.profilePhotoUrl,
      description: l.description,
      playingStyle: l.playingStyle,
    })),
    openings: data.openings.map((o) => ({ id: o.id, eco: o.eco, name: o.name })),
  };
}

/**
 * A failure worth an error log. The request never reaching the server (`network`/`offline`, which is also how the
 * browser reports a fetch it cut because the page navigated away, and `aborted`) is not: the pickers simply stay empty
 * until the next visit, as they did when the old store's fetch failed.
 */
export function isReportableFailure(err: unknown): boolean {
  return !(isApiError(err) && (err.code === "network" || err.code === "offline" || err.code === "aborted"));
}

/** One in-flight read shared by fetchLegends and fetchOpenings (the page calls both on mount). */
let inflight: Promise<LegacyPickersData> | null = null;

function loadPickers(): Promise<LegacyPickersData> {
  inflight ??= fetchLegacyPickers().finally(() => {
    inflight = null;
  });
  return inflight;
}

export const useDataStore = create<DataState>()(
  devtools(
    (set, get) => {
      const load = async (which: "legends" | "openings"): Promise<void> => {
        dropLegacyPersistence();
        set(which === "legends" ? { legendsLoading: true } : { openingsLoading: true });
        try {
          const lists = toStoreLists(await loadPickers());
          const now = Date.now();
          // Both lists come in the same response: store both, so the other call finds them fresh.
          set({ ...lists, legendsFetchedAt: now, openingsFetchedAt: now, legendsLoading: false, openingsLoading: false });
        } catch (err) {
          if (isReportableFailure(err)) logger.error(`Failed to fetch ${which}`, err);
          else logger.warn(`The ${which} picker list was not loaded (${isApiError(err) ? err.code : "network"})`);
          set(which === "legends" ? { legendsLoading: false } : { openingsLoading: false });
        }
      };
      return {
        legends: [],
        openings: [],
        legendsFetchedAt: null,
        openingsFetchedAt: null,
        legendsLoading: false,
        openingsLoading: false,

        fetchLegends: async (force = false) => {
          const state = get();
          if (!force && !isStale(state.legendsFetchedAt) && state.legends.length > 0) return;
          if (state.legendsLoading) return;
          await load("legends");
        },

        fetchOpenings: async (force = false) => {
          const state = get();
          if (!force && !isStale(state.openingsFetchedAt) && state.openings.length > 0) return;
          if (state.openingsLoading) return;
          await load("openings");
        },
      };
    },
    { name: "DataStore" },
  ),
);

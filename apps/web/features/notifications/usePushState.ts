"use client";
// The push state of this browser (phase-10 plan §4.10, §5.2 "First paint"): computed on the client after mount from
// the permission, `pushManager.getSubscription()` and the member's devices (ME-9a, `qk.push.subscriptions()`, seeded
// by the page) matched by endpoint hash. Until the browser has been asked the state is `pending` (the push_off banner
// with its button disabled). Permission granted without a subscription the server knows → subscribe again quietly.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PushSubscriptionItem, PushSubscriptionList } from "@repo/contracts/http/notifications";
import { api } from "@/lib/api/client";
import { accountPaths } from "@/lib/api/endpoints-account";
import { qk } from "@/lib/api/keys";
import { needsSilentResubscribe, pushStateOf, readPushEnv, type PushEnv, type PushUiState } from "./push-state";
import { readNotifDismissals } from "./dismissals";
import { browserSubscription, isAsking, subscribeAsking, subscribeDevice } from "./subscribe";

/** How long the first look waits for P11's service-worker registration (it registers at `load`, 4 s fallback). */
export const FIRST_LOOK_SW_WAIT_MS = 5_000;

export const pushListQuery = () => ({
  queryKey: qk.push.subscriptions(),
  queryFn: async ({ signal }: { signal: AbortSignal }) => (await api(accountPaths.pushSubscriptions, { signal })).data as PushSubscriptionList,
  staleTime: 60_000,
});

/** The list with `item` put in place of any row with the same id or endpoint hash. */
export function withDevice(list: PushSubscriptionList | undefined, item: PushSubscriptionItem): PushSubscriptionList {
  const rest = (list?.items ?? []).filter((i) => i.id !== item.id && i.endpointHash !== item.endpointHash);
  return { items: [item, ...rest] };
}

export function withoutDevice(list: PushSubscriptionList | undefined, id: string): PushSubscriptionList {
  return { items: (list?.items ?? []).filter((i) => i.id !== id) };
}

export interface PushStateResult {
  state: PushUiState;
  /** This browser's row in ME-9a (enabled state), else null. */
  device: PushSubscriptionItem | null;
  env: PushEnv | null;
  /** Look again (Check again, after a subscribe or an unsubscribe). */
  refresh: () => void;
}

export function usePushState({ vapidPublicKey, forced }: { vapidPublicKey: string | null; forced?: PushUiState }): PushStateResult {
  const qc = useQueryClient();
  const list = useQuery({ ...pushListQuery(), enabled: forced === undefined });
  const asking = useSyncExternalStore(subscribeAsking, isAsking, () => false);
  const [env, setEnv] = useState<PushEnv | null>(null);
  // undefined = not looked yet; null = this browser holds no subscription.
  const [hash, setHash] = useState<string | null | undefined>(undefined);
  const [nonce, setNonce] = useState(0);
  const triedSilent = useRef(false);

  useEffect(() => {
    if (forced !== undefined) return;
    let alive = true;
    void (async () => {
      const next = readPushEnv(navigator as Navigator & { standalone?: boolean }, window as unknown as Parameters<typeof readPushEnv>[1]);
      const sub = next.serviceWorker && next.pushManager ? await browserSubscription(nonce === 0 ? FIRST_LOOK_SW_WAIT_MS : 0).catch(() => null) : null;
      if (!alive) return;
      setEnv(next);
      setHash(sub ? sub.hash : null);
    })();
    return () => {
      alive = false;
    };
  }, [forced, nonce]);

  const items = list.data?.items ?? [];
  const device = hash ? (items.find((i) => i.endpointHash === hash && !i.disabled) ?? null) : null;
  const looked = env !== null && hash !== undefined;
  const facts = { subscribed: Boolean(hash), known: device !== null, asking };
  const state = forced ?? pushStateOf(looked ? env : null, facts);

  useEffect(() => {
    if (forced !== undefined || triedSilent.current || !vapidPublicKey) return;
    if (!needsSilentResubscribe(looked ? env : null, facts, list.isSuccess, pushOffHere())) return;
    triedSilent.current = true;
    void subscribeDevice(vapidPublicKey)
      .then(({ item }) => {
        qc.setQueryData<PushSubscriptionList>(qk.push.subscriptions(), (old) => withDevice(old, item));
        setNonce((n) => n + 1);
      })
      .catch(() => {
        // A silent attempt: the banner keeps offering Enable push.
      });
  });

  return { state, device, env, refresh: () => setNonce((n) => n + 1) };
}

function pushOffHere(): boolean {
  try {
    return readNotifDismissals(window.localStorage).pushOffHere === true;
  } catch {
    return false;
  }
}

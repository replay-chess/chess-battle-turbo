"use client";
// The hub's four tabs (phase-09 plan §4.1; board V3PlayHub `role=tablist` segmented): the kit's segmented Tabs, filled.
// ←/→ move between tabs (Radix roving focus, automatic activation); `1`–`4` are the page keys (useHubKeys). The
// panel is the caller's child, rendered for the active tab only.
//
// fix-r14b item 8 (staging ba5b27d0: a tab clicked in the first ~2.5 s after a full load did nothing): the page paints
// long before it hydrates (measured locally with CPU ×4 and 4 Mbit/s: first paint ≈ 0.55 s, the tabs live ≈ 2.4 s, the
// same on 7428ca70 before the Phase 12/13 merges), and a Radix tab reacts only to its React handlers. The tabs are URL
// state (`?tab=`), so each one is also a submit button of its own hidden GET form: before hydration a click loads
// `/play?tab=<tab>` (the server renders that tab); after it, the form's submit is cancelled and Radix switches in place.
import { useRef } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TAB_LABELS } from "./hub-copy";
import { HUB_TABS, type HubTab } from "./hub-state";

export type TabInput = "click" | "key";

/** The hidden GET form each tab submits before hydration. */
const tabFormId = (t: HubTab) => `hub-tab-form-${t}`;

export function HubTabs({
  tab,
  onTab,
  disabled,
  children,
}: {
  tab: HubTab;
  onTab: (tab: HubTab, input: TabInput) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  // Radix reports only the value: the input is the last pointer or key event on the list.
  const input = useRef<TabInput>("click");
  return (
    <Tabs variant="segmented" value={tab} onValueChange={(v) => onTab(v as HubTab, input.current)} className="hub-tabs">
      <TabsList
        fit="fill"
        aria-label="Opponent"
        data-testid="hub-tabs"
        onKeyDownCapture={() => {
          input.current = "key";
        }}
        onPointerDownCapture={() => {
          input.current = "click";
        }}
      >
        {HUB_TABS.map((t) => (
          <TabsTrigger key={t} value={t} disabled={disabled} type="submit" form={tabFormId(t)} data-testid={`hub-tab-${t}`}>
            {TAB_LABELS[t]}
          </TabsTrigger>
        ))}
      </TabsList>
      {HUB_TABS.map((t) => (
        <form key={t} id={tabFormId(t)} action="/play" method="get" hidden onSubmit={(e) => e.preventDefault()}>
          <input type="hidden" name="tab" value={t} />
        </form>
      ))}
      <TabsContent value={tab} className="hub-panel" data-testid={`hub-panel-${tab}`}>
        {children}
      </TabsContent>
    </Tabs>
  );
}

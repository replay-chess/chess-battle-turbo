"use client";
// The hub's four tabs (phase-09 plan §4.1; board V3PlayHub `role=tablist` segmented): the kit's segmented Tabs, filled.
// ←/→ move between tabs (Radix roving focus, automatic activation); `1`–`4` are the page keys (useHubKeys). The
// panel is the caller's child, rendered for the active tab only.
import { useRef } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TAB_LABELS } from "./hub-copy";
import { HUB_TABS, type HubTab } from "./hub-state";

export type TabInput = "click" | "key";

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
          <TabsTrigger key={t} value={t} disabled={disabled} data-testid={`hub-tab-${t}`}>
            {TAB_LABELS[t]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={tab} className="hub-panel" data-testid={`hub-panel-${tab}`}>
        {children}
      </TabsContent>
    </Tabs>
  );
}

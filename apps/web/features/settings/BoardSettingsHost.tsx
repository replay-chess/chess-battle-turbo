"use client";
// Mounts the in-game Board settings sheet (phase-10 plan §4.19) while the URL says `?modal=board-settings` and
// `account-v3` is on; the sheet's code loads on demand (next/dynamic), so a game page without it pays nothing.
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { useFlag } from "@/lib/flags/client";
import { BOARD_SETTINGS_MODAL } from "./board-sheet-url";

const BoardSettingsSheet = dynamic(() => import("./BoardSettingsSheet").then((m) => m.BoardSettingsSheet), { ssr: false });

export function BoardSettingsHost() {
  const on = useFlag("account-v3");
  const params = useSearchParams();
  if (!on || params?.get("modal") !== BOARD_SETTINGS_MODAL) return null;
  return <BoardSettingsSheet />;
}

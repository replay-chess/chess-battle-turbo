// fix-r13 item 4e: the legacy tournament room's tab title ("<name> · Tournament").
export function legacyTournamentTitle(name: string | null | undefined): string {
  const n = name?.trim();
  return n ? `${n.slice(0, 80)} · Tournament` : "Tournament";
}

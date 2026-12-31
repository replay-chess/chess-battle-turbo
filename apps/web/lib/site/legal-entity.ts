// The legal entity named in the footer line "♟ ReplayChess · 2026 · <entity>" (phase-11 plan §4.0 footer, Q5; boards'
// "[COMPANY NAME] · [YEAR]"). Owner-authored: nobody but the owner may write it, so it is null until the owner sets the
// registered name here (one place; no env variable, so a static page needs no rebuild switch).
//
// While it is null the footer simply leaves the entity out. It used to draw the <OwnerContent slot="company-name">
// placeholder, which outside production builds printed the literal "[Legal entity name]" on every public page of dev
// (staging pass 8-9-11 m1).
export const LEGAL_ENTITY_NAME: string | null = null;

/** The footer's bottom line: "♟ ReplayChess · 2026", plus " · <entity>" once the owner has set it. */
export function footerLegalLine(year: number, entity: string | null = LEGAL_ENTITY_NAME): string {
  const name = entity?.trim();
  return name ? `♟ ReplayChess · ${year} · ${name}` : `♟ ReplayChess · ${year}`;
}

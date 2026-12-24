// Copies the website's help and legal texts into data/content.json, with every address and outside link replaced.
// Run it by hand (`pnpm copy-content`) when the texts change. The build reads only the copy, so a new sentence on the
// website never makes the fixtures stale.
import { writeFileSync } from "node:fs";
import type { HelpData, HelpPlatform } from "@repo/contracts/http/help";
import { LEGAL_CONTENT_IDS, type LegalContent, type LegalContentId } from "@repo/contracts/http/legal";

// Names in variables: these modules belong to apps/web and are checked there.
const HELP = "../../../apps/web/content/help-platform";
const LEGAL = "../../../apps/web/content/legal/api";
const { helpFor } = (await import(HELP)) as { helpFor: (p: HelpPlatform) => HelpData };
const { legalContentFor } = (await import(LEGAL)) as { legalContentFor: (id: LegalContentId, q: { audience: "app" | "web"; platform?: "ios" | "android" }) => LegalContent };

const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g, "help@example.com").replace(/https?:\/\/[^\s"\\)]+/g, "https://www.example.com/").replace(/(?:www\.)?playchess\.tech/g, "replaychess.example.com")) as T;

const platforms = ["ios", "android"] as const;
const content = {
  help: Object.fromEntries((["web", ...platforms] as const).map((p) => [p, clean(helpFor(p))])),
  legal: Object.fromEntries(platforms.map((p) => [p, Object.fromEntries(LEGAL_CONTENT_IDS.map((id) => [id, clean(legalContentFor(id, { audience: "app", platform: p }))]))])),
};
const file = new URL("../data/content.json", import.meta.url);
writeFileSync(file, `${JSON.stringify(content, null, 1)}\n`);
console.log(`data/content.json: ${LEGAL_CONTENT_IDS.length} legal documents, help for ${platforms.length + 1} platforms`);

// Third-party licences, `/licenses` (phase-11 plan D24, S10 "Licences content", feasibility LIC-2, LIC-5). P9's
// WEB/THIRD_PARTY.md is not in this base (interface check §2), so this file is the list for now; the cross-phase note
// in the WP-B hand-back reconciles the two after the merge. Every fact comes from the repository:
// - the engine: public/workers/sf18-1a3515d5bd9d/SOURCE.txt and COPYING (P2): Stockfish 18 through Stockfish.js
//   18.0.5, GPL-3.0, the source tag, the NNUE net, and the written offer of source;
// - open data: the Lichess puzzle database (P5 shards), the Lichess game data used by the analysis fixtures, the
//   Lichess `chess-openings` book (public/openings/*.tsv) — all CC0 (packages/chess-analysis NOTICE.md, CLEANROOM.md);
// - software: the app's runtime packages that reach the browser, with the licence each package declares
//   (content/legal/licenses.test.ts reads node_modules and fails on a mismatch or a missing package);
// - fonts: Geist, Geist Mono and Instrument Serif (SIL Open Font License 1.1);
// - sounds and piece images: no source is recorded in the repository, so they are listed as unknown and must be
//   replaced or documented before launch (LIC-5, owner action); the move-quality icons are the owner's own work.
//
// The apps ship other things, so an app's reader (./reader.ts) gets another list (docs/native R6, R13): Chal instead of
// Stockfish, with its notice (packages/native-engine/LICENSE), the new sounds (packages/native-design/sounds/README.md)
// and the Lucide icons. The packages inside an app's build change with its version, so each app adds that list, with
// the licence texts, itself. The origin of the piece images is the owner's statement to make (compliance C6): a
// placeholder until then, which shows nothing.
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { inApp, type LegalReader } from "./reader";
import type { LegalDoc, LegalSection } from "./types";

export const ENGINE_FOLDER = "/workers/sf18-1a3515d5bd9d";
export const STOCKFISH = {
  name: "Stockfish 18",
  port: "Stockfish.js 18.0.5 (WebAssembly, lite single-threaded)",
  licence: "GPL-3.0",
  sourceTag: "https://github.com/nmrugg/stockfish.js/tree/v18.0.5",
  upstream: "https://github.com/official-stockfish/Stockfish",
  release: "https://github.com/nmrugg/stockfish.js/releases/tag/v18.0.5",
  net: "nn-9067e33176e8.nnue",
  netUrl: "https://tests.stockfishchess.org/nns?network_name=nn-9067e33176e8",
  copying: `${ENGINE_FOLDER}/COPYING`,
  source: `${ENGINE_FOLDER}/SOURCE.txt`,
} as const;

/** Runtime packages that ship code to the browser, with the licence their package.json declares (null: none stated). */
export const BROWSER_PACKAGES: readonly { name: string; licence: string | null }[] = [
  { name: "next", licence: "MIT" },
  { name: "react", licence: "MIT" },
  { name: "react-dom", licence: "MIT" },
  { name: "@clerk/nextjs", licence: "MIT" },
  { name: "@tanstack/react-query", licence: "MIT" },
  { name: "@tanstack/react-virtual", licence: "MIT" },
  { name: "zustand", licence: "MIT" },
  { name: "radix-ui", licence: "MIT" },
  { name: "@radix-ui/react-label", licence: "MIT" },
  { name: "@radix-ui/react-slot", licence: "MIT" },
  { name: "cmdk", licence: "MIT" },
  { name: "sonner", licence: "MIT" },
  { name: "next-themes", licence: "MIT" },
  { name: "motion", licence: "MIT" },
  { name: "lucide-react", licence: "ISC" },
  { name: "class-variance-authority", licence: "Apache-2.0" },
  { name: "clsx", licence: "MIT" },
  { name: "tailwind-merge", licence: "MIT" },
  { name: "chess.js", licence: "BSD-2-Clause" },
  { name: "socket.io-client", licence: "MIT" },
  { name: "idb-keyval", licence: "Apache-2.0" },
  { name: "qrcode.react", licence: "ISC" },
  { name: "@mdx-js/react", licence: "MIT" },
  { name: "posthog-js", licence: "(Apache-2.0 AND MIT)" },
  { name: "@sentry/nextjs", licence: "MIT" },
  { name: "@vercel/analytics", licence: "MPL-2.0" },
  { name: "@vercel/speed-insights", licence: "Apache-2.0" },
  { name: "botid", licence: null },
  { name: "workbox-core", licence: "MIT" },
  { name: "workbox-expiration", licence: "MIT" },
  { name: "workbox-routing", licence: "MIT" },
  { name: "workbox-strategies", licence: "MIT" },
];

/** Media in public/ whose source is not recorded in the repository (LIC-5: replace or document before launch). */
export const UNKNOWN_SOURCE_MEDIA: readonly { what: string; files: string }[] = [
  { what: "Game sounds", files: "public/sounds/*.webm (move, capture, castle, check, promote, premove, illegal, notify, game start and end, ten seconds)" },
  { what: "Chess piece images", files: "public/chess-icons/*.png" },
];

const MAIL = { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` };

/** The text of packages/native-engine/LICENSE (legal.test.ts compares them): the MIT licence asks for it in every copy. */
export const CHAL_NOTICE: readonly string[] = [
  "MIT License. Copyright (c) 2026 Naman Thanki.",
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:',
  "The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.',
];
export const CHAL_SOURCE = "https://github.com/namanthanki/chal";

const WEB_ENGINE: LegalSection = {
  id: "chess-engine",
  title: "Chess engine",
  blocks: [
    {
      kind: "p",
      children: [
        `ReplayChess analyses positions in your browser with ${STOCKFISH.name}, through ${STOCKFISH.port}, unmodified. It is licensed under the GNU General Public License version 3 (${STOCKFISH.licence}) and runs as a separate program in a Web Worker.`,
      ],
    },
    {
      kind: "list",
      items: [
        ["Source code (tag v18.0.5): ", { text: STOCKFISH.sourceTag, href: STOCKFISH.sourceTag }],
        ["Release files: ", { text: STOCKFISH.release, href: STOCKFISH.release }],
        ["Stockfish: ", { text: STOCKFISH.upstream, href: STOCKFISH.upstream }],
        ["Neural network: ", { text: STOCKFISH.net, href: STOCKFISH.netUrl }],
        ["Licence text: ", { text: "COPYING", href: STOCKFISH.copying }, " · build notes: ", { text: "SOURCE.txt", href: STOCKFISH.source }],
      ],
    },
    {
      kind: "p",
      children: [
        "Written offer: the complete corresponding source code is available at the links above. For at least three years after we last distribute these files, anyone may also ask us for a copy of it by writing to ",
        MAIL,
        "; we will provide it for no more than our cost of physically performing the distribution.",
      ],
    },
  ],
};

const APP_ENGINE: LegalSection = {
  id: "chess-engine",
  title: "Chess engine",
  blocks: [
    {
      kind: "p",
      children: ["The bots, hints and practice in the apps run on a modified version of Chal 2.0.0, a chess engine by Naman Thanki: ", { text: CHAL_SOURCE, href: CHAL_SOURCE }, "."],
    },
    ...CHAL_NOTICE.map((text) => ({ kind: "p" as const, children: [text] })),
    { kind: "p", children: [`Reviews are analysed on our servers with ${STOCKFISH.name}, which is not part of the apps.`] },
  ],
};

const OPEN_DATA: LegalSection = {
  id: "open-data",
  title: "Open data",
  blocks: [
    {
      kind: "list",
      items: [
        ["Puzzles from the ", { text: "Lichess open database", href: "https://database.lichess.org/" }, " (CC0)."],
        ["Opening names and lines from the Lichess ", { text: "chess-openings", href: "https://github.com/lichess-org/chess-openings" }, " dataset (CC0)."],
        ["Lichess game data used to check our analysis (CC0)."],
      ],
    },
    { kind: "p", children: ["CC0 needs no credit; we give it anyway, with thanks to Lichess."] },
  ],
};

const WEB_SOFTWARE: LegalSection = {
  id: "software",
  title: "Software",
  blocks: [
    { kind: "p", children: ["Open-source packages whose code runs in your browser, with the licence each one declares:"] },
    {
      kind: "table",
      caption: "Open-source packages",
      head: ["Package", "Licence"],
      rows: BROWSER_PACKAGES.map((p) => [p.name, p.licence ?? "Not stated by the package"]),
    },
  ],
};

const FONTS: LegalSection = {
  id: "fonts",
  title: "Fonts",
  blocks: [
    {
      kind: "list",
      items: [
        ["Geist and Geist Mono, SIL Open Font License 1.1."],
        ["Instrument Serif, SIL Open Font License 1.1."],
      ],
    },
  ],
};

const APP_ICONS: LegalSection = {
  id: "icons",
  title: "Icons",
  blocks: [{ kind: "p", children: ["Icons from ", { text: "Lucide", href: "https://lucide.dev/license" }, ", ISC License."] }],
};

const WEB_MEDIA: LegalSection = {
  id: "sounds-and-pieces",
  title: "Sounds and pieces",
  blocks: [
    { kind: "p", children: ["The move-quality icons on the board are our own work."] },
    { kind: "p", children: ["We have no recorded source or licence yet for:"] },
    {
      kind: "table",
      caption: "Media without a recorded source",
      head: ["Media", "Files", "Source"],
      rows: UNKNOWN_SOURCE_MEDIA.map((m) => [m.what, m.files, "Unknown: replaced or documented before launch"]),
    },
  ],
};

const APP_MEDIA: LegalSection = {
  id: "sounds-and-pieces",
  title: "Sounds and pieces",
  blocks: [
    { kind: "p", children: ["The sounds and the move-quality icons on the board are our own work."] },
    { kind: "owner", slot: "legal-clause", note: "Who made the chess piece images, when and with what" },
  ],
};

const CONTACT: LegalSection = {
  id: "contact",
  title: "Contact",
  blocks: [{ kind: "p", children: ["Licence questions or a request for source code: ", MAIL, "."] }],
};

export function licensesFor(reader: LegalReader): LegalDoc {
  return {
    id: "licenses",
    title: "Third-Party Licences",
    label: "Licences",
    href: "/licenses",
    description: "The chess engine, open data, software, fonts and media ReplayChess uses, and their licences.",
    sections: inApp(reader)
      ? [APP_ENGINE, OPEN_DATA, FONTS, APP_ICONS, APP_MEDIA, CONTACT]
      : [WEB_ENGINE, OPEN_DATA, WEB_SOFTWARE, FONTS, WEB_MEDIA, CONTACT],
  };
}

export const LICENSES: LegalDoc = licensesFor("web");

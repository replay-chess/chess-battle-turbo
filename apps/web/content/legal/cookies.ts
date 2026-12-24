// Cookie Policy (phase-11 plan S10: "the table generated from lib/consent/cookie-inventory.ts" and a "Cookie settings"
// button; D6, D7). The tables are the inventory itself (WP-G's list, which the withdraw path and its test also read),
// so the page can never list a cookie the code does not set or miss one it does. The consent wording holds only where
// the consent bar exists (NEXT_PUBLIC_CONSENT_BAR); a build without it describes what that build does instead.
//
// An app's reader (./reader.ts) is told that the page is about the website and where the app's own choice is; the
// sentence about the hosted checkout is the website's (docs/native R28).
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { COOKIE_INVENTORY, type InventoryEntry } from "@/lib/consent/cookie-inventory";
import { CONSENT_BAR } from "@/lib/p11/switches";
import { inApp, type LegalReader } from "./reader";
import type { Block, LegalDoc } from "./types";

const MAIL = { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` };

const KIND_LABEL: Record<InventoryEntry["kind"], string> = {
  cookie: "Cookie",
  localStorage: "Local storage",
  sessionStorage: "Session storage",
};

function inventoryTable(caption: string, entries: readonly InventoryEntry[]): Block {
  return {
    kind: "table",
    caption,
    head: ["Name", "Type", "Set by", "Purpose", "Kept for"],
    rows: entries.map((e) => [e.name, KIND_LABEL[e.kind], e.provider, e.purpose, e.lifetime]),
  };
}

const essential = COOKIE_INVENTORY.filter((e) => e.category === "essential");
const optional = COOKIE_INVENTORY.filter((e) => e.category === "analytics" || e.category === "replay" || e.category === "marketing");

export function cookiesFor(reader: LegalReader): LegalDoc {
  const app = inApp(reader);
  return {
    id: "cookies",
    title: "Cookie Policy",
    label: "Cookies",
    href: "/cookies",
    description: "The cookies and browser storage ReplayChess uses, which ones need your consent, and how to change your choice.",
    sections: [
      {
        id: "what-cookies-are",
        title: "What cookies are",
        blocks: [
          ...(app
            ? ([{ kind: "p", children: ["This page is about our website, playchess.tech. In the apps you allow or stop analytics in Settings · Privacy."] }] satisfies Block[])
            : []),
          {
            kind: "p",
            children: [
              "Cookies are small files a website stores in your browser. Local and session storage do the same job inside the browser. This page lists every one ReplayChess uses.",
            ],
          },
        ],
      },
      {
        id: "cookies-we-use",
        title: "Cookies we use",
        blocks: [
          { kind: "p", children: ["These are needed for the site to work (signing in, remembering your choices) and are always on:"] },
          inventoryTable("Essential cookies and storage", essential),
          // The hosted checkout is the provider's page on its own domain: its cookies are not ours to list, only to mention.
          ...(app
            ? []
            : ([
                {
                  kind: "p",
                  children: [
                    `Checkout happens on a page hosted by ${BILLING_PROVIDER_INFO.displayName}, our payment provider. That page may set its own cookies there to prevent fraud, under ${BILLING_PROVIDER_INFO.displayName}'s policy; they are not set on playchess.tech.`,
                  ],
                },
              ] satisfies Block[])),
        ],
      },
      {
        id: "analytics",
        title: "Analytics",
        blocks: [
          {
            kind: "p",
            children: [
              CONSENT_BAR
                ? "These are set only after you allow them, and deleted when you switch them off. Nothing in them holds your name or email."
                : "These measure how the site is used. Nothing in them holds your name or email; your browser's settings can block them.",
            ],
          },
          inventoryTable(CONSENT_BAR ? "Cookies and storage that need your consent" : "Analytics cookies and storage", optional),
        ],
      },
      {
        id: "your-choices",
        title: "Your choices",
        blocks: [
          ...(!CONSENT_BAR
            ? []
            : app
              ? ([{ kind: "p", children: ["Nothing optional runs on the website until you choose. You can change your choice there at any time with Cookie settings, at the end of its pages."] }] satisfies Block[])
              : ([
                  { kind: "p", children: ["Nothing optional runs until you choose. You can change your choice at any time:"] },
                  { kind: "cookie-settings" },
                ] satisfies Block[])),
          {
            kind: "p",
            children: [
              CONSENT_BAR
                ? "You can also delete cookies in your browser's settings; the site then asks again."
                : "You can delete or block cookies in your browser's settings.",
            ],
          },
        ],
      },
      {
        id: "contact",
        title: "Contact",
        blocks: [{ kind: "p", children: ["Questions about cookies: ", MAIL, "."] }],
      },
    ],
  };
}

export const COOKIES: LegalDoc = cookiesFor("web");

import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };
// `/join/<segment>` whose layout found neither a challenge code nor a legacy game link (phase-09 plan §4.5
// `unavailable`): a layout's notFound() is caught by its PARENT segment's boundary, so this one renders the segment's own
// "This Game Doesn't Exist" card with HTTP 404 (verify-1 UI #2: the site-wide "Off the Board" page showed instead).
export { default } from "./[code]/not-found";

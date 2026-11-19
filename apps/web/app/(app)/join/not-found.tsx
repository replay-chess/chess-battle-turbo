// `/join/<segment>` whose layout found neither a challenge code nor a legacy game link (phase-09 plan §4.5
// `unavailable`): a layout's notFound() is caught by its PARENT segment's boundary, so this one renders the segment's own
// "This Game Doesn't Exist" card with HTTP 404 (verify-1 UI #2: the site-wide "Off the Board" page showed instead).
export { default } from "./[code]/not-found";

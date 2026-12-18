// `/t/[slug]/join` while the server renders (phase-12 plan §4.2 `loading`: a card skeleton): the room's skeleton. Its own
// file because a loading.tsx wraps every nested segment, so the room's lives in the `(room)` route group
// (app/loading-boundaries.test.ts). The join page never redirects, so a streamed skeleton is safe here.
export { default } from "../(room)/loading";

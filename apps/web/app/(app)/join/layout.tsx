// The `join/` segment's own layout: it gives `join/not-found.tsx` a boundary around `[code]`'s layout, so a
// `/join/<segment>` that is neither a code nor a game link (notFound() in `[code]/layout.tsx`, before loading.tsx
// streams: HTTP 404) renders "This Game Doesn't Exist" instead of the site-wide 404 (verify-1 UI #2).
export default function JoinLayout({ children }: { children: React.ReactNode }) {
  return children;
}

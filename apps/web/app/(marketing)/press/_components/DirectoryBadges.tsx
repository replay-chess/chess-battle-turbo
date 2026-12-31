// Directory badges for the v3 press page (phase-11 plan §4.0: the badges move off the footer into a "More"
// destination; §13.2 WP-B "press/_components/DirectoryBadges.tsx (moved, lazy images)"). Server component, no JS.
//
// The entries are today's list (app/components/DirectoryBadges.tsx, the pre-v3 footer carousel, which stays until the
// post-flip cleanup, interface check R0.2): each one is load-bearing for a live directory listing, so the hrefs and
// srcs are used verbatim, as plain <a>/<img> (their verifiers substring-match them; no next/link, no nofollow). The
// images are third-party and load lazily (`loading="lazy"`), in a static wrapping row instead of the moving track.
import { DIRECTORY_BADGES, DIRECTORY_TEXT_LINKS } from "@/app/components/DirectoryBadges";

export function DirectoryBadges() {
  if (DIRECTORY_BADGES.length + DIRECTORY_TEXT_LINKS.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap items-center gap-x-6 gap-y-3 p-0" data-testid="directory-badges">
      {DIRECTORY_BADGES.map((badge) => (
        <li key={badge.href} className="flex items-center">
          {/* eslint-disable-next-line react/jsx-no-target-blank -- keep the referrer: directories verify badge clicks by it */}
          <a href={badge.href} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center opacity-80 hover:opacity-100">
            {/* eslint-disable-next-line @next/next/no-img-element -- third-party hosted badge, must stay a plain <img> */}
            <img src={badge.src} alt={badge.alt} width={badge.width} height={badge.height} loading="lazy" decoding="async" className={`${badge.className ?? "h-7"} w-auto`} />
          </a>
        </li>
      ))}
      {DIRECTORY_TEXT_LINKS.map((link) => (
        <li key={link.href}>
          {/* eslint-disable-next-line react/jsx-no-target-blank -- keep the referrer: directories verify clicks by it */}
          <a href={link.href} title={link.title} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-ui text-cb-text-secondary underline decoration-current/25 underline-offset-3">
            {link.label}
          </a>
        </li>
      ))}
    </ul>
  );
}

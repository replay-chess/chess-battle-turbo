// The guest profile's social card (phase-10 plan §4.3 SEO): 1200×630 with the avatar (or the initials disc), the
// display name, the handle and the headline rating. Built from the same `getPublicPlayer` loader as the page (tag
// `player:{usernameKey}`, 60 s), so it is purged with the page on a profile edit, visibility or username change and
// deletion. A private profile shows name and rating only (the limited projection); an unknown handle the plain card.
import { ImageResponse } from "next/og";
import { usernameKeyOf, USERNAME_RE } from "@repo/contracts/http/profile.rules";
import { getPublicPlayer } from "@/lib/data/players";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { OG_DOMAIN, OG_HEIGHT, OG_WIDTH, OG_WORDMARK, PAPER } from "@/lib/og/theme";
import { prisma } from "@/lib/prisma";

export const revalidate = 60;
export const size = { width: OG_WIDTH, height: OG_HEIGHT };
export const contentType = "image/png";
export const alt = "A ReplayChess player";

export default async function ProfileImage({ params }: { params: Promise<{ username: string }> }) {
  const raw = decodeURIComponent((await params).username).replace(/^@/, "");
  const ok = USERNAME_RE.test(raw) && (await getFlags(null))["account-v3"];
  const result = ok ? await getPublicPlayer(rawDb(prisma), usernameKeyOf(raw), new Date()) : null;
  const p = result && result.kind === "found" ? result.body.player : null;
  const name = p?.displayName ?? OG_WORDMARK;
  const handle = p ? `@${p.username}` : OG_DOMAIN;
  const rating = p?.headline ? `${p.headline.label} ${p.headline.rating}` : "";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          gap: "56px",
          padding: "80px",
          backgroundColor: PAPER.bg,
          color: PAPER.ink,
          fontFamily: "sans-serif",
        }}
      >
        {p?.avatarUrl ? (
          <img src={p.avatarUrl} width={240} height={240} alt="" style={{ borderRadius: 9999, objectFit: "cover" }} />
        ) : (
          <div
            style={{
              width: 240,
              height: 240,
              borderRadius: 9999,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: PAPER.accent,
              color: PAPER.surface,
              fontSize: 96,
            }}
          >
            {p?.initials ?? "RC"}
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 }}>
          <div style={{ fontSize: 72, lineHeight: 1.05 }}>{name}</div>
          <div style={{ fontSize: 36, color: PAPER.soft }}>{handle}</div>
          {rating ? <div style={{ fontSize: 40 }}>{rating}</div> : null}
          <div style={{ fontSize: 28, color: PAPER.soft, marginTop: 24 }}>{`${OG_WORDMARK} · ${OG_DOMAIN}`}</div>
        </div>
      </div>
    ),
    size,
  );
}

// /dev/ui/account/profile?state= (phase-10 plan §4.1-§4.4, §4.0 "Demo routes"): the real profile, guest profile and
// profile edit components on fixture DTOs (features/profile/fixtures.ts), for the board states real data cannot reach
// on demand (online with a spectatable game, the upload and save phases). Every state is also reached from Postgres
// rows in the @p10 profile specs. `stress=1`: the 24-character display name and five-digit counts; `tab=` picks the tab.
import { GuestProfile } from "@/features/profile/GuestProfile";
import { PlayerNotFound } from "@/features/profile/PlayerNotFound";
import { ProfileScreen } from "@/features/profile/ProfileScreen";
import { ProfileSkeleton } from "@/features/profile/ProfileSkeleton";
import { countryOptions } from "@/features/profile-edit/form";
import {
  DEMO_GAMES,
  DEMO_MILESTONES,
  DEMO_STATS,
  demoMyProfile,
  demoPublic,
  demoViewer,
} from "@/features/profile/fixtures";
import { ProfileEditScreen } from "@/features/profile-edit/ProfileEditScreen";
import type { ProfileTab } from "@/features/profile/model";
import type { AccountScreenDemo } from "./index";

const boards = [
  "V4Profile",
  "V4ProfileGames",
  "V4ProfileStats",
  "V4ProfileOther",
  "V4ProfileOtherGuest",
  "V4ProfilePrivate",
  "V4ProfileEdit",
] as const;

const TABS = ["overview", "games", "stats", "milestones"] as const;
/** The country names as the server makes them (the edit screen's list; regression: profile-edit-country-hydration). */
const COUNTRIES = countryOptions();

function tabParam(
  params: Readonly<Record<string, string | undefined>>,
): ProfileTab {
  const t = params.tab;
  return (TABS as readonly string[]).includes(t ?? "")
    ? (t as ProfileTab)
    : "overview";
}

const demoData = {
  games: DEMO_GAMES,
  stats: DEMO_STATS,
  milestones: DEMO_MILESTONES,
};

export const profile: AccountScreenDemo = {
  key: "profile",
  title: "Profile",
  boards,
  states: [
    "default",
    "loading",
    "new_user",
    "not_linked",
    "public",
    "online",
    "private",
    "not_found",
    "guest_public",
    "guest_private",
    "edit",
    "edit_dirty",
    "edit_invalid",
    "edit_uploading",
    "edit_upload_error",
    "edit_saving",
    "edit_saved",
    "edit_error",
  ],
  owner: "WP1",
  built: true,
  // Each state renders in a viewport-high frame: the stand-in for the app shell's locked content area (the screens'
  // roots carry data-rc-lock and fill their parent; their panels scroll inside), as the Settings demo does.
  render: (state, opts) => (
    <div className="h-dvh">{renderState(state, opts)}</div>
  ),
};

function renderState(
  state: string,
  {
    stress,
    params,
  }: { stress: boolean; params: Readonly<Record<string, string | undefined>> },
) {
  const tab = tabParam(params);
  const own = (body: ReturnType<typeof demoPublic>) => (
    <ProfileScreen
      mode="own"
      username={body.player.username}
      ownBody={body}
      initialTab={tab}
      initialPool="blitz"
      initialFilter={{}}
      ownArchive
      member
      demo={demoData}
    />
  );
  const other = (
    body: ReturnType<typeof demoPublic>,
    viewer: ReturnType<typeof demoViewer>,
    online: boolean,
  ) => (
    <ProfileScreen
      mode="other"
      username={body.player.username}
      publicBody={body}
      viewer={viewer}
      initialTab={tab}
      initialPool="blitz"
      initialFilter={{}}
      ownArchive={false}
      member
      demo={{
        ...demoData,
        presence: online
          ? {
              online: true,
              activity: {
                kind: "game",
                gameRef: DEMO_GAMES[0]!.ref,
                label: "Blitz 5+3",
                spectatable: true,
              },
            }
          : { online: false, activity: null },
      }}
    />
  );
  switch (state) {
    case "loading":
      return <ProfileSkeleton />;
    case "new_user":
      return own(demoPublic({ own: true, newUser: true, stress }));
    case "not_linked":
      return own(demoPublic({ own: true, notLinked: true, stress }));
    case "public":
      return other(demoPublic({ stress }), demoViewer(), false);
    case "online":
      return other(demoPublic({ stress }), demoViewer(), true);
    case "private":
      return other(
        demoPublic({ stress, privateAccess: true }),
        demoViewer({ limited: true }),
        false,
      );
    case "not_found":
      return <PlayerNotFound scope="member" handle="martin_kk" />;
    case "guest_public":
      return <GuestProfile body={demoPublic({ stress })} />;
    case "guest_private":
      return (
        <GuestProfile body={demoPublic({ stress, privateAccess: true })} />
      );
    case "edit":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile()}
          claim={false}
          demoState="default"
        />
      );
    case "edit_dirty":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile()}
          claim={false}
          demoState="dirty"
        />
      );
    case "edit_invalid":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile({
            displayName: "Al",
            bio: "Find me on https://example.com",
          })}
          claim={false}
          demoState="invalid"
        />
      );
    case "edit_uploading":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile()}
          claim={false}
          demoState="uploading"
        />
      );
    case "edit_upload_error":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile()}
          claim={false}
          demoState="upload_error"
        />
      );
    case "edit_saving":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile()}
          claim={false}
          demoState="saving"
        />
      );
    case "edit_saved":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile()}
          claim={false}
          demoState="saved"
        />
      );
    case "edit_error":
      return (
        <ProfileEditScreen
          countries={COUNTRIES}
          initial={demoMyProfile()}
          claim={false}
          demoState="error"
        />
      );
    default:
      return own(demoPublic({ own: true, stress }));
  }
}

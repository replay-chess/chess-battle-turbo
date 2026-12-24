// A6 · GET /api/system/notice (phase-11 plan §7.1 A6, §7.3 A6, D10; owner WP-F). Public and CDN-cached (public-static
// s-maxage 30 + swr 60, tag `system-notice`), outside the middleware matcher's Clerk step (route class api_no_clerk):
// no cookie, no viewer, no limiter, 0 statements (getOps() memo). Read by open `(app)` tabs, the static /maintenance
// page and the socket server once at boot (it restores `currentNotice` after a restart). Exempt from the maintenance
// gate itself (lib/api/maintenance.ts). `clients` = the native app versions served (docs/native R10).
import { systemNoticeEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { getClientVersions } from "@/lib/system/client-versions";
import { getNotice } from "@/lib/system/notice.server";

export const dynamic = "force-dynamic";

export const GET = route(systemNoticeEndpoints.notice, async () => ({ notice: await getNotice(), clients: await getClientVersions() }));

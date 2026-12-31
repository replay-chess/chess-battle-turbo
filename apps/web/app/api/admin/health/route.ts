// ADM-11 `GET /api/admin/health` (phase-12 plan §7.3, §8.9): the socket server and the analysis worker, called in
// parallel with ADMIN_HEALTH_TIMEOUT_MS each, memoised 15 s per instance; a timeout is `unknown`, never an error.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { getAdminHealth } from "@/lib/data/admin/health";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...adminEndpoints.health, gate: adminV3Gate }, async () => getAdminHealth());

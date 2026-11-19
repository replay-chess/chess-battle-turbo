// ESLint for the domain use cases (phase-09 plan §8): the shared base config. Every public entry (src/<area>/index.ts)
// starts with `import "server-only"` (Next resolves it; tsx tests import the area's modules directly, never the entry,
// or stub it as apps/web/test/helpers/billing-world.ts does). `pnpm --filter @repo/domain lint` runs with --max-warnings 0.
import { config } from "@repo/eslint-config/base";

export default [...config, { ignores: ["node_modules/**"] }];

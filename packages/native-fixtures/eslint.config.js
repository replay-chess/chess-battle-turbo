import { config } from "@repo/eslint-config/base";

export default [
  ...config,
  { ignores: ["node_modules/**"] },
  {
    rules: {
      // "game:opera" and the like are seeds for made-up refs (util.ts refOf), not socket rooms.
      "replay/no-room-literal": "off",
    },
  },
  {
    // Run by hand, never by turbo.
    files: ["scripts/**"],
    rules: { "turbo/no-undeclared-env-vars": "off" },
  },
];

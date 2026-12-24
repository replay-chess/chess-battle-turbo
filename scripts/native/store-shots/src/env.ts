// Paths and the two borrowed packages (sharp, Playwright's headless Chromium).
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

export const HERE = path.resolve(import.meta.dirname, "..");
export const REPO = path.resolve(HERE, "../../..");
const DEPS = process.env.STORE_SHOTS_DEPS_ROOT ?? REPO;
const webRequire = createRequire(path.join(DEPS, "apps/web/package.json"));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const sharp: any = webRequire("sharp");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const { chromium }: any = webRequire("@playwright/test");

export const BUILD = path.join(os.homedir(), ".config/replay-chess/build/native");
export const HOME = path.join(BUILD, "store-shots");
export const ART = process.env.STORE_ART_OUT ?? path.join(HOME, "art");
export const FONTS = path.join(REPO, "packages/native-design/fonts");
export const REF = path.join(BUILD, "ref");

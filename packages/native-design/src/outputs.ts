/** Every file the build writes, in memory. Paths are relative to the repository. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findAssets, loadSounds, under, type Found } from "./assets";
import { badgePictures } from "./badges";
import { brandAsset, brandPictures, loadBrand, SPLASH } from "./brand";
import { XML_HEADER } from "./emit/common";
import { previewCss } from "./emit/css";
import * as kt from "./emit/kotlin";
import * as swift from "./emit/swift";
import { loadFonts } from "./fonts";
import { iconAssets, loadIconMap } from "./icons";
import { ANDROID, IOS, IOS_LAUNCH, KOTLIN_PACKAGE, REPO, ROOT } from "./paths";
import { pictureToSvg, pictureToVectorDrawable, toTemplateSvg, toVectorDrawable } from "./svg";
import { loadTokens } from "./tokens";

export type Outputs = Map<string, string | Buffer>;

const KOTLIN = `${ANDROID}/kotlin/${KOTLIN_PACKAGE.replaceAll(".", "/")}/generated`;
const RES = `${ANDROID}/res`;
const PREVIEW = "packages/native-design/preview/tokens.css";

/**
 * Folders the build owns: a file there that the build no longer writes is deleted. `match` limits the ownership in
 * folders that are shared with the app.
 */
const RAW = Object.values(loadSounds().sounds).flatMap((s) => s.files.map(under)).join("|");
const OWNED: { dir: string; match?: RegExp }[] = [
  { dir: `${IOS}/Generated` },
  ...["Fonts", "Licences", "Sounds", "Assets.xcassets"].map((d) => ({ dir: `${IOS}/Resources/${d}` })),
  { dir: IOS_LAUNCH },
  { dir: KOTLIN },
  { dir: RES, match: new RegExp(`/(drawable[\\w-]*/(rc_ic|piece|badge|brand|art)_|raw/((${RAW})\\.ogg$|licence_)|font/(geist|instrument_serif)_|values(-night)?/rc_colors\\.xml$)`) },
];

export function buildOutputs(): { outputs: Outputs; found: Found; icons: number } {
  const tokens = loadTokens();
  const map = loadIconMap();
  const fonts = loadFonts();
  const found = findAssets();
  const icons = iconAssets(map);
  const brand = loadBrand();

  const out: Outputs = new Map();
  const put = (file: string, data: string | Buffer) => {
    if (out.has(file)) throw new Error(`two sources for ${file}`);
    out.set(file, data);
  };
  const copy = (from: string, to: string) => put(to, readFileSync(path.join(ROOT, from)));

  // Swift
  const gen = (name: string, text: string) => put(`${IOS}/Generated/${name}.swift`, text);
  gen("RCColor", swift.swiftColor(tokens));
  gen("RCType", swift.swiftType(tokens, fonts));
  gen("RCMetrics", swift.swiftMetrics(tokens));
  gen("RCMotion", swift.swiftMotion(tokens));
  gen("RCBoardTokens", swift.swiftBoard(tokens));
  gen("RCIcon", swift.swiftIcon(map));
  gen("RCAssets", swift.swiftAssets(found));
  gen("RCBrand", swift.swiftBrand(brand));

  // Kotlin
  const ktFile = (name: string, text: string) => put(`${KOTLIN}/${name}.kt`, text);
  ktFile("RcColors", kt.kotlinColors(tokens));
  ktFile("RcTypography", kt.kotlinTypography(tokens, fonts));
  ktFile("RcMetrics", kt.kotlinMetrics(tokens));
  ktFile("RcMotion", kt.kotlinMotion(tokens));
  ktFile("RcBoardTokens", kt.kotlinBoard(tokens));
  ktFile("RcIcon", kt.kotlinIcon(map));
  ktFile("RcAssets", kt.kotlinAssets(found));
  ktFile("RcBrand", kt.kotlinBrand(brand));
  put(`${RES}/values/rc_colors.xml`, kt.androidColors(tokens, false));
  put(`${RES}/values-night/rc_colors.xml`, kt.androidColors(tokens, true));

  // Icons
  const catalog = `${IOS}/Resources/Assets.xcassets`;
  put(`${catalog}/Contents.json`, swift.catalogRoot);
  for (const { name, icon } of icons) {
    put(`${catalog}/${name}.imageset/${name}.svg`, toTemplateSvg(icon, XML_HEADER));
    put(`${catalog}/${name}.imageset/Contents.json`, swift.iconSet(name));
    put(`${RES}/drawable/${name}.xml`, toVectorDrawable(icon, XML_HEADER));
  }

  // The owner's badges
  for (const { name, picture } of badgePictures(tokens)) {
    put(`${catalog}/${name}.imageset/${name}.svg`, pictureToSvg(picture, XML_HEADER));
    put(`${catalog}/${name}.imageset/Contents.json`, swift.badgeSet(name));
    put(`${RES}/drawable/${name}.xml`, pictureToVectorDrawable(picture, XML_HEADER));
  }

  // The logo. The launch screens are drawn by the system before the app runs, so they have files of their own: on iOS in
  // the app's catalogue, on Android with the empty edge that a splash icon needs.
  for (const { mark, name, theme, picture } of brandPictures(brand)) {
    put(`${catalog}/${brandAsset(mark)}.imageset/${name}.svg`, pictureToSvg(picture, XML_HEADER));
    if (theme !== "dark") put(`${catalog}/${brandAsset(mark)}.imageset/Contents.json`, swift.brandSet(brandAsset(mark), theme !== undefined));
    put(`${RES}/drawable/${name}.xml`, pictureToVectorDrawable(picture, XML_HEADER));
    if (mark === "full" && theme) {
      put(`${IOS_LAUNCH}/LaunchMark_${theme}.svg`, pictureToSvg(picture, XML_HEADER, brand.launch.size));
      put(`${RES}/drawable${theme === "dark" ? "-night" : ""}/brand_splash.xml`, pictureToVectorDrawable(picture, XML_HEADER, { dp: SPLASH.circle, canvas: SPLASH.canvas / brand.launch.size }));
    }
  }
  put(`${IOS_LAUNCH}/Contents.json`, swift.launchSet("LaunchMark"));

  // Fonts and licences. File names are unique because SwiftPM puts all resources in one folder.
  for (const face of Object.values(fonts.families).flatMap((f) => f.faces)) {
    copy(`fonts/${face.file}`, `${IOS}/Resources/Fonts/${face.file}`);
    copy(`fonts/${face.file}`, `${RES}/font/${face.android}.ttf`);
  }
  for (const [from, ios, android] of [
    ["fonts/OFL-Geist.txt", "Licence-Geist.txt", "licence_geist.txt"],
    ["fonts/OFL-InstrumentSerif.txt", "Licence-InstrumentSerif.txt", "licence_instrument_serif.txt"],
    ["icons/lucide/LICENSE", "Licence-Lucide.txt", "licence_lucide.txt"],
  ] as const) {
    copy(from, `${IOS}/Resources/Licences/${ios}`);
    copy(from, `${RES}/raw/${android}`);
  }

  // Pictures, sounds and pieces, when they are there
  for (const { from, to } of found.copies.piece) {
    const name = to.replace(".png", "");
    copy(from, `${catalog}/${name}.imageset/${to}`);
    put(`${catalog}/${name}.imageset/Contents.json`, swift.pieceSet(name));
    copy(from, `${RES}/drawable-nodpi/${to}`);
  }
  for (const id of found.art.ios) put(`${catalog}/art_${under(id)}.imageset/Contents.json`, swift.artSet(id));
  for (const c of found.copies.artIos) copy(c.from, `${catalog}/art_${under(c.id)}.imageset/${c.to}`);
  for (const c of found.copies.artAndroid) copy(c.from, `${RES}/drawable-${c.density}/${c.to}`);
  for (const c of found.copies.soundIos) copy(c.from, `${IOS}/Resources/Sounds/${c.to}`);
  for (const c of found.copies.soundAndroid) copy(c.from, `${RES}/raw/${c.to}`);

  put(PREVIEW, previewCss(tokens, fonts));
  return { outputs: out, found, icons: icons.length };
}

export type Difference = { file: string; kind: "missing" | "changed" | "stale" };

/** What differs between the outputs and the files on disk. */
export function compare(outputs: Outputs, repo = REPO): Difference[] {
  const diff: Difference[] = [];
  for (const [file, data] of outputs) {
    const at = path.join(repo, file);
    if (!existsSync(at)) diff.push({ file, kind: "missing" });
    else if (!readFileSync(at).equals(Buffer.from(data))) diff.push({ file, kind: "changed" });
  }
  for (const { dir, match } of OWNED) {
    const at = path.join(repo, dir);
    if (!existsSync(at)) continue;
    for (const e of readdirSync(at, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || e.name === ".DS_Store") continue;
      const file = path.relative(repo, path.join(e.parentPath, e.name)).split(path.sep).join("/");
      if (!outputs.has(file) && (!match || match.test(file))) diff.push({ file, kind: "stale" });
    }
  }
  return diff;
}

/**
 * Brings the files on disk up to date and says how many changed. Stale files go first and the rest is compared again:
 * on a Mac "piece_wK" and "piece_wk" are the same folder, so a file written before the clean-up would be deleted by it.
 */
export function write(outputs: Outputs, repo = REPO): number {
  const stale = compare(outputs, repo).filter((d) => d.kind === "stale");
  for (const { file } of stale) {
    const at = path.join(repo, file);
    rmSync(at, { force: true });
    if (existsSync(path.dirname(at)) && readdirSync(path.dirname(at)).length === 0) rmdirSync(path.dirname(at));
  }
  const rest = compare(outputs, repo);
  for (const { file } of rest) {
    const at = path.join(repo, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, outputs.get(file)!);
  }
  return stale.length + rest.length;
}

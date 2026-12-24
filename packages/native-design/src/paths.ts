import path from "node:path";
import { fileURLToPath } from "node:url";

/** packages/native-design */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The repository. */
export const REPO = path.resolve(ROOT, "../..");
export const IOS = "apps/ios/Packages/ReplayKit/Sources/RCDesign";
/** The picture of the launch screen has to be in the app itself, not in a package. */
export const IOS_LAUNCH = "apps/ios/ReplayChess/Resources/Assets.xcassets/LaunchMark.imageset";
export const ANDROID = "apps/android/core/designsystem/src/main";
export const KOTLIN_PACKAGE = "tech.playchess.replaychess.core.designsystem";

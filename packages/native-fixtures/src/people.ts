// Everybody in the fixtures is invented. `avatar` is the name of an image in the app bundle, or null (initials).
import { refOf } from "./util";

export type Person = { ref: string; username: string; name: string; rapid: number; blitz: number; bullet: number; avatar: string | null };

/** The scheme that says "an image in the app bundle", because some fields of the contract want a URL. */
export const bundled = (name: string): string => `fixture://images/${name}`;

const person = (username: string, rapid: number, blitz: number, bullet: number, avatar: string | null = null, name = username): Person => ({
  ref: refOf(`user:${username}`),
  username,
  name,
  rapid,
  blitz,
  bullet,
  avatar: avatar ? bundled(avatar) : null,
});

export const ME = person("knightowl_88", 1246, 1118, 968, "avatar-knightowl");
export const EMAIL = "knightowl_88@example.com";

export const PEOPLE = {
  tal: person("tal_fan_77", 1231, 1174, 1020, "avatar-tal"),
  vera: person("vera_b", 1287, 1206, 1101, "avatar-vera"),
  martin: person("martin_k", 1198, 1142, 1067),
  lucena: person("lucena_now", 1422, 1391, 1240, "avatar-lucena"),
  hyper: person("hypermodern_g", 1305, 1258, 1190),
  opposite: person("opposite_sq", 1164, 1097, 990),
  enjoyer: person("e4_enjoyer", 1212, 1185, 1133),
  bishop: person("bishop_pair_bob", 1340, 1277, 1204, "avatar-bishop"),
  pawn: person("pawnstorm22", 1149, 1088, 1012),
  rider: person("knightrider_ro", 1271, 1223, 1150),
  wannabe: person("gm_wannabe", 1388, 1330, 1265),
  quiet: person("quiet_move_ana", 1255, 1161, 1044),
  rook: person("rook_lift_lu", 1183, 1124, 1031),
  zug: person("zugzwang_zoe", 1316, 1240, 1112, "avatar-zoe"),
} as const;

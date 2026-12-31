// @repo/domain/tournaments (phase-12 plan §8): the arena rules, once, for the web routes, the socket server and the
// seed. These modules are pure (no Prisma, no env, no I/O), so unlike the other domain entries this one carries no
// `import "server-only"`: the socket server (plain Node) imports it. `invite` uses node:crypto, so client components
// import the pure rules by module path (`@repo/domain/tournaments/phase`, `/slot`, `/ranking`, `/scoring`, `/limits`),
// never this entry. The DB-backed parts (join, pairing, lifecycle, standings, DTOs) are P12-C2's files.
export * from "./scoring";
export * from "./ranking";
export * from "./phase";
export * from "./slot";
export * from "./invite";
export * from "./limits";

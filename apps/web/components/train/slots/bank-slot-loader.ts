/**
 * The bank line's chunk, as one `import()` call site. The P5 stub (`GameOverBankSlotLazy`) loads through it, and a page
 * that must show the card offline (P8's legend game, `ResultPreload`) warms the very chunks the stub asks for: a second
 * `import()` of the same module elsewhere becomes a separate chunk group, whose file the stub then fetches only at the
 * end of the game and fails offline (ChunkLoadError → the game's error page).
 *
 * A module of its own, without the stub's stylesheet, so plain-node consumers (the local game controller's unit tests
 * import `legend-slots`) never load a `.css` file.
 */
export const loadBankSlot = () => import("./GameOverBankSlot");

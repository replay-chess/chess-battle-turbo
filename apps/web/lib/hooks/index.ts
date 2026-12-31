/**
 * Custom hooks barrel export
 */

export { useRequireAuth } from './useRequireAuth';
export type { UseRequireAuthReturn } from './useRequireAuth';

export { useRequireSubscription } from './useRequireSubscription';
export type { UseRequireSubscriptionReturn } from './useRequireSubscription';

export { useChessSound } from './useChessSound';

// The legacy install hook, kept for the NEXT_PUBLIC_PWA_V3 off branch (legacy Navbar, useAccountActions). PWA_V3 builds
// use lib/pwa/usePwaInstall.ts instead (phase-11 WP-H); this export goes in the post-flip cleanup (interface check R0.2).
export { usePWAInstall } from './usePWAInstall';

export { useAnalysisBoard } from './useAnalysisBoard';
export type { PieceInfo, BoardState, DivergenceInfo } from './useAnalysisBoard';

export { usePlayFromPosition } from './usePlayFromPosition';


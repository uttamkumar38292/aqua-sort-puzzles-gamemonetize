import type { AdResult, PauseHooks, PlatformAdapter } from './types';

/**
 * Generic Web / self-hosted HTML5 portal adapter.
 * Safe no-op for platform ads and lifecycle events; never grants fake rewards.
 */
export function createGenericAdapter(): PlatformAdapter {
  let gameplayActive = false;
  let pauseHooks: PauseHooks = {};

  const unavailable: AdResult = {
    ok: false,
    rewarded: false,
    reason: 'sdk_unavailable',
  };

  return {
    id: 'web',
    init: async () => false,
    isReady: () => false,
    isAdInProgress: () => false,
    isGameplayActive: () => gameplayActive,
    setPauseHooks: (hooks: PauseHooks) => {
      pauseHooks = hooks;
      void pauseHooks;
    },
    loadingStart: () => {},
    loadingStop: () => {},
    gameplayStart: () => {
      gameplayActive = true;
    },
    gameplayStop: () => {
      gameplayActive = false;
    },
    happyTime: () => {},
    showMidgameAd: async () => unavailable,
    showRewardedAd: async () => unavailable,
  };
}

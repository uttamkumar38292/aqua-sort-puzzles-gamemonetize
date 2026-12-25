import type { AdRequestOptions, AdResult, PauseHooks, PlatformAdapter } from './types';

interface PokiSDKGlobal {
  init?: () => Promise<void>;
  gameLoadingStart?: () => void;
  gameLoadingFinished?: () => void;
  gameplayStart?: () => void;
  gameplayStop?: () => void;
  happyTime?: (intensity?: number) => void;
  commercialBreak?: (onStart?: () => void) => Promise<void>;
  rewardedBreak?: (onStart?: () => void) => Promise<boolean>;
}

declare global {
  interface Window {
    PokiSDK?: PokiSDKGlobal;
  }
}

const DEFAULT_MIDGAME_COOLDOWN_MS = 50_000;
const DEFAULT_AD_TIMEOUT_MS = 65_000;

function getPokiSDK(): PokiSDKGlobal | null {
  if (typeof window === 'undefined') return null;
  return window.PokiSDK && typeof window.PokiSDK.init === 'function' ? window.PokiSDK : null;
}

/**
 * Safe Poki SDK adapter stub/hook placeholder.
 * Does NOT inject a live Poki script, preventing conflicts with CrazyGames builds.
 * When `VITE_TARGET_PLATFORM=poki` and the Poki SDK script is included, all hooks wire cleanly.
 */
export function createPokiAdapter(): PlatformAdapter {
  let initPromise: Promise<boolean> | null = null;
  let ready = false;
  let gameplayActive = false;
  let adInProgress = false;
  let lastMidgameAt = 0;
  let pauseHooks: PauseHooks = {};

  const init = (): Promise<boolean> => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const sdk = getPokiSDK();
      if (!sdk) {
        ready = false;
        return false;
      }
      try {
        await sdk.init?.();
        ready = true;
        return true;
      } catch {
        ready = false;
        return false;
      }
    })();
    return initPromise;
  };

  const runBreak = async (
    kind: 'midgame' | 'rewarded',
    options: AdRequestOptions = {}
  ): Promise<AdResult> => {
    if (adInProgress) return { ok: false, rewarded: false, reason: 'busy' };

    if (kind === 'midgame') {
      const minLevels = options.minLevelsBetweenMidgame ?? 0;
      if (
        minLevels > 0 &&
        typeof options.levelsCompletedSinceLastAd === 'number' &&
        options.levelsCompletedSinceLastAd < minLevels
      ) {
        return { ok: false, rewarded: false, reason: 'cooldown' };
      }
      const minGap = options.minIntervalMs ?? DEFAULT_MIDGAME_COOLDOWN_MS;
      if (minGap > 0 && lastMidgameAt > 0 && Date.now() - lastMidgameAt < minGap) {
        return { ok: false, rewarded: false, reason: 'cooldown' };
      }
    }

    const sdk = getPokiSDK();
    if (!ready || !sdk) {
      return { ok: false, rewarded: false, reason: 'sdk_unavailable' };
    }

    const pauseFn = options.onPause ?? pauseHooks.onPause;
    const resumeFn = options.onResume ?? pauseHooks.onResume;
    const wasActive = gameplayActive;
    let settled = false;
    let paused = false;
    let timer: number | null = null;

    const pauseOnce = () => {
      if (paused) return;
      paused = true;
      if (wasActive) gameplayStop();
      try {
        pauseFn?.();
      } catch {
        // Ignore hook errors
      }
    };

    const resumeOnce = () => {
      if (!paused) return;
      paused = false;
      try {
        resumeFn?.();
      } catch {
        // Ignore hook errors
      }
      if (wasActive) gameplayStart();
    };

    adInProgress = true;

    return new Promise<AdResult>((resolve) => {
      const finish = (result: AdResult) => {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        adInProgress = false;
        if (kind === 'midgame' && result.ok) {
          lastMidgameAt = Date.now();
        }
        resumeOnce();
        resolve(result);
      };

      const timeoutMs = options.totalTimeoutMs ?? DEFAULT_AD_TIMEOUT_MS;
      timer = window.setTimeout(() => {
        finish({ ok: false, rewarded: false, reason: 'timeout' });
      }, timeoutMs);

      try {
        if (kind === 'midgame' && typeof sdk.commercialBreak === 'function') {
          sdk.commercialBreak(pauseOnce).then(
            () => finish({ ok: true, rewarded: false, reason: 'finished' }),
            () => finish({ ok: false, rewarded: false, reason: 'error' })
          );
        } else if (kind === 'rewarded' && typeof sdk.rewardedBreak === 'function') {
          sdk.rewardedBreak(pauseOnce).then(
            (granted) =>
              finish({
                ok: Boolean(granted),
                rewarded: Boolean(granted),
                reason: granted ? 'finished' : 'error',
              }),
            () => finish({ ok: false, rewarded: false, reason: 'error' })
          );
        } else {
          finish({ ok: false, rewarded: false, reason: 'sdk_unavailable' });
        }
      } catch {
        finish({ ok: false, rewarded: false, reason: 'error' });
      }
    });
  };

  const gameplayStart = (): void => {
    if (gameplayActive) return;
    gameplayActive = true;
    if (!ready) return;
    try {
      getPokiSDK()?.gameplayStart?.();
    } catch {
      // Ignore
    }
  };

  const gameplayStop = (): void => {
    if (!gameplayActive) return;
    gameplayActive = false;
    if (!ready) return;
    try {
      getPokiSDK()?.gameplayStop?.();
    } catch {
      // Ignore
    }
  };

  return {
    id: 'poki',
    init,
    isReady: () => ready && getPokiSDK() !== null,
    isAdInProgress: () => adInProgress,
    isGameplayActive: () => gameplayActive,
    setPauseHooks: (hooks: PauseHooks) => {
      pauseHooks = hooks;
    },
    loadingStart: () => {
      try {
        getPokiSDK()?.gameLoadingStart?.();
      } catch {
        // Ignore
      }
    },
    loadingStop: () => {
      try {
        getPokiSDK()?.gameLoadingFinished?.();
      } catch {
        // Ignore
      }
    },
    gameplayStart,
    gameplayStop,
    happyTime: () => {
      try {
        getPokiSDK()?.happyTime?.(0.6);
      } catch {
        // Ignore
      }
    },
    showMidgameAd: async (options?: AdRequestOptions) => {
      if (!ready) await init();
      return runBreak('midgame', options);
    },
    showRewardedAd: async (options?: AdRequestOptions) => {
      if (!ready) await init();
      return runBreak('rewarded', options);
    },
  };
}

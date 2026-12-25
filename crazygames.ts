import type {
  AdError,
  AdRequestOptions,
  AdResult,
  AdType,
  PauseHooks,
  PlatformAdapter,
} from './types';

export interface CrazyGamesAdCallbacks {
  adStarted?: () => void;
  adFinished?: () => void;
  adError?: (error?: AdError) => void;
}

export interface CrazyGamesSDK {
  init: () => Promise<void>;
  environment?: 'crazygames' | 'local' | 'disabled' | string;
  game?: {
    gameplayStart?: () => void;
    gameplayStop?: () => void;
    loadingStart?: () => void;
    loadingStop?: () => void;
    happytime?: () => void;
  };
  ad?: {
    requestAd: (type: AdType, callbacks: CrazyGamesAdCallbacks) => void;
  };
}

declare global {
  interface Window {
    CrazyGames?: {
      SDK?: CrazyGamesSDK;
    };
  }
}

const DEFAULT_START_TIMEOUT_MS = 20_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 65_000;
const DEFAULT_MIDGAME_COOLDOWN_MS = 50_000;

const ALLOWED_HOST_RE = /(\.|^)(crazygames|1001juegos|speelspelletjes)\./i;
const ALLOWED_REFERRER_RE = /^https?:\/\/([^/]*\.)?(crazygames|1001juegos|speelspelletjes)\./i;

function isAllowedCrazyGamesHost(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const hostname = window.location.hostname || '';
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
      return true;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get('useLocalSdk') === 'true') {
      return true;
    }
    if (ALLOWED_HOST_RE.test(hostname)) {
      return true;
    }
    if (document.referrer && ALLOWED_REFERRER_RE.test(document.referrer)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function getSDK(): CrazyGamesSDK | null {
  if (typeof window === 'undefined') return null;
  const sdk = window.CrazyGames?.SDK;
  if (!sdk || typeof sdk.init !== 'function') return null;
  if (sdk.environment === 'disabled') return null;
  return sdk;
}

function safeSdkCall(fn: () => unknown): void {
  try {
    const result = fn();
    if (result && typeof (result as Promise<unknown>).catch === 'function') {
      (result as Promise<unknown>).catch(() => {
        // Suppress sdkDisabled / host-level rejections safely
      });
    }
  } catch {
    // Safe fallback outside CrazyGames host
  }
}

export function createCrazyGamesAdapter(): PlatformAdapter {
  let initPromise: Promise<boolean> | null = null;
  let sdkReady = false;
  let gameplayActive = false;
  let loadingActive = false;
  let adInProgress = false;
  let lastMidgameAt = 0;
  let defaultPauseHooks: PauseHooks = {};

  const isReady = (): boolean => sdkReady && getSDK() !== null;

  const init = (): Promise<boolean> => {
    if (initPromise) return initPromise;

    initPromise = (async () => {
      if (!isAllowedCrazyGamesHost()) {
        sdkReady = false;
        return false;
      }

      const sdk = getSDK();
      if (!sdk) {
        sdkReady = false;
        return false;
      }

      try {
        await sdk.init();
        if (sdk.environment === 'disabled') {
          sdkReady = false;
          return false;
        }
        sdkReady = true;
        return true;
      } catch {
        sdkReady = false;
        return false;
      }
    })();

    return initPromise;
  };

  const loadingStart = (): void => {
    if (loadingActive) return;
    loadingActive = true;
    if (!isReady()) return;
    safeSdkCall(() => getSDK()?.game?.loadingStart?.());
  };

  const loadingStop = (): void => {
    if (!loadingActive) return;
    loadingActive = false;
    if (!isReady()) return;
    safeSdkCall(() => getSDK()?.game?.loadingStop?.());
  };

  const gameplayStart = (): void => {
    if (gameplayActive) return;
    gameplayActive = true;
    if (!isReady()) return;
    safeSdkCall(() => getSDK()?.game?.gameplayStart?.());
  };

  const gameplayStop = (): void => {
    if (!gameplayActive) return;
    gameplayActive = false;
    if (!isReady()) return;
    safeSdkCall(() => getSDK()?.game?.gameplayStop?.());
  };

  const happyTime = (): void => {
    if (!isReady()) return;
    safeSdkCall(() => getSDK()?.game?.happytime?.());
  };

  const requestAdSafe = (type: AdType, options: AdRequestOptions = {}): Promise<AdResult> => {
    return new Promise<AdResult>((resolve) => {
      if (adInProgress) {
        resolve({ ok: false, rewarded: false, reason: 'busy' });
        return;
      }

      if (type === 'midgame') {
        const minLevels = options.minLevelsBetweenMidgame ?? 0;
        if (
          minLevels > 0 &&
          typeof options.levelsCompletedSinceLastAd === 'number' &&
          options.levelsCompletedSinceLastAd < minLevels
        ) {
          resolve({ ok: false, rewarded: false, reason: 'cooldown' });
          return;
        }

        const minInterval = options.minIntervalMs ?? DEFAULT_MIDGAME_COOLDOWN_MS;
        if (minInterval > 0 && lastMidgameAt > 0 && Date.now() - lastMidgameAt < minInterval) {
          resolve({ ok: false, rewarded: false, reason: 'cooldown' });
          return;
        }
      }

      const sdk = getSDK();
      if (!sdkReady || !sdk?.ad || typeof sdk.ad.requestAd !== 'function') {
        resolve({ ok: false, rewarded: false, reason: 'sdk_unavailable' });
        return;
      }

      const pauseFn = options.onPause ?? defaultPauseHooks.onPause;
      const resumeFn = options.onResume ?? defaultPauseHooks.onResume;
      const wasGameplayActive = gameplayActive;

      let settled = false;
      let pausedByAd = false;
      let startTimer: number | null = null;
      let totalTimer: number | null = null;

      const clearTimers = () => {
        if (startTimer !== null) {
          window.clearTimeout(startTimer);
          startTimer = null;
        }
        if (totalTimer !== null) {
          window.clearTimeout(totalTimer);
          totalTimer = null;
        }
      };

      const pauseGame = () => {
        if (pausedByAd) return;
        pausedByAd = true;
        if (wasGameplayActive) gameplayStop();
        try {
          pauseFn?.();
        } catch {
          // Ignore pause hook errors
        }
      };

      const resumeGame = () => {
        if (!pausedByAd) return;
        pausedByAd = false;
        try {
          resumeFn?.();
        } catch {
          // Ignore resume hook errors
        }
        if (wasGameplayActive) gameplayStart();
      };

      const finalize = (result: AdResult) => {
        if (settled) return;
        settled = true;
        clearTimers();
        adInProgress = false;
        if (type === 'midgame' && (result.ok || result.reason === 'finished')) {
          lastMidgameAt = Date.now();
        }
        resumeGame();
        resolve(result);
      };

      adInProgress = true;

      const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
      const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;

      startTimer = window.setTimeout(() => {
        finalize({ ok: false, rewarded: false, reason: 'timeout' });
      }, startTimeoutMs);

      try {
        sdk.ad.requestAd(type, {
          adStarted: () => {
            if (settled) return;
            if (startTimer !== null) {
              window.clearTimeout(startTimer);
              startTimer = null;
            }
            totalTimer = window.setTimeout(() => {
              finalize({ ok: false, rewarded: false, reason: 'timeout' });
            }, totalTimeoutMs);
            pauseGame();
          },
          adFinished: () => {
            finalize({
              ok: true,
              rewarded: type === 'rewarded',
              reason: 'finished',
            });
          },
          adError: (error?: AdError) => {
            finalize({
              ok: false,
              rewarded: false,
              reason: error?.code || 'error',
              error,
            });
          },
        });
      } catch (err) {
        finalize({
          ok: false,
          rewarded: false,
          reason: 'error',
          error: { message: err instanceof Error ? err.message : String(err) },
        });
      }
    });
  };

  return {
    id: 'crazygames',
    init,
    isReady,
    isAdInProgress: () => adInProgress,
    isGameplayActive: () => gameplayActive,
    setPauseHooks: (hooks: PauseHooks) => {
      defaultPauseHooks = hooks;
    },
    loadingStart,
    loadingStop,
    gameplayStart,
    gameplayStop,
    happyTime,
    showMidgameAd: async (options?: AdRequestOptions) => {
      if (!sdkReady) await init();
      return requestAdSafe('midgame', options);
    },
    showRewardedAd: async (options?: AdRequestOptions) => {
      if (!sdkReady) await init();
      return requestAdSafe('rewarded', options);
    },
  };
}

import type { AdRequestOptions, AdResult, PauseHooks, PlatformAdapter } from './types';

export interface GameMonetizeEvent {
  name?:
    | 'SDK_READY'
    | 'SDK_GAME_PAUSE'
    | 'SDK_GAME_START'
    | 'SDK_REWARDED_GRANTED'
    | 'SDK_REWARDED_SKIPPED'
    | 'SDK_REWARDED_WATCH_COMPLETE'
    | 'SDK_NO_AD'
    | 'SDK_AD_ERROR'
    | string;
  [key: string]: unknown;
}

export interface GameMonetizeSDKOptions {
  gameId: string;
  onEvent?: (event: GameMonetizeEvent) => void;
}

export interface GameMonetizeSDK {
  showBanner?: () => unknown;
  showRewarded?: () => unknown;
}

declare global {
  interface Window {
    SDK_OPTIONS?: GameMonetizeSDKOptions;
    sdk?: GameMonetizeSDK;
    __gmEventHandler?: (event: GameMonetizeEvent) => void;
  }
}

export const GAMEMONETIZE_GAME_ID = '7p7cworm8g0uq7owo7yuem9kjlnzrva0';
export const GAMEMONETIZE_GAME_ID_PLACEHOLDER = 'YOUR_GAMEMONETIZE_GAME_ID';

const DEFAULT_MIDGAME_COOLDOWN_MS = 50_000;
const DEFAULT_START_TIMEOUT_MS = 20_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 65_000;

function getGmSdk(): GameMonetizeSDK | null {
  if (typeof window === 'undefined') return null;
  const sdk = window.sdk;
  return sdk && (typeof sdk.showBanner === 'function' || typeof sdk.showRewarded === 'function')
    ? sdk
    : null;
}

function isPlaceholderGameId(): boolean {
  if (typeof window === 'undefined') return true;
  const id = (window.SDK_OPTIONS?.gameId || '').trim();
  return !id || id === GAMEMONETIZE_GAME_ID_PLACEHOLDER;
}

function isPromiseLike<T = unknown>(val: unknown): val is PromiseLike<T> {
  return Boolean(val && typeof (val as PromiseLike<T>).then === 'function');
}

function isRewardGrantedValue(val: unknown): boolean {
  if (val === true) return true;
  if (val && typeof val === 'object' && (val as { rewarded?: unknown }).rewarded === true) {
    return true;
  }
  return false;
}

/**
 * GameMonetize HTML5 SDK adapter.
 * Handles SDK_READY, SDK_GAME_PAUSE, SDK_GAME_START, SDK_REWARDED_GRANTED,
 * guarded `sdk.showBanner()` with cooldown, and click-only `sdk.showRewarded()`
 * with strict reward verification, double-callback protection, and timeout guards.
 */
export function createGameMonetizeAdapter(): PlatformAdapter {
  let initPromise: Promise<boolean> | null = null;
  let sdkReady = false;
  let gameplayActive = false;
  let loadingActive = false;
  let adInProgress = false;
  let pausedBySdk = false;
  let lastMidgameAt = 0;
  let pauseHooks: PauseHooks = {};
  let activeAdEventHandler: ((eventName: string) => void) | null = null;

  const pauseOnce = () => {
    if (pausedBySdk) return;
    pausedBySdk = true;
    try {
      pauseHooks.onPause?.();
    } catch {
      // Ignore pause hook errors
    }
  };

  const resumeOnce = () => {
    if (!pausedBySdk) return;
    pausedBySdk = false;
    try {
      pauseHooks.onResume?.();
    } catch {
      // Ignore resume hook errors
    }
  };

  const handleGmEvent = (event?: GameMonetizeEvent) => {
    const name = event?.name;
    if (!name) return;

    switch (name) {
      case 'SDK_READY':
        sdkReady = true;
        break;
      case 'SDK_GAME_PAUSE':
        pauseOnce();
        activeAdEventHandler?.(name);
        break;
      case 'SDK_GAME_START':
        resumeOnce();
        activeAdEventHandler?.(name);
        break;
      case 'SDK_REWARDED_GRANTED':
      case 'SDK_REWARDED_SKIPPED':
      case 'SDK_REWARDED_WATCH_COMPLETE':
      case 'SDK_NO_AD':
      case 'SDK_AD_ERROR':
        activeAdEventHandler?.(name);
        break;
      default:
        break;
    }
  };

  const bindEventBridge = () => {
    if (typeof window === 'undefined') return;
    window.__gmEventHandler = handleGmEvent;

    if (!window.SDK_OPTIONS) {
      window.SDK_OPTIONS = {
        gameId: GAMEMONETIZE_GAME_ID,
        onEvent: handleGmEvent,
      };
      return;
    }

    const prevOnEvent = window.SDK_OPTIONS.onEvent;
    if (prevOnEvent !== handleGmEvent) {
      window.SDK_OPTIONS.onEvent = (event: GameMonetizeEvent) => {
        try {
          prevOnEvent?.(event);
        } catch {
          // Ignore prior listener errors
        }
        handleGmEvent(event);
      };
    }
  };

  const isReady = (): boolean => {
    if (typeof window === 'undefined') return false;
    return (sdkReady || getGmSdk() !== null) && !isPlaceholderGameId();
  };

  const init = (): Promise<boolean> => {
    if (initPromise) return initPromise;

    initPromise = (async () => {
      if (typeof window === 'undefined') return false;
      bindEventBridge();

      if (getGmSdk() !== null && !isPlaceholderGameId()) {
        sdkReady = true;
        return true;
      }

      if (isPlaceholderGameId()) {
        sdkReady = false;
        return false;
      }

      // Wait briefly if the async GameMonetize SDK script is still loading
      const readyNow = await new Promise<boolean>((resolve) => {
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          resolve(ok);
        };

        const checkTimer = window.setInterval(() => {
          if (sdkReady || getGmSdk() !== null) {
            window.clearInterval(checkTimer);
            window.clearTimeout(timeoutId);
            sdkReady = true;
            finish(true);
          }
        }, 120);

        const timeoutId = window.setTimeout(() => {
          window.clearInterval(checkTimer);
          finish(sdkReady || getGmSdk() !== null);
        }, 2500);
      });

      return readyNow && !isPlaceholderGameId();
    })();

    return initPromise;
  };

  const runAd = (
    kind: 'midgame' | 'rewarded',
    options: AdRequestOptions = {}
  ): Promise<AdResult> => {
    return new Promise<AdResult>((resolve) => {
      if (adInProgress) {
        resolve({ ok: false, rewarded: false, reason: 'busy' });
        return;
      }

      if (kind === 'midgame') {
        const minLevels = options.minLevelsBetweenMidgame ?? 0;
        if (
          minLevels > 0 &&
          typeof options.levelsCompletedSinceLastAd === 'number' &&
          options.levelsCompletedSinceLastAd < minLevels
        ) {
          resolve({ ok: false, rewarded: false, reason: 'cooldown' });
          return;
        }

        const minGap = options.minIntervalMs ?? DEFAULT_MIDGAME_COOLDOWN_MS;
        if (minGap > 0 && lastMidgameAt > 0 && Date.now() - lastMidgameAt < minGap) {
          resolve({ ok: false, rewarded: false, reason: 'cooldown' });
          return;
        }
      }

      const sdk = getGmSdk();
      const canCall =
        kind === 'midgame'
          ? Boolean(sdk && typeof sdk.showBanner === 'function')
          : Boolean(sdk && typeof sdk.showRewarded === 'function');

      if (!sdk || !canCall || isPlaceholderGameId()) {
        resolve({ ok: false, rewarded: false, reason: 'sdk_unavailable' });
        return;
      }

      const customPause = options.onPause;
      const customResume = options.onResume;
      const wasGameplayActive = gameplayActive;

      let settled = false;
      let rewardGranted = false;
      let sawPauseEvent = false;
      let localPaused = false;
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

      const applyPause = () => {
        if (localPaused) return;
        localPaused = true;
        if (wasGameplayActive) gameplayActive = false;
        pauseOnce();
        try {
          customPause?.();
        } catch {
          // Ignore custom pause errors
        }
      };

      const applyResume = () => {
        if (!localPaused && !pausedBySdk) return;
        localPaused = false;
        resumeOnce();
        try {
          customResume?.();
        } catch {
          // Ignore custom resume errors
        }
        if (wasGameplayActive) gameplayActive = true;
      };

      const finalize = (result: AdResult) => {
        if (settled) return;
        settled = true;
        clearTimers();
        activeAdEventHandler = null;
        adInProgress = false;
        if (kind === 'midgame' && result.ok) {
          lastMidgameAt = Date.now();
        }
        applyResume();
        resolve(result);
      };

      adInProgress = true;

      const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
      const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;

      startTimer = window.setTimeout(() => {
        finalize({ ok: false, rewarded: false, reason: 'timeout' });
      }, startTimeoutMs);

      activeAdEventHandler = (eventName: string) => {
        if (settled) return;
        if (eventName === 'SDK_GAME_PAUSE') {
          sawPauseEvent = true;
          if (startTimer !== null) {
            window.clearTimeout(startTimer);
            startTimer = null;
          }
          if (totalTimer === null) {
            totalTimer = window.setTimeout(() => {
              finalize({
                ok: false,
                rewarded: kind === 'rewarded' ? rewardGranted : false,
                reason: 'timeout',
              });
            }, totalTimeoutMs);
          }
          applyPause();
        } else if (eventName === 'SDK_REWARDED_GRANTED') {
          rewardGranted = true;
          // If the SDK already resumed or doesn't emit SDK_GAME_START after reward, finish safely
          if (!sawPauseEvent) {
            finalize({ ok: true, rewarded: true, reason: 'finished' });
          }
        } else if (eventName === 'SDK_REWARDED_SKIPPED') {
          if (kind === 'rewarded') {
            finalize({ ok: false, rewarded: false, reason: 'skipped' });
          }
        } else if (eventName === 'SDK_NO_AD') {
          finalize({ ok: false, rewarded: false, reason: 'no_ad' });
        } else if (eventName === 'SDK_AD_ERROR') {
          finalize({ ok: false, rewarded: false, reason: 'error' });
        } else if (eventName === 'SDK_GAME_START') {
          if (kind === 'rewarded') {
            finalize({
              ok: rewardGranted,
              rewarded: rewardGranted,
              reason: rewardGranted ? 'finished' : 'skipped',
            });
          } else {
            finalize({ ok: true, rewarded: false, reason: 'finished' });
          }
        }
      };

      try {
        const ret = kind === 'midgame' ? sdk.showBanner?.() : sdk.showRewarded?.();

        if (kind === 'rewarded') {
          if (isPromiseLike(ret)) {
            ret.then(
              (val) => {
                const granted = rewardGranted || isRewardGrantedValue(val);
                finalize({
                  ok: granted,
                  rewarded: granted,
                  reason: granted ? 'finished' : 'skipped',
                });
              },
              (err) => {
                finalize({
                  ok: false,
                  rewarded: false,
                  reason: 'error',
                  error: { message: err instanceof Error ? err.message : String(err) },
                });
              }
            );
          } else if (isRewardGrantedValue(ret)) {
            rewardGranted = true;
            finalize({ ok: true, rewarded: true, reason: 'finished' });
          } else if (ret === false) {
            finalize({ ok: false, rewarded: false, reason: 'skipped' });
          }
        } else if (isPromiseLike(ret)) {
          ret.then(
            () => {
              if (sawPauseEvent) return;
              finalize({ ok: true, rewarded: false, reason: 'finished' });
            },
            (err) => {
              finalize({
                ok: false,
                rewarded: false,
                reason: 'error',
                error: { message: err instanceof Error ? err.message : String(err) },
              });
            }
          );
        }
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
    id: 'gamemonetize',
    init,
    isReady,
    isAdInProgress: () => adInProgress,
    isGameplayActive: () => gameplayActive,
    setPauseHooks: (hooks: PauseHooks) => {
      pauseHooks = hooks;
      bindEventBridge();
    },
    loadingStart: () => {
      if (loadingActive) return;
      loadingActive = true;
    },
    loadingStop: () => {
      if (!loadingActive) return;
      loadingActive = false;
    },
    gameplayStart: () => {
      gameplayActive = true;
    },
    gameplayStop: () => {
      gameplayActive = false;
    },
    happyTime: () => {},
    showMidgameAd: async (options?: AdRequestOptions) => {
      if (!isReady()) await init();
      return runAd('midgame', options);
    },
    showRewardedAd: async (options?: AdRequestOptions) => {
      if (!isReady()) await init();
      return runAd('rewarded', options);
    },
  };
}

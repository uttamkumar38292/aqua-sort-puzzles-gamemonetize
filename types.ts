export type TargetPlatform = 'crazygames' | 'poki' | 'gamemonetize' | 'web';

export type AdType = 'midgame' | 'rewarded';

export interface AdError {
  code?: 'unfilled' | 'adblock' | 'other' | string;
  message?: string;
}

export interface AdResult {
  ok: boolean;
  rewarded: boolean;
  reason:
    | 'finished'
    | 'error'
    | 'timeout'
    | 'busy'
    | 'cooldown'
    | 'sdk_unavailable'
    | string;
  error?: AdError;
}

export interface PauseHooks {
  onPause?: () => void;
  onResume?: () => void;
}

export interface AdRequestOptions extends PauseHooks {
  /** Override minimum gap (ms) between consecutive midgame ads. */
  minIntervalMs?: number;
  /** Override timeout (ms) waiting for ad start before failing safely. */
  startTimeoutMs?: number;
  /** Override max total timeout (ms) after ad start so gameplay never deadlocks. */
  totalTimeoutMs?: number;
  /** Optional level-progress hint for frequency capping (e.g., show every 2-3 levels). */
  levelsCompletedSinceLastAd?: number;
  /** Minimum completed levels required before allowing a midgame ad. */
  minLevelsBetweenMidgame?: number;
}

export interface PlatformAdapter {
  readonly id: TargetPlatform;
  init: () => Promise<boolean>;
  isReady: () => boolean;
  isAdInProgress: () => boolean;
  isGameplayActive: () => boolean;
  setPauseHooks: (hooks: PauseHooks) => void;
  loadingStart: () => void;
  loadingStop: () => void;
  gameplayStart: () => void;
  gameplayStop: () => void;
  happyTime: () => void;
  showMidgameAd: (options?: AdRequestOptions) => Promise<AdResult>;
  showRewardedAd: (options?: AdRequestOptions) => Promise<AdResult>;
}

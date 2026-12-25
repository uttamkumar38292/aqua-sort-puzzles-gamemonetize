import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPlatformAdapter, type AdResult } from './platform';

export type RewardedActionType = 'hint' | 'undo' | 'extra_bottle' | 'revive';

export interface AquaSortPlatformAppProps {
  onPauseGame?: () => void;
  onResumeGame?: () => void;
  onRewardGranted?: (action: RewardedActionType) => void;
  onRewardDenied?: (action: RewardedActionType, result: AdResult) => void;
  /** Optional current puzzle level number for feedback diagnostics. */
  level?: number;
  /** Optional audio context getter so ads automatically mute/suspend Web Audio. */
  getAudioContext?: () => AudioContext | null;
}

const MIDGAME_COOLDOWN_MS = 50_000;
const MIN_LEVELS_BETWEEN_MIDGAME = 2;
const LOADING_FAILSAFE_MS = 1_500;
const FEEDBACK_STORAGE_KEY = 'aqua_sort_feedback_v1';
const FEEDBACK_TAGS = ['Fun', 'Too Hard', 'Lag/Bug', 'Ad Issue'] as const;
const DIAGNOSTIC_TAGS = new Set<string>(['Ad Issue', 'Lag/Bug']);

interface FeedbackDiagnostics {
  level: number;
  platform: string;
  audioState: string;
  sdkReady: boolean;
  adInProgress: boolean;
}

interface FeedbackEntry {
  timestamp: string;
  platform: string;
  rating: number;
  tags: string[];
  message: string;
  diagnostics?: FeedbackDiagnostics;
}

function saveFeedbackEntry(entry: FeedbackEntry): boolean {
  try {
    const raw = window.localStorage.getItem(FEEDBACK_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(parsed) ? parsed : [];
    list.unshift(entry);
    window.localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(list.slice(0, 25)));
    return true;
  } catch {
    return false;
  }
}

function formatFeedbackText(entry: FeedbackEntry): string {
  const lines = [
    'Aqua Sort Puzzles - Player Feedback',
    `Time: ${entry.timestamp}`,
    `Platform: ${entry.platform}`,
    `Rating: ${entry.rating > 0 ? `${entry.rating}/5` : 'Not selected'}`,
    `Tags: ${entry.tags.length > 0 ? entry.tags.join(', ') : 'None'}`,
  ];
  if (entry.message) {
    lines.push(`Message: ${entry.message}`);
  }
  if (entry.diagnostics) {
    const d = entry.diagnostics;
    lines.push(
      `Diagnostics: level=${d.level}, platform=${d.platform}, audio=${d.audioState}, sdkReady=${d.sdkReady}, adInProgress=${d.adInProgress}`
    );
  }
  return lines.join('\n');
}

async function copyTextSafely(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      const copied = await Promise.race<boolean>([
        navigator.clipboard.writeText(text).then(() => true).catch(() => false),
        new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 1200)),
      ]);
      if (copied) return true;
    } catch {
      // Fall through to execCommand
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export default function App({
  onPauseGame,
  onResumeGame,
  onRewardGranted,
  onRewardDenied,
  level = 1,
  getAudioContext,
}: AquaSortPlatformAppProps) {
  const platform = useMemo(() => getPlatformAdapter(), []);
  const [sdkReady, setSdkReady] = useState(false);
  const [adBusy, setAdBusy] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [fbRating, setFbRating] = useState(0);
  const [fbTags, setFbTags] = useState<string[]>([]);
  const [fbMessage, setFbMessage] = useState('');
  const [fbStatus, setFbStatus] = useState('');
  const [fbCopyText, setFbCopyText] = useState('');
  const [fbDetailsOpen, setFbDetailsOpen] = useState(false);
  const [fbSubmitting, setFbSubmitting] = useState(false);

  const actionLockRef = useRef(false);
  const pausedByAdRef = useRef(false);
  const feedbackOpenRef = useRef(false);
  const pausedMediaRef = useRef<HTMLMediaElement[]>([]);
  const levelsSinceAdRef = useRef(0);
  const loadingStoppedRef = useRef(false);

  useEffect(() => {
    feedbackOpenRef.current = feedbackOpen;
  }, [feedbackOpen]);

  const pauseAllAudioAndMedia = useCallback(() => {
    pausedByAdRef.current = true;
    // Automatically close/pause the Feedback modal when SDK_GAME_PAUSE or an ad runs
    feedbackOpenRef.current = false;
    setFeedbackOpen(false);
    setFbDetailsOpen(false);
    try {
      const ctx = getAudioContext?.();
      if (ctx && ctx.state === 'running') {
        void ctx.suspend().catch(() => {});
      }
    } catch {
      // Ignore audio suspend errors
    }

    const activeMedia: HTMLMediaElement[] = [];
    document.querySelectorAll('audio, video').forEach((node) => {
      const el = node as HTMLMediaElement;
      if (!el.paused) {
        activeMedia.push(el);
        el.muted = true;
        try {
          el.pause();
        } catch {
          // Ignore media pause errors
        }
      }
    });
    pausedMediaRef.current = activeMedia;
    onPauseGame?.();
  }, [getAudioContext, onPauseGame]);

  const resumeAllAudioAndMedia = useCallback(() => {
    pausedByAdRef.current = false;
    if (document.hidden) return;
    try {
      const ctx = getAudioContext?.();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
    } catch {
      // Ignore audio resume errors
    }

    const toResume = pausedMediaRef.current;
    pausedMediaRef.current = [];
    toResume.forEach((el) => {
      el.muted = false;
      void el.play().catch(() => {});
    });
    onResumeGame?.();
  }, [getAudioContext, onResumeGame]);

  useEffect(() => {
    let mounted = true;
    let rafId = 0;
    let failsafeTimer = 0;

    const finishLoading = () => {
      if (loadingStoppedRef.current) return;
      loadingStoppedRef.current = true;
      platform.loadingStop();
      if (mounted) setIsLoaded(true);
    };

    platform.setPauseHooks({
      onPause: pauseAllAudioAndMedia,
      onResume: resumeAllAudioAndMedia,
    });

    platform.loadingStart();

    // Prevent accidental iframe scrolling from navigation keys
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Failsafe so loading never gets stuck on slow font/network hosts
    failsafeTimer = window.setTimeout(() => {
      finishLoading();
    }, LOADING_FAILSAFE_MS);

    platform.init().then((ready) => {
      if (!mounted) return;
      setSdkReady(ready);

      const fontsReady =
        typeof document !== 'undefined' && 'fonts' in document
          ? (document as Document & { fonts: FontFaceSet }).fonts.ready.catch(() => undefined)
          : Promise.resolve();

      void fontsReady.then(() => {
        if (!mounted) return;
        rafId = window.requestAnimationFrame(() => {
          finishLoading();
          if (!document.hidden) {
            platform.gameplayStart();
          }
        });
      });
    });

    return () => {
      mounted = false;
      window.removeEventListener('keydown', onKeyDown);
      if (failsafeTimer) window.clearTimeout(failsafeTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
      platform.gameplayStop();
    };
  }, [getAudioContext, pauseAllAudioAndMedia, platform, resumeAllAudioAndMedia]);

  const handleMidgameBreak = useCallback(
    async (afterBreak?: () => void, enforceLevelCadence = true) => {
      if (
        actionLockRef.current ||
        pausedByAdRef.current ||
        feedbackOpenRef.current ||
        platform.isAdInProgress()
      ) {
        return;
      }
      actionLockRef.current = true;
      setAdBusy(true);
      try {
        platform.gameplayStop();
        const result = await platform.showMidgameAd({
          minIntervalMs: MIDGAME_COOLDOWN_MS,
          minLevelsBetweenMidgame: enforceLevelCadence ? MIN_LEVELS_BETWEEN_MIDGAME : 0,
          levelsCompletedSinceLastAd: levelsSinceAdRef.current,
        });
        if (result.ok) {
          levelsSinceAdRef.current = 0;
        }
        afterBreak?.();
        if (!document.hidden && !pausedByAdRef.current) {
          platform.gameplayStart();
        }
      } finally {
        actionLockRef.current = false;
        setAdBusy(false);
      }
    },
    [platform]
  );

  const handleLevelComplete = useCallback(
    async (afterBreak?: () => void) => {
      levelsSinceAdRef.current += 1;
      platform.happyTime();
      await handleMidgameBreak(afterBreak, true);
    },
    [handleMidgameBreak, platform]
  );

  const handleRewardedAction = useCallback(
    async (action: RewardedActionType) => {
      if (
        actionLockRef.current ||
        pausedByAdRef.current ||
        feedbackOpenRef.current ||
        platform.isAdInProgress()
      ) {
        return;
      }
      actionLockRef.current = true;
      setAdBusy(true);
      try {
        const result = await platform.showRewardedAd();
        if (result.ok && result.rewarded) {
          onRewardGranted?.(action);
        } else {
          onRewardDenied?.(action, result);
        }
      } finally {
        actionLockRef.current = false;
        setAdBusy(false);
      }
    },
    [onRewardDenied, onRewardGranted, platform]
  );

  const needsDiagnostics = fbTags.some((tag) => DIAGNOSTIC_TAGS.has(tag));

  const buildDiagnostics = useCallback((): FeedbackDiagnostics => {
    let audioState = 'uninitialized';
    try {
      const ctx = getAudioContext?.();
      if (ctx) audioState = ctx.state;
    } catch {
      audioState = 'unavailable';
    }
    return {
      level,
      platform: platform.id,
      audioState,
      sdkReady: platform.isReady(),
      adInProgress: platform.isAdInProgress(),
    };
  }, [getAudioContext, level, platform]);

  const openFeedback = () => {
    if (pausedByAdRef.current || platform.isAdInProgress()) return;
    setFbStatus('');
    setFbCopyText('');
    setFbDetailsOpen(false);
    setFeedbackOpen(true);
  };

  const toggleFeedbackTag = (tag: string) => {
    setFbTags((prev) => {
      const next = prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag];
      if (!next.some((item) => DIAGNOSTIC_TAGS.has(item))) {
        setFbDetailsOpen(false);
      }
      return next;
    });
  };

  const handleFeedbackSubmit = async () => {
    if (fbSubmitting || pausedByAdRef.current) return;
    setFbSubmitting(true);
    try {
      const trimmed = fbMessage.trim();
      const diagnostics = needsDiagnostics ? buildDiagnostics() : undefined;
      const entry: FeedbackEntry = {
        timestamp: new Date().toISOString(),
        platform: platform.id,
        rating: fbRating,
        tags: [...fbTags],
        message: trimmed,
        ...(diagnostics ? { diagnostics } : {}),
      };
      const saved = saveFeedbackEntry(entry);
      const text = formatFeedbackText(entry);
      setFbCopyText(text);
      const copied = await copyTextSafely(text);
      if (copied) {
        setFbStatus(saved ? 'Saved locally & copied!' : 'Copied! (Storage unavailable)');
      } else {
        setFbStatus(saved ? 'Saved locally! Copy from the box below.' : 'Copy your feedback from the box below.');
      }
    } finally {
      setFbSubmitting(false);
    }
  };

  const handleManualCopy = async () => {
    if (!fbCopyText) return;
    const copied = await copyTextSafely(fbCopyText);
    setFbStatus(copied ? 'Copied to clipboard!' : 'Please select and copy the text below.');
  };

  return (
    <div
      className="fixed inset-0 flex h-[100dvh] w-full flex-col items-center justify-center overflow-hidden overscroll-none bg-[#060e1c] p-4 text-slate-100"
      data-platform={platform.id}
      data-platform-ready={sdkReady ? 'true' : 'false'}
      data-platform-loaded={isLoaded ? 'true' : 'false'}
      data-ad-busy={adBusy ? 'true' : 'false'}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-700/60 bg-slate-900/80 p-5 text-center shadow-xl">
        <h1 className="text-xl font-bold tracking-tight text-sky-300">Aqua Sort Puzzles</h1>
        <p className="mt-1 text-xs text-slate-400">
          {sdkReady
            ? `${platform.id.toUpperCase()} Adapter Ready`
            : `${platform.id.toUpperCase()} Preview / Safe Mode`}
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={adBusy}
            onClick={() => void handleRewardedAction('hint')}
            className="rounded-xl bg-sky-500/20 px-3 py-2 text-xs font-semibold text-sky-200 disabled:opacity-50"
          >
            Hint (Ad)
          </button>
          <button
            type="button"
            disabled={adBusy}
            onClick={() => void handleRewardedAction('undo')}
            className="rounded-xl bg-sky-500/20 px-3 py-2 text-xs font-semibold text-sky-200 disabled:opacity-50"
          >
            Undo (Ad)
          </button>
          <button
            type="button"
            disabled={adBusy}
            onClick={() => void handleRewardedAction('extra_bottle')}
            className="rounded-xl bg-emerald-500/20 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50"
          >
            +1 Bottle (Ad)
          </button>
          <button
            type="button"
            disabled={adBusy}
            onClick={() => void handleRewardedAction('revive')}
            className="rounded-xl bg-amber-500/20 px-3 py-2 text-xs font-semibold text-amber-200 disabled:opacity-50"
          >
            Revive (Ad)
          </button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={adBusy}
            onClick={() => void handleLevelComplete()}
            className="rounded-xl bg-emerald-600/25 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-50"
          >
            Level Complete
          </button>
          <button
            type="button"
            disabled={adBusy}
            onClick={() => void handleMidgameBreak(undefined, false)}
            className="rounded-xl bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50"
          >
            Midgame Break
          </button>
        </div>
        <div className="mt-3">
          <button
            type="button"
            onClick={openFeedback}
            className="w-full rounded-xl border border-slate-700 bg-slate-800/70 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
          >
            Feedback
          </button>
        </div>
      </div>

      {feedbackOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Feedback"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-4 text-left shadow-2xl">
            <h2 className="text-base font-bold text-slate-100">Send Feedback</h2>
            <p className="mt-1 text-xs text-slate-400">
              Rate your experience or share a quick note.
            </p>

            <div className="mt-3 flex justify-center gap-2">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setFbRating(star)}
                  aria-label={`${star} star${star > 1 ? 's' : ''}`}
                  className={`h-9 w-9 rounded-lg border text-lg transition ${
                    fbRating >= star
                      ? 'border-amber-400 bg-amber-400/20 text-amber-300'
                      : 'border-slate-700 bg-slate-800/60 text-slate-500'
                  }`}
                >
                  {fbRating >= star ? '★' : '☆'}
                </button>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5">
              {FEEDBACK_TAGS.map((tag) => {
                const active = fbTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleFeedbackTag(tag)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                      active
                        ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                        : 'border-slate-700 bg-slate-800/60 text-slate-300'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>

            <textarea
              value={fbMessage}
              onChange={(e) => setFbMessage(e.target.value)}
              maxLength={400}
              rows={3}
              placeholder="Optional short message..."
              className="mt-3 w-full resize-none rounded-xl border border-slate-700 bg-slate-950/80 p-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
            />

            {needsDiagnostics && (
              <div className="mb-3 rounded-xl border border-slate-700/80 bg-slate-950/60 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    Technical info attached automatically
                  </span>
                  <button
                    type="button"
                    onClick={() => setFbDetailsOpen((v) => !v)}
                    className="rounded-md border border-slate-700 px-2 py-0.5 text-[11px] font-semibold text-sky-300 hover:bg-slate-800"
                  >
                    {fbDetailsOpen ? 'Hide Details' : 'View Details'}
                  </button>
                </div>
                {fbDetailsOpen && (() => {
                  const d = buildDiagnostics();
                  return (
                    <div className="mt-2 space-y-0.5 border-t border-slate-800 pt-1.5 font-mono text-[10px] text-slate-300">
                      <div>Level: {d.level}</div>
                      <div>Platform: {d.platform}</div>
                      <div>Audio: {d.audioState}</div>
                      <div>SDK Ready: {String(d.sdkReady)}</div>
                      <div>Ad Active: {String(d.adInProgress)}</div>
                    </div>
                  );
                })()}
              </div>
            )}

            <button
              type="button"
              disabled={fbSubmitting}
              onClick={() => void handleFeedbackSubmit()}
              className="mt-1 w-full rounded-xl bg-sky-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
            >
              Submit / Copy
            </button>

            {fbStatus && (
              <p className="mt-2 text-center text-xs font-medium text-emerald-300">{fbStatus}</p>
            )}

            {fbCopyText && (
              <div className="mt-2 rounded-xl border border-slate-700 bg-slate-950/80 p-2">
                <textarea
                  readOnly
                  rows={4}
                  value={fbCopyText}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full resize-none bg-transparent text-[11px] text-slate-300 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleManualCopy()}
                  className="mt-1 w-full rounded-lg bg-slate-800 px-2 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-slate-700"
                >
                  Copy Text
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setFeedbackOpen(false)}
              className="mt-2 w-full rounded-xl bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-700"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

import { createCrazyGamesAdapter } from './crazygames';
import { createGameMonetizeAdapter } from './gamemonetize';
import { createGenericAdapter } from './generic';
import { createPokiAdapter } from './poki';
import type { PlatformAdapter, TargetPlatform } from './types';

export * from './types';
export { createCrazyGamesAdapter } from './crazygames';
export { createGameMonetizeAdapter } from './gamemonetize';
export { createPokiAdapter } from './poki';
export { createGenericAdapter } from './generic';

const IS_PROD_GM =
  Boolean(import.meta.env.PROD) &&
  ['gamemonetize', 'gm'].includes(
    (import.meta.env.VITE_TARGET_PLATFORM ?? '').toString().trim().toLowerCase()
  );

export function resolveTargetPlatform(raw?: string): TargetPlatform {
  if (IS_PROD_GM) return 'gamemonetize';
  const value = (raw ?? import.meta.env.VITE_TARGET_PLATFORM ?? 'crazygames')
    .toString()
    .trim()
    .toLowerCase();

  if (value === 'poki') return 'poki';
  if (value === 'gamemonetize' || value === 'gm') return 'gamemonetize';
  if (value === 'web' || value === 'generic') return 'web';
  return 'crazygames';
}

let cachedAdapter: PlatformAdapter | null = null;
let cachedPlatform: TargetPlatform | null = null;

export function getPlatformAdapter(override?: TargetPlatform): PlatformAdapter {
  const target = IS_PROD_GM ? 'gamemonetize' : (override ?? resolveTargetPlatform());
  if (cachedAdapter && cachedPlatform === target) {
    return cachedAdapter;
  }

  cachedPlatform = target;
  if (IS_PROD_GM || target === 'gamemonetize') {
    cachedAdapter = createGameMonetizeAdapter();
  } else if (target === 'poki') {
    cachedAdapter = createPokiAdapter();
  } else if (target === 'web') {
    cachedAdapter = createGenericAdapter();
  } else {
    cachedAdapter = createCrazyGamesAdapter();
  }

  return cachedAdapter;
}

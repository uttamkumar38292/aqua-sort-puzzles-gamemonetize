import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';

function normalizePlatform(raw?: string): 'crazygames' | 'poki' | 'gamemonetize' | 'web' {
  const value = (raw || 'crazygames').toString().trim().toLowerCase();
  if (value === 'gm' || value === 'gamemonetize') return 'gamemonetize';
  if (value === 'poki') return 'poki';
  if (value === 'web' || value === 'generic') return 'web';
  return 'crazygames';
}

function platformHtmlIsolationPlugin(
  targetPlatform: 'crazygames' | 'poki' | 'gamemonetize' | 'web',
  isProd: boolean
): Plugin {
  const isProdGm = isProd && targetPlatform === 'gamemonetize';
  return {
    name: 'platform-html-isolation',
    transformIndexHtml(html: string): string {
      let out = html.replace(/%VITE_TARGET_PLATFORM%/g, targetPlatform);
      const flags = `<script>window.__AQUA_BUILD_MODE__=${JSON.stringify(
        isProd ? 'production' : 'development'
      )};window.__AQUA_IS_PROD_GM__=${JSON.stringify(
        isProdGm
      )};window.__TARGET_PLATFORM__=${JSON.stringify(targetPlatform)};</script>`;

      if (isProdGm) {
        // Ensure zero CrazyGames/Poki SDK script tags exist in GameMonetize production HTML
        out = out.replace(
          /<script\b[^>]*src=["'][^"']*(crazygames|poki)[^"']*["'][^>]*>\s*<\/script>\s*/gi,
          ''
        );
      }

      if (out.includes('<head>')) {
        out = out.replace('<head>', `<head>\n  ${flags}`);
      }
      return out;
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), '');
  const targetPlatform = normalizePlatform(
    process.env.VITE_TARGET_PLATFORM ?? env.VITE_TARGET_PLATFORM
  );
  const isProd = mode === 'production';

  return {
    base: './',
    define: {
      __AQUA_TARGET_PLATFORM__: JSON.stringify(targetPlatform),
      __AQUA_IS_PROD_GM__: JSON.stringify(isProd && targetPlatform === 'gamemonetize'),
    },
    plugins: [
      react(),
      tailwindcss(),
      platformHtmlIsolationPlugin(targetPlatform, isProd),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});

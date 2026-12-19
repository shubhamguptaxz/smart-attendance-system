import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    // The key from .env.local is only injected while developing locally.
    // Production builds (GitHub Pages) NEVER contain a key: visitors enter their own.
    const devKey = mode === 'development' ? env.GEMINI_API_KEY ?? '' : '';
    const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    return {
      // GitHub Pages serves the site from /<repo-name>/
      base: process.env.GITHUB_PAGES ? '/smart-attendance-system/' : '/',
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [react()],
      define: {
        'process.env.API_KEY': JSON.stringify(devKey),
        'process.env.GEMINI_API_KEY': JSON.stringify(devKey),
        'process.env.GEMINI_MODEL': JSON.stringify(model),
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});

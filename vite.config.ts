import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { pwa } from './tools/pwa.mjs';

export default defineConfig(({ mode }) => ({
  base: './',
  publicDir: mode === 'pr-preview' ? false : 'public',
  plugins: [svelte(), pwa()],
  build: { outDir: 'dist', assetsInlineLimit: 0 },
}));

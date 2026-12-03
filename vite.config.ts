/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { cspHtmlPlugin } from './src/shared/csp';

export default defineConfig({
  plugins: [react(), cspHtmlPlugin()],
  base: './',
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  test: {
    // Integration tests spawn git, PTYs and the CLI; on Windows, with every file running in
    // parallel, a few of them take longer than vitest's default 5 s.
    testTimeout: 20000,
    // Runs on its own afterwards (vitest.race.config.ts): under parallel load it hits ROADMAP F.
    exclude: ['**/node_modules/**', '**/dist/**', '**/dist-electron/**', 'tests/conptyResizeRace.test.ts'],
  },
});

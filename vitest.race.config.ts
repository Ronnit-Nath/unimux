import { defineConfig } from 'vitest/config';

/**
 * The ConPTY resize race test on its own (`npm test` runs it after the main suite). It times
 * resizes against fast output, and with other test files loading the CPU the host's screen
 * model can lose lines even at 120 ms between resizes (ROADMAP F), so it never runs in parallel
 * with them. Alone it is reliable.
 */
export default defineConfig({
  test: {
    include: ['tests/conptyResizeRace.test.ts'],
    testTimeout: 60000,
  },
});

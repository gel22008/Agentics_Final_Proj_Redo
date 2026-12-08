import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // .env files and VITE_* environment variables (the latter take precedence).
  const env = loadEnv(mode, '.', 'VITE_');

  return {
    plugins: [react()],
    define: {
      // Always a literal, defaulting to off. A build with the flag unset (CI, or a
      // deployment that forgets it) can then drop the browser mock, whose demo
      // answers must never ship to players. Checked after every build by scripts/check-no-answers.mjs.
      'import.meta.env.VITE_USE_MOCK_API': JSON.stringify(env.VITE_USE_MOCK_API ?? 'false'),
    },
    test: {
      include: ['src/**/*.test.{ts,tsx}'],
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{ts,tsx}'],
        exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx', 'src/vite-env.d.ts'],
      },
    },
  };
});

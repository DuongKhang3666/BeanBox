import { defineConfig } from 'vitest/config';

/**
 * Bộ fuzz API (D-095): tách khỏi suite chính để không làm chậm `npm test`. Chạy: `npm run test:fuzz`.
 * Cần DB test (TEST_DATABASE_URL, tên kết thúc `_test`) như suite chính.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/fuzz/**/*.fuzz.ts'],
    globalSetup: ['tests/globalSetup.ts'],
    setupFiles: ['tests/setupEnv.ts'],
    fileParallelism: false,
    testTimeout: 180000,
    hookTimeout: 60000,
  },
});

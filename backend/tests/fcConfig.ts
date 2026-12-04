/**
 * Cấu hình fast-check dùng chung (D-095): seed CỐ ĐỊNH và số lần chạy cố định để kết quả lặp lại được,
 * không flake. Khi một property đỏ, fast-check in `seed`/`path` để chạy lại đúng ca đó.
 */
export const FUZZ_SEED = 20261204;

/** Số lần chạy mặc định cho property test hàm thuần. */
export const FC = { seed: FUZZ_SEED, numRuns: 300 } as const;

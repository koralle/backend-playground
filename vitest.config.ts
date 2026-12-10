import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    // DB のインデックスやキューを共有するので、テストファイルは並列にしない。
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 20000,
    hookTimeout: 20000,
  },
})

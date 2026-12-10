// .env は任意。存在しなければ src/config.ts のデフォルト値で動く。
try {
  process.loadEnvFile('.env')
} catch {
  // .env が無いだけなので無視する
}

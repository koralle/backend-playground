import { afterAll } from 'vitest'
import { closeConnections } from '../src/services.ts'
import { closeQueue } from '../src/modules/queue.tsx'
import { closeDbSessions } from '../src/modules/db.tsx'

// 各テストファイルの最後に、開いた DB / Redis / キューの接続を閉じる。
afterAll(async () => {
  await Promise.allSettled([closeQueue(), closeDbSessions(), closeConnections()])
})

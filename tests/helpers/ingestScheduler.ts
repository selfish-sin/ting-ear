import type { BookData } from '../../src/global'
import { IngestScheduler } from '../../electron/services/ai/ingest-scheduler'
import type { NmemBridge } from '../../electron/services/ai/nmem-bridge'
import type { IngestService } from '../../electron/services/ai/ingest-service'
import { bookContentFingerprint } from '../../electron/services/library-storage'

/** 旧测试的内存书籍夹具；生产接口始终是异步单书 loader + 轻量 index。 */
export function createScheduler(
  root: () => string, nmem: NmemBridge, ingest: IngestService, fixtureBooks: () => BookData[],
  log: (level: 'info' | 'error', message: string) => void,
  index?: () => Array<{ id: string; title: string; fingerprint: string; sentenceCount: number }>
): IngestScheduler {
  return new IngestScheduler(root, nmem, ingest,
    async id => fixtureBooks().find(book => book.id === id) ?? null,
    log, index ?? (() => fixtureBooks().map(book => ({ id: book.id, title: book.title, fingerprint: bookContentFingerprint(book), sentenceCount: book.sentences.length }))))
}

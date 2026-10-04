/**
 * 真实链路亲测（临时脚本，不入库）
 * 用真实 nmem 服务 + 真实数据目录，验证「仅书」白名单 + 排除计数 + 相关书多样性。
 */
import { NmemBridge } from '../../../electron/services/ai/nmem-bridge'
import { retrieveGlobal, extractSourceBookId } from '../../../electron/services/ai/global-retrieval'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

async function run(): Promise<void> {
  const settings = {
    enabled: true,
    baseUrl: 'http://127.0.0.1:14242',
    autoIngest: true,
    healthTimeoutMs: 3000,
    searchTimeoutMs: 8000,
    ingestTimeoutMs: 30000,
    statusCacheMs: 30000
  }
  const bridge = new NmemBridge(() => settings)
  const dataDir = 'D:/projects/ting-ear/data'

  // 1) 书源索引：真实源里书 vs 非书占比
  const index = await bridge.loadBookSourceIndex(undefined, 12 * 60_000)
  console.log(`\n[1] 书源索引: ${index.size} 个 book 源（name 含 [bookId=）`)
  const bookIds = new Set(
    [...index.values()].map((label) => /\[bookId=([^\]]+)\]/.exec(label)?.[1]).filter(Boolean)
  )
  console.log(`    去重后覆盖 ${bookIds.size} 本书`)

  // 2) 检索「仅书」链路（无指定书）
  const query = '存款准备金率对货币乘数的影响'
  console.log(`\n[2] 查询「${query}」…`)
  let excludedCount = 0
  let excludedSample = ''
  const results = await retrieveGlobal(query, 6, new AbortController().signal, {
    nmemEnabled: true,
    nmemSearch: (q, n, s) => bridge.search(q, n, s),
    embedReady: false,
    embedText: async () => [],
    getDataDir: () => dataDir,
    expectedModel: undefined,
    bookSourceIndex: index,
    onExcluded: (info) => {
      excludedCount = info.count
      excludedSample = info.sampleSource || ''
    }
  })
  const resultBookIds = new Set(results.map((r) => extractSourceBookId(r.source)).filter(Boolean))
  console.log(`    命中 ${results.length} 条 · 涉及 ${resultBookIds.size} 本书 · 排除非书 ${excludedCount} 条`)
  if (excludedCount > 0) console.log(`    排除示例: ${excludedSample}`)
  for (const [i, r] of results.entries()) {
    console.log(`    [${i + 1}] ${r.source.slice(0, 60)} | ${r.content.slice(0, 40)}`)
  }
  const nonBook = results.filter((r) => !extractSourceBookId(r.source))
  console.log(`    校验：返回全部为书源 = ${nonBook.length === 0 ? '是' : '否（漏了 ' + nonBook.length + ' 条）'}`)
  if (nonBook.length > 0) throw new Error('白名单未生效：非书源混入结果')

  // 3) 对照：不启用白名单时检索引擎原始返回里非书比例（证明问题存在）
  const raw = await bridge.search(query, 40)
  const rawBook = raw.filter((m) => extractSourceBookId(m.source) || index.has(extractSrcId(m.source) || ''))
  console.log(`\n[3] 对照：nmem 原始 top40 中 书源 ${rawBook.length}/40（${Math.round((rawBook.length / 40) * 100)}%）`)
  const bookTags = raw.filter((m) => m.source.includes('[bookId=')).length
  console.log(`    其中已带 [bookId= 标签 ${bookTags} 条（其余靠 srcId→索引判定）`)
}

function extractSrcId(source: string): string | null {
  const m = /(?:^|:)(src_[a-zA-Z0-9_-]+)\b/.exec(source) || /\bsrc_[a-zA-Z0-9_-]+\b/.exec(source)
  return m ? m[1] : null
}

run().catch((e) => {
  console.error('亲测失败:', e)
  process.exit(1)
})
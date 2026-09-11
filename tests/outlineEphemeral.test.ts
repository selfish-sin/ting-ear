import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveCanonicalOutlineInput } from '../electron/services/ai/outline-input'
import {
  clearEphemeralOutlineCacheForTests,
  generateChapterOutlineRecord,
  getEphemeralOutline
} from '../electron/services/ai/outline-batch'
import type { OutlineGenerator, ChapterOutline } from '../electron/services/ai/outline-generator'
import { hashSentences } from '../src/utils/contentHash'

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'ting-ear-outline-ephemeral-'))
  try {
    mkdirSync(join(dataDir, 'library', 'books'), { recursive: true })
    // 空书架：只有索引，没有任何书文件
    writeFileSync(join(dataDir, 'library', 'index.json'), JSON.stringify([]))
    writeFileSync(join(dataDir, 'progress.json'), '{}')

    // === A. resolveCanonicalOutlineInput：临时文本回退 ===

    // A1. 查无此书 + 合法 ephemeralText → 临时输入
    const sentences = Array.from({ length: 12 }, (_, i) => `临时文本第 ${i + 1} 句，用于生成本章简述。`)
    const ok = resolveCanonicalOutlineInput(dataDir, {
      bookId: 'temp-uuid-1',
      chapterIndex: 0,
      chapterKey: '0:0:12',
      ephemeralText: { chapterTitle: '粘贴的文章', sentences }
    })
    assert.equal(ok.error, undefined)
    assert.equal(ok.input?.ephemeral, true)
    assert.equal(ok.input?.chapterTitle, '粘贴的文章')
    assert.deepEqual(ok.input?.sentences, sentences)

    // A2. 标题缺失/空白 → 回退「临时文本」
    const fallbackTitle = resolveCanonicalOutlineInput(dataDir, {
      bookId: 'temp-uuid-2',
      chapterIndex: 0,
      chapterKey: '0:0:1',
      ephemeralText: { chapterTitle: '   ', sentences: ['有内容的句子'] }
    })
    assert.equal(fallbackTitle.input?.chapterTitle, '临时文本')

    // A3. 查无此书且不带 ephemeralText → 仍是 book not found
    const missing = resolveCanonicalOutlineInput(dataDir, {
      bookId: 'temp-uuid-3',
      chapterIndex: 0,
      chapterKey: '0:0:1'
    })
    assert.equal(missing.error, 'book not found')

    // A4. 非法载荷：空数组 / 非字符串项 / 全空白 / key 空
    const invalidCases = [
      { chapterKey: '0:0:0', ephemeralText: { chapterTitle: 't', sentences: [] } },
      { chapterKey: '0:0:1', ephemeralText: { chapterTitle: 't', sentences: ['ok', 42 as unknown as string] } },
      { chapterKey: '0:0:2', ephemeralText: { chapterTitle: 't', sentences: ['   ', '\n\t'] } },
      { chapterKey: '', ephemeralText: { chapterTitle: 't', sentences: ['ok'] } }
    ]
    for (const payload of invalidCases) {
      const res = resolveCanonicalOutlineInput(dataDir, { bookId: 'temp-x', chapterIndex: 0, ...payload })
      assert.match(res.error || '', /invalid|not found/, `应拒绝非法载荷: ${JSON.stringify(payload).slice(0, 80)}`)
    }
    const oversized = resolveCanonicalOutlineInput(dataDir, {
      bookId: 'temp-x',
      chapterIndex: 0,
      chapterKey: '0:0:100001',
      ephemeralText: { chapterTitle: 't', sentences: new Array(100001).fill('x') }
    })
    assert.equal(oversized.error, 'ephemeral text is invalid')

    // A5. 书架命中时携带 ephemeralText 也必须被忽略（防伪造：仍以库内 canonical 正文为准）
    const realBook = {
      id: 'real-1',
      title: '书架里的书',
      sentences: ['库内句一', '库内句二', '库内句三'],
      chapters: [{ title: '第一章', startIndex: 0, sentenceCount: 3 }]
    }
    writeFileSync(join(dataDir, 'library', 'books', 'real-1.json'), JSON.stringify(realBook))
    writeFileSync(join(dataDir, 'library', 'index.json'), JSON.stringify([{
      id: realBook.id, title: realBook.title, author: '', format: 'txt', sentenceCount: 3, chapterCount: 1
    }]))
    const spoofed = resolveCanonicalOutlineInput(dataDir, {
      bookId: 'real-1',
      chapterIndex: 0,
      chapterKey: '0:0:3',
      ephemeralText: { chapterTitle: '伪造章名', sentences: ['伪造句子'] }
    })
    assert.equal(spoofed.input?.ephemeral, false)
    assert.equal(spoofed.input?.chapterTitle, '第一章')
    assert.deepEqual(spoofed.input?.sentences, ['库内句一', '库内句二', '库内句三'])

    // A6. 书架命中但 key 不匹配 → 依旧拒绝（ephemeralText 不能绕过 key 校验）
    const staleKey = resolveCanonicalOutlineInput(dataDir, {
      bookId: 'real-1',
      chapterIndex: 0,
      chapterKey: '9:9:9',
      ephemeralText: { chapterTitle: '伪造章名', sentences: ['伪造句子'] }
    })
    assert.match(staleKey.error || '', /chapter key/i)

    // === B. generateChapterOutlineRecord：临时文本走进程内缓存、不落盘 ===
    clearEphemeralOutlineCacheForTests()
    let calls = 0
    const fakeGenerator = {
      async generateChapter(): Promise<ChapterOutline> {
        calls += 1
        return { summary: '**要点一**\n临时文本简述内容。', summaryLength: 100 }
      }
    } as unknown as OutlineGenerator

    const ephemeralInput = {
      bookId: 'temp-gen-1',
      chapterIndex: 0,
      chapterKey: '0:0:12',
      chapterTitle: '临时文本',
      sentences
    }

    // B1. 首次生成：write
    const first = await generateChapterOutlineRecord(() => dataDir, fakeGenerator, ephemeralInput, false, undefined, { ephemeral: true })
    assert.equal(first.status, 'generated')
    assert.equal(first.cache, 'write')
    assert.equal(calls, 1)
    assert.ok(first.record?.summary)

    // B2. 内存缓存命中：getEphemeralOutline 可取，二次生成跳过 LLM
    const cached = getEphemeralOutline('temp-gen-1', '0:0:12', hashSentences(sentences))
    assert.ok(cached, '临时简述应存在于进程内缓存')
    const second = await generateChapterOutlineRecord(() => dataDir, fakeGenerator, ephemeralInput, false, undefined, { ephemeral: true })
    assert.equal(second.status, 'skipped')
    assert.equal(second.cache, 'hit')
    assert.equal(calls, 1, '命中缓存不得再调 LLM')

    // B3. force=true 重新生成
    const forced = await generateChapterOutlineRecord(() => dataDir, fakeGenerator, ephemeralInput, true, undefined, { ephemeral: true })
    assert.equal(forced.cache, 'force')
    assert.equal(calls, 2)

    // B4. 全程不落盘：outlines 目录不应被创建
    assert.equal(existsSync(join(dataDir, 'outlines')), false, '临时文本简述不得写入 outlines/ 目录')

    console.log('Ephemeral outline input/cache: fallback validation, anti-spoof and in-memory cache passed')
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

/**
 * 「删除全部」范围回归：正文衍生数据、转写、记忆、向量库、知识图谱都要清掉，
 * 失败项必须回传而不是静默成功。
 * Run: npx tsx tests/dataMaintenance.test.ts
 */
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  clearAllData,
  clearAudioCaches,
  clearJsonFiles,
  clearLibraryData
} from '../electron/services/data-maintenance'
import {
  DATA_DIR_CLEAR_DIRS,
  DATA_DIR_JSON_FILES,
  DATA_DIR_PRESERVED
} from '../src/dataScope'

console.log('\nData maintenance scope')

function seedFullDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tingear-clear-'))
  for (const entry of DATA_DIR_JSON_FILES) {
    const content = entry.empty === '[]' ? '[{"x":1}]' : '{"k":1}'
    writeFileSync(join(dir, entry.name), content, 'utf-8')
  }
  for (const name of DATA_DIR_CLEAR_DIRS) {
    mkdirSync(join(dir, name), { recursive: true })
    writeFileSync(join(dir, name, 'sample.bin'), 'x', 'utf-8')
  }
  mkdirSync(join(dir, 'transcripts', 'book-1'), { recursive: true })
  writeFileSync(join(dir, 'transcripts', 'book-1', 'session.json'), '{}', 'utf-8')
  mkdirSync(join(dir, 'edge_cache'), { recursive: true })
  writeFileSync(join(dir, 'edge_cache', 'a.mp3'), 'x', 'utf-8')
  mkdirSync(join(dir, 'cache_qwen'), { recursive: true })
  writeFileSync(join(dir, 'cache_qwen', 'b.mp3'), 'x', 'utf-8')
  mkdirSync(join(dir, 'backgrounds'), { recursive: true })
  writeFileSync(join(dir, 'backgrounds', 'bg.png'), 'x', 'utf-8')
  writeFileSync(join(dir, 'user-notes.txt'), 'keep me', 'utf-8')
  return dir
}

async function run(): Promise<void> {
  const dir = seedFullDataDir()
  try {
    const result = clearAllData(dir)
    assert.equal(result.success, true)
    assert.deepEqual(result.failed, [])

    // 新增/曾遗漏的四类数据必须被清理
    for (const name of ['transcripts', 'memory', 'vectors', 'atlas']) {
      assert.equal(existsSync(join(dir, name)), false, `${name} 必须被删除`)
    }
    for (const entry of DATA_DIR_JSON_FILES) {
      const path = join(dir, entry.name)
      if (entry.empty === 'delete') {
        // 映射/状态型文件直接删除：缺文件即空状态
        assert.equal(existsSync(path), false, `${entry.name} 应被删除`)
        continue
      }
      assert.equal(existsSync(path), true, `${entry.name} 应保留为空文件`)
      assert.equal(readFileSync(path, 'utf-8'), entry.empty)
    }
    assert.equal(existsSync(join(dir, 'edge_cache')), false)
    assert.equal(existsSync(join(dir, 'cache_qwen')), false)
    console.log('  ok clear-all removes transcripts, memory, vectors, atlas and engine caches')

    // 保留项：自定义背景图与清单外文件
    for (const name of DATA_DIR_PRESERVED) {
      assert.equal(existsSync(join(dir, name)), true, `${name} 应保留`)
    }
    assert.equal(readFileSync(join(dir, 'user-notes.txt'), 'utf-8'), 'keep me')
    assert.ok(result.removed.includes('transcripts/'))
    assert.ok(result.removed.includes('wiki-sync.json'))
    console.log('  ok backgrounds and unknown files are preserved and reported')

    // 单项清理不能越界
    const dir2 = seedFullDataDir()
    try {
      clearJsonFiles(dir2, ['history.json'])
      assert.equal(readFileSync(join(dir2, 'history.json'), 'utf-8'), '[]')
      assert.equal(readFileSync(join(dir2, 'logs.json'), 'utf-8'), '[{"x":1}]')
      console.log('  ok clearJsonFiles only touches the requested files')

      clearLibraryData(dir2)
      assert.equal(existsSync(join(dir2, 'library')), false)
      assert.equal(existsSync(join(dir2, 'covers')), false)
      assert.equal(readFileSync(join(dir2, 'books.json'), 'utf-8'), '[]')
      assert.equal(existsSync(join(dir2, 'transcripts')), true, '清书架不应动转写')
      assert.equal(existsSync(join(dir2, 'memory')), true, '清书架不应动记忆')
      console.log('  ok clearLibraryData keeps transcripts and memory')

      const audio = clearAudioCaches(dir2)
      assert.equal(audio.success, true)
      assert.equal(existsSync(join(dir2, 'edge_cache')), false)
      assert.equal(existsSync(join(dir2, 'cache_qwen')), false)
      assert.equal(existsSync(join(dir2, 'cache')), true, 'cache/ 不归音频缓存清理')
      console.log('  ok clearAudioCaches covers edge_cache and cache_<engine>')
    } finally {
      rmSync(dir2, { recursive: true, force: true })
    }

    // 失败必须被回传：把数据根指到一个文件（不可读目录）时不能报成功
    const badDir = join(mkdtempSync(join(tmpdir(), 'tingear-clear-bad-')), 'not-a-dir')
    writeFileSync(badDir, 'x', 'utf-8')
    try {
      const failedResult = clearAllData(badDir)
      assert.equal(failedResult.success, false, '有内容没删掉就不能报成功')
      assert.ok(failedResult.failed.length > 0)
      assert.match(failedResult.error ?? '', /未能删除/)
      console.log('  ok failures are reported instead of a silent success')
    } finally {
      rmSync(badDir, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

run().catch((error) => {
  console.error(error)
  process.exit(1)
})

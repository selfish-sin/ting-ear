/**
 * 本地知识库状态判定：配置就绪（F07）、覆盖率（F08）、正文指纹（F11）。
 * Run: npx tsx tests/vectorStatus.test.ts
 */
import assert from 'node:assert/strict'
import { describeEmbeddingReadiness } from '../src/aiSettings'
import { describeVectorCoverage, describeVectorStatus } from '../src/vectorStatus'
import type { AiEmbeddingSettings } from '../src/global'

console.log('\nVector status')

const remote: AiEmbeddingSettings = {
  baseUrl: 'https://embed.test/v1',
  apiKey: 'k',
  model: 'bge-m3',
  dimension: 0,
  batchSize: 32
}

void (async () => {
  // === F07 就绪判定：本地只要模型文件 ===
  assert.equal(describeEmbeddingReadiness({ ...remote, local: false }).ready, true)

  const localReady = describeEmbeddingReadiness({
    ...remote,
    local: true,
    baseUrl: '',
    model: '',
    modelPath: 'D:/models/bge-m3.gguf'
  })
  assert.equal(localReady.ready, true, '本地模式有模型文件即可建库，不需要 API 地址')
  assert.equal(localReady.mode, 'local')

  const localMissing = describeEmbeddingReadiness({
    ...remote,
    local: true,
    baseUrl: '',
    model: '',
    modelPath: '   '
  })
  assert.equal(localMissing.ready, false)
  assert.deepEqual(localMissing.missing, ['modelPath'])
  assert.match(localMissing.reason, /本地嵌入模型文件路径/)

  const noBase = describeEmbeddingReadiness({ ...remote, baseUrl: '' })
  assert.equal(noBase.ready, false)
  assert.deepEqual(noBase.missing, ['baseUrl'])
  assert.match(noBase.reason, /API 地址/)

  const noModel = describeEmbeddingReadiness({ ...remote, model: '  ' })
  assert.equal(noModel.ready, false)
  assert.deepEqual(noModel.missing, ['model'])
  assert.match(noModel.reason, /模型名称/)

  const empty = describeEmbeddingReadiness(undefined)
  assert.equal(empty.ready, false)
  assert.equal(empty.mode, 'remote')
  console.log('  ok readiness: local needs only the model file, remote needs url + model')

  // === F08 覆盖率 ===
  assert.deepEqual(describeVectorCoverage({ exists: false }), { state: 'unknown', missingChunks: 0 })
  assert.deepEqual(describeVectorCoverage({ exists: true, chunkCount: 10 }), {
    state: 'unknown',
    missingChunks: 0
  })
  assert.deepEqual(describeVectorCoverage({ exists: true, chunkCount: 10, totalChunks: 10 }), {
    state: 'complete',
    missingChunks: 0
  })
  assert.deepEqual(describeVectorCoverage({ exists: true, chunkCount: 7, totalChunks: 10 }), {
    state: 'partial',
    missingChunks: 3
  })
  console.log('  ok coverage: unknown without a denominator, partial when blocks are missing')

  // === F11 + F08 综合判定 ===
  const ready = describeVectorStatus({
    meta: {
      exists: true,
      model: 'bge-m3',
      chunkCount: 10,
      totalChunks: 10,
      sourceFingerprint: 'hash-a'
    },
    currentModel: 'bge-m3',
    currentFingerprint: 'hash-a'
  })
  assert.equal(ready.freshness, 'ready')
  assert.equal(ready.needsRebuild, false)

  const staleContent = describeVectorStatus({
    meta: {
      exists: true,
      model: 'bge-m3',
      chunkCount: 10,
      totalChunks: 10,
      sourceFingerprint: 'hash-a'
    },
    currentModel: 'bge-m3',
    currentFingerprint: 'hash-b'
  })
  assert.equal(staleContent.freshness, 'stale-content')
  assert.equal(staleContent.needsRebuild, true)
  assert.match(staleContent.description, /正文已修改/)

  // 正文变了 + 模型也变了：先说正文（检索到旧内容更严重）
  const bothStale = describeVectorStatus({
    meta: {
      exists: true,
      model: 'old-model',
      chunkCount: 10,
      totalChunks: 10,
      sourceFingerprint: 'hash-a'
    },
    currentModel: 'new-model',
    currentFingerprint: 'hash-b'
  })
  assert.equal(bothStale.freshness, 'stale-content')

  const staleModel = describeVectorStatus({
    meta: {
      exists: true,
      model: 'old-model',
      chunkCount: 10,
      totalChunks: 10,
      sourceFingerprint: 'hash-a'
    },
    currentModel: 'new-model',
    currentFingerprint: 'hash-a'
  })
  assert.equal(staleModel.freshness, 'stale-model')
  assert.equal(staleModel.needsRebuild, true)

  const partial = describeVectorStatus({
    meta: {
      exists: true,
      model: 'bge-m3',
      chunkCount: 7,
      totalChunks: 10,
      skippedChunks: 3,
      sourceFingerprint: 'hash-a'
    },
    currentModel: 'bge-m3',
    currentFingerprint: 'hash-a'
  })
  assert.equal(partial.freshness, 'partial')
  assert.equal(partial.coverage.missingChunks, 3)
  assert.match(partial.description, /3 块未建入索引/)

  // 旧库没有指纹/分母：不能谎称过期，但也不能说「完整」
  const legacy = describeVectorStatus({
    meta: { exists: true, model: 'bge-m3', chunkCount: 10 },
    currentModel: 'bge-m3',
    currentFingerprint: 'hash-a'
  })
  assert.equal(legacy.freshness, 'ready')
  assert.match(legacy.description, /覆盖率未知/)

  const missing = describeVectorStatus({ meta: { exists: false } })
  assert.equal(missing.freshness, 'missing')
  console.log('  ok freshness: content change outranks model change, partial is its own state')

  console.log('Vector status result: 4 passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})

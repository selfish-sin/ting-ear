/**
 * 本地向量库状态判定（纯函数，渲染层与主进程共用）：
 * 「文件存在」不等于「索引可信」——模型换了、正文改了、部分块没嵌入，检索结果都不可靠。
 */

/** 与 electron/services/ai/vector-store.ts 的 VectorMeta 对齐的最小子集 */
export interface VectorMetaLike {
  exists: boolean
  model?: string
  chunkCount?: number
  /** 分块总数（覆盖率分母）；旧库缺失 */
  totalChunks?: number
  /** 嵌入失败被跳过的块数 */
  skippedChunks?: number
  /** 建库时的正文指纹 */
  sourceFingerprint?: string
}

export type VectorCoverageState = 'complete' | 'partial' | 'unknown'

export interface VectorCoverage {
  state: VectorCoverageState
  /** 缺少的块数（state=partial 时 >0） */
  missingChunks: number
}

/** 覆盖率：只按「已存块数 / 应存块数」算，旧库没有分母时诚实返回 unknown */
export function describeVectorCoverage(meta: VectorMetaLike | null | undefined): VectorCoverage {
  if (!meta?.exists) return { state: 'unknown', missingChunks: 0 }
  const total = meta.totalChunks ?? 0
  const stored = meta.chunkCount ?? 0
  if (!Number.isFinite(total) || total <= 0) return { state: 'unknown', missingChunks: 0 }
  if (stored >= total) return { state: 'complete', missingChunks: 0 }
  return { state: 'partial', missingChunks: total - Math.max(0, stored) }
}

export type VectorFreshness = 'ready' | 'partial' | 'stale-content' | 'stale-model' | 'missing'

export interface VectorStatus {
  freshness: VectorFreshness
  /** 一句话说明，可直接做按钮 title */
  description: string
  coverage: VectorCoverage
  /** 是否需要重建才能恢复可信检索 */
  needsRebuild: boolean
}

export interface VectorStatusInput {
  meta: VectorMetaLike | null | undefined
  /** 当前配置的嵌入模型名 */
  currentModel?: string
  /** 当前正文的内容指纹（bookContentFingerprint） */
  currentFingerprint?: string
}

/**
 * 判定顺序按「检索结果有多错」排：正文变了最严重（检索到旧内容），
 * 其次模型换了（维度/语义空间不一致），再是部分完成（有洞）。
 */
export function describeVectorStatus(input: VectorStatusInput): VectorStatus {
  const meta = input.meta
  const coverage = describeVectorCoverage(meta)
  if (!meta?.exists) {
    return { freshness: 'missing', description: '尚未建立本地知识库', coverage, needsRebuild: false }
  }

  const stored = meta.sourceFingerprint?.trim()
  const current = input.currentFingerprint?.trim()
  if (stored && current && stored !== current) {
    return {
      freshness: 'stale-content',
      description: '正文已修改，本地知识库仍是旧正文，需重建后才能检索到新内容',
      coverage,
      needsRebuild: true
    }
  }

  const storedModel = meta.model?.trim()
  const currentModel = input.currentModel?.trim()
  if (storedModel && currentModel && storedModel !== currentModel) {
    return {
      freshness: 'stale-model',
      description: `向量库模型（${storedModel}）与当前配置（${currentModel}）不一致，检索会算错相似度，需重建`,
      coverage,
      needsRebuild: true
    }
  }

  if (coverage.state === 'partial') {
    return {
      freshness: 'partial',
      description: `部分完成：${coverage.missingChunks} 块未建入索引，这些内容检索不到（可重建补全）`,
      coverage,
      needsRebuild: true
    }
  }

  return {
    freshness: 'ready',
    description:
      coverage.state === 'unknown'
        ? '本地知识库已建立（旧版索引，覆盖率未知）'
        : '本地知识库已建立',
    coverage,
    needsRebuild: false
  }
}

import { existsSync } from 'fs'
import type { Llama, LlamaEmbeddingContext, LlamaModel } from 'node-llama-cpp'

export interface LocalEmbeddingResult {
  vectors: number[][]
  dimension: number
}

interface LoadedContext {
  modelPath: string
  llama: Llama
  model: LlamaModel
  context: LlamaEmbeddingContext
}

/** 进程内缓存：同一模型只加载一次（首次加载 GGUF 需数秒），换模型路径时释放旧的 */
let loaded: LoadedContext | null = null

/**
 * node-llama-cpp 是纯 ESM 包：主进程 bundle（CJS）与测试转换器都不能顶层静态导入，
 * 这里在首次使用时动态 import()，运行时由 Node 的 ESM loader 加载。
 */
async function loadLlama(): Promise<typeof import('node-llama-cpp')> {
  return import('node-llama-cpp')
}

async function getContext(modelPath: string): Promise<LlamaEmbeddingContext> {
  if (loaded && loaded.modelPath === modelPath) return loaded.context
  if (loaded) {
    // 切换到另一个模型文件：先释放旧资源，避免内存持续占用
    const prev = loaded
    loaded = null
    await Promise.allSettled([
      prev.context.dispose(),
      prev.model.dispose(),
      prev.llama.dispose()
    ])
  }
  const llamaModule = await loadLlama()
  const llama = await llamaModule.getLlama()
  const model = await llama.loadModel({ modelPath })
  const context = await model.createEmbeddingContext({})
  loaded = { modelPath, llama, model, context }
  return context
}

/**
 * 本地 GGUF 嵌入：node-llama-cpp 进程内加载模型，不依赖任何外部服务。
 * bge-m3 输出 1024 维向量；维度以实际输出为准。
 */
export async function embedWithLocalModel(
  texts: string[],
  modelPath: string,
  signal?: AbortSignal
): Promise<LocalEmbeddingResult> {
  if (!existsSync(modelPath)) {
    throw new Error(`本地嵌入模型文件不存在: ${modelPath}`)
  }
  const context = await getContext(modelPath)
  const vectors: number[][] = []
  for (const text of texts) {
    if (signal?.aborted) throw new Error('cancelled')
    const result = await context.getEmbeddingFor(text)
    vectors.push(Array.from(result.vector))
  }
  return { vectors, dimension: vectors[0]?.length || 0 }
}

/** 卸载缓存的本地模型（切换引擎 / 设置变更时调用，释放内存） */
export function disposeLocalEmbedding(): void {
  if (!loaded) return
  const prev = loaded
  loaded = null
  void Promise.allSettled([
    prev.context.dispose(),
    prev.model.dispose(),
    prev.llama.dispose()
  ])
}

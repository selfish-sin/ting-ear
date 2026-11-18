import { parseEntityLines } from './atlas-types'
import type { ParsedEntity } from './atlas-types'

/**
 * 行式 DSL 而不是 JSON：项目内没有程序化 JSON 解析先例，
 * 单行坏掉只丢一行，不会因少一个括号整章作废。
 */
export const ATLAS_SYSTEM_PROMPT = `你是书籍索引助手。只输出「实体行」，每行一条，用竖线分隔四个字段：

类型|标准名|别名1,别名2|一句话定义

类型前缀：P=人物，C=概念，T=术语，L=地点，O=组织。

规则：
1. 只抽取本章出现、且对理解后文有用的实体，最多 30 条，宁少勿多。
2. 标准名用书中最常见的写法；别名只填本章真实出现过的其他叫法，没有就留空。
3. 定义不超过 40 字，只能依据本章及之前的内容，禁止引用后文。
4. 普通词汇不要抽取；同一实体只输出一行。
5. 除实体行外不要输出任何解释、标题、序号或代码块。

示例：
P|张三|老张,张先生|城中绸缎商之子
C|熵|熵增|系统无序程度的量度`

export type AtlasCallText = (
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  signal?: AbortSignal
) => Promise<string>

export interface AtlasGeneratorOptions {
  callText: AtlasCallText
  getSystemPrompt?: () => string
  log?: (level: 'info' | 'error', message: string) => void
}

export interface AtlasChapterInput {
  bookTitle: string
  chapterTitle: string
  chapterIndex: number
  sentences: readonly string[]
}

export interface AtlasExtractResult {
  entities: ParsedEntity[]
  dropped: number
}

export class AtlasGenerator {
  constructor(private readonly options: AtlasGeneratorOptions) {}

  async extractChapter(
    input: AtlasChapterInput,
    signal?: AbortSignal
  ): Promise<AtlasExtractResult> {
    const systemPrompt = this.options.getSystemPrompt?.()?.trim() || ATLAS_SYSTEM_PROMPT
    // 编号用章内偏移（模型引用时不会与全书句号混淆）
    const numbered = input.sentences
      .map((sentence, index) => `[${index}] ${sentence}`)
      .join('\n')
    const messages = [
      { role: 'system' as const, content: systemPrompt },
      {
        role: 'user' as const,
        content: `书籍：${input.bookTitle}\n章节：第 ${input.chapterIndex + 1} 章 ${input.chapterTitle}\n\n${numbered}\n\n请输出本章的实体行。`
      }
    ]
    const raw = await this.options.callText(messages, signal)
    const parsed = parseEntityLines(raw)
    this.options.log?.(
      'info',
      `索引抽取[ch${input.chapterIndex}] 实体 ${parsed.entities.length} 条，丢弃 ${parsed.dropped} 行`
    )
    return parsed
  }
}

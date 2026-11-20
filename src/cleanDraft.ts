import type { CleanRule } from './cleanRules'

/**
 * 清洗规则的未保存草稿（模块级单例）。
 * 设置页切页会卸载组件，草稿放组件 state 里必丢；放这里才能「切走再回来接着改」。
 * 只保留「与当前已保存内容同源」的草稿：保存/恢复默认后快照变了，旧草稿自动作废。
 */
export interface CleanRulesDraft {
  rules: CleanRule[]
  editingId: string | null
  /** 产生草稿时的已保存快照，用于判断草稿是否过期 */
  savedSnapshot: string
}

let draft: CleanRulesDraft | null = null

export function stashCleanRulesDraft(next: CleanRulesDraft): void {
  draft = next
}

/** 取当前有效草稿；快照不一致（设置已被别处改过）时丢弃 */
export function takeCleanRulesDraft(savedSnapshot: string): CleanRulesDraft | null {
  if (!draft) return null
  if (draft.savedSnapshot !== savedSnapshot) {
    draft = null
    return null
  }
  return draft
}

export function clearCleanRulesDraft(): void {
  draft = null
}

/**
 * 判断本轮对话是否要展示证据摘要胶囊（EvidencePanel variant=chips）。
 * 纯闲聊（书内/网页/工具全 0、未调联网、且非检索中/异常/离线）→ false，避免画出「书内 0」。
 */
export function shouldShowEvidenceChips(opts: {
  sourceCount: number
  webSourceCount: number
  toolTraceCount: number
  webSearchUsed: boolean
  retrievalStatus?: string | null
}): boolean {
  const { sourceCount, webSourceCount, toolTraceCount, webSearchUsed, retrievalStatus } = opts
  if (sourceCount > 0 || webSourceCount > 0 || toolTraceCount > 0 || webSearchUsed) return true
  return retrievalStatus === 'searching' || retrievalStatus === 'error' || retrievalStatus === 'offline'
}

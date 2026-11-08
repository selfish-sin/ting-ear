/**
 * 导入取消的渲染层单点状态。
 * activePath：当前正在导入的文件（handleImportFile 开头 set、finally clear）；
 * batchCancelled：批量导入是否已被取消（每次 importPaths 开头 reset，循环每轮检查后 break）。
 * requestImportCancel 同时取消当前文件并标记批量中断，供 LoadingOverlay 的「取消」按钮调用。
 */
let activePath: string | null = null
let batchCancelled = false

export function setActiveImportPath(p: string | null): void {
  activePath = p
}

export function requestImportCancel(): void {
  batchCancelled = true
  if (activePath) void window.api?.importCancel?.(activePath)
}

export function isBatchCancelled(): boolean {
  return batchCancelled
}

export function resetBatchCancel(): void {
  batchCancelled = false
}
/**
 * 渲染层统一外链打开：仅放行 http(s)，其余协议直接忽略。
 * 走 window.open → 主进程 setWindowOpenHandler → safeOpenExternal（只放行 http/https）。
 * 不新增 IPC；file: / javascript: 仍被主进程拒绝。
 */
export function openExternalUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return
  window.open(url, '_blank', 'noopener,noreferrer')
}

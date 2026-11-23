/**
 * 封面来源与「谁负责重画」的判定单点。
 *
 * - `auto`：程序化生成，样式升级时应当被批量重画；
 * - `custom`：用户自己上传的图，任何自动流程都不得覆盖；
 * - `ai`：用户花生图额度生成的图，同样不得被程序化批量覆盖
 *   （否则点一次「重新生成全部封面」就把几十张付费图洗掉了）。
 *
 * 使用点：`useShelfCovers` 的自动补封面、设置页「重新生成全部封面」、
 * 「AI 生成全部封面」的跳过判定。
 */
export function shouldAutoManageCover(source: string | undefined | null): boolean {
  return source !== 'custom' && source !== 'ai'
}

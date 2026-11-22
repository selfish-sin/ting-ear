/**
 * 数据目录单点（叶子模块）：只依赖 electron app / fs / path。
 *
 * 从 ipc/fileHandlers 抽出，供 services 层直接引用，
 * 避免 service → ipc 的反向依赖（曾造成 electron-ipc ↔ electron-services 包级环）。
 * `customDataDir` 状态与读写函数必须同处一个模块，否则 set 与 get 会落到不同副本。
 */
import { app } from 'electron'
import { existsSync, mkdirSync } from 'fs'
import { join } from 'path'

/** 当前会话的数据根，仅启动加载配置时设置；设置修改下次启动生效。 */
let customDataDir: string | null = null

/** 设置自定义数据目录（供 SettingsService 在加载配置后调用） */
export function setCustomDataDir(dir: string | null): void {
  customDataDir = dir || null
}

/** 获取默认数据目录（不可变的基础路径） */
export function getDefaultDataDir(): string {
  return join(app.getPath('userData'), '听伴')
}

export function getDataDir(): string {
  const dir = customDataDir || getDefaultDataDir()
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

export function getCacheDir(): string {
  const dir = join(getDataDir(), 'cache')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  return dir
}

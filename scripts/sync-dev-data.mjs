#!/usr/bin/env node
/**
 * 开发版数据桥接：把日常使用版的数据目录「单向快照」到开发版目录。
 *
 * - 生产目录：%APPDATA%/ting-ear/听伴/
 * - 开发目录：%APPDATA%/ting-ear/dev/听伴/（main.ts 在 dev 模式下重定向 userData）
 *
 * 行为：
 * 1. 清空开发目录（保留 models/ 本地大模型与 cache/，这两项不复制也不删）
 * 2. 复制生产目录其余全部内容（书库/进度/设置/书签/历史/专辑/引擎/AI 历史/
 *    封面/大纲/向量库/ingest 账本…），跳过 logs.json
 * 3. settings.json 剥掉 dataDir 字段，防止开发版指回生产目录
 *
 * 只做 生产 → 开发 单向；开发数据永不写回生产目录。
 * 运行前请先退出开发版应用（Windows 文件锁会拦住正在使用的 library 文件）。
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
const prodDir = join(appData, 'ting-ear', '听伴')
const devDir = join(appData, 'ting-ear', 'dev', '听伴')

if (!existsSync(prodDir)) {
  console.error(`[sync-dev-data] 未找到日常版数据目录：${prodDir}`)
  console.error('先启动一次日常使用版（安装版）生成数据后再试。')
  process.exit(1)
}
// 2026-11-08 起两版完全分离：日常版书库由 settings.json 的 dataDir 指向 D:/TingEar/data，
// 默认目录只剩配置。此时继续跑会用「空配置目录」清空开发版书架，故直接停用。
if (!existsSync(join(prodDir, 'library', 'index.json'))) {
  console.error('[sync-dev-data] 日常版书库已迁出默认目录，本脚本已停用。')
  console.error('日常版数据：D:/TingEar/data；开发版数据：%APPDATA%/ting-ear/dev/听伴。')
  console.error('两版书库互不同步；请勿运行本脚本，否则会清空开发版书架。')
  process.exit(1)
}
// 防御：开发目录必须落在 .../ting-ear/dev/听伴，绝不误删其他路径
if (!devDir.includes(join('ting-ear', 'dev', '听伴'))) {
  console.error(`[sync-dev-data] 开发目录路径异常：${devDir}，中止。`)
  process.exit(1)
}

/** 不复制（也不删开发侧同名目录） */
const SKIP_COPY = new Set(['logs.json', 'cache', 'models'])
/** 清空开发目录时保留 */
const KEEP_ON_CLEAN = new Set(['models', 'cache'])

function entrySize(path) {
  const st = statSync(path)
  if (!st.isDirectory()) return st.size
  let total = 0
  for (const name of readdirSync(path)) {
    total += entrySize(join(path, name))
  }
  return total
}

function fmt(bytes) {
  return bytes >= 1024 * 1024 * 1024
    ? `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

console.log(`生产目录：${prodDir}`)
console.log(`开发目录：${devDir}`)

// 1) 清空开发目录（保留大模型/缓存）
if (existsSync(devDir)) {
  for (const name of readdirSync(devDir)) {
    if (KEEP_ON_CLEAN.has(name)) continue
    rmSync(join(devDir, name), { recursive: true, force: true })
  }
} else {
  mkdirSync(devDir, { recursive: true })
}

// 2) 单向复制
let copied = 0
let copiedBytes = 0
try {
  for (const name of readdirSync(prodDir)) {
    if (SKIP_COPY.has(name)) continue
    const from = join(prodDir, name)
    cpSync(from, join(devDir, name), { recursive: true, force: true })
    copied += 1
    copiedBytes += entrySize(from)
  }
} catch (err) {
  console.error(`[sync-dev-data] 复制失败：${err instanceof Error ? err.message : err}`)
  console.error('常见原因：开发版应用还在运行占用文件。退出后重试。')
  process.exit(1)
}

// 3) settings.json 剥 dataDir（防开发版指回生产目录）
const devSettings = join(devDir, 'settings.json')
if (existsSync(devSettings)) {
  try {
    const raw = JSON.parse(readFileSync(devSettings, 'utf-8'))
    if ('dataDir' in raw) {
      delete raw.dataDir
      writeFileSync(devSettings, JSON.stringify(raw, null, 2), 'utf-8')
      console.log('已从开发版 settings.json 移除 dataDir 字段')
    }
  } catch (err) {
    console.warn(`settings.json 解析失败（保留原样）：${err instanceof Error ? err.message : err}`)
  }
}

console.log(`完成：复制 ${copied} 项，约 ${fmt(copiedBytes)}（cache/models/logs 未动）。`)

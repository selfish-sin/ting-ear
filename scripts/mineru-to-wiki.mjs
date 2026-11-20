#!/usr/bin/env node
/**
 * 用 MinerU 云端 API 把 PDF 转成 Markdown，写入 LLM Wiki 项目的 raw/sources。
 *
 * 用法：
 *   node scripts/mineru-to-wiki.mjs <pdf 路径> [选项]
 *
 * 选项：
 *   --project <目录>   Wiki 项目根目录；默认读 LLM Wiki 的 lastProject.path
 *   --pages <范围>     只解析部分页，如 1-2（默认整本）
 *   --model <版本>     pipeline | vlm（默认 pipeline）
 *   --lang <语言>      ch | en（默认 ch）
 *   --out <名称>       输出子目录名；默认用 PDF 文件名
 *
 * Token 来源：环境变量 MINERU_TOKEN，否则读
 *   %APPDATA%\com.llmwiki.app\app-state.json 的 mineruConfig.token
 *
 * 为什么不用 Wiki 内置 MinerU：其 WebView 请求带 Origin，MinerU 云端对任何
 * 带 Origin 的请求返回 403 Invalid CORS request。本脚本从 Node 直连，不带 Origin。
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const API = 'https://mineru.net/api/v4'
const POLL_INTERVAL_MS = 5000
const MAX_WAIT_MS = 30 * 60 * 1000

function parseArgs(argv) {
  const args = { model: 'pipeline', lang: 'ch', pages: '', project: '', out: '' }
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]
    if (!item.startsWith('--')) {
      positional.push(item)
      continue
    }
    const key = item.slice(2)
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : ''
    args[key] = value
  }
  args.file = positional[0]
  return args
}

function fail(message) {
  console.error(`\n[失败] ${message}`)
  process.exit(1)
}

function loadWikiState() {
  const file = join(process.env.APPDATA || '', 'com.llmwiki.app', 'app-state.json')
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf-8'))
  } catch {
    return null
  }
}

function safeDirName(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '-').replace(/[. ]+$/g, '').slice(0, 80) || 'mineru'
}

async function apiJson(url, init, token) {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
      Authorization: `Bearer ${token}`
    }
  })
  const text = await response.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  if (!response.ok) {
    fail(`MinerU 接口 ${url} 返回 ${response.status}：${String(text).slice(0, 300)}`)
  }
  if (body && typeof body === 'object' && body.code !== undefined && body.code !== 0) {
    fail(`MinerU 返回错误 ${body.code}：${body.msg || ''}`)
  }
  return body
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.file) fail('请给出 PDF 路径，例如：node scripts/mineru-to-wiki.mjs D:\\books\\a.pdf --pages 1-2')
  const pdfPath = resolve(args.file)
  if (!existsSync(pdfPath)) fail(`PDF 不存在：${pdfPath}`)
  if (extname(pdfPath).toLowerCase() !== '.pdf') fail('目前只支持 PDF')

  const state = loadWikiState()
  const token = (process.env.MINERU_TOKEN || state?.mineruConfig?.token || '').trim()
  if (!token) fail('缺少 MinerU Token：设置 MINERU_TOKEN，或在 LLM Wiki 的 MinerU 设置里填好 Token')
  if (/[^\x20-\x7E]/.test(token)) {
    fail('Token 含非 ASCII 字符（很可能是 Wiki 把中文错误写进了 Token 字段），请先清空并填入真实 Token')
  }

  const projectRoot = resolve(args.project || state?.lastProject?.path || '')
  if (!projectRoot || !existsSync(projectRoot)) fail('找不到 Wiki 项目目录：用 --project 指定')
  if (!existsSync(join(projectRoot, 'raw'))) fail(`项目目录缺少 raw/：${projectRoot}`)

  const pdfName = basename(pdfPath)
  const dataId = randomUUID()
  const body = {
    enable_formula: true,
    enable_table: true,
    language: args.lang,
    model_version: args.model,
    files: [
      {
        name: pdfName,
        data_id: dataId,
        ...(args.pages ? { page_ranges: args.pages } : {})
      }
    ]
  }

  console.log(`提交解析任务：${pdfName}${args.pages ? `（页 ${args.pages}）` : ''}`)
  const created = await apiJson(`${API}/file-urls/batch`, { method: 'POST', body: JSON.stringify(body) }, token)
  const batchId = created?.data?.batch_id
  const uploadUrl = created?.data?.file_urls?.[0]
  if (!batchId || !uploadUrl) fail(`创建任务返回不完整：${JSON.stringify(created).slice(0, 300)}`)

  console.log('上传 PDF…')
  const upload = await fetch(uploadUrl, { method: 'PUT', body: readFileSync(pdfPath) })
  if (!upload.ok) fail(`上传失败：HTTP ${upload.status} ${(await upload.text()).slice(0, 200)}`)

  console.log(`等待解析（batch ${batchId}）…`)
  const started = Date.now()
  let result = null
  while (Date.now() - started < MAX_WAIT_MS) {
    await sleep(POLL_INTERVAL_MS)
    const poll = await apiJson(`${API}/extract-results/batch/${batchId}`, { method: 'GET' }, token)
    const list = poll?.data?.extract_result || []
    const item = list.find((entry) => entry.data_id === dataId) || list[0]
    if (!item) continue
    const stateValue = String(item.state || '')
    if (stateValue === 'done') {
      if (!item.full_zip_url) fail('解析完成但没有 full_zip_url')
      result = item
      break
    }
    if (stateValue === 'failed') fail(`解析失败：${item.err_msg || '未知错误'}`)
    process.stdout.write(`\r状态：${stateValue || 'unknown'}   `)
  }
  if (!result) fail('等待解析超时（30 分钟）')
  console.log('\n下载结果…')

  const zipDir = mkdtempSync(join(tmpdir(), 'mineru-wiki-'))
  const zipPath = join(zipDir, 'result.zip')
  try {
    const zipRes = await fetch(result.full_zip_url)
    if (!zipRes.ok) fail(`下载 zip 失败：HTTP ${zipRes.status}`)
    writeFileSync(zipPath, Buffer.from(await zipRes.arrayBuffer()))
    const extractDir = join(zipDir, 'extract')
    mkdirSync(extractDir, { recursive: true })
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`
    ], { stdio: 'ignore' })

    const mdFile = findFirst(extractDir, (name) => name.toLowerCase().endsWith('.md'))
    if (!mdFile) fail('压缩包内没有 Markdown 文件')
    const sourceDir = dirname(mdFile)
    const outName = safeDirName(args.out || pdfName.replace(/\.pdf$/i, ''))
    const outDir = join(projectRoot, 'raw', 'sources', 'mineru', outName)
    mkdirSync(outDir, { recursive: true })
    copyFileSync(mdFile, join(outDir, basename(mdFile)))
    // 只复制正文与图片；origin.pdf / layout.json / *_model.json 不放进来源目录，避免重复解析
    const imagesDir = join(sourceDir, 'images')
    if (existsSync(imagesDir)) {
      mkdirSync(join(outDir, 'images'), { recursive: true })
      copyDir(imagesDir, join(outDir, 'images'))
    }
    console.log(`\n已写入：${outDir}`)
    console.log('LLM Wiki 的 Source Watch 会自动 ingest；若没动静，在 Wiki 里对该来源点一次「重新索引」。')
  } finally {
    rmSync(zipDir, { recursive: true, force: true })
  }
}

function findFirst(dir, predicate) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = findFirst(full, predicate)
      if (nested) return nested
    } else if (predicate(entry.name)) {
      return full
    }
  }
  return null
}

function copyDir(from, to) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name)
    const dest = join(to, entry.name)
    if (entry.isDirectory()) {
      mkdirSync(dest, { recursive: true })
      copyDir(src, dest)
    } else if (entry.isFile()) {
      const stat = statSync(src)
      if (stat.isFile()) copyFileSync(src, dest)
    }
  }
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)))

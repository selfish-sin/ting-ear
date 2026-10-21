/**
 * UI token 门禁：拦住新写的硬编码色阶与暗色双套皮肤。
 *
 * 规则来源：src/styles/globals.css 的语义变量 + AGENTS.md 的 UI 约束。
 * 退出码非 0 时会让 `npm run lint` 失败，防止三个月后又长回 490 处。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve('src')
const EXTS = new Set(['.tsx', '.ts'])

/** 允许保留的例外：主色按钮反白文字、遮罩黑、渐变占位图 */
const ALLOW = [
  /^text-white(\/\d+)?$/,
  /^bg-black(\/\d+)?$/,
  /^border-t-white$/,
  /^from-slate-\d+$/,
  /^to-slate-\d+$/
]

const RULES = [
  {
    name: '灰阶硬编码',
    re: /(?<![\w-])((?:(?:border|divide)-[lrtbxy]|bg|text|border|divide|ring|from|to|via|fill|stroke|decoration|outline)-(?:gray|slate|zinc|neutral|stone)(?:-\d{2,3})?(?:\/\d+)?)/g
  },
  {
    name: '暗色实色键',
    re: /(?<![\w-])(dark:(?:bg|text|border|divide|ring)-(?:dark-bg|dark-surface|dark-raised|dark-border|dark-muted))/g
  },
  {
    name: 'bg-white 硬编码',
    re: /(?<![\w-])(bg-white(?:\/\d+)?)(?![\w-])/g
  }
]

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(p, out)
    else if (EXTS.has(path.extname(entry.name))) out.push(p)
  }
  return out
}

const hits = []
for (const file of walk(ROOT)) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      for (const m of line.matchAll(rule.re)) {
        const cls = m[1]
        if (ALLOW.some((re) => re.test(cls))) continue
        hits.push({ file: path.relative(process.cwd(), file), line: i + 1, cls, rule: rule.name })
      }
    }
  })
}

if (hits.length === 0) {
  console.log('UI token 检查通过：无硬编码色阶')
  process.exit(0)
}

console.error(`UI token 检查失败：发现 ${hits.length} 处硬编码色阶\n`)
for (const hit of hits.slice(0, 40)) {
  console.error(`  ${hit.file}:${hit.line}  ${hit.cls}  (${hit.rule})`)
}
if (hits.length > 40) console.error(`  ...还有 ${hits.length - 40} 处`)
console.error('\n改用语义类：bg-canvas / bg-surface / bg-surface-muted / text-fg / text-fg-muted / text-fg-subtle / border-line / bg-inverse')
process.exit(1)

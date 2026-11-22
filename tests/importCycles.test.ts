/**
 * 值导入环守卫：静态扫描 electron/ 与 src/，
 * 发现「非 type-only、非动态 import」的循环依赖即失败。
 *
 * 背景：archify 架构诊断发现 kb-reconcile ↔ ingest-scheduler 值环（已抽出 source-name-utils 修复），
 * 以及 services → ipc/fileHandlers 的反向依赖（已抽出 utils/dataDir 修复）。
 * 这里只算加载期真实求值的边：
 * - `import type` / `export type` / 全部 specifier 都是 `type X` 的命名导入不计；
 * - `import()` 动态导入属于延迟加载，不计（由调用时机自行负责）。
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const root = process.cwd()
const scanRoots = ['electron', 'src']

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

const files = scanRoots.flatMap((dir) => walk(join(root, dir)))
const fileSet = new Set(files)

function resolveSpecifier(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    // 兼容 ESM 风格的 .js 后缀源码引用
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx')
  ]
  return candidates.find((c) => fileSet.has(c)) || null
}

function isTypeOnlyClause(clause: string): boolean {
  const c = clause.trim()
  if (/^type\b/.test(c)) return true
  const brace = c.match(/\{([\s\S]*)\}/)
  if (!brace) return false
  const items = brace[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return items.length > 0 && items.every((s) => /^type\s+/.test(s))
}

const staticRe = /^\s*(import|export)\s+([^'";]*?)\s+from\s+['"]([^'"]+)['"]/gm
const sideEffectRe = /^\s*import\s+['"]([^'"]+)['"]/gm

/** file -> 依赖的文件（只保留值导入、且能解析到仓库内文件的边） */
const graph = new Map<string, string[]>()

for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const deps: string[] = []
  let m: RegExpExecArray | null
  staticRe.lastIndex = 0
  while ((m = staticRe.exec(text))) {
    if (isTypeOnlyClause(m[2])) continue
    const target = resolveSpecifier(file, m[3])
    if (target) deps.push(target)
  }
  sideEffectRe.lastIndex = 0
  while ((m = sideEffectRe.exec(text))) {
    const target = resolveSpecifier(file, m[1])
    if (target) deps.push(target)
  }
  graph.set(file, deps)
}

// Tarjan 强连通分量：任何大小 > 1 的分量就是一个加载期值环
const index = new Map<string, number>()
const low = new Map<string, number>()
const onStack = new Set<string>()
const stack: string[] = []
const cycles: string[][] = []
let counter = 0

function strongConnect(v: string): void {
  index.set(v, counter)
  low.set(v, counter)
  counter++
  stack.push(v)
  onStack.add(v)
  for (const to of graph.get(v) || []) {
    if (!index.has(to)) {
      strongConnect(to)
      low.set(v, Math.min(low.get(v)!, low.get(to)!))
    } else if (onStack.has(to)) {
      low.set(v, Math.min(low.get(v)!, index.get(to)!))
    }
  }
  if (low.get(v) === index.get(v)) {
    const component: string[] = []
    let w: string
    do {
      w = stack.pop()!
      onStack.delete(w)
      component.push(w)
    } while (w !== v)
    if (component.length > 1) cycles.push(component)
  }
}

for (const file of files) {
  if (!index.has(file)) strongConnect(file)
}

// 防「解析失效 → 空图 → 假绿」：仓库内值导入边数量应有下限
const edgeCount = [...graph.values()].reduce((sum, deps) => sum + deps.length, 0)
console.log(
  `\nimport cycles: ${files.length} files scanned, ${edgeCount} value edges, ${cycles.length} value cycle(s)`
)
assert.ok(edgeCount > 100, `只解析到 ${edgeCount} 条值导入边，疑似路径解析失效`)

if (cycles.length) {
  for (const cycle of cycles) {
    console.log(`  cycle: ${cycle.map((f) => relative(root, f).replaceAll('\\', '/')).join(' -> ')}`)
  }
}
assert.equal(
  cycles.length,
  0,
  `发现 ${cycles.length} 个加载期值导入环，请抽公共叶子模块或改为 import type/动态导入`
)

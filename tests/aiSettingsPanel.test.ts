import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AI_DEFAULTS } from '../src/aiSettings'

async function run(): Promise<void> {
  console.log('\nAI settings panel')
  const { default: AiSettingsPanel } = await import(
    '../src/components/settings/AiSettingsPanel'
  )
  const markup = renderToStaticMarkup(
    createElement(AiSettingsPanel, {
      value: AI_DEFAULTS,
      onChange: () => undefined
    })
  )
  const chatMarkup = renderToStaticMarkup(
    createElement(AiSettingsPanel, {
      section: 'chat',
      value: AI_DEFAULTS,
      onChange: () => undefined
    })
  )
  const toolsMarkup = renderToStaticMarkup(
    createElement(AiSettingsPanel, {
      section: 'tools',
      value: AI_DEFAULTS,
      onChange: () => undefined
    })
  )
  const kbMarkup = renderToStaticMarkup(
    createElement(AiSettingsPanel, {
      section: 'kb',
      value: AI_DEFAULTS,
      onChange: () => undefined
    })
  )

  assert.match(markup, /AI 引擎/)
  assert.match(markup, /添加引擎/)
  assert.match(markup, /编辑/)
  assert.match(markup, /AI 对话使用/)
  assert.doesNotMatch(markup, /大纲生成使用/)
  assert.match(markup, new RegExp(AI_DEFAULTS.llm.model))
  assert.doesNotMatch(markup, /API Key/)
  assert.doesNotMatch(markup, /获取模型/)
  assert.doesNotMatch(markup, /工具调用模式/)
  assert.match(markup, /嵌入模型/)
  assert.match(markup, /添加嵌入/)
  assert.match(markup, /当前/)
  assert.match(markup, /当前嵌入模型（知识库检索使用这一台）/)
  assert.doesNotMatch(markup, /向量维度/)
  // 三档任务引擎选择器（对话 / 小任务 / 深度任务）+ 免费档提示 + 标题精修开关
  assert.match(markup, /小任务使用/)
  assert.match(markup, /深度任务使用/)
  assert.doesNotMatch(markup, /辅助任务使用/)
  assert.match(markup, /跟随对话引擎（自动）/)
  assert.match(markup, /跟随小任务（自动）/)
  assert.match(markup, /固定关思考/)
  assert.match(markup, /glm-4-flash/)
  assert.match(chatMarkup, /对话标题自动精修/)
  assert.match(chatMarkup, /工具调用模式/)
  assert.match(chatMarkup, /提示词/)
  assert.match(toolsMarkup, /网页/)
  assert.match(toolsMarkup, /MCP/)
  // 搜索源卡片由注册表自动渲染：新增源无需改 UI 代码，这里守住「源清单与 UI 一致」
  assert.match(toolsMarkup, /全部测试/, '应有「全部测试」入口')
  assert.match(toolsMarkup, /Tavily/, 'Tavily 卡片自动出现')
  assert.match(toolsMarkup, /Firecrawl/, 'Firecrawl 卡片自动出现')
  assert.match(toolsMarkup, /1000 credits\/月/, '卡片上应显示注册表里的免费额度说明')
  assert.match(toolsMarkup, /豆包搜索/, '豆包源卡片由注册表自动出现（新增源不改 UI）')
  assert.match(toolsMarkup, /调用档位/, '豆包的 fast/deep 档位插槽按 meta 渲染')
  assert.doesNotMatch(toolsMarkup, /已停用渠道/, '当前没有 retired 源时不渲染折叠区')
  assert.doesNotMatch(toolsMarkup, /NMEM 外部知识库/)
  assert.match(kbMarkup, /书内检索总开关/)
  assert.doesNotMatch(kbMarkup, /NMEM 外部知识库/, '远程 nmem 已停用，设置卡片不应出现')
  assert.doesNotMatch(kbMarkup, /向量维度/)
  assert.match(kbMarkup, /嵌入模型在「模型」页/)

  // 设置分节已拆到 settings/ai/ 各 section 文件，字符串断言读合并源码
  const sectionSources = [
    'ModelsSection.tsx',
    'ChatSection.tsx',
    'ToolsSection.tsx',
    'KbSection.tsx'
  ]
    .map((f) =>
      readFileSync(new URL(`../src/components/settings/ai/${f}`, import.meta.url), 'utf8')
    )
    .join('\n')
  assert.match(sectionSources, /MCP/)
  assert.match(sectionSources, /Zotero/)
  assert.match(sectionSources, /toolChoice|工具调用|Agent|agent/)
  assert.match(sectionSources, /API Key/)
  assert.match(sectionSources, /获取模型/)
  assert.match(sectionSources, /测试连接/)
  assert.doesNotMatch(
    sectionSources,
    /<datalist/,
    '模型候选不能用原生 datalist（弹层不可滚动），改用 AnchoredDropdown 面板'
  )
  assert.match(sectionSources, /AnchoredDropdown/)
  console.log('  ok panel markup + MCP/agent source present')

  const preloadSource = readFileSync(new URL('../electron/preload.ts', import.meta.url), 'utf8')
  const aiHandlersSource = readFileSync(
    new URL('../electron/ipc/aiHandlers.ts', import.meta.url),
    'utf8'
  )
  for (const method of [
    'aiListModels',
    'aiTestModel',
    'aiNmemStatus',
    'aiConvEnsure',
    'aiMcpListTools',
    'aiMcpProbe',
    'aiWebSearchTest'
  ]) {
    assert.match(preloadSource, new RegExp(`\\b${method}:`), `${method} must be exposed by preload`)
  }
  assert.match(aiHandlersSource, /ipcMain\.handle\('ai:model:test'/)
  assert.match(aiHandlersSource, /ipcMain\.handle\('ai:nmem:status'/)
  assert.match(aiHandlersSource, /ipcMain\.handle\(\s*'ai:conv:ensure'/)
  assert.match(aiHandlersSource, /ipcMain\.handle\('ai:mcp:probe'/)
  assert.match(
    aiHandlersSource,
    /ipcMain\.handle\(\s*'ai:websearch:test'/,
    'web search probe must be registered'
  )
  assert.match(
    aiHandlersSource,
    /new OutlineGenerator\(\{[\s\S]*?resolveEngine\(mergeAiSettings\(settingsService\.get\(\)\.ai\), 'aux'\)/,
    '大纲生成必须走辅助任务引擎（不再有独立 outline 分配）'
  )
  console.log('  ok AI settings actions wired through preload and IPC')

  console.log('AI settings panel result: 2 passed')
}

void run()

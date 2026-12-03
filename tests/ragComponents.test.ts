import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AiSourceRef, BookData } from '../src/global'

async function run(): Promise<void> {
  console.log('\nRAG components')
  const { default: NmemBanner } = await import('../src/components/ai/NmemBanner')
  const { default: EvidencePanel } = await import('../src/components/ai/EvidencePanel')
  const { default: CitationPopover } = await import('../src/components/ai/CitationPopover')
  const chatPanelModule = await import('../src/components/ai/AiChatPanel')
  const findSourceBlockId = (
    chatPanelModule as unknown as {
      findSourceBlockId?: (book: BookData, source: AiSourceRef) => string
    }
  ).findSourceBlockId

  const source: AiSourceRef = {
    index: 1,
    memoryId: 'memory-1',
    content: '这是一段可以核对的书内原文。',
    source: '[bookId=book-1][ch=1] 第二章',
    score: 0.91,
    bookId: 'book-1',
    chapterIndex: 1,
    chapterTitle: '第二章'
  }

  // 远程 nmem 已停用：横幅只保留本地向量进度，无远程离线/重试提示
  const banner = renderToStaticMarkup(createElement(NmemBanner, { isConfigured: true }))
  assert.doesNotMatch(banner, /知识库未连接/)
  assert.doesNotMatch(banner, /重试/)
  assert.doesNotMatch(banner, /同步本书/)

  const searching = renderToStaticMarkup(
    createElement(EvidencePanel, { status: 'searching', sources: [] })
  )
  assert.match(searching, /本轮过程/)
  assert.match(searching, /检索中|书内/)
  const done = renderToStaticMarkup(
    createElement(EvidencePanel, {
      status: 'done',
      sources: [source],
      webSearchUsed: true,
      webSources: [
        {
          index: 1,
          title: '示例网页',
          url: 'https://example.com/a',
          snippet: '摘要',
          provider: 'ollama',
          sourceType: '网页',
          fetchedAt: '2026-01-01T00:00:00.000Z'
        }
      ],
      toolTraces: [
        {
          name: 'search_book',
          ok: true,
          summary: '命中 1 条',
          arguments: '{"query":"辩证法"}',
          result: '命中片段正文',
          phase: 'done'
        },
        { name: 'mcp_zotero_search_items', ok: true, summary: '命中 2 条' }
      ]
    })
  )
  assert.match(done, /本轮过程/)
  assert.match(done, /书内 1/)
  assert.match(done, /联网 1/)
  assert.match(done, /MCP/)
  assert.match(done, /工具 2/)
  // 工具卡片默认收起（成功且已结束）：一行摘要仍在，展开正文（如何调用/返回结果/命中片段）默认不渲染
  assert.match(done, /书内检索/)
  assert.match(done, /命中 1 条/)
  assert.match(done, /MCP·zotero·search_items/)
  assert.doesNotMatch(done, /如何调用/)
  assert.doesNotMatch(done, /返回结果/)
  assert.doesNotMatch(done, /辩证法/)
  assert.doesNotMatch(done, /命中片段正文/)
  // 来源并入工具行后不再有「书内记忆」标题；书内片段仍在 search_book 行内（展开后可见）
  assert.doesNotMatch(done, /书内记忆/)

  // 联网来源逐条列表（替代旧胶囊）：编号与回答里的 [W1] 对齐，标题/摘要/链接一眼可见
  const webList = renderToStaticMarkup(
    createElement(EvidencePanel, {
      status: 'done',
      webSearchUsed: true,
      webSources: [
        {
          index: 1,
          citeKey: 'W1',
          kind: 'web',
          title: '示例网页',
          url: 'https://example.com/a',
          snippet: '网页摘要正文',
          provider: 'ddg',
          sourceType: '网页',
          fetchedAt: '2026-01-01T00:00:00.000Z'
        }
      ]
    })
  )
  assert.match(webList, /W1/, '引用编号与回答里的 [W1] 对齐')
  assert.match(webList, /示例网页/)
  assert.match(webList, /网页摘要正文/)
  assert.match(webList, /打开原始链接/)
  assert.doesNotMatch(webList, /来自example\.com/, '不再是只显示域名的胶囊')

  // 工具卡展开：结构化命中列表 + 参数键值行；裸 JSON 收进「查看原始返回」默认不渲染
  const expandedWebTool = renderToStaticMarkup(
    createElement(EvidencePanel, {
      status: 'done',
      webSearchUsed: true,
      webSources: [
        {
          index: 1,
          citeKey: 'W1',
          kind: 'web',
          title: '德勒兹条目',
          url: 'https://example.com/d',
          snippet: '第一条摘要',
          provider: 'tavily',
          sourceType: '智谱搜索',
          fetchedAt: '2026-01-01T00:00:00.000Z'
        },
        {
          index: 2,
          citeKey: 'W2',
          kind: 'web',
          title: '第二条来源',
          url: 'https://example.com/e',
          snippet: '第二条摘要',
          provider: 'tavily',
          sourceType: '智谱搜索',
          fetchedAt: '2026-01-01T00:00:00.000Z'
        }
      ],
      toolTraces: [
        {
          name: 'web_search',
          ok: false,
          durationMs: 4534,
          summary: '命中 2 条',
          arguments: '{"query":"Deleuze empiricism"}',
          result: JSON.stringify({ count: 2, results: [{ cite: 'W1', title: '德勒兹条目' }] }),
          phase: 'done'
        }
      ]
    })
  )
  assert.match(expandedWebTool, /命中内容/, '展开后先给结构化命中列表')
  assert.match(expandedWebTool, /德勒兹条目/)
  assert.match(expandedWebTool, /第一条摘要/)
  assert.match(expandedWebTool, /Deleuze empiricism/, '扁平参数渲染为键值行')
  assert.doesNotMatch(expandedWebTool, /"count"/, '裸 JSON 不再渲染（连折叠入口都不留）')
  assert.doesNotMatch(expandedWebTool, /原始返回/)
  assert.doesNotMatch(expandedWebTool, /bg-gray-950/, '不再用黑底大 JSON 块')
  console.log('  ok tool trace renders structured hits instead of raw JSON')

  const { default: ChatMessages } = await import('../src/components/ai/ChatMessages')
  const citedAnswer = renderToStaticMarkup(
    createElement(ChatMessages, {
      messages: [
        {
          id: 'a-cite',
          role: 'assistant',
          parts: [{ type: 'text', text: '书内 [1] 网页 [W1] 论文 [A1]' }],
          createdAt: '2026-08-13T00:00:00.000Z',
          status: 'complete',
          sources: [source],
          webSources: [
            {
              index: 1,
              citeKey: 'W1',
              kind: 'web',
              title: '示例网页',
              url: 'https://example.com/a',
              snippet: '摘要',
              provider: 'ddg',
              sourceType: '网页',
              fetchedAt: '2026-01-01T00:00:00.000Z'
            },
            {
              index: 2,
              citeKey: 'A1',
              kind: 'academic',
              title: '示例论文',
              url: 'https://example.com/p',
              snippet: '论文摘要',
              provider: 'semantic-scholar',
              sourceType: '学术',
              fetchedAt: '2026-01-01T00:00:00.000Z'
            }
          ]
        }
      ],
      isStreaming: false
    })
  )
  assert.match(citedAnswer, /ting-ear-citation-1|查看书内来源/)
  assert.match(citedAnswer, /ting-ear-web-W1|查看网页来源/)
  assert.match(citedAnswer, /ting-ear-web-A1|查看论文来源/)

  // 真实路径回归：聊天区工具卡走 ChatMessages → TimelineStep → ToolTraceCard
  // （曾漏传来源，导致「命中 2 条」下面仍是一坨裸 JSON；测试只渲染 EvidencePanel 所以没抓到）
  const timelineTool = renderToStaticMarkup(
    createElement(ChatMessages, {
      messages: [
        {
          id: 'a-tool-render',
          role: 'assistant',
          parts: [{ type: 'text', text: '按 [W1] 的说法…' }],
          createdAt: '2026-01-01T00:00:00.000Z',
          status: 'complete',
          webSources: [
            {
              index: 1,
              citeKey: 'W1',
              kind: 'web',
              title: '德勒兹条目',
              url: 'https://example.com/d',
              snippet: '第一条摘要',
              provider: 'tavily',
              sourceType: '智谱搜索',
              fetchedAt: '2026-01-01T00:00:00.000Z'
            },
            {
              index: 2,
              citeKey: 'W2',
              kind: 'web',
              title: '第二条来源',
              url: 'https://example.com/e',
              snippet: '第二条摘要',
              provider: 'tavily',
              sourceType: '智谱搜索',
              fetchedAt: '2026-01-01T00:00:00.000Z'
            }
          ],
          toolTraces: [
            {
              name: 'web_search',
              ok: false,
              durationMs: 3704,
              summary: '命中 2 条',
              arguments: '{"query":"Deleuze empiricism"}',
              result: JSON.stringify({ count: 2, results: [{ cite: 'W1' }] }),
              phase: 'done'
            }
          ]
        }
      ],
      isStreaming: false
    })
  )
  assert.match(timelineTool, /命中内容/, '聊天时间线工具卡也要给结构化命中列表')
  assert.match(timelineTool, /德勒兹条目/)
  assert.match(timelineTool, /第二条摘要/)
  assert.match(timelineTool, /Deleuze empiricism/, '参数仍是键值行')
  assert.doesNotMatch(timelineTool, /"count"/, '聊天区同样不铺裸 JSON')
  assert.doesNotMatch(timelineTool, /原始返回/)
  console.log('  ok chat timeline tool card renders structured hits (real path)')

  const citation = renderToStaticMarkup(
    createElement(CitationPopover, { source, onNavigate: () => undefined })
  )
  assert.match(citation, /\[1\]/)
  // SourcePopover 弹层内容仅展开后渲染，静态标记只含触发钮
  assert.match(citation, /查看书内来源/)

  assert.equal(typeof findSourceBlockId, 'function')
  const book = {
    id: 'book-1',
    title: '测试书',
    author: '',
    filePath: '',
    format: 'md',
    sentences: ['第一段。', '真正引用位于第二段。'],
    chapters: [{ title: '第一章', startIndex: 0, sentenceCount: 2 }],
    currentChapterIndex: 0,
    currentSentenceIndex: 0,
    progressPercent: 0,
    isCompleted: false,
    addedAt: '',
    lastReadAt: '',
    structure: [
      {
        title: '第一章',
        level: 1,
        sentenceRange: [0, 2],
        blocks: [
          { blockId: 'block-1', type: 'paragraph', text: '第一段。', ttsSkip: false, sentenceRange: [0, 1] },
          { blockId: 'block-2', type: 'paragraph', text: '真正引用位于第二段。', ttsSkip: false, sentenceRange: [1, 2] }
        ]
      }
    ]
  } satisfies BookData
  assert.equal(findSourceBlockId!(book, { ...source, chapterIndex: 0, content: '引用位于第二段' }), 'block-2')

  const legacyBook: BookData = {
    ...book,
    structure: undefined,
    sentences: ['第1句', '第2句', '第3句', '第4句', '第5句', '旧书引用在第6句', '第7句'],
    chapters: [{ title: '第一章', startIndex: 0, sentenceCount: 7 }]
  }
  assert.equal(
    findSourceBlockId!(legacyBook, { ...source, chapterIndex: 0, content: '引用在第6句' }),
    'legacy-book-1-0-5'
  )

  console.log('  ok renders offline recovery, retrieval progress, and navigable citations')
  console.log('RAG components result: 1 passed')
}

void run()

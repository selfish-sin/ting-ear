import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useBookStore } from '../src/stores/bookStore'
import { usePlayerStore } from '../src/stores/playerStore'
import type { BookData } from '../src/global'

function createBook(structured: boolean): BookData {
  const sentences = [
    '第一段正文包含足够的信息用于结构化阅读页面测试。',
    '第二段正文继续验证当前句子的高亮状态。'
  ]
  return {
    id: structured ? 'structured-book' : 'legacy-book',
    title: structured ? '结构化测试书' : '旧书测试',
    author: '测试作者',
    filePath: structured ? 'structured.md' : 'legacy.txt',
    format: structured ? 'md' : 'txt',
    sentences,
    chapters: [{ title: '第一章', startIndex: 0, sentenceCount: sentences.length }],
    currentChapterIndex: 0,
    currentSentenceIndex: 0,
    progressPercent: 0,
    isCompleted: false,
    addedAt: '2026-07-25T00:00:00.000Z',
    lastReadAt: '2026-07-25T00:00:00.000Z',
    structure: structured
      ? [
          {
            title: '第一章',
            level: 1,
            sentenceRange: [0, sentences.length],
            blocks: [
              {
                blockId: 'block-1',
                type: 'paragraph',
                text: sentences.join(''),
                ttsSkip: false,
                sentenceRange: [0, sentences.length]
              }
            ]
          }
        ]
      : undefined
  }
}

async function run(): Promise<void> {
  console.log('\nReader components')
  try {
    const [
      { default: ModeSwitch },
      { AiReaderContent },
      { default: ContentCard },
      { hasEquivalentChapterHeading }
    ] = await Promise.all([
      import('../src/components/reader/ModeSwitch'),
      import('../src/components/reader/AiReaderView'),
      import('../src/components/reader/ContentCard'),
      import('../src/components/reader/ContentCards')
    ])

    const structuredBook = createBook(true)
    useBookStore.getState().setCurrentBook(structuredBook)
    usePlayerStore.setState({ currentSentenceIndex: 1 })

    const switchMarkup = renderToStaticMarkup(createElement(ModeSwitch))
    assert.match(switchMarkup, /AI 阅读/)
    assert.match(switchMarkup, /听书/)
    assert.match(switchMarkup, /aria-pressed="true"/)

    const structuredMarkup = renderToStaticMarkup(
      createElement(AiReaderContent, {
        currentBook: structuredBook,
        sentences: structuredBook.sentences,
        currentSentenceIndex: 1,
        isLoading: false
      })
    )
    assert.match(structuredMarkup, /第一章/)
    assert.match(structuredMarkup, /data-chapter-title="true"/)
    assert.match(structuredMarkup, /第二段正文/)
    assert.match(structuredMarkup, /data-active="true"/)
    assert.match(structuredMarkup, /AI 对话/)

    const immersiveMarkup = renderToStaticMarkup(
      createElement(AiReaderContent, {
        currentBook: structuredBook,
        sentences: structuredBook.sentences,
        currentSentenceIndex: 1,
        isLoading: false,
        immersive: true
      })
    )
    assert.match(immersiveMarkup, /data-chapter-title="true"/)
    // AI 侧栏懒挂载：首次点开才挂（避免进书就跑 initialize），静态渲染不出现在输出里
    assert.doesNotMatch(immersiveMarkup, /data-ai-chat-host="mounted"/)
    assert.match(
      readFileSync(join(process.cwd(), 'src/components/reader/AiReaderView.tsx'), 'utf8'),
      /const \[aiPanelMounted, setAiPanelMounted\] = useState\(false\)/
    )

    const legacyBook = createBook(false)
    const fallbackMarkup = renderToStaticMarkup(
      createElement(AiReaderContent, {
        currentBook: legacyBook,
        sentences: legacyBook.sentences,
        currentSentenceIndex: 0,
        isLoading: false
      })
    )
    assert.match(fallbackMarkup, /第一段正文/)

    assert.equal(hasEquivalentChapterHeading(structuredBook.structure![0]), false)
    assert.equal(
      hasEquivalentChapterHeading({
        ...structuredBook.structure![0],
        blocks: [
          {
            blockId: 'chapter-heading',
            type: 'heading',
            level: 1,
            text: '第一章',
            ttsSkip: true,
            sentenceRange: [0, 0]
          },
          ...structuredBook.structure![0].blocks
        ]
      }),
      true
    )

    const headingMarkup = renderToStaticMarkup(
      createElement(ContentCard, {
        block: {
          blockId: 'readable-heading',
          type: 'heading',
          level: 2,
          text: '可朗读标题',
          ttsSkip: false,
          sentenceRange: [0, 1]
        },
        sentences: ['可朗读标题'],
        currentSentenceIndex: 1,
        onSpeakRaw: async () => undefined
      })
    )
    assert.match(headingMarkup, /aria-label="朗读本段"/)
    assert.match(headingMarkup, /pr-8/)

    const paragraphMarkup = renderToStaticMarkup(
      createElement(ContentCard, {
        block: structuredBook.structure![0].blocks[0],
        sentences: structuredBook.sentences,
        currentSentenceIndex: -1
      })
    )
    assert.match(paragraphMarkup, /reader-paragraph/)
    assert.doesNotMatch(paragraphMarkup, /border-gray-200 bg-white/)

    const quoteMarkup = renderToStaticMarkup(
      createElement(ContentCard, {
        block: {
          ...structuredBook.structure![0].blocks[0],
          blockId: 'quote-block',
          type: 'quote'
        },
        sentences: structuredBook.sentences,
        currentSentenceIndex: -1
      })
    )
    assert.match(quoteMarkup, /border-l-emerald-500/)

    const globalCss = readFileSync(join(process.cwd(), 'src/styles/globals.css'), 'utf8')
    assert.match(globalCss, /:focus-visible/)
    assert.match(globalCss, /prefers-reduced-motion:\s*reduce/)

    // 本章简述面板：有 summary 时渲染一键复制按钮；内容区阻止原生拖拽（可拖选复制）
    const { default: ChapterOutlinePanel } = await import(
      '../src/components/reader/ChapterOutlinePanel'
    )
    const outlineChapter: import('../src/global').StructuredChapter = {
      title: '第一章 起点',
      level: 1,
      blocks: [],
      sentenceRange: [0, 5]
    }
    const outlineRecord: import('../src/global').ChapterOutlineRecord = {
      bookId: 'book-1',
      chapterKey: '0:0:5',
      chapterIndex: 0,
      contentHash: 'hash-1',
      status: 'generated',
      schemaVersion: 3,
      summary: '主角抵达小镇，发现尘封的信件。'
    }
    const outlineWithSummary = renderToStaticMarkup(
      createElement(ChapterOutlinePanel, {
        chapter: outlineChapter,
        record: outlineRecord,
        onGenerate: () => undefined
      })
    )
    assert.match(outlineWithSummary, /title="复制简述原文"/)
    assert.match(outlineWithSummary, /主角抵达小镇/)
    const outlineWithoutSummary = renderToStaticMarkup(
      createElement(ChapterOutlinePanel, {
        chapter: outlineChapter,
        record: { ...outlineRecord, status: 'short_chapter', summary: undefined },
        onGenerate: () => undefined
      })
    )
    assert.doesNotMatch(outlineWithoutSummary, /title="复制简述原文"/)
    // 源级契约：内容容器阻止拖拽幽灵；组件为 memo 导出（句子索引变化不重渲染）
    const outlineSource = readFileSync(
      join(process.cwd(), 'src/components/reader/ChapterOutlinePanel.tsx'),
      'utf8'
    )
    assert.match(outlineSource, /onDragStart=\{\(event\) => event\.preventDefault\(\)\}/)
    assert.match(outlineSource, /memo\(ChapterOutlinePanelImpl\)/)

    const readerSource = readFileSync(
      join(process.cwd(), 'src/components/reader/AiReaderView.tsx'),
      'utf8'
    )
    assert.doesNotMatch(
      readerSource,
      /const \{ currentBook, sentences, isLoading \} = useBookStore\(\)/
    )
    assert.match(readerSource, /useBookStore\(\(state\) => state\.currentBook\)/)
    assert.match(readerSource, /useBookStore\(\(state\) => state\.sentences\)/)
    assert.match(readerSource, /useBookStore\(\(state\) => state\.isLoading\)/)

    // 自由缩放：舞台注入缩放字号、控件在正文底部条（不占拥挤顶栏）、沉浸时隐藏、虚拟列表重测
    assert.match(structuredMarkup, /data-reader-zoom="100%"/)
    assert.match(structuredMarkup, /font-size:17px/)
    assert.match(structuredMarkup, /data-scale-slider="true"/)
    assert.match(structuredMarkup, /data-reader-zoom-reset="true"/)
    assert.doesNotMatch(structuredMarkup, /data-reader-zoom-controls="true"/)
    assert.match(structuredMarkup, /data-scale-slider="true"[\s\S]*data-reader-char-count="true"/)
    assert.doesNotMatch(immersiveMarkup, /data-scale-slider="true"/)
    assert.match(immersiveMarkup, /data-reader-zoom="100%"/)
    assert.match(paragraphMarkup, /text-\[1em\]/)
    assert.match(readerSource, /useReaderZoom\(zoomScopeRef\)/)
    assert.match(readerSource, /readerFontPx\(zoom\)/)
    assert.match(readerSource, /<ScaleSlider/)
    assert.match(
      readFileSync(join(process.cwd(), 'src/components/BookShelf.tsx'), 'utf8'),
      /<ScaleSlider/
    )
    assert.match(
      readFileSync(join(process.cwd(), 'src/components/reader/ContentCards.tsx'), 'utf8'),
      /\[visibleBlocks, chapter\?\.title, zoom\]/
    )
    assert.match(
      readFileSync(join(process.cwd(), 'src/shortcuts.ts'), 'utf8'),
      /自由缩放阅读正文/
    )

    // 共享缩放零件：滑条参数与边界禁用态
    const { ScaleSlider } = await import('../src/components/ui/ScaleSlider')
    const sliderProps = {
      min: 0.5,
      max: 2,
      step: 0.05,
      buttonStep: 0.1,
      onChange: () => undefined,
      label: '阅读正文缩放'
    }
    const sliderMarkup = renderToStaticMarkup(
      createElement(ScaleSlider, { ...sliderProps, value: 1, valueLabel: '100%' })
    )
    assert.match(sliderMarkup, /type="range"/)
    assert.match(sliderMarkup, /min="0.5"/)
    assert.match(sliderMarkup, /max="2"/)
    assert.match(sliderMarkup, /step="0.05"/)
    assert.match(sliderMarkup, /阅读正文缩放：100%/)
    // className 里有 Tailwind 的 disabled: 变体字样，必须精确匹配真正的 disabled 属性
    assert.doesNotMatch(sliderMarkup, /disabled=""/)
    const minMarkup = renderToStaticMarkup(createElement(ScaleSlider, { ...sliderProps, value: 0.5 }))
    assert.match(minMarkup, /disabled=""/)

    console.log('  ok renders chapter contracts, continuous paragraphs, semantic blocks, and accessible controls')
    console.log('Reader components result: 2 passed')
  } catch (error) {
    assert.fail(`reader components should satisfy the rendering contract: ${(error as Error).message}`)
  } finally {
    useBookStore.setState({ currentBook: null, sentences: [], chapters: [] })
    usePlayerStore.getState().reset()
  }
}

void run()

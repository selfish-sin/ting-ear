import assert from 'node:assert/strict'
import {
  fallbackSuggestions,
  parseSuggestionList,
  withSuggestionFallbacks
} from '../electron/services/ai/suggestions-parser'

async function run(): Promise<void> {
  console.log('\nSuggestions parser')

  // 1. 标准多行编号输出
  {
    const raw = '1. 温病卫分证与伤寒太阳表证的鉴别要点是什么？\n2. 气分热盛证如何选方？\n3. 湿温病治疗需要注意什么？'
    assert.deepEqual(parseSuggestionList(raw), [
      '温病卫分证与伤寒太阳表证的鉴别要点是什么？',
      '气分热盛证如何选方？',
      '湿温病治疗需要注意什么？'
    ])
    console.log('  ok multi-line numbered list')
  }

  // 2. 单行多个编号项（模型爱把 1. 2. 3. 挤在一行）
  {
    const raw = '1. 卫气营血辨证怎么用？2. 银翘散如何加减？3. 气分热盛如何选方？'
    assert.deepEqual(parseSuggestionList(raw), [
      '卫气营血辨证怎么用？',
      '银翘散如何加减？',
      '气分热盛如何选方？'
    ])
    console.log('  ok single-line numbered items')
  }

  // 3. 单行多个问句（无编号）
  {
    const raw = '卫分证怎么鉴别？气分证怎么选方？营分证有何特点？'
    assert.deepEqual(parseSuggestionList(raw), [
      '卫分证怎么鉴别？',
      '气分证怎么选方？',
      '营分证有何特点？'
    ])
    console.log('  ok single-line multiple questions')
  }

  // 4. markdown 加粗 + 编号包裹
  {
    const raw = '**1. 温病与伤寒的区别是什么？**\n**2. 血分证的临床表现有哪些？**'
    assert.deepEqual(parseSuggestionList(raw), [
      '温病与伤寒的区别是什么？',
      '血分证的临床表现有哪些？'
    ])
    console.log('  ok markdown bold wrapped')
  }

  // 5. 引号 / 书名号包裹
  {
    const raw = '「温病条辨的成书背景是什么？」\n《温热论》有哪些核心观点？'
    assert.deepEqual(parseSuggestionList(raw), [
      '温病条辨的成书背景是什么？',
      '《温热论》有哪些核心观点？'
    ])
    console.log('  ok quote wrapped')
  }

  // 6. 超长整段输出 → 按句读切
  {
    const raw = '你可以追问温病卫分证的鉴别要点。也可以问气分热盛证的选方思路。或者湿温病的治疗注意事项。'
    const out = parseSuggestionList(raw)
    assert.equal(out.length, 3)
    assert.ok(out.every((s) => s.length >= 6 && s.length <= 60))
    console.log('  ok long paragraph split by sentence punctuation')
  }

  // 7. 带“你可以追问：”前缀
  {
    const raw = '你可以追问：温病为什么会发热？\n也可以问：为什么说温病先犯上焦？'
    assert.deepEqual(parseSuggestionList(raw), [
      '温病为什么会发热？',
      '为什么说温病先犯上焦？'
    ])
    console.log('  ok filler prefix stripped')
  }

  // 8. 小数（1.5）不被误当编号切分
  {
    const raw = '热退后体温还会回升 1.5 度吗？'
    assert.deepEqual(parseSuggestionList(raw), ['热退后体温还会回升 1.5 度吗？'])
    console.log('  ok decimal not split')
  }

  // 9. 空 / 垃圾输出 → 空列表
  {
    assert.deepEqual(parseSuggestionList(''), [])
    assert.deepEqual(parseSuggestionList('好的'), [])
    assert.deepEqual(parseSuggestionList('   \n\n  '), [])
    console.log('  ok empty/garbage yields empty list')
  }

  // 10. 去重 + 最多 3 条
  {
    const raw = '第一个问题是什么？\n第二个问题是什么？\n第三个问题是什么？\n第一个问题是什么？\n第四个问题是什么？'
    const out = parseSuggestionList(raw)
    assert.equal(out.length, 3)
    assert.ok(!out.includes('第一个问题是什么？') || out.filter((s) => s === '第一个问题是什么？').length === 1)
    console.log('  ok dedupe and capped at 3')
  }

  // 11. 解析为空 → 兜底问题补齐 3 条（带书名）
  {
    const fb = withSuggestionFallbacks([], '温病学')
    assert.deepEqual(fb, [
      '关于《温病学》，还有哪些值得深入了解的内容？',
      '这个说法有什么依据？',
      '能举个具体例子说明吗？'
    ])
    console.log('  ok empty parse padded with fallbacks')
  }

  // 12. 解析 1 条 → 保留在前，补到 3 条
  {
    const fb = withSuggestionFallbacks(['温病为什么会发热？'], '温病学')
    assert.deepEqual(fb, [
      '温病为什么会发热？',
      '关于《温病学》，还有哪些值得深入了解的内容？',
      '这个说法有什么依据？'
    ])
    console.log('  ok partial parse padded with fallbacks')
  }

  // 13. 解析 3 条 → 原样返回，不加兜底
  {
    const three = ['A问题是什么？', 'B问题是什么？', 'C问题是什么？']
    assert.deepEqual(withSuggestionFallbacks(three, '温病学'), three)
    console.log('  ok full parse unchanged')
  }

  // 14. 无书名兜底
  {
    const fb = fallbackSuggestions()
    assert.deepEqual(fb, [
      '刚才的内容能再展开讲讲吗？',
      '这个说法有什么依据？',
      '能举个具体例子说明吗？'
    ])
    console.log('  ok generic fallback without book title')
  }

  console.log('Suggestions parser: all passed')
}

void run()

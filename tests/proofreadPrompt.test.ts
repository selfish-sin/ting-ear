import assert from 'node:assert/strict'
import {
  RECOMMENDED_PROOFREAD_PROMPT,
  buildProofreadPrompt
} from '../src/utils/proofreadPrompt'

function run(): void {
  // 占位符替换：书名注入后不再残留 {{书名}}
  const filled = buildProofreadPrompt('温病学')
  assert.equal(filled.includes('{{书名}}'), false)
  assert.ok(filled.includes('《温病学》'))

  // 多次出现只替换一次语义（书名含占位符形字符也不递归）
  const weird = buildProofreadPrompt('{{书名}}2')
  assert.equal(weird.includes('{{书名}}2'), true)

  // 模板要点齐备：修错不改内容 / 清理垃圾 / 不留标注 / 纯正文输出
  for (const key of ['只修错、不改内容', '清理垃圾', '不要加【补全】【校注】类标注', '只输出精校后的正文本身']) {
    assert.ok(RECOMMENDED_PROOFREAD_PROMPT.includes(key), `模板应包含「${key}」`)
  }

  console.log('ok proofreadPrompt')
}

run()

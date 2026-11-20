/**
 * 后台记忆整合契约测试：默认值、归一化、状态与 IPC 通道。
 * Run: npm run test:one -- tests/memoryDreamContract.test.ts
 */
import {
  createEmptyDreamStatus,
  DEFAULT_DREAM_SETTINGS,
  MEMORY_DREAM_CHANNELS,
  normalizeDreamSettings
} from '../electron/services/ai/memory-dream-contract'

let passed = 0
let failed = 0

function check(label: string, fn: () => boolean): void {
  try {
    if (fn()) {
      passed++
      console.log(`  ok ${label}`)
    } else {
      failed++
      console.log(`  fail ${label} - assertion returned false`)
    }
  } catch (error) {
    failed++
    console.log(`  fail ${label} - threw: ${(error as Error).message}`)
  }
}

check('默认阈值 1000 字 / 3 段', () => {
  return DEFAULT_DREAM_SETTINGS.memoryMinChars === 1000 && DEFAULT_DREAM_SETTINGS.memoryMinSegments === 3
})

check('默认调度参数', () => {
  return (
    DEFAULT_DREAM_SETTINGS.dreamIdleMinutes === 10 &&
    DEFAULT_DREAM_SETTINGS.dreamDailyAt === '03:00' &&
    DEFAULT_DREAM_SETTINGS.dreamStartupDelaySec === 60 &&
    DEFAULT_DREAM_SETTINGS.dreamMaxSessionsPerRun === 5 &&
    DEFAULT_DREAM_SETTINGS.dreamCrossBookEnabled === true
  )
})

check('跨书整合可以单独关闭', () => {
  return normalizeDreamSettings({ dreamCrossBookEnabled: false }).dreamCrossBookEnabled === false
})

check('未配置时归一化得到默认值', () => {
  const normalized = normalizeDreamSettings(undefined)
  return JSON.stringify(normalized) === JSON.stringify(DEFAULT_DREAM_SETTINGS)
})

check('部分配置保留用户值', () => {
  const normalized = normalizeDreamSettings({
    memoryMinChars: 1500,
    dreamDailyAt: '04:30',
    dreamMaxSessionsPerRun: 8
  })
  return (
    normalized.memoryMinChars === 1500 &&
    normalized.dreamDailyAt === '04:30' &&
    normalized.dreamMaxSessionsPerRun === 8 &&
    normalized.memoryMinSegments === DEFAULT_DREAM_SETTINGS.memoryMinSegments
  )
})

check('非法数值与时间回退/夹紧', () => {
  const normalized = normalizeDreamSettings({
    memoryMinChars: -1,
    memoryMinSegments: Number.NaN,
    dreamIdleMinutes: 99999,
    dreamDailyAt: '25:99',
    dreamStartupDelaySec: -5,
    dreamMaxSessionsPerRun: 999
  })
  return (
    normalized.memoryMinChars === 0 &&
    normalized.memoryMinSegments === DEFAULT_DREAM_SETTINGS.memoryMinSegments &&
    normalized.dreamIdleMinutes === 24 * 60 &&
    normalized.dreamDailyAt === DEFAULT_DREAM_SETTINGS.dreamDailyAt &&
    normalized.dreamStartupDelaySec === 0 &&
    normalized.dreamMaxSessionsPerRun === 50
  )
})

check('IPC 通道名唯一且带 memory:dream 前缀', () => {
  const names = Object.values(MEMORY_DREAM_CHANNELS)
  return (
    names.length === new Set(names).size &&
    names.every((name) => name.startsWith('memory:dream:')) &&
    MEMORY_DREAM_CHANNELS.status === 'memory:dream:status'
  )
})

check('初始状态结构完整', () => {
  const status = createEmptyDreamStatus(true)
  return (
    status.enabled &&
    !status.running &&
    status.queueCount === 0 &&
    status.queueChars === 0 &&
    status.lastRun === null &&
    status.nextRunAt === null &&
    status.lastError === null
  )
})

check('初始状态可携带错误', () => {
  const status = createEmptyDreamStatus(false, 'boom')
  return status.enabled === false && status.lastError === 'boom'
})

console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'} ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)

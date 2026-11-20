/**
 * 后台记忆整合（Dream）的纯契约：设置默认值、归一化与 IPC 通道名。
 * 不依赖 electron，便于在 tsx 测试中直接引用。
 */

import type { DreamStatus } from '../../../src/global'

export interface DreamSettings {
  /** 触发一次整合所需的累计有效字数 */
  memoryMinChars: number
  /** 单会话进入整合所需的最少评论/提问段数 */
  memoryMinSegments: number
  /** 系统空闲多少分钟后允许补跑 */
  dreamIdleMinutes: number
  /** 每日全库维护时间 HH:mm */
  dreamDailyAt: string
  /** 启动后多少秒允许补跑 */
  dreamStartupDelaySec: number
  /** 单次 Deep 最多处理的会话数 */
  dreamMaxSessionsPerRun: number
  /** 是否允许跨书整合（默认开启） */
  dreamCrossBookEnabled: boolean
}

export const DEFAULT_DREAM_SETTINGS: DreamSettings = {
  memoryMinChars: 1000,
  memoryMinSegments: 3,
  dreamIdleMinutes: 10,
  dreamDailyAt: '03:00',
  dreamStartupDelaySec: 60,
  dreamMaxSessionsPerRun: 5,
  dreamCrossBookEnabled: true
}

export const DREAM_LIMITS = {
  maxSessionsPerRun: 50,
  maxMinChars: 100_000,
  maxIdleMinutes: 24 * 60
} as const

/**
 * 单会话自动尝试上限（单点）：Deep 达到后不再消耗模型；
 * 调度器也不再把这类 failed 项当成「待整理」，否则空闲时每 60s 空转一轮。
 */
export const DREAM_MAX_ATTEMPTS = 3

export const MEMORY_DREAM_CHANNELS = {
  status: 'memory:dream:status',
  run: 'memory:dream:run',
  cancel: 'memory:dream:cancel',
  queueRemove: 'memory:dream:queueRemove',
  queueClear: 'memory:dream:queueClear',
  retryFailed: 'memory:dream:retryFailed',
  activity: 'memory:dream:activity',
  changed: 'memory:dream:changed'
} as const

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

/** 容错归一化：非法值回退默认，数值夹在安全区间内 */
export function normalizeDreamSettings(input?: Partial<DreamSettings> | null): DreamSettings {  return {
    memoryMinChars: clampInt(
      input?.memoryMinChars,
      0,
      DREAM_LIMITS.maxMinChars,
      DEFAULT_DREAM_SETTINGS.memoryMinChars
    ),
    memoryMinSegments: clampInt(
      input?.memoryMinSegments,
      1,
      100,
      DEFAULT_DREAM_SETTINGS.memoryMinSegments
    ),
    dreamIdleMinutes: clampInt(
      input?.dreamIdleMinutes,
      1,
      DREAM_LIMITS.maxIdleMinutes,
      DEFAULT_DREAM_SETTINGS.dreamIdleMinutes
    ),
    dreamDailyAt:
      typeof input?.dreamDailyAt === 'string' && TIME_PATTERN.test(input.dreamDailyAt)
        ? input.dreamDailyAt
        : DEFAULT_DREAM_SETTINGS.dreamDailyAt,
    dreamStartupDelaySec: clampInt(
      input?.dreamStartupDelaySec,
      0,
      3600,
      DEFAULT_DREAM_SETTINGS.dreamStartupDelaySec
    ),
    dreamMaxSessionsPerRun: clampInt(
      input?.dreamMaxSessionsPerRun,
      1,
      DREAM_LIMITS.maxSessionsPerRun,
      DEFAULT_DREAM_SETTINGS.dreamMaxSessionsPerRun
    ),
    dreamCrossBookEnabled: input?.dreamCrossBookEnabled !== false
  }
}

/** 初始/异常状态：队列未就绪时也可安全返回给渲染层 */
export function createEmptyDreamStatus(
  enabled: boolean,
  lastError: string | null = null
): DreamStatus {
  return {
    enabled,
    running: false,
    queueCount: 0,
    queueChars: 0,
    lastRun: null,
    nextRunAt: null,
    lastError
  }
}

import assert from 'node:assert/strict'
import {
  READER_BASE_FONT_PX,
  READER_ZOOM_DEFAULT,
  READER_ZOOM_MAX,
  READER_ZOOM_MIN,
  READER_ZOOM_STEP,
  READER_ZOOM_STORAGE_KEY,
  READER_ZOOM_WHEEL_STEP,
  clampReaderZoom,
  formatReaderZoom,
  readerFontPx,
  readReaderZoom,
  stepReaderZoom,
  writeReaderZoom
} from '../src/utils/readerZoom'

interface MemStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  values: Map<string, string>
}

function memStorage(initial: Record<string, string> = {}): MemStorage {
  const values = new Map<string, string>(Object.entries(initial))
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
    values
  }
}

async function run(): Promise<void> {
  console.log('\nReader zoom')
  try {
    assert.equal(READER_BASE_FONT_PX, 17)
    assert.equal(READER_ZOOM_DEFAULT, 1)
    assert.equal(READER_ZOOM_MIN, 0.5)
    assert.equal(READER_ZOOM_MAX, 2)
    assert.equal(READER_ZOOM_STEP, 0.1)
    assert.equal(READER_ZOOM_WHEEL_STEP, 0.05)

    // 钳制 + 1% 网格收敛
    assert.equal(clampReaderZoom(1), 1)
    assert.equal(clampReaderZoom(0.01), READER_ZOOM_MIN)
    assert.equal(clampReaderZoom(99), READER_ZOOM_MAX)
    assert.equal(clampReaderZoom(Number.NaN), READER_ZOOM_DEFAULT)
    assert.equal(clampReaderZoom(Number.POSITIVE_INFINITY), READER_ZOOM_DEFAULT)
    assert.equal(clampReaderZoom(1.234), 1.23)

    // 步进不越界、不积累浮点误差
    assert.equal(stepReaderZoom(1, 0.1 + 0.2), 1.3)
    assert.equal(stepReaderZoom(READER_ZOOM_MAX, READER_ZOOM_STEP), READER_ZOOM_MAX)
    assert.equal(stepReaderZoom(READER_ZOOM_MIN, -READER_ZOOM_STEP), READER_ZOOM_MIN)
    assert.equal(stepReaderZoom(1, Number.NaN), 1)

    // 字号与百分比展示一致
    assert.equal(readerFontPx(1), 17)
    assert.equal(readerFontPx(0.5), 8.5)
    assert.equal(readerFontPx(2), 34)
    assert.equal(formatReaderZoom(1), '100%')
    assert.equal(formatReaderZoom(1.25), '125%')
    assert.equal(formatReaderZoom(0.5), '50%')

    // 持久化：正常 / 越界 / 脏值 / 空值 / 无存储
    assert.equal(readReaderZoom(memStorage({ [READER_ZOOM_STORAGE_KEY]: '1.5' })), 1.5)
    assert.equal(readReaderZoom(memStorage({ [READER_ZOOM_STORAGE_KEY]: '99' })), READER_ZOOM_MAX)
    assert.equal(
      readReaderZoom(memStorage({ [READER_ZOOM_STORAGE_KEY]: 'oops' })),
      READER_ZOOM_DEFAULT
    )
    assert.equal(readReaderZoom(memStorage({ [READER_ZOOM_STORAGE_KEY]: '' })), READER_ZOOM_DEFAULT)
    assert.equal(readReaderZoom(null), READER_ZOOM_DEFAULT)

    const store = memStorage()
    writeReaderZoom(1.75, store)
    assert.equal(store.values.get(READER_ZOOM_STORAGE_KEY), '1.75')
    assert.equal(readReaderZoom(store), 1.75)
    writeReaderZoom(9, store)
    assert.equal(store.values.get(READER_ZOOM_STORAGE_KEY), String(READER_ZOOM_MAX))

    console.log('  ok clamp / step / font px / format / persistence')
    console.log('Reader zoom result: 1 passed')
  } catch (error) {
    assert.fail(`reader zoom contract should hold: ${(error as Error).message}`)
  }
}

void run()

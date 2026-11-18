import { randomUUID } from 'node:crypto'

export interface MultipartFilePart {
  field: string
  filename: string
  mime: string
  data: Buffer
}

export interface MultipartTextField {
  name: string
  value: string
}

/**
 * 手写 multipart/form-data 编码：
 * - 不依赖 form-data 包 / 原生 FormData 在 Electron 主进程的兼容差异；
 * - 可单测；二进制直接拼 Buffer，避免 Buffer → Blob 的额外拷贝。
 */
export function buildMultipartBody(
  file: MultipartFilePart,
  fields: MultipartTextField[] = []
): { body: Buffer; contentType: string } {
  const boundary = `----tingear${randomUUID().replace(/-/g, '')}`
  const chunks: Buffer[] = []
  const push = (text: string) => chunks.push(Buffer.from(text, 'utf-8'))

  for (const field of fields) {
    push(`--${boundary}\r\n`)
    push(`Content-Disposition: form-data; name="${escapeName(field.name)}"\r\n\r\n`)
    push(`${field.value}\r\n`)
  }

  push(`--${boundary}\r\n`)
  push(
    `Content-Disposition: form-data; name="${escapeName(file.field)}"; filename="${escapeName(file.filename)}"\r\n`
  )
  push(`Content-Type: ${file.mime}\r\n\r\n`)
  chunks.push(file.data)
  push('\r\n')
  push(`--${boundary}--\r\n`)

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`
  }
}

function escapeName(value: string): string {
  return value.replace(/["\r\n]/g, '_')
}

/** 读取 a.b.0.c 形式的响应字段 */
export function readPath(source: unknown, path: string): unknown {
  if (!source || typeof source !== 'object') return undefined
  let current: unknown = source
  for (const key of path.split('.').filter(Boolean)) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      const index = Number(key)
      current = Number.isInteger(index) ? current[index] : undefined
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[key]
    } else {
      return undefined
    }
  }
  return current
}

/** 从响应体里尽可能提取可读错误信息 */
export function describeResponseError(data: unknown): string {
  if (typeof data === 'string') return data.slice(0, 400)
  if (!data || typeof data !== 'object') return ''
  const record = data as Record<string, unknown>
  const message = record.message ?? record.msg ?? record.error ?? record.detail
  if (typeof message === 'string') return message.slice(0, 400)
  const nested = (record.error as Record<string, unknown> | undefined)?.message
  if (typeof nested === 'string') return nested.slice(0, 400)
  try {
    return JSON.stringify(data).slice(0, 400)
  } catch {
    return ''
  }
}

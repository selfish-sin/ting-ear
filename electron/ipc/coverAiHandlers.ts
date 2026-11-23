/**
 * AI 封面 IPC：只负责「取背景图」。
 *
 * 分工：主进程调生图端点 + 磁盘缓存（避开渲染层 CORS、复用代理/直连路由），
 * 渲染层拿 data URL 后用 canvas 叠书名/作者，再走既有 `cover:save` 落盘。
 * 这样 `cover:save`、`ting-cover://` 协议、程序化封面链路全部零改动。
 *
 * 两个 handler 都**不抛异常**：失败一律 `{ ok:false, error }`，错误文案可直接展示。
 */
import { ipcMain } from 'electron'
import { join } from 'node:path'
import type { AiCoverEngine, AiCoverGenerateResult, AiCoverImageSettings } from '../../src/global'
import { describeCoverReadiness } from '../../src/coverProviders'
import { fallbackCoverText } from '../../src/coverTitle'
import { normalizeCoverImageSettings, resolveCoverEngine } from '../../src/aiSettings'
import { pickCoverArtPlan } from '../../src/coverArtDirections'
import { resolveCoverConcept } from '../services/ai/cover-concept'
import type { LogService } from '../services/log-service'
import type { SettingsService } from '../services/settings-service'
import { mergeAiSettings } from '../services/ai/ai-config'
import {
  CoverImageError,
  generateCoverBackground,
  testCoverBackground
} from '../services/ai/cover-image'
import { getDataDir } from '../utils/dataDir'
import { isBookId } from '../utils/ipcValidate'

/** 字节 → data URL（mime 按 magic 判断，不信任服务商声明） */
function toImageDataUrl(blob: Buffer): string {
  const mime =
    blob[0] === 0x89 ? 'image/png' : blob[0] === 0xff ? 'image/jpeg' : 'image/webp'
  return `data:${mime};base64,${blob.toString('base64')}`
}

function errorMessage(error: unknown): string {
  if (error instanceof CoverImageError) return error.message
  if (error instanceof Error) return error.message
  return String(error)
}

export function registerCoverAiHandlers(
  settingsService: SettingsService,
  logService: LogService
): void {
  /** 每次调用都重读配置：设置页保存/切默认后立即生效，不需要传快照 */
  const currentConfig = (): AiCoverEngine =>
    resolveCoverEngine(mergeAiSettings(settingsService.get().ai))

  ipcMain.handle(
    'cover:aiGenerate',
    async (
      _event,
      bookId: unknown,
      input: { title?: unknown; author?: unknown; ignoreCache?: unknown } | undefined
    ): Promise<AiCoverGenerateResult> => {
      if (!isBookId(bookId)) return { ok: false, error: '无效书籍 ID' }
      const cfg = currentConfig()
      if (!cfg.enabled) {
        return { ok: false, error: 'AI 封面未启用：设置 → 模型 → 封面插画 → 打开开关' }
      }
      const readiness = describeCoverReadiness(cfg)
      if (!readiness.ready) return { ok: false, error: readiness.reason }
      const title = typeof input?.title === 'string' ? input.title.trim() : ''
      if (!title) return { ok: false, error: '缺少书名，无法生成 AI 封面' }
      const author = typeof input?.author === 'string' ? input.author : ''

      // 程序化生成：不调用生图服务，由渲染层用本地 canvas 绘制。
      // 放在 enabled/readiness 之前——这条支路本来就不需要 Key。
      if (cfg.artDirection === 'generative') {
        const fallbackText = fallbackCoverText(title, author)
        logService.info(
          'Cover',
          `程序化封面 book=${bookId} title=${fallbackText.title || title} author=${fallbackText.author || '—'}`
        )
        return {
          ok: true,
          generative: true,
          finish: 'natural',
          titleStyle: cfg.titleStyle,
          seriesDesign: cfg.seriesDesign,
          displayTitle: fallbackText.title || title,
          displayAuthor: fallbackText.author
        }
      }

      try {
        // 先取本书的画面意象（按书缓存 + 内容指纹，aux 失败会规则降级，不阻断封面）
        const concept = await resolveCoverConcept(
          {
            getDataDir,
            settingsService,
            log: (level, message) => {
              if (level === 'error') logService.error('Cover', message)
              else if (level === 'warn') logService.warn('Cover', message)
              else logService.info('Cover', message)
            }
          },
          { bookId, title, author }
        )
        // 艺术方向 + 取景：stable 按书固定（缓存可命中），重新生成时随机换一种，
        // 避免「每本书都在相似位置放一张人物肖像」。
        const plan = pickCoverArtPlan({
          setting: cfg.artDirection,
          figures: concept.figures,
          motifs: concept.motifs,
          scene: concept.scene,
          subject: concept.subject,
          variation: input?.ignoreCache ? 'random' : 'stable',
          seed: `${bookId}|${concept.coverTitle || title}|${concept.coverAuthor}`
        })
        const requestBrief = {
          genre: concept.genre,
          palette: concept.palette,
          subject: concept.subject,
          figures: concept.figures,
          motifs: concept.motifs,
          scene: concept.scene,
          mood: concept.mood,
          medium: concept.medium,
          composition: concept.composition,
          lighting: concept.lighting,
          artDirection: plan.direction,
          framing: plan.framing
        }
        const requestSubject = {
          // 闸门后的最终书名/作者：AI 只能纠错，不能换书
          title: concept.coverTitle || title,
          author: concept.coverAuthor,
          // 只传进图用的具体画面；展示用的隐喻概念不进 prompt。
          // aux 简报被「去书籍套路」清空 imagery 时，不能回退到 concept（那多半又是书房/书）
          concept:
            concept.source === 'aux' && !concept.imagery
              ? ''
              : concept.imagery || concept.concept,
          brief: requestBrief
        }
        // 预案：当前生图卡失败时，自动尝试其他已启用且就绪的卡（最多再试 2 张）。
        // 不静默成功：日志记录实际生效的卡，全失败时回传最后一次可读错误。
        const engines = mergeAiSettings(settingsService.get().ai).coverEngines || []
        const others = engines.filter(
          (engine) => engine.id !== cfg.id && engine.enabled && describeCoverReadiness(engine).ready
        )
        const attempts = [cfg, ...others.slice(0, 2)]
        let result: Awaited<ReturnType<typeof generateCoverBackground>> | null = null
        let used = cfg
        let lastError: unknown = null
        for (const engine of attempts) {
          try {
            result = await generateCoverBackground(engine, requestSubject, {
              cacheDir: join(getDataDir(), 'covers'),
              ignoreCache: Boolean(input?.ignoreCache)
            })
            used = engine
            break
          } catch (error) {
            lastError = error
            logService.warn(
              'Cover',
              `生图卡失败 provider=${engine.provider} model=${engine.model}：${errorMessage(error)}`
            )
          }
        }
        if (!result) throw lastError
        logService.info(
          'Cover',
          `AI 背景${result.cached ? '命中缓存' : '已生成'} book=${bookId} mode=${used.textMode} layout=${used.titleLayout} focus=${plan.direction.id}/${plan.framing.id} engine=${used.name} concept=${concept.source} title=${concept.coverTitle || title} author=${concept.coverAuthor || '—'} genre=${concept.genre || '—'} file=${result.cacheFile} size=${Math.round(result.blob.length / 1024)}KB`
        )
        return {
          ok: true,
          backgroundDataUrl: toImageDataUrl(result.blob),
          cached: result.cached,
          cacheFile: result.cacheFile,
          textMode: used.textMode,
          titleLayout: used.titleLayout,
          artDirection: plan.direction.id,
          titlePlacement: plan.titlePlacement,
          finish: used.finish,
          titleStyle: used.titleStyle,
          seriesDesign: used.seriesDesign,
          concept: concept.concept,
          conceptSource: concept.source,
          displayTitle: concept.coverTitle || title,
          displayAuthor: concept.coverAuthor
        }
      } catch (error) {
        const message = errorMessage(error)
        logService.warn('Cover', `AI 封面生成失败 book=${bookId}：${message}`)
        return { ok: false, error: message }
      }
    }
  )

  ipcMain.handle(
    'cover:aiTest',
    async (
      _event,
      draft: Partial<AiCoverImageSettings> | undefined
    ): Promise<AiCoverGenerateResult> => {
      // 接受未保存的草稿（设置页「测试生成」）；缺字段按注册表默认回落
      const cfg = normalizeCoverImageSettings({
        ...currentConfig(),
        ...(draft && typeof draft === 'object' ? draft : {})
      })
      // 程序化生成不需要生图服务，也不检查 Key
      if (cfg.artDirection === 'generative') {
        return {
          ok: true,
          generative: true,
          finish: 'natural',
          titleStyle: cfg.titleStyle,
          seriesDesign: cfg.seriesDesign
        }
      }
      const readiness = describeCoverReadiness(cfg)
      if (!readiness.ready) return { ok: false, error: readiness.reason }
      try {
        const blob = await testCoverBackground(cfg)
        logService.info(
          'Cover',
          `AI 封面测试生成成功 provider=${cfg.provider} model=${cfg.model} mode=${cfg.textMode} size=${Math.round(blob.length / 1024)}KB`
        )
        return { ok: true, backgroundDataUrl: toImageDataUrl(blob), textMode: cfg.textMode }
      } catch (error) {
        const message = errorMessage(error)
        logService.warn('Cover', `AI 封面测试生成失败 provider=${cfg.provider}：${message}`)
        return { ok: false, error: message }
      }
    }
  )
}

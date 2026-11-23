/**
 * AI 封面的「艺术方向」预设：决定这本封面用**什么表现物、什么取景**讲故事。
 *
 * 为什么需要：只让 aux 给一个主体，结果容易千篇一律——几乎每本都在相似位置放一张
 * 人物肖像。这里把专业封面的表现方式拆成两个正交维度：
 * 1. 艺术方向（人物/双人/剪影/静物/场景/符号/拼贴/框景/局部/光影）；
 * 2. 取景（左三分/右三分/下方居中/中心特写/远景小主体/对角线）。
 * 两者组合出几十种版式，自动模式下按书稳定轮换，重新生成时随机换一种。
 *
 * 纯数据 + 纯函数：不碰 DOM、不碰 node，主进程与渲染层共用。
 */

export type CoverArtDirectionId =
  | 'auto'
  | 'portrait'
  | 'duo'
  | 'silhouette'
  | 'object'
  | 'scene'
  | 'symbol'
  | 'collage'
  | 'frame'
  | 'detail'
  | 'lightplay'
  /** 特殊值：不调用生图，本地程序化绘制 */
  | 'generative'

/** 从简报里取哪一块当表现物 */
export type CoverArtSource = 'figures' | 'motifs' | 'scene' | 'subject'

export interface CoverArtDirection {
  id: Exclude<CoverArtDirectionId, 'auto'>
  name: string
  description: string
  /** 表现物来源：决定从简报里取哪一块 */
  source: CoverArtSource
  /** 拼进生图 prompt 的叙事指令（正向描述，不写否定清单） */
  promptHint: string
  /** 画面结构建议（位置由取景单独提供） */
  composition: string
  /** 光线建议 */
  lighting: string
  /** 媒介建议：统一质感，避免每本都像同一种插画 */
  medium: string
  /** 配色建议：简报没给配色时使用 */
  palette: string
  /** 该方向可轮换的环境：避免每本书都落在同一间书房 */
  environments: string[]
}

export const COVER_ART_DIRECTIONS: CoverArtDirection[] = [
  {
    id: 'portrait',
    name: '人物肖像',
    description: '以核心人物为唯一焦点，胸像或侧脸；适合思想、传记、历史',
    source: 'figures',
    promptHint: '以人物肖像呈现：单一历史人物的胸像或侧脸成为唯一焦点，服饰与时代特征清晰',
    composition: '人物是画面唯一焦点，边缘留出呼吸空间，标题区独立于人物轮廓',
    lighting: '单侧硬光，面部明暗对比明确',
    medium: '铜版画',
    palette: '墨黑、旧金与深褐',
    environments: ['旧式讲堂的讲台前', '高窗下的书桌旁', '街垒与印刷所之间', '博物馆展厅的射灯下']
  },
  {
    id: 'duo',
    name: '双人对谈',
    description: '两位人物相对而立或对坐，适合对话、论辩、思想史',
    source: 'figures',
    promptHint: '以双人对谈呈现：两位历史人物相对而立或对坐，姿态形成对话关系，中间留出负空间',
    composition: '两人形成对话关系，中间留出负空间，标题放在人物之外',
    lighting: '侧逆光勾出轮廓，背景沉入暗部',
    medium: '石版画',
    palette: '炭黑、灰蓝与暗金',
    environments: ['长桌两端的对坐', '讲堂台阶上的并肩', '咖啡馆角落的争论', '工厂门口的对峙']
  },
  {
    id: 'silhouette',
    name: '剪影与负空间',
    description: '人物或物件只留剪影，靠轮廓与大面积留白叙事，克制而高级',
    source: 'figures',
    promptHint: '以剪影呈现：人物化作纯色剪影，不画五官，靠轮廓、雾气与大面积负空间叙事',
    composition: '剪影占据画面一隅，其余留白或雾面，标题落在负空间里',
    lighting: '逆光，剪影边缘有一圈亮边',
    medium: '丝网版画',
    palette: '墨黑、雾灰与一点暖橙',
    environments: ['雾中的城门口', '逆光的走廊尽头', '空旷的月台', '海边的堤岸']
  },
  {
    id: 'object',
    name: '静物特写',
    description: '以书中关键物件为主体（手稿、烛台、罗盘、书脊），画面克制',
    source: 'motifs',
    promptHint: '以静物特写呈现：画面聚焦于书中的关键物件，材质、磨损与反光细节清晰',
    composition: '物件是唯一焦点，四周留出大面积暗部与标题区',
    lighting: '柔和侧光，物件边缘有高光',
    medium: '古典油画',
    palette: '墨黑、旧金与暖褐',
    environments: ['深色实验台上', '木工房的工作台', '暗房的红灯下', '博物馆的玻璃柜中']
  },
  {
    id: 'scene',
    name: '场景叙事',
    description: '完整环境场景成为主体，适合小说、历史、旅行',
    source: 'scene',
    promptHint: '以场景叙事呈现：完整的环境远景成为主体，空间纵深与天气清晰',
    composition: '环境铺满画面，地平线方向明确，标题放在天空或暗部',
    lighting: '晨昏低角度光，长阴影拉出纵深',
    medium: '油画',
    palette: '灰蓝、赭石与暖黄',
    environments: ['旷野与天际线', '港口码头', '城市街区', '山谷与河流']
  },
  {
    id: 'symbol',
    name: '符号图形',
    description: '抽出一个意象做中心符号，极简、版画或烫金质感；适合哲学、理论、科普',
    source: 'motifs',
    promptHint: '以符号图形呈现：抽取书中的一个核心意象，做成居中的几何化符号，画面极简',
    composition: '符号居中，四周大面积留白，标题与符号保持距离',
    lighting: '正面均匀光，符号边缘清晰',
    medium: '木刻版画',
    palette: '墨黑、米白与一点朱红',
    environments: ['纯色墙面中央', '石质基座上', '暗场中的射灯下']
  },
  {
    id: 'collage',
    name: '档案拼贴',
    description: '老照片、手稿、地图与印刷纹理拼贴，像一份被翻旧的档案',
    source: 'motifs',
    promptHint: '以档案拼贴呈现：老照片、手稿、地图与印刷纹理层叠拼贴，边缘有纸张撕裂与胶带痕迹',
    composition: '多个纸片层叠错落，重心偏向一侧，标题压在一块干净纸面上',
    lighting: '平光扫描质感，局部有纸张阴影',
    medium: '拼贴与孔版印刷',
    palette: '泛黄纸色、褪色蓝与暗红',
    environments: ['档案桌面的俯视', '贴满便签的墙面', '地图与票据的层叠']
  },
  {
    id: 'frame',
    name: '框景与门廊',
    description: '透过窗、门、镜框或拱廊看出去，画面自带画中画',
    source: 'scene',
    promptHint: '以框景呈现：透过窗、门、镜框或拱廊看出去，框内是主体场景，框外压暗',
    composition: '框体占据画面边缘，主体在框内深处，标题放在框外暗部',
    lighting: '框内明亮、框外深暗，形成明暗套层',
    medium: '铜版画',
    palette: '深褐、暖黄与冷灰',
    environments: ['拱窗内望出去', '门廊尽头的庭院', '镜框中的倒影', '地道出口']
  },
  {
    id: 'detail',
    name: '局部特写',
    description: '只拍手、眼睛、器物表面或书页边缘，靠局部暗示全书',
    source: 'motifs',
    promptHint: '以局部特写呈现：只刻画手、眼睛、器物表面或书页边缘，细节占据整幅画面',
    composition: '局部放大到接近满幅，标题压在柔和的虚化区域',
    lighting: '浅景深侧光，焦点落在纹理上',
    medium: '银盐摄影',
    palette: '黑、白与一抹暖褐',
    environments: ['织物与木纹的表面', '金属与皮革的接缝', '书页边缘与指节', '墙面剥落的漆层']
  },
  {
    id: 'lightplay',
    name: '光影剧场',
    description: '没有具体人物，靠光影、尘埃与几何形状构成画面',
    source: 'subject',
    promptHint: '以光影剧场呈现：画面没有具体人物，靠光束、尘埃、投影与几何形状构成空间',
    composition: '光斑与投影形成对角结构，标题落在安静暗部',
    lighting: '一束斜射光穿过尘埃，边缘柔和衰减',
    medium: '极简摄影',
    palette: '墨黑、烟灰与暖白',
    environments: ['空房间的一束斜光', '尘埃漂浮的楼梯间', '百叶窗投下的条纹', '暗室的天窗下']
  }
]

/** 标题在画面里的纵向位置：避免所有封面都顶着上沿 */
export type CoverTitlePlacement = 'top' | 'middle' | 'bottom'

/** 取景：与艺术方向正交，专门解决「每本都在同一位置放主体」 */
export interface CoverFraming {
  id: 'left-third' | 'right-third' | 'lower-center' | 'centered-close' | 'small-vista' | 'diagonal'
  name: string
  phrase: string
}

export const COVER_FRAMINGS: CoverFraming[] = [
  {
    id: 'left-third',
    name: '左侧三分',
    phrase: '取景：主体落在左侧三分之一，右侧留给标题与呼吸空间'
  },
  {
    id: 'right-third',
    name: '右侧三分',
    phrase: '取景：主体落在右侧三分之一，左侧留给标题与呼吸空间'
  },
  {
    id: 'lower-center',
    name: '下方居中',
    phrase: '取景：主体沉在画面下三分之一，上方大面积留白给标题'
  },
  {
    id: 'centered-close',
    name: '中心特写',
    phrase: '取景：主体放大到接近满幅，标题压在底部暗部'
  },
  {
    id: 'small-vista',
    name: '远景小主体',
    phrase: '取景：主体缩得很小，环境与天气成为主角，标题放在天空或雾面'
  },
  {
    id: 'diagonal',
    name: '对角线',
    phrase: '取景：主体沿对角线布置，重心偏向一隅，留出不对称的负空间'
  }
]

export interface CoverArtPlan {
  direction: CoverArtDirection
  framing: CoverFraming
  titlePlacement: CoverTitlePlacement
}

/** 显式设置是否合法（`auto` 永远合法） */
export function normalizeCoverArtDirection(value: unknown): CoverArtDirectionId {
  if (value === 'auto' || value === 'generative') return value
  const found = COVER_ART_DIRECTIONS.find((direction) => direction.id === value)
  return found ? found.id : 'auto'
}

export function coverArtDirection(id: string): CoverArtDirection {
  return COVER_ART_DIRECTIONS.find((direction) => direction.id === id) || COVER_ART_DIRECTIONS[3]
}

export interface CoverArtInput {
  figures?: string
  motifs?: string
  scene?: string
  subject?: string
}

function has(value?: string): boolean {
  return Boolean(value && value.trim())
}

/** 这个方向在当前简报下有没有可用的表现物 */
export function isCoverArtDirectionApplicable(
  direction: CoverArtDirection,
  input: CoverArtInput
): boolean {
  switch (direction.source) {
    case 'figures':
      return has(input.figures)
    case 'motifs':
      return has(input.motifs)
    case 'scene':
      return has(input.scene)
    case 'subject':
      return has(input.subject) || has(input.motifs)
  }
}

function hasAnyMaterial(input: CoverArtInput): boolean {
  return has(input.figures) || has(input.motifs) || has(input.scene) || has(input.subject)
}

function hashString(input: string): number {
  let hash = 0
  for (let i = 0; i < input.length; i++) hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0
  return Math.abs(hash)
}

/**
 * 选一套艺术方向 + 取景。
 *
 * - 用户显式指定且当前简报有对应表现物 → 用指定的；
 * - `auto`：`stable` 按 seed 哈希稳定选择（同一本书每次一致，缓存可命中），
 *   `random` 随机选择（用户点「重新生成」时用，换一种表现物/构图）；
 * - 简报什么素材都没有时回落到「静物特写」。
 */
export function pickCoverArtPlan(
  input: CoverArtInput & {
    setting?: CoverArtDirectionId
    variation?: 'stable' | 'random'
    seed?: string
  }
): CoverArtPlan {
  const seed = [
    input.seed || '',
    input.figures || '',
    input.motifs || '',
    input.scene || '',
    input.subject || ''
  ].join('|')
  const random = input.variation === 'random'

  if (!hasAnyMaterial(input)) {
    return {
      direction: coverArtDirection('object'),
      framing: COVER_FRAMINGS[random ? Math.floor(Math.random() * COVER_FRAMINGS.length) : 0],
      titlePlacement: pickPlacement(seed, random)
    }
  }

  const applicable = COVER_ART_DIRECTIONS.filter((direction) =>
    isCoverArtDirectionApplicable(direction, input)
  )
  const pool = applicable.length > 0 ? applicable : [coverArtDirection('object')]

  let direction: CoverArtDirection
  const explicit =
    input.setting && input.setting !== 'auto'
      ? pool.find((item) => item.id === input.setting)
      : undefined
  if (explicit) {
    direction = explicit
  } else {
    direction = pool[random ? Math.floor(Math.random() * pool.length) : hashString(seed) % pool.length]
  }

  const framing = COVER_FRAMINGS[
    random
      ? Math.floor(Math.random() * COVER_FRAMINGS.length)
      : hashString(`${seed}|framing`) % COVER_FRAMINGS.length
  ]
  return { direction, framing, titlePlacement: pickPlacement(seed, random) }
}

const TITLE_PLACEMENTS: CoverTitlePlacement[] = ['top', 'middle', 'bottom']

/** 标题位置与方向/取景独立轮换，避免所有封面标题都贴顶 */
function pickPlacement(seed: string, random: boolean): CoverTitlePlacement {
  return TITLE_PLACEMENTS[
    random
      ? Math.floor(Math.random() * TITLE_PLACEMENTS.length)
      : hashString(`${seed}|title`) % TITLE_PLACEMENTS.length
  ]
}

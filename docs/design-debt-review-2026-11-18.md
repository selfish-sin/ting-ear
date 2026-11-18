# 听伴前端设计债审计（只读诊断）

> 日期：2026-11-18 ｜ 范围：`src/` 渲染层（91 .tsx + 73 .ts）+ 3 个 CSS + tailwind 配置 + lint 门禁
> 性质：**只审查、不改代码**。本报告列问题 + 证据（文件:行号）+ 优先级 + 建议，不实施任何修改。
> 方法：grep 全量扫描 `src/**/*.{tsx,ts}` + 精读 token 契约四件（globals.css / ui-components.css / panel-surface.css / tailwind.config.js）+ eslint.config.mjs + scripts/check-ui-tokens.mjs。
> 未跑插件自动化脚本 `audit-design-debt.mjs`：它会把封面生成艺术、canvas、浮层玻璃一律误判为 major，且无 DESIGN.md 时无法正确分级、会新建 `.design-qa/` 脚手架污染只读审计。改用带上下文分类的全量手动扫描（覆盖所有源文件，非抽样）。

---

## Summary

| 维度 | 计数 | 说明 |
|---|---|---|
| 硬编码 hex（src tsx/ts） | 108 | 其中 **70 处是封面生成艺术**（coverGenerator.ts，合法例外）→ 真实 UI 债 **38 处** |
| 任意 Tailwind 字号 `text-[Npx]` | **305** | 10px×158 / 11px×135 / 9px×5 / 8px×3 / 13px×2 / 12px×2 —— 无微型字号 token |
| 状态色直用（amber/emerald/red/violet/blue…） | **43 个文件** | 配套 **98 处手写 `dark:` 变体**；无 success/warning/danger/info 语义 token |
| `dark:` 变体总数 | 284 | 其中 34 处是 sanctioned 的 primary-300 提亮，98 处是状态色双套皮肤 |
| inline style | 96（26 文件） | 浮层窗占 45（FloatingBall 25 + SubtitleWindow 20）；其余 51 多为**动态几何**（合法） |
| 任意 z-index `z-[N]` | 8+ | zIndex token 已定义却被普遍绕过 |
| px 魔数（tsx） | 384 | 绝大多数是动态几何/浮层窗尺寸，非独立债 |
| 任意阴影 `shadow-[`/boxShadow | 5 | 阴影基本走 token（soft/card/glow），良好 |
| 任意圆角 `rounded-[` | **0** | 圆角完全 token 化，良好 |
| 死 token | 3 组 | `--on-primary-rgb`、`highlight`、`sentence-hover` 全库无消费 |
| 可删的 deprecated 键 | 5 | `dark-bg/surface/raised/border/muted` 零残留，迁移已完成 |

**最高风险文件**：`FloatingBall.tsx`、`SubtitleWindow.tsx`（品牌蓝漂移 + 平行手写 styling）、`AiChatPanel.tsx`（状态色 + dark: 双套）；字号与 z-index 是**全系统**问题。

**总体判断**：无 blocker。灰阶/bg-white 的历史债（注释提到曾达 490 处）已被 `check-ui-tokens.mjs` 门禁清掉并守住。当前债集中在**门禁覆盖不到的前沿**：微型字号、状态色、z-index、浮层窗品牌色。token 契约本身成熟（语义色变量 + 暗色自动适配 +  motion/zIndex/shadow token 齐备），问题是**部分 token 定义了却没被采用**。

---

## Findings

### [major] typography-drift / arbitrary-tailwind：305 处微型字号无 token
- **Evidence**：`BookShelf.tsx:680` `text-[10px]`；`ControlBar.tsx:142` `text-[10px]…sm:text-[11px]`；`AiChatPanel.tsx:492` `text-[9px]`；`Toast.tsx:78` `text-[13px]`；全库 `text-[10px]`×158、`text-[11px]`×135。
- **Affected**：几乎所有密集 UI 组件（书架/控制条/AI 面板/证据面板/对话/设置/导航）。
- **Observed**：字号直接写死任意 px，Tailwind 默认刻度最小 `text-xs`=12px，而本应用密集 UI 活在 10/11px。
- **Expected**：theme 里定义微型字号 token（如 `fontSize: { '2xs':'11px', '3xs':'10px', '4xs':'9px' }`），组件写 `text-3xs`。
- **Risk**：无统一字号刻度 → 无法全局调整密集 UI 排版；新代码继续复制任意值；305 处散落，改一次要全库搜。
- **Recommended fix**：① tailwind `theme.extend.fontSize` 增微型档；② codemod `text-[10px]→text-3xs` 等批量替换；③ 保留少数确属一次性的（如 `text-[8px]` 角标）为文档化例外。
- **Prevention**：扩展 `check-ui-tokens.mjs` 增规则拦截 `text-\[\d+px\]`（白名单放行已 token 化的）。
- **Verification**：替换后 `npm run lint` + 视觉抽查书架/控制条/AI 面板字号不变。

### [major] hard-coded-color / mixed-library-style：状态色无系统性 token（43 文件 / 98 dark:）
- **Evidence**：`AiChatPanel.tsx:573` `border-amber-300 … text-amber-900 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-200 dark:hover:bg-amber-900/50`；`CitationPopover.tsx:15` `bg-emerald-100 … text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300`；`LogsView.tsx:133` `text-emerald-600 dark:text-emerald-400`；`EvidencePanel.tsx:197` `text-red-500`；`ReasoningBlock.tsx:28` `text-violet-500`；`ChatMessages.tsx:571` `text-amber-600/80 dark:text-amber-400/70`；`ui-components.css:159` `border-emerald-500`。
- **Affected**：43 个 .tsx 文件 + 组件 primitive 层。
- **Observed**：成功=emerald、警告=amber、危险=red、推理=violet 等语义状态，各处手挑色阶 + 手写 `dark:` 双套（98 处）。
- **Expected**：像 primary 一样定义语义状态 token（`success/warning/danger/info` 的 fg/bg/border，由 CSS 变量驱动，暗色自动适配），组件写 `text-success`/`bg-warning/10`。
- **Risk**：同语义不同色阶（emerald-600 vs 800 vs 950）→ 视觉不一致；暗色逐处手维护，易漏；**`check-ui-tokens.mjs` 只拦 gray/slate/zinc/neutral/stone，状态色完全不在门禁内** → 持续生长的前沿。
- **Recommended fix**：① globals.css 增 `--success-rgb/--warning-rgb/--danger-rgb/--info-rgb`（浅/暗各一套）；② tailwind 映射语义类；③ 分批把 43 文件的状态色 + 98 dark: 收敛到 token。
- **Prevention**：扩展 lint 正则覆盖 `(amber|emerald|red|violet|blue|green|yellow|orange)-\d`（允许 token 化后的语义类）。
- **Verification**：收敛后浅/暗两主题下成功/警告/危险/推理色一致；`npm run lint` 绿。

### [major] arbitrary-tailwind（z-index）：zIndex token 定义了却被绕过
- **Evidence**：`PlayerOSD.tsx:45` `z-[60]`（OSD 应为 `z-osd`=500）；`SelectionPopup.tsx:362` `z-[80]`；`SourcePopover.tsx:95` `z-[300]`；`AnchoredDropdown.tsx:60/63` `z-[99]/z-[100]`（注释自称「对齐 tailwind zIndex.dropdown=100」却写任意值）；`LoadingOverlay.tsx:77` `z-[100]`；`VoiceSelector.tsx:282/284` `z-[339]/z-[340]`（魔数）。
- **Affected**：OSD / 选取工具栏 / 来源弹层 / 下拉 / 加载遮罩 / 语音选择器。
- **Observed**：tailwind 已有 `zIndex: { dropdown:100, overlay:200, modal:300, toast:400, osd:500 }`，但组件写 `z-[60]`/`z-[80]`/`z-[339]` 等任意值。
- **Expected**：`z-osd`/`z-dropdown`/`z-modal`/`z-overlay`，统一 stacking 秩序。
- **Risk**：**PlayerOSD 用 z-[60] 远低于 modal(300)/osd(500)** → 播放 OSD 可能被任何模态盖住；VoiceSelector 339/340 是脱离刻度的魔数；无单一 stacking 真理源，新增浮层易撞层。
- **Recommended fix**：按语义替换为 token；VoiceSelector 的 339/340 归入刻度（如 dropdown 级或新增 popover 档）；OSD 改 `z-osd`。
- **Prevention**：lint 拦截 `z-\[\d+\]`。
- **Verification**：打开设置模态时 OSD/选取工具层层级正确；各浮层互不遮挡。

### [major] hard-coded-color（品牌漂移）：浮层窗 accent 蓝 ≠ 太古蓝
- **Evidence**：`FloatingBall.tsx:258/280/363/410` `#3B82F6`（blue-500）；`SubtitleWindow.tsx:167/220` `#3B82F6`；另 `FloatingBall.tsx:225` `#93C5FD`、`:241/324` `#F3F4F6`、`:247/269` `#9CA3AF`、`:280/304` `#EF4444`/`#4B5563`。
- **Affected**：悬浮球（独立窗口 `#/floating`）、字幕窗（独立窗口 `#/subtitle`）。
- **Observed**：两个浮层窗的进度条/播放按钮 accent 用 `#3B82F6`，而全应用品牌主色是 `#4F6EF7`（`--primary-rgb: 79 110 247`）。两窗虽独立，但加载同一 `index.html`，token 可用。
- **Expected**：accent 走 `rgb(var(--primary-rgb))`，与主应用一致。
- **Risk**：悬浮球/字幕窗的蓝与正文/书架的蓝**不是同一个蓝** → 品牌不一致；浮层窗自建一套手写 dark-glass styling，平行于 inverse token 体系。
- **Recommended fix**：accent 蓝收敛到 primary 变量；玻璃底色见「可接受例外」（可保留，但建议文档化）。
- **Prevention**：浮层窗纳入 token 门禁扫描范围（当前 check-ui-tokens 扫 src/ 已覆盖，但 hex inline 不在其正则内）。
- **Verification**：悬浮球/字幕窗播放态蓝与主应用 primary 目视一致。

### [debt] undocumented-exception：`--on-primary-rgb` 死 token + 暗色逗号格式潜在 bug
- **Evidence**：`globals.css:22` `--on-primary-rgb: 54 75 168;`（空格，正确）；`globals.css:54` `html.dark { --on-primary-rgb: 255, 255, 255; }`（**逗号**）。全库 grep 消费点 = **仅这两条声明，无任何组件使用**。
- **Observed**：该变量 intended 作「实心主色按钮前景」，但无人消费；且暗色值用逗号格式，**违反同文件 12–15 行自己的警告**（逗号会让 `rgb(var(--on-primary-rgb))` 整条失效）。
- **Risk**：当前**无实际破坏**（死 token）；但一旦有人按注释把它接进按钮前景，暗色下立即变透明/失效。是埋着的雷。
- **Recommended fix**：二选一 —— ① 删除孤儿 token；② 若保留，把 `:54` 改成空格 `255 255 255` 并真正接线消费。
- **Prevention**：token 声明与消费一致性检查（死变量告警）。
- **Verification**：若接线，暗色下实心主色按钮前景为白且可见。

### [debt] 死 token：`highlight` / `sentence-hover`
- **Evidence**：`tailwind.config.js:58` `highlight:'#FEF3C7'`、`:59` `'sentence-hover':'#F3F4F6'`；grep `(bg|text|border|ring)-highlight|sentence-hover` 于 src = **空**（AppSelect 的 `highlight` 是局部 state，无关）。
- **Observed**：两个硬编码 hex 色键无消费者，且不会暗色适配。
- **Recommended fix**：删除死键（若未来要高亮色，应定义为语义变量而非实色 hex）。
- **Verification**：删除后 `npm run build` 无引用报错。

### [info/debt] deprecated `dark-*` 键 + 对应 lint 规则可删（迁移已完成）
- **Evidence**：`tailwind.config.js:65–69` `dark-bg/dark-surface/dark-raised/dark-border/dark-muted`；`check-ui-tokens.mjs:28–30` 「暗色实色键」规则。grep `dark-bg|dark-surface|…` 于 src = **零残留**。
- **Observed**：配置注释自述「迁移完成后（全库无引用）连同 lint 规则一起删除」——条件已满足。
- **Recommended fix**：删 5 个 deprecated 键 + 对应 lint 规则，减维护面。
- **Verification**：删后 `npm run lint` + `npm run build` 绿。

### [minor/debt] 单点定义违规：primary/muted/inverse 在 primitive CSS 里被重新硬编码
- **Evidence**：`ui-components.css:190` `rgba(148,163,184,0.07)`（= `--app-fg-muted` 148 163 184）；`:199` `rgba(79,110,247,0.06)`（= primary）；`:267` `rgba(79,110,247,0.28)`；`panel-surface.css:89/98` `rgba(79,110,247,0.38)`（而 `globals.css:88` ::selection 正确用 `rgb(var(--primary-rgb)/0.38)`）；`extractImageColor.ts:79–80` `THEME_BASE_LIGHT='#F7F8FA'`/`DARK='#1C1F28'`（= `--app-bg` 浅/暗）。
- **Observed**：同一个主色/底色，在变量之外又被硬编码成 rgba/hex 多处。选区蓝存在两种定义（变量版 vs rgba 版）。
- **Risk**：主题色现固定太古蓝，即时风险低；但若改色，这些硬编码点不跟随 → 选区/斑马纹/行 hover 与主色脱节。
- **Recommended fix**：统一改 `rgb(var(--primary-rgb)/α)`、`rgb(var(--app-fg-muted)/α)`；extractImageColor 的 THEME_BASE 从变量派生或注明同步关系。
- **Verification**：改一处 primary 变量，选区/表格 hover/斑马纹随之变化。

### [minor] non-token-shadow：soft/card/nav 阴影暗色下近乎不可见
- **Evidence**：`tailwind.config.js:82–85` `soft/card/nav` 用固定 `rgba(15,23,42,…)`；`glow` 正确用 primary 变量。`panel-surface.css:122–124` reader-stage 单独处理了暗色阴影（rgba(0,0,0,…)），但 elsewhere 的 `shadow-soft/card` 不暗色适配。
- **Risk**：暗色表面上叠暗色阴影 → 层次几乎消失（视觉细微，非破坏）。
- **Recommended fix**：暗色感知阴影 token，或接受（暗色下阴影本就弱）。低优先。

### [minor] 硬编码 `#b45309` 公式回退色无暗色变体
- **Evidence**：`ui-components.css:238` `.reader-math-raw { color:#b45309; }`（amber-700）。
- **Risk**：暗色下深琥珀字配深底 → 对比不足（KaTeX 渲染失败回退源码的小众路径）。
- **Recommended fix**：用 warning 语义 token（见状态色 finding）或补暗色变体。

### [debt] 文档自相矛盾：ui-components.css 头禁 dark: 但正文用 dark:
- **Evidence**：`ui-components.css:3` 注释「不得出现 gray 色阶或 dark: 变体」，但正文 `:24/25/32/33/52/57/58/72/94/124` 大量 `dark:hover:text-primary-300`/`dark:bg-primary/20`。
- **Observed**：实际 sanctioned 模式是「dark: 仅用于 primary-300 提亮」（全库 34 处），surface/fg/line 由变量自动适配禁写 dark:。注释规则过宽、与正文打架。
- **Recommended fix**：把注释澄清为「dark: 仅允许 primary-300 提亮；canvas/surface/fg/line 由变量自动适配，禁写 dark:；状态色待 token 化后同样禁写」。
- **Prevention**：lint 区分「允许的 dark:primary-300」与「禁止的 dark:surface/fg/line/状态色」。

### [minor/debt] 裸动画时长绕过 motion token
- **Evidence**：`globals.css:197` `sentenceGlow 2.8s`、`:248` `marquee 8s`；`tailwind.config.js:102–103` `capture 1.4s`、`fade-up 0.25s`。motion 变量 `--dur-fast/base/slow` 存在。
- **Observed**：这些是 keyframe **循环周期**，语义上不同于 `--dur-*` 的**过渡时长**。
- **Risk**：低。循环周期本就不该等于过渡时长。
- **Recommended fix**：可接受例外；若要统一，另立 `--dur-loop-*` 而非复用过渡 token。

---

## Suggested Batch Fixes（按性价比排序，均待批准后实施）

1. **删死代码（低风险高收益）**：`--on-primary-rgb`（或修逗号并接线）、`highlight`/`sentence-hover` 死键、5 个 deprecated `dark-*` 键 + 对应 lint 规则。一次 chore commit。
2. **微型字号 token 化**：tailwind 增 `fontSize` 微型档 → codemod 305 处 `text-[Npx]` → lint 增拦截。视觉零变化，可维护性大涨。
3. **z-index 归位**：8+ 处 `z-[N]` → 语义 token，修 OSD 层级隐患。小改动，消除 stacking bug。
4. **状态色语义 token**：globals 增 success/warning/danger/info 变量 → tailwind 映射 → 分批收敛 43 文件 / 98 dark: → lint 扩正则。工作量最大，建议独立 M 级任务切片。
5. **浮层窗品牌蓝收敛**：FloatingBall/SubtitleWindow 的 `#3B82F6` → primary 变量。
6. **primitive CSS 单点定义**：rgba 硬编码 → `rgb(var(...)/α)`。
7. **文档澄清**：ui-components.css 头注释 dark: 规则。

> 1–3、5–7 属 S/M0 级（明确根因、局部、可回滚）；4 属 M 级（跨 43 文件、需切片）。**任何实施都需先出方案获批**（brainstorming HARD-GATE / 项目 Open→Design→Build）。

## Acceptable Exceptions（不建议改动）

- **封面生成艺术** `coverGenerator.ts`（70 hex，10 主题×7 色）：生成的书籍封面配色，属产品特定艺术变化，非 UI token。技能准则明确「不要为抹平有意义的产品变化而 token 化一切」。
- **canvas 2D 取值** `ScreenshotOverlay.tsx:67` `ctx.fillStyle='#111'`、`:84` `strokeStyle=rgba(79,110,247,0.9)`：canvas 无法直接读 CSS 变量，合法。（`:357` DOM 边框 `#4F6EF7` 可改用变量，属 minor。）
- **浮层窗玻璃底色** FloatingBall/SubtitleWindow 的 `rgba(17,24,39,.88)`/`rgba(255,255,255,.08)` 等：常驻暗色、自包含的玻璃拟态浮层，独立于浅/暗主题。建议**文档化为例外**（accent 蓝仍应收敛，见 major finding）。
- **动态几何 inline style**：ProgressBar `width/left %`、PlayerOSD `width %`、RangeSelector `height/topPad`（虚拟列表）、ScreenshotOverlay `rect top/left/width/height`、ContentCards `padTop/padBottom`：JS 状态驱动，无法静态类化，合法。
- **panel-surface.css 玻璃叠层**：背景图开启时的 backdrop-filter + !important 合成层，专用复杂层，raw 值合理。
- **一次性布局任意值**：`aspect-[3/4]`（封面比例，有意义）、`max-w-[9rem]`、`min-h-[72px]`、`max-h-[80vh]`、`h-[85vh]`、`w-[min(480px,92%)]`、`tracking-[0.2em]`、`transition-[width]`：组件局部几何，至多 minor，不强求 token。

---

## 门禁现状（预防层评估）

- `npm run lint` = `eslint electron/ src/ && node scripts/check-ui-tokens.mjs`（**已接线、生效**）。
- `check-ui-tokens.mjs` 覆盖：gray/slate/zinc/neutral/stone 色阶、`dark:dark-*` 键、`bg-white`；ALLOW 白名单放行 text-white/bg-black/渐变 slate（封面占位）。
- **覆盖盲区**（当前债所在）：① 微型字号 `text-[Npx]`；② 状态色 amber/emerald/red/violet/blue；③ 任意 z-index；④ inline style 里的硬编码 hex/rgba；⑤ 死 token / token 定义-消费一致性。
- 建议：把 ①②③ 纳入门禁正则（④⑤ 可选），让「清掉的债不长回来」。注释自述历史曾达 490 处灰阶债，门禁成效显著——应把同一防线扩到状态色与字号。
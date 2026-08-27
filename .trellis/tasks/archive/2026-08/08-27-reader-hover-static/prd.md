# AI 阅读正文 hover 样态固化 - PRD

## Goal
去掉正文句子 hover 背景色与手型光标，正文固定单一样态（点击定位保留）。

## 需求
AI 阅读模式正文句子目前鼠标滑过触发 hover 背景色（`hover:bg-black/[0.05]`）+ 手型光标（`cursor-pointer`），会在 hover 前/hover 后两种样态间切换。用户要求正文固定单一样态：鼠标移过不改变任何视觉。

## 具体例子
- 在 AI 阅读正文上移动鼠标 → 句子背景不变、光标不换 → 点击句子仍可定位播放头（功能保留，只去掉视觉提示）。

## 验收标准
- [ ] `ContentCard.tsx` 删除句子 hover 背景色类与 `cursor-pointer`（含 transition-colors，如有）
- [ ] 点击句子定位播放头的 onClick 功能保留
- [ ] 其余 hover（脚注按钮 hover:text-primary 等非正文样态）不动
- [ ] `.reader-block-virtual` 类维持空规则，不新增任何影响 offsetHeight 的 hover 属性（下限约束：hover 永不碰布局）
- [ ] typecheck / lint 通过

## 不做项
- 不改正文虚拟化/测量逻辑（调查结论：渲染链路已干净，无需改）
- 不动当前句/已读高亮（播放进度驱动，非鼠标）

## 影响范围
- `src/components/reader/ContentCard.tsx`（句中 span hover 类）
- 可能 `src/styles/globals.css`（注释不动）

## 风险与回滚
- 风险等级：S（单文件明确小改）
- 不可逆操作：无
- 回滚方式：恢复两个 Tailwind 类即可（git checkout 该文件）
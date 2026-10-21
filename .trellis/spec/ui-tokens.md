# UI 语义 token 与组件约定

> 最近更新：2026-10-21。适用于 `src/**` 所有渲染层 UI。

## 1. 唯一真理源

| 层 | 位置 | 说明 |
|---|---|---|
| 色值 | `src/styles/globals.css` 的 `:root` / `html.dark` | `--app-*` 变量，浅色暗色各定义一次 |
| Tailwind 键 | `tailwind.config.js` 的 `colors` | 只做变量映射，不写死色值 |
| 组件公共类 | `src/styles/ui-components.css` | `@layer components`，可 `@apply` 语义类 |
| 背景叠层 | `src/styles/panel-surface.css` | `data-panel-on` 体系，与主样式解耦 |

**换肤/改色只改变量值。** 组件里出现 `dark:` 搭配颜色，即为违规。

## 2. 语义类清单

| 用途 | 类 |
|---|---|
| 页面底 | `bg-canvas` |
| 卡片 / 输入框 / 弹窗底 | `bg-surface` |
| 浮起层（菜单、popover） | `bg-surface-raised` |
| 表头 / 次级底 / 分组底 | `bg-surface-muted` |
| 主文字 | `text-fg` |
| 次要文字（说明、标签） | `text-fg-muted` |
| 弱提示（占位符、单位、时间戳） | `text-fg-subtle` |
| 常规边框 / 分隔线 | `border-line` / `divide-line` |
| 强调边框 | `border-line-strong` |
| 反色浮层（选中工具栏 / Tooltip / 代码块 / 截屏遮罩） | `bg-inverse` + `text-inverse-fg` |
| 反色叠层（浅色下深 5%、暗色下浅 5%） | `bg-fg/5`、`bg-fg/[0.03]` |

## 3. 禁止清单

- `text-gray-*` / `bg-slate-*` / `border-zinc-*` 等色阶，含 `border-l-gray-*` 这类方向边框
- `bg-white` / `border-white/N`（`bg-white` 在暗色下必然出白块）
- `dark:bg-dark-surface` 等旧实色键（已标 deprecated，仅迁移期保留）
- `dark:` + 语义类重复（`dark:text-fg-muted`），token 已覆盖暗色
- 在 `@apply` 里用 `text-fg/[0.08]` 这种「嵌套 DEFAULT 键 + 任意值透明度」，会导致 Tailwind 解析失败

白名单（门禁放行）：`text-white`（主色按钮反白）、`bg-black/N`（遮罩）、`border-t-white`（遮罩上 spinner）、`from/to-slate-*`（占位渐变）。

## 4. 组件约定

- **按钮只用 `ui/Button`** 或 `buttonVariants()`，不手拼 `px-* py-* rounded-*`。
  - 变体：`primary | secondary | outline | ghost | danger | link`
  - 尺寸：`xs(28) | sm(32) | md(36) | lg(40) | field(38)`；`field` 与 `.field-input` 同高
  - 图标按钮用 `iconOnly`，加载态用 `loading`（自动禁用 + `aria-busy`）
- **圆角**：卡片 `rounded-xl`（12），按钮与输入 `rounded-lg`（8），标签与头像 `rounded-full`；`rounded-2xl` 仅留给书架封面卡。
- **字号**：12 辅助 / 13 密集表格 / 14 正文 / 16 小标题 / 20 区块标题 / 28 页面标题。
- **图标**：`lucide-react` 具名导入，尺寸 14/16，与文字间距 `gap-1.5`。
- **动效**：时长用 `--dur-fast(150) / --dur-base(200) / --dur-slow(300)`，缓动用 `--ease-out`；不给静态装饰加循环动画；`prefers-reduced-motion` 已全局降级。
- **每屏一个主操作**：只有一个是 `primary` 实心，其余 `outline` / `ghost`。

## 5. 门禁

```powershell
npm run lint          # eslint + scripts/check-ui-tokens.mjs
npm run check:tokens  # 只跑 token 检查
npm run build         # 构建失败时优先怀疑 tailwind.config.js 注释
```

`check-ui-tokens` 非零退出 = 有硬编码色阶，必须改成语义类后再提交。

## 6. 坑

1. **`tailwind.config.js` 块注释里禁止出现 `*/`**（如 `text-gray-*/bg-white`）。会提前终止注释，构建报 `Unexpected token, expected ","`，错误文件却指向 `katex.min.css` 或 `globals.css`，只能靠数注释行列定位。
2. **`globals.css` 里改 `@apply` 后必须跑 `npm run build`**：typecheck / lint / test 都不会触发 Tailwind 编译，`@apply text-fg/[0.08]` 这类非法组合只在构建期暴露。
3. **迁移暗色时先删 `dark:` 前缀，再换 token**：残留的 `dark:bg-white/[0.06]` 会被切成人 `dark:bg-white` + 孤儿 `/[0.06]`，粘到相邻类上产出 `text-fg/[0.14]` 这种怪物。

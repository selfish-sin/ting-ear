# 设置前端重排

## Goal

设置弹窗改成左导航、右内容；按「同类一起、相关相邻」重排，最快找到项，控件统一。

## Confirmed

- 外壳：加宽弹窗 + 左侧导航；点遮罩不关；Esc / X 关闭。
- 朗读并进「模型」页，不再单独占导航。
- 7 页：外观 / 模型 / 对话 / 工具 / 知识库 / 清洗 / 系统。
- nmem + embedding 配置搬到知识库页（和同步看板在一起）。
- 工具调用模式搬到对话页。
- 只改前端表面，不改 settings 数据字段和 IPC。
- 上次打开的页只记内存，不写盘。
- 搜索只搜项名，不搜 Key 内容。

## Nav

```
外观

智能
  模型     AI 引擎 + 朗读
  对话     模式 / 带多少 / 提示词 / 路由正则
  工具     联网 / 论文 / MCP
  知识库   检索开关 + nmem + embedding + 看板

整理
  清洗
  系统     快捷键 → 数据 → 维护 → 清除
```

## Files

- `SettingsModal.tsx`：壳
- `settings/primitives.tsx`：分组、行、开关、滑条
- `settings/catalog.ts`：导航 + 搜索词
- 新页：Appearance / Models / System；AI 按 section 拆；Kb 页顶部接配置

## Out of scope

- 不改设置 JSON schema、IPC、TTS/AI 业务逻辑
- 不删旧面板文件（改用途或薄封装）

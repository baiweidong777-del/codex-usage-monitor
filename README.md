# Codex Usage & Speed Monitor

Local usage, speed (`tok/s`), TTFT, context window, and 5h/weekly quota monitor plugin for **OpenAI Codex Desktop & CLI** (inspired by Antigravity `usage-monitor`).

**Zero external npm dependencies** — built purely on Node.js built-in `node:sqlite` and native `WebSocket`. Never modifies Codex binaries or `app.asar`.

---

## 核心特性 (Features)

- **顶栏实时状态胶囊（Anti-Jitter & 自适应折叠）**：非侵入式嵌入 Codex 桌面端会话顶栏右侧（`...` 聊天操作左侧），固定预占槽位宽避免数字跳动，支持窄窗口三档自适应折叠、配额进度环、TTFT 兜底保持；悬停展示实时速览浮窗（4 列 KPI + 完整 8 通道上下文构成 + 5h/周限周期累计），左键打开四标签面板，右键一键刷新。
- **不破坏 CSP 与 `app.asar`**：通过本地 CDP（自动探测 `9229 / 9222 / 9223 / 9333`）纯内存注入双 Shadow DOM 宿主，并以 `Runtime.addBinding` 双向 RPC 通信，完全兼容 Codex 严格 `connect-src` CSP；空闲帧去重推送，退出自动清理 DOM。
- **现代无边框 UI & 自动浅/深色主题**：支持现代无边框卡片与经典 1px 线框双模式，自动同步宿主浅/深色主题并针对浅色/HDR 屏幕加强对比度，内置 6 种主题强调色与 `sm / md / lg / xl` 字号缩放。
- **四标签监控面板**（支持快捷键 `1` / `2` / `3` / `4` 与 `Esc`）：
  1. **实时监控**：单行 4 列核心 KPI 矩阵（默认：`输出速度 / 首字延迟 / 平均速度 / 本次费用`，共 9 项可自由选配）、8 通道上下文窗口构成堆叠条（含压缩标记与主/子代理切换）、`⚡ 可用额度` 卡片（5h & 每周配额、周期累计 Token/费用、实占/预占条、已用/剩余切换，以及**可点击/悬停的 `?` 实测倍率预估浮窗**，按模型展示相对倍率 `1.0x / 1.6x`、消耗率 `%/$`、样本数与 **5h/周限等效满池费用 + Token 数量预估**）、运行中任务及阶段感知。
  2. **用量统计**：`今天 / 1天 / 7天 / 14天 / 30天 / 全部` 多时间窗、四段 Token 构成条、交互式 SVG 趋势图 & 98 天每日活动日历热力图、**模型 / 项目工作区 / 会话**三合一排行、客户端来源分布、近 12 个月四段堆叠柱状图与 Markdown 摘要复制。
  3. **调用明细**：按步查看 / 按模型汇总（含速率 & TTFT 折线走势图）、对话轮次分组导轨与用户提问预览、速度多色分级、自定义 Token 列、表头排序、实时搜索与 7 类异常诊断筛选。
  4. **偏好设置**：现代无边框/经典线框切换、顶栏嵌入/自由悬浮、浮窗宽度滑块、胶囊槽位编排、KPI 选择、USD/CNY 币种切换、Markdown/Excel CSV 导出与 JSON 配置备份导入。
- **独立 Web 面板 & CLI 状态栏**：默认同时提供本地回环 Web 面板（`http://127.0.0.1:8789`）以及 Codex CLI 24-bit ANSI `--statusline`。
- **零工具开销 MCP 随启入口 & Windows 官方 MSIX 启动器**：
  - `bin/mcp-entry.mjs` 声明 `0` 个工具（消耗 `0` 上下文 Token），支持单实例守护复用，不被短时 MCP 探测误杀。
  - `bin/launch-codex-with-monitor.ps1` / `.cmd` 使用官方 MSIX 别名 `chatgpt-desktop.exe` 开启 `9229` 本地调试端口，并在重启前自动等待旧进程完成退出清理（规避 Codex Electron `will-quit` 期间的 `Connection for host ID local not found` 竞态报错）。

---

## 环境要求 (Requirements)

- **Node.js >= 22.5**（内置 `node:sqlite` 与原生 `WebSocket`，无需 `npm install`）
- **OpenAI Codex Desktop**（Windows MSIX / macOS）或 **Codex CLI**

---

## 安装与使用 (Installation & Usage)

### 方式一：直接让 Codex (GPT) 帮你安装和启动

在 Codex 桌面端或 CLI 中直接发送以下提示词：

```text
请克隆 https://github.com/baiweidong777-del/codex-usage-monitor.git 到 ~/.codex/plugins/codex-usage-monitor，阅读 README.md，然后执行：
1. node bin/codex-usage-monitor.mjs --install-mcp
2. node bin/codex-usage-monitor.mjs --install-startup （Windows 开机静默自启，可选）
3. 告诉我如何用 bin/launch-codex-with-monitor.ps1（或 Codex++）带 9229 调试端口启动 Codex 桌面端以挂载顶栏监控胶囊。
```

### 方式二：手动克隆并启动

```powershell
# 1. 克隆仓库（无需 npm install）
git clone https://github.com/baiweidong777-del/codex-usage-monitor.git "$env:USERPROFILE\.codex\plugins\codex-usage-monitor"
cd "$env:USERPROFILE\.codex\plugins\codex-usage-monitor"

# 2. 注册零工具 MCP 随启入口到 ~/.codex/config.toml（自动备份原配置）
node bin/codex-usage-monitor.mjs --install-mcp

# 3.（Windows 推荐）注册开机静默自启，完全独立在后台待命、空闲接近 0 CPU
node bin/codex-usage-monitor.mjs --install-startup

# 4. 启动带本地 9229 调试端口的 Codex 桌面端（若平时通过 Codex++ 启动可跳过此步）
powershell -ExecutionPolicy Bypass -File bin/launch-codex-with-monitor.ps1 -ForceRestart
```

也可直接双击 `bin/launch-codex-with-monitor.cmd` 一键拉起，或双击 `bin/start-hidden.vbs` 仅在后台启动监控服务。

### 独立 Web 面板与 CLI 状态栏

```powershell
# 前台运行（同时开启独立 Web 面板 http://127.0.0.1:8789 与桌面顶栏注入）
node bin/codex-usage-monitor.mjs

# 仅启动 Web 面板（不连接 CDP）
node bin/codex-usage-monitor.mjs --no-cdp --port 8789

# Codex CLI 单行 ANSI 状态栏
node bin/codex-usage-monitor.mjs --statusline
node bin/codex-usage-monitor.mjs --statusline --style compact
node bin/codex-usage-monitor.mjs --statusline --json
```

### 卸载 (Uninstall)

```powershell
node bin/codex-usage-monitor.mjs --uninstall-mcp
node bin/codex-usage-monitor.mjs --uninstall-startup
```

---

## 本地测试 (Tests)

```powershell
npm test
```

## License

GPL-3.0-only

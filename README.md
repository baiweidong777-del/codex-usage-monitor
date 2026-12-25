# Codex Usage & Speed Monitor

Local usage, speed (`tok/s`), TTFT, context window, and 5h/weekly quota monitor plugin for **OpenAI Codex Desktop & CLI** (inspired by Antigravity `usage-monitor`).

**Zero external npm dependencies** — built purely on Node.js built-in `node:sqlite` and native `WebSocket`. Never modifies Codex binaries or `app.asar`.

---

## 核心特性 (Features)

- **双区挂载 & 逐槽渐进折叠（顶栏胶囊 + 输入框监控条）**：
  - 支持 **顶栏嵌入 / 输入框上方 / 双区同显 / 自由悬浮** 四种挂载模式，并支持在顶栏与输入框之间自由编排、增删、跨区移动 12 种槽位（含 `流式速度`、`缓存倒计时 TTL`、`智能配额环 5h/周`）。
  - 顶栏按实际可用宽度执行 **逐槽位渐进折叠 + 迟滞防抖**，彻底消除窄窗口过早塌陷或抖动；自定义左键点击动作（展开面板 / 直达指定页签 / 立即刷新），保留统一的胶囊总览悬停卡片与右键一键刷新。
- **不破坏 CSP 与 `app.asar` & 低开销增量同步**：通过本地 CDP（自动探测 `9229 / 9222 / 9223 / 9333`）纯内存注入多 Shadow DOM 宿主，并以 `Runtime.addBinding` 双向 RPC 通信，完全兼容 Codex 严格 `connect-src` CSP；内置冷历史会话冻结与多时间窗隔离缓存、`displayDelta=1&listPatches=1` 增量补丁推送、FTS5 有界分批索引与前端按页签/图表渲染记忆化；桌面端新建空白对话自动隔离，不残留上一会话指标，退出自动清理 DOM。
- **Prompt Cache 过期倒计时与三通道预警（可选开启）**：
  - 锚定主代理最近有效步骤实时倒计时，临期 / 过期可独立触发 **窗口边缘光晕**、**输入框上方提示横幅**（附一键 `复制/填入 /compact` 与 `跳过本轮`）以及 **系统桌面通知**。
- **全局 5 大指标阈值配色 & 中西计数单位**：
  - 速度、TTFT、上下文占比、配额占比、缓存命中率 5 大指标支持完全自定义断点与调色板，全界面统一生效；Token 单位支持 `K/M/B`、`万/亿` 与 `自动` 切换，缓存命中率精确至 1 位小数（`99.9%`）。
- **现代无边框 UI & 自动浅/深色主题**：支持现代无边框卡片与经典 1px 线框双模式，自动同步宿主浅/深色主题，内置 6 种强调色、4 档字号缩放与 **3 套内置 + 最多 8 套自定义版面预设**。
- **四标签监控面板 + 顶栏 FTS5 全文检索**（支持快捷键 `1` / `2` / `3` / `4` 与 `Esc`）：
  1. **实时监控**：支持 `1x / 2x` Bento 宽窄编排的 KPI 矩阵（10 项指标含流式速度）、8 通道上下文窗口构成条（支持双列/单列/隐藏、隐藏零值、百分比开关、主/子代理切换与实时缓存 TTL 徽标）、`可用额度` 卡片（5h & 周限配额、**轨道内时间进度线 & 提前耗尽 ETA 预测**、重置倒计时/具体时刻切换、周期累计与实占/预占条，以及**可点击/悬停的 `?` 实测倍率预估浮窗**）、运行中任务列表。
  2. **用量统计**：支持自定义显示顺序与显隐的 7 大统计模块（隐藏即跳过聚合计算），内置 **分模型 24 小时拥堵雷达**（各模型 P50 首字延迟基线 + 00–23 时热力矩阵）、趋势曲线 / 98 天日历热力图、可折叠三合一排行（模型 / 工作区 / 会话）、来源分布、近 12 个月堆叠柱状图，以及 **分享卡片导出**（深/浅色主题、默认隐藏项目/标题脱敏、支持复制图片 / 下载 2x PNG / 下载 SVG）。
  3. **调用明细**：**按步查看 / 按轮次折叠 / 按模型汇总** 三视图；内置 **5 类单步 Prompt Cache 异常归因**（上下文压缩、切模型/档位、TTL 过期、前缀变更、上游未命中）与多花费用汇总条、会话性能卡片导出、轮次导轨、可选时间列与精简序号/时间格式。
  4. **偏好设置**：版面预设管理、双区槽位可视化编排与实时预览、解耦式模型命名规则（官方名/原始 ID、代号模式、去前缀/去思考档位）、Prompt Cache 预警配置、统计模块编排、全局 5 大指标阈值调色、Markdown / Excel CSV 导出与 JSON 配置备份导入。
- **零守护终端 CLI & 独立 Web 面板**：
  - `bin/cli-usage.mjs`（或 `npm run usage`）无需启动守护进程即可直接查看 `overview` / `history` / `models` / `steps` / `quota` / `search`，支持 `--range`、`--units si|cjk`、`--currency USD|CNY`、`--json`、`--no-color`。
  - 默认同时提供本地回环 Web 面板（`http://127.0.0.1:8789`）以及 Codex CLI 24-bit ANSI `--statusline`。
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

### 独立 Web 面板、零守护 CLI 与状态栏

```powershell
# 前台运行（同时开启独立 Web 面板 http://127.0.0.1:8789 与桌面顶栏注入）
node bin/codex-usage-monitor.mjs

# 仅启动 Web 面板（不连接 CDP）
node bin/codex-usage-monitor.mjs --no-cdp --port 8789

# 零守护终端查询（无需启动后台进程）
node bin/cli-usage.mjs overview --units cjk
node bin/cli-usage.mjs history --range 30d
node bin/cli-usage.mjs models --range 30d
node bin/cli-usage.mjs steps
node bin/cli-usage.mjs quota
node bin/cli-usage.mjs search "关键词"
node bin/codex-usage-monitor.mjs usage overview --json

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

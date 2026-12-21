# QuickRenameTool

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

把文件拖到桌面上的悬浮球，自动识别票据、合同等文件的内容，再按预设规则批量重命名。适合整理发票、合同、出库单、质检报告这类「文件名是一串编号，想改成『公司名 + 日期 + 类型』」的场景。

基于 Tauri 2 + React 19 + Rust 构建，**仅支持 Windows 10 / 11**。
主要界面：
<img src="/docs/images/悬浮球.png" width="250"><br>
<img src="/docs/images/右键菜单.png" width="250"><br>
<img src="/docs/images/重命名页面.png" width="600"><br>
<img src="/docs/images/设置页面.png" width="400"><br>

动画预览：
<img src="/docs/images/2026-12-21 12 16 33.gif" width="300"><br>
<img src="/docs/images/2026-12-21 11 36 34.gif" width="400"><br>

<!-- TODO: 在这里放截图或 GIF，例如： ![截图](docs/images/screenshot.png) -->

## 功能

- **悬浮球**：常驻桌面并置顶，不占任务栏和 Alt+Tab，点击时不抢焦点；球以外的区域点击会穿透到桌面；位置自动记忆。
- **拖放即识别**：文件拖到球上，球会展开预设菜单，放到某个预设上即可。识别走腾讯云 OCR 或大模型，两条通道可各自开关，都开启时腾讯云优先、不可用时自动改用大模型；支持图片和 PDF（只取第 1 页）。
- **按预设拼文件名**：每个预设定义一组「识别内容」字段和若干关键词。点选要保留的字段和关键词，按顺序用分隔符拼成新文件名；也可以手动改名。
- **安全的重命名**：自动去掉 Windows 文件名里的非法字符并合并多余空白；新文件名与已有文件重名时自动追加 ` (1)`、` (2)`；没有可用的新名字时保持原名不动。
- **结果汇总**：逐个文件列出新文件名、失败原因和被清理掉的字符。
- **OCR 缓存**：识别结果按「文件 + 预设」缓存在本地，同一个文件再次拖入不调用接口、不消耗额度。
- **预设管理**：最多 6 个预设，可设默认预设，支持导入 / 导出 JSON。预设文件格式与旧版（WPF）QuickRenameTool 兼容，首次运行会自动导入旧版配置。
- **其它**：开机自启、单实例、亮色 / 暗色 / 跟随系统三种主题。

## 使用方法

1. 右键悬浮球 →「设置」，新建预设：填「识别内容」字段（例如开票日期、购买方、金额）和关键词。
2. 把文件拖到悬浮球上，球会展开预设菜单，把文件放到要用的预设上。
3. 在重命名窗口里检查识别结果：点选要拼进文件名的字段和关键词，也可以直接手改文件名。
4. 点确认。结果页会列出每个文件的新文件名和失败原因。

## 下载与安装

到 [Releases](https://github.com/AJinaki/QuickRenameTool/releases) 下载：

| 文件 | 说明 |
| --- | --- |
| `QuickRenameTool_x.y.z_x64-setup.exe` | NSIS 安装包 |
| `QuickRenameTool_x.y.z_x64_en-US.msi` | MSI 安装包 |

运行需要 WebView2 运行时。Windows 11 和多数 Windows 10 已自带；没有的话 NSIS 安装包会自动下载，也可以从[微软官网](https://developer.microsoft.com/microsoft-edge/webview2/)安装。

> 安装包没有代码签名，首次运行会出现「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」即可。

## 配置

### 腾讯云 OCR

识别功能使用腾讯云的文字识别接口，需要一对 API 密钥（**用户环境变量，实时读取**）：

1. 在[腾讯云控制台](https://console.cloud.tencent.com/cam/capi)创建 API 密钥（SecretId / SecretKey）。
2. 开通[文字识别](https://console.cloud.tencent.com/ocr)服务。
3. 把密钥设成环境变量（变量名不能改）：

   ```bat
   setx SECRET_ID 你的SecretId
   setx SECRET_KEY 你的SecretKey
   ```

4. 在「设置 → 腾讯云 OCR」里点「测试连接」确认 —— 密钥实时从用户环境变量读取，`setx` 之后**立即生效、无需重启程序**。

「设置 → 腾讯云 OCR」里的开关可以停用这条通道（关闭后识别只走大模型，若大模型也未开启则直接提示失败）。

密钥优先从用户环境变量读取（注册表实时读，系统级环境变量兜底），不会写进任何配置文件。不配置也能运行：拖入文件后识别会失败并提示，手动改名不受影响。

限制：单个文件不超过约 7.5 MB；PDF 只识别第 1 页。

### 大模型 OCR（第二条识别通道）

腾讯云和大模型是两条独立的识别通道，在「设置 → 腾讯云 OCR」和「设置 → 大模型」里各有开关。都开启时腾讯云优先：腾讯云不可用（未配置密钥、网络失败、密钥无效、服务未开通等）会自动改用大模型；腾讯云识别成功但没有文字时不重复调用，避免同一文件双重计费。只开启其中一条就只用该通道；两条都关闭时拖入文件会直接提示。

配置三件事：

1. 「接口地址」：OpenAI 兼容端点（以 `/v1` 之类结尾），例如 `https://api.deepseek.com/v1`。
2. 「模型名称」：**必须选支持视觉的模型**，例如 `deepseek-flash`、`qwen-vl` 系列。纯文本模型（如 qwen-plus）无法识别图片。
3. 用户环境变量 `LLM_API_KEY` —— 优先从注册表实时读取，`setx` 之后**立即生效、无需重启程序**（系统级环境变量或启动时注入的进程变量也能读到）：

   ```bat
   setx LLM_API_KEY 你的APIKey
   ```

PDF 文件会先用内置的 pdfium 渲染第 1 页为图片再发给模型，所以 PDF 与图片对所有兼容视觉模型都可用（与腾讯云一样只识别第 1 页）。各家支持的模型与接口地址写法见 [docs/大模型OCR兼容性.md](docs/大模型OCR兼容性.md)。

## 隐私说明

- 文件内容会编码后上传到腾讯云做文字识别；启用了大模型回退时，腾讯云不可用的文件会编码后上传到你配置的大模型接口。除此之外程序不发起其它网络请求，也没有统计或遥测代码。
- 识别结果（提取的字段和整页文本）会以明文 JSON 缓存在本机。处理敏感文件后，可以在「设置 → OCR缓存」里点「清空缓存」。

## 数据存放位置

程序自身的数据都在 `%APPDATA%\com.quickrename.rust\`：

| 路径 | 内容 | 何时产生 |
| --- | --- | --- |
| `config.json` | 预设、默认预设、分隔符、主题、开机自启、大模型接口设置 | 首次运行生成，保存设置时更新 |
| `ball_state.json` | 悬浮球位置 | 拖动悬浮球后 |
| `ocrcache\*.json` | OCR 识别结果缓存 | 每次成功识别后 |
| `config.json.corrupt-<时间戳>` | 解析失败的旧配置留底 | `config.json` 损坏时 |

另外还有两处：

- `%LOCALAPPDATA%\com.quickrename.rust\EBWebView\`：WebView2 的用户数据（缓存、GPU 缓存等），由系统组件创建，体积可能有几百 MB。
- 注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 下的 `QuickRenameTool-Rust` 值：仅在开启「开机自启」时写入。

想彻底清理时，删除上面两个目录和这个注册表值即可。

## 本地开发

### 环境要求

- Windows 10 / 11
- [Node.js](https://nodejs.org/) 20.19+ 或 22.12+
- [Rust](https://rustup.rs/)（MSVC 工具链）
- [Visual Studio 生成工具](https://visualstudio.microsoft.com/visual-cpp-build-tools/)，勾选「使用 C++ 的桌面开发」
- WebView2 运行时

### 运行与打包

```bash
npm install
npm run tauri dev     # 开发调试
npm run tauri build   # 打包，产物在 src-tauri/target/release/
```

打包的详细说明和常见问题见 [docs/打包手册-可运行Exe.md](docs/打包手册-可运行Exe.md)。

## 贡献

欢迎提 Issue 和 Pull Request。

## 许可证

[MIT](LICENSE)

随仓库分发的第三方组件（PDFium）及其许可声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

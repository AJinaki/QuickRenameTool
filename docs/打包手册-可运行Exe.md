# QuickRenameTool 打包手册 —— 产出可运行的 Exe / 安装包

本项目是 Tauri 2 + React 19 + TypeScript + Vite，Rust 侧在 `src-tauri/`。
打包 = 前端构建（`tsc && vite build` → `dist/`）+ Rust release 编译（前端资源会**嵌入 exe**）+ 可选的安装包（NSIS / MSI）。

---

## 一、前置条件（只装一次）

| 组件 | 说明 |
| --- | --- |
| Node.js ≥ 20 | 前端构建用（本机已有） |
| Rust 工具链（MSVC） | `rustup` 安装，`rustc --version` 能出版本即可（本机 1.100） |
| Visual Studio 生成工具 | Rust MSVC 链接器依赖「使用 C++ 的桌面开发」工作负载 |
| WebView2 运行时 | **运行 exe 的机器**需要；Win 11 / 多数 Win 10 已自带，没有时 NSIS 安装包会自动下载 |

> 交叉检查：`npm install`（首次或依赖变更后）必须先跑一遍。

---

## 二、一键打包（推荐）

在项目根目录执行：

```bash
npm run tauri build
```

它按顺序做四件事（配置见 `src-tauri/tauri.conf.json`）：

1. `beforeBuildCommand`：`npm run build` = `tsc` 类型检查 + `vite build` 产出 `dist/`
2. `cargo build --release`：release profile 已在 `src-tauri/Cargo.toml` 调优
   （`lto = true`、`codegen-units = 1`、`panic = "abort"`、`strip = true`），首次编译较慢
3. 把 `dist/` 资源嵌入 exe
4. 按 `targets: "all"` 出安装包（Windows = NSIS + MSI）

### 产物位置

| 产物 | 路径 |
| --- | --- |
| **裸 exe（免安装，需连同 pdfium.dll）** | `src-tauri/target/release/quickrenametool-rust.exe` + 同目录的 `pdfium.dll` |
| NSIS 安装包 | `src-tauri/target/release/bundle/nsis/QuickRenameTool_1.0.0_x64-setup.exe` |
| MSI 安装包 | `src-tauri/target/release/bundle/msi/QuickRenameTool_1.0.0_x64_en-US.msi` |

> 本机已实测出包（2026-12-21）：MSI 8.06 MiB + NSIS 6.01 MiB。

> 文件名里的 `QuickRenameTool` / `1.0.0` 来自 `tauri.conf.json` 的 `productName` / `version`；
> 改版本号要同时改 `tauri.conf.json`、`src-tauri/Cargo.toml`、`package.json` 的 `version`
> （对应的 `Cargo.lock` / `package-lock.json` 根包版本也要同步）。
> 裸 exe 的文件名取自 Cargo 包名（`quickrenametool-rust.exe`），装进安装包后才叫
> `QuickRenameTool.exe`；免安装分发时可以自行改名。

### 只要裸 exe、不出安装包（更快）

```bash
npm run tauri build -- --no-bundle
```

exe 内嵌了全部前端资源，但**不是单文件**：PDF 转图片依赖同目录的 `pdfium.dll`
（`build.rs` 已把它复制到 `target/release/`）。拷到别的电脑时两个文件要放在同一目录；
缺了 dll 程序照样能启动，只是 PDF 无法转图片（大模型通道降级为直发原始 PDF，多数端点不支持）。
目标机器必须有 WebView2 运行时（见下），免安装版不会自动安装它。

---

## 三、运行时依赖（发给别人的机器上要准备的东西）

1. **WebView2 运行时**：Win 11 自带；没有时装一次微软的
   [Evergreen Bootstrapper](https://developer.microsoft.com/microsoft-edge/webview2/)，
   或直接用 NSIS 安装包（默认 `downloadBootstrapper` 模式，缺就自动下载）。
2. **腾讯云 OCR 密钥（用户环境变量，实时读取）**：`setx` 之后**立即生效，无需重启应用**；

   ```bat
   setx SECRET_ID 你的SecretId
   setx SECRET_KEY 你的SecretKey
   ```

   不设也能跑：拖入文件后识别会失败并提示，手动命名不受影响。
3. **大模型（可选，第二条识别通道）**：在「设置 → 大模型」打开开关并填接口地址 /
   模型名称（需视觉模型），另设用户环境变量 `LLM_API_KEY`（**注册表实时读取，
   setx 后立即生效，无需重启**；系统级环境变量也能兜底读到）：

   ```bat
   setx LLM_API_KEY 你的APIKey
   ```

   腾讯云与大模型两条通道各有开关，都开时腾讯云优先、腾讯云失败自动改用大模型；
   可用模型与接口地址写法见 `docs/大模型OCR兼容性.md`。
4. **pdfium.dll（PDF 转图片，回退引擎用）**：随仓库在 `src-tauri/pdfium.dll`，
   已配置进 `bundle.resources`，NSIS/MSI 安装时会自动带上，无需手动处理。
   开发时 `build.rs` 会把它复制到 `target/<profile>/`，`tauri dev` 直接可用。
   来源：[bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries)
   的 `pdfium-win-x64`（BSD 许可，可随程序再分发）。丢失后果：PDF 无法在
   大模型回退里转图片（会降级直发原始 PDF，多数端点不支持）。
   许可声明在 `THIRD-PARTY-NOTICES.md`，上游随附的许可全文原样收录在
   `third_party/pdfium/licenses/`；更换 dll 版本后这两处要同步更新。
5. **数据落盘位置**（首次运行自动创建）：
   - 配置 / 球位置：`%APPDATA%\com.quickrename.rust\config.json`、`ball_state.json`
   - OCR 缓存：`%APPDATA%\com.quickrename.rust\ocrcache\`
   - 首次运行会尝试从旧版 WPF 的 `%APPDATA%\QuickRenameTool\config.json` 导入预设

6. **开机自启**：写注册表 `HKCU\...\Run`，值名 `QuickRenameTool-Rust`（在设置页里开关）。

---

## 四、常见问题

- **打包卡在 Downloading WiX / NSIS 不动，或报 `Peer disconnected`**：首次打 MSI/NSIS 包时
  Tauri CLI 要从 GitHub 下载 WiX（41MB）和 NSIS（2.4MB）工具链，国内直连约 8KB/s，
  卡死或下载中途断线就报这个错。解法：手动预置缓存（**目录名带版本号，必须一字不差**，
  这是 CLI 2.13.0 的布局，老资料里的 `WixTools3` / `NSIS` 已废弃）：

  | 缓存目录（`%LOCALAPPDATA%\tauri\` 下） | 内容 | 校验 |
  | --- | --- | --- |
  | `WixTools-3.14.1\` | wix314-binaries.zip 解压（candle.exe 等 71 个文件） | sha256 `6ac824e1…ff43d31` |
  | `NSIS-3.13\` | nsis-3.13.zip 解压（含 `NSIS.exe`、`Bin\makensis.exe`） | sha1 `db14f8af…09b8e` |
  | `NSIS-plugins\nsis_tauri_utils-0.6.1\` | nsis_tauri_utils.zip 解压（`Plugins\x86-unicode\nsis_tauri_utils.dll`） | sha256 `83aede92…94db96` |

  - CLI 会校验 `WixTools-3.14.1` 里 10 个必需文件、`NSIS-3.13\NSIS.exe` 的哈希，
    缺一个就整包重新下载。
  - 镜像加速：在 GitHub URL 前加 `https://ghfast.top/`（实测 ~460KB/s；直连仅 8KB/s）
    ```bash
    curl -L --ssl-no-revoke -o wix314-binaries.zip \
      https://ghfast.top/https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip
    ```
    `--ssl-no-revoke` 是必须的：Windows curl 的证书吊销检查在国内网络会直接报 0x80092012。
  - zip 不能用 Git Bash 的 GNU tar 解，用 `C:\Windows\System32\tar.exe`。
  - 各包的 URL 和哈希可以直接从 CLI 二进制里查：
    `grep -ao "https://github.com/[a-zA-Z0-9/._-]*" node_modules/@tauri-apps/cli-win32-x64-msvc/*.node | grep -iE "wix|nsis"`
  - 只打 NSIS 跳过 MSI：`npm run tauri build -- --bundles nsis`。
- **SmartScreen / 杀软警告**：exe 没有代码签名，首次运行会弹「Windows 已保护你的电脑」，
  点「更多信息 → 仍要运行」。要消除需购买代码签名证书并在 `tauri.conf.json` 配置 `signingIdentity` /
  NSIS 的签名配置——目前未做。
- **和 dev 会话互斥**：单实例保护按 `identifier`（`com.quickrename.rust`）识别，
  **`tauri dev` 和打包的 exe 不能同时跑**，后启动的会把启动请求转交给先启动的那个然后退出。
- **debug 与 release 行为差异**：debug 构建故意不加 `WS_EX_NOACTIVATE`（便于 F12 开 DevTools），
  release 才有完整的「点击不抢焦点」行为——验收交互一律以 release exe 为准。
- **改图标**：母版是 `src-tauri/app-icon.png`（1024×1024，四角透明）。改图标时替换它，再执行
  `npm run tauri icon src-tauri/app-icon.png` 重新生成 `src-tauri/icons/` 下的全套；界面「关于」区用的
  `src/assets/app-icon.png` 取自其中的 `128x128@2x.png`，要一并复制。命令顺带生成的
  `icons/android`、`icons/ios` 用不上，已加进 `.gitignore`。图标是 `build.rs` 编进 exe 的 Windows 资源
  （文件图标和运行时的窗口 / 任务栏图标同源）；`build.rs` 已把 `icons/icon.ico` 登记为重建触发条件，
  换完图标正常打包即可。NSIS 安装包（连同它生成的卸载程序）自己的文件图标是另一处配置：
  `tauri.conf.json` 的 `bundle.windows.nsis.installerIcon` / `uninstallerIcon`——Tauri 默认不设，
  安装包就用 NSIS 自带的通用图标；现已指向同一份 `icons/icon.ico`，换图标后不用再改。
  如果资源管理器里仍显示旧图标，那是 Windows 的图标缓存：把 exe 复制并改名后看，
  或执行 `ie4uinit.exe -show` 刷新。
- **构建慢/体积**：release 的 lto / codegen-units=1 是刻意配置（体积与运行性能优先），不要为编译速度改回去。
- **端口无关**：打包后的 exe 不再依赖 vite / 15320 端口（前端已嵌入），那只在 `tauri dev` 时存在。

---

## 五、快速核对清单

```bash
# 1. 依赖就位
npm install
rustc --version

# 2. 类型 + 编译自检（可选，build 本身也会做）
npx tsc
cd src-tauri && cargo check

# 3. 打包
cd ..
npm run tauri build

# 4. 拿产物
#    src-tauri/target/release/quickrenametool-rust.exe（免安装分发时连同同目录的 pdfium.dll）
#    src-tauri/target/release/bundle/nsis/*.exe
#    src-tauri/target/release/bundle/msi/*.msi
```

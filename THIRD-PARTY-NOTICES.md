# Third-Party Notices / 第三方组件声明

This file lists the third-party components distributed with this project and their licenses. 本项目自身的代码以 [MIT 许可证](LICENSE) 发布；本文件说明随本仓库分发的第三方二进制组件及其许可证。

## PDFium（`src-tauri/pdfium.dll`）

| 项目 | 内容 |
| --- | --- |
| 文件 | `src-tauri/pdfium.dll` |
| 版本 | 161.0.8206（对应上游 `chromium/8206` 发布） |
| SHA-256 | `6cf559f7cfc9b780802a2416494b3b3043f67be8e09b08037a3b35e6a7002f8b` |
| 来源 | [bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries) 的 `pdfium-win-x64` 预编译包（Windows x64，未启用 V8 / XFA）；上游项目为 [PDFium](https://pdfium.googlesource.com/pdfium/) |
| 状态 | 原样使用，未修改 |
| 用途 | 把 PDF 第 1 页渲染成 PNG（`src-tauri/src/llm.rs`）。运行时动态加载，不链接进程序 |
| 许可证 | BSD-3-Clause；`pdfium.txt` 在其后还附有 Apache License 2.0 全文 |

许可证全文见 [`third_party/pdfium/licenses/pdfium.txt`](third_party/pdfium/licenses/pdfium.txt)。

## `pdfium.dll` 内含的第三方库

`pdfium.dll` 由上游从 PDFium 源码构建，其中编译了下列第三方库。许可文本取自上游发布包附带的 `licenses/` 目录，原样收录在 [`third_party/pdfium/licenses/`](third_party/pdfium/licenses/)：

| 组件 | 许可证 | 文件 |
| --- | --- | --- |
| Abseil | Apache License 2.0 | `abseil.txt` |
| Anti-Grain Geometry 2.3 | 宽松许可，要求保留版权声明 | `agg23.txt` |
| Dragonbox | Apache License 2.0（LLVM 例外）、Boost Software License 1.0 | `dragonbox-Apache2-LLVM.txt`、`dragonbox-Boost.txt` |
| fast_float | MIT | `fast_float.txt` |
| FreeType | FreeType License（FTL） | `freetype.txt` |
| HarfBuzz | Old MIT | `harfbuzz.txt` |
| Highway | Apache License 2.0 | `highway.txt` |
| ICU | Unicode License v3 | `icu.txt` |
| Little CMS | MIT | `lcms.txt` |
| libjpeg-turbo | IJG License、Modified BSD（3 条款） | `libjpeg_turbo.ijg`、`libjpeg_turbo.md` |
| OpenJPEG | BSD 2-Clause | `libopenjpeg.txt` |
| libpng | PNG Reference Library License v2 | `libpng.txt` |
| LLVM libc | Apache License 2.0（LLVM 例外） | `llvm-libc.txt` |
| simdutf | MIT | `simdutf.txt` |
| zlib | zlib License | `zlib.txt` |

## 再分发须知

- 以二进制形式（安装包、exe）再分发本项目时，请附带本文件和 `third_party/pdfium/` 目录。
- 更换 `pdfium.dll` 时，用新版本发布包里的 `licenses/` 目录整体替换 `third_party/pdfium/licenses/`，并更新上表的版本和 SHA-256。

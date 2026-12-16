# 青页 PDF Lite

轻量版沿用共享阅读界面和 PDF.js。桌面版由 Tauri 2 管理窗口、拖放、菜单和服务进程，macOS 使用 WKWebView，Windows 使用 WebView2。Node 服务在本机通过匿名管道处理文件请求，文档转换调用 Rust 程序，PDF 操作使用 MuPDF WebAssembly。安卓沿用 Capacitor，直接在 Web Worker 中运行同一套 PDF 操作。

## 桌面构建

从仓库根目录运行，要求 Node 22.24.0、Rust stable、Cargo 和系统开发工具。macOS 需要 Swift 和 Xcode 命令行工具。Windows x64 需要 MSVC、Windows SDK、.NET SDK、.NET Framework 4.8 开发包和 Inno Setup 6。首次构建会下载固定版本的 Node 运行时和 MuPDF，分别核对 SHA-256 和 SHA-512。

```sh
npm run package:lite
npm run start:lite
```

第一条命令依次编译、运行打包程序测试并生成安装文件。只需开发预览时，运行 `npm run preview:tauri`，再运行 `npm run start:lite`。改动源码后需要重新编译。原桌面版入口仍为 `npm run start:electron`。

| 平台 | 开发目录 | 安装文件 |
| --- | --- | --- |
| Mac Apple 芯片 | `dist/tauri/mac-arm64` | `Lite-mac-arm64.dmg` |
| Mac Intel | `dist/tauri/mac-x64` | `Lite-mac-x64.dmg` |
| Windows x64 | `dist/tauri/win-x64` | `Lite-Setup-x64.exe` 和 `Lite-win-x64.zip` |

- 安装文件和同名 SHA-256 校验文件位于 `dist/lite`。Mac 测试包采用临时签名，未经公证。Windows 测试包未签名，运行需要 WebView2 和 .NET Framework 4.8。原生 OCR 依赖系统语言支持。
- 配置与历史在 Mac 的 `~/Library/Application Support/QingyePDF-Tauri` 和 Windows 的 `%APPDATA%\QingyePDF-Tauri`，不会自动迁移原版配置。打开和保存的文档仍是原文件。
- Node 和 Rust 转换程序在启动时解压到进程专用临时目录，正常退出后删除。Apple 芯片版每个实例约占用 172 MB 临时空间。强制退出可能留下临时文件。
- `npm run smoke:tauri` 使用单独的测试资料目录，结果在 `dist/tauri/check-*`。测试覆盖本地 Markdown、PDF 画布、删页、撤销、保存、Office 打开、HTML 粘贴及 Word、PDF 和 PNG 导出。Mac 另检查页码、文本、图片像素和引擎测试，Windows 另检查 DPAPI 加解密。
- [Rust 转换引擎](../rust/qingye-convert/README.md)有格式限制。打印、原生对话框、多窗口、文件关联、复杂排版和大型文件仍需设备测试。大文件通过 Base64 传递会产生额外内存开销。

## 安卓构建

在安装了 JDK 21、Android SDK 36 的环境运行。确保 `ANDROID_HOME` 和 `JAVA_HOME` 指向对应目录，打包脚本需要 Bash 和 unzip。

```sh
cd mobile
npm ci
npm run apk:lite
npx playwright-core install chromium
npm run test:e2e
```

- `npm run build:lite` 只生成轻量版网页资源。常规版仍使用 `npm run build:web` 和 `npm run apk`。两种构建都使用 `mobile/www`，请顺序运行。
- Lite 调试包的应用 ID 为 `org.qingye.pdf.lite`。Android 只打包 MuPDF、Tesseract OCR、Pandoc 和共享 UI 所需资源，省去 Pyodide、Python 标准库和 wheel。手机尺寸的 Chromium 测试使用模拟原生插件，无法验证实体机的系统授权、文件提供器及内存上限。
- 文档导入为 PDF 时，轻量版对 DOCX 等使用文本重排，复杂样式和图片不会完整保留。需要保留原排版或导入不支持的格式时，请继续使用完整版或在桌面转换。

## 持续集成

[Lite 工作流](../.github/workflows/lite.yml)在独立任务中测试三个桌面目标及安卓，成功后在 Actions 上传测试构建和校验文件，不自动替换正式发布。桌面程序本体和打包文件各有 100 MB 上限，安卓调试 APK 上限为 60 MB。按十进制 MB 统计，安卓安装后的实际占用取决于系统。

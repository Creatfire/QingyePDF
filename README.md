# 青页 PDF · Qingye PDF

[English](README.en.md) · [官网与演示](https://creatfire.github.io/QingyePDF/) · [下载最新版](https://github.com/Creatfire/QingyePDF/releases/latest) · [使用手册](docs/guide/USER-GUIDE.md) · [反馈问题](https://github.com/Creatfire/QingyePDF/issues/new/choose)

一边读 PDF，一边写 Markdown。把论文中的一段话或一张图摘进笔记，日后点一下链接就能回到原文。阅读和批注在本地完成，无需注册。

*Read PDFs and write Markdown side by side. Follow any excerpt back to the passage or figure it came from.*

当前版本为 **0.30.0**，提供 Windows 10 / 11 x64、macOS（Apple 芯片、Intel）和 Android 的安装包。Office 文件转换用的 LibreOffice 不在安装包里，第一次转换时询问并下载（约 300–400 MB）。

![PDF 与 Markdown 笔记并排](docs/images/notes-split.png)

## 第一次摘录

1. 在桌面版打开 PDF，进入笔记模式，新建并保存一份 Markdown 笔记。
2. 选中一段文字，右键选择「摘录到笔记」。遇到图表或公式时，用分隔条上的裁剪按钮框选区域。
3. 点击笔记中的链接，PDF 会跳回原页并框出摘录位置。翻页时，笔记也能跟随到对应段落。

| 框选图表，保留来源 | 阅读翻页，笔记跟随 |
| --- | --- |
| ![区域摘录](docs/images/region.png) | ![滚动联动](docs/images/scroll-sync.png) |

## 功能

- PDF 多标签阅读、搜索、书签、批注、页面管理和文字差异比较。
- PDF 与 Markdown 并排，摘录内容可链接回原文；工作区可保存文档组合。
- Markdown 编辑、公式、图表和导出；支持 Word、Excel、PowerPoint 等 Office 文件以 PDF 打开。
- 本地 OCR、压缩、涂黑、加密和批量转换；可选连接用户配置的 AI 服务。

功能细节和已知限制见 [功能范围](docs/features/FEATURES.md)，具体操作见 [使用手册](docs/guide/USER-GUIDE.md)。

## 轻量版试用

[Lite 测试构建](https://github.com/Creatfire/QingyePDF/actions/workflows/lite.yml)单独提供 Mac、Windows 和安卓安装文件。桌面版使用系统 WebView 和 Rust 转换程序，安卓版保留本地 OCR 与 Pandoc，三端共用 MuPDF 引擎。测试包的签名、数据目录、格式限制及构建步骤见[轻量版说明](src-tauri/README.md)。

## 下载与使用

在 [v0.30.0 下载页](https://github.com/Creatfire/QingyePDF/releases/tag/v0.30.0) 展开 **Assets**，按文件名末尾选择。

| 系统 | 文件 |
| --- | --- |
| Windows x64 | 安装版 `Setup-x64.exe` 或解压后运行的 `win-x64.zip` |
| [macOS](docs/platforms/MACOS.md) | Apple 芯片选 `mac-arm64.dmg`，Intel 选 `mac-x64.dmg` |
| [Android](docs/platforms/ANDROID.md) | `android-debug.apk` 是调试包，仅供测试 |

打开软件后可以拖入文档，或通过首页选择文件。未签名的 Windows 安装程序可能显示发布者提示；用户可核对发布时提供的 SHA-256 校验值。

## 从源码运行

Apple Silicon 上的 `npm start` 默认启动 Tauri 2，首次运行会构建应用。更改源码后运行 `npm run preview:tauri` 重新打包。原 Electron 入口为 `npm run start:electron`。两套程序使用独立配置目录。构建条件及暂未验证的功能见 [Tauri 桌面说明](src-tauri/README.md)。

Windows 开发环境需要 Node.js 22.12+、npm 11.21.1 和 Python 3.12。安装依赖、准备 PDF.js、Pandoc、LibreOffice 与后端，之后运行 `npm start`。完整命令、测试和打包方法见 [构建与发布](docs/development/BUILDING.md)。

```powershell
git clone https://github.com/Creatfire/QingyePDF.git
cd QingyePDF
npm install -g npm@11.21.1
npm ci
npm start
```

未准备相应引擎时，PDF 工具、文档转换和 Office 打开可能无法使用。

## 文档与参与

[文档目录](docs/README.md)按功能、使用、开发、历史版本、缺陷和许可组织全部项目说明。[贡献指南](docs/development/CONTRIBUTING.md)介绍提交和测试流程；安全问题请按[安全策略](docs/security/SECURITY.md)私下报告。

文档处理在本机进行。AI、引用信息联网补全、手动检查更新和下载 LibreOffice 转换引擎会在用户触发时发出相应请求；转换时使用外部资源或高级参数的行为见[转换说明](docs/features/CONVERSION.md)。

本项目按 [AGPL-3.0-only](docs/legal/LICENSE) 发布；第三方组件及其许可证见[第三方声明](docs/legal/THIRD_PARTY_NOTICES.md)。

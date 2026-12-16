# 青页桌面 · Tauri 2

当前目标平台是 Apple Silicon macOS。Tauri 使用系统 WKWebView 加载原有 UI 和 PDF.js。Rust 管理窗口、导航、菜单、拖放和服务进程。文件、编辑、转换、历史、AI 等业务沿用原有主进程模块，由独立 Node 进程通过匿名管道提供。macOS 文件对话框、打印、钥匙串和网页导出由 Swift 辅助程序处理。

## 构建与验证

在项目根目录准备好 macOS 命令行开发工具、Rust 和 Cargo、带 Zstandard 支持的 Node 22.15+ 或 24，以及项目的 vendor 资源和 backend/bin/QingyeWorker。首次构建会下载固定版本的 macOS ARM64 Node 运行时，校验 SHA-256。用户运行应用不需要安装 Node、Rust、Python 或 Electron。

```sh
npm run preview:tauri
npm run smoke:tauri
npm start
```

- 产物位于 `dist/tauri/mac-arm64/QingyePDF.app`，为本机临时签名，未经公证。脚本按逻辑大小检查 200,000,000 字节上限。
- `npm start` 启动已有包。源代码修改后重新执行构建。其他平台仍使用原有 Electron 入口。需要对照可用 `npm run start:electron`。
- 配置和历史在 `~/Library/Application Support/QingyePDF-Tauri`。保留原版用户数据，未自动迁移。Node 和 Rust 转换器以 Zstandard 压缩存放，每个实例在系统临时目录展开约 164 MiB，正常退出删除。强制结束进程可能留下临时文件。
- 测试使用新建的个人资料和自动对话框，在 `dist/tauri/check-*` 留下输出与日志。覆盖本地 Markdown 打开和保存、PDF.js 画布、删页保存与撤销、Office 打开、转换中心、HTML 粘贴、Word、PDF 和 PNG 导出，检查退出清理。发现仓库后端测试环境后，自动用独立读取器核对删页前后文本、中文、页码、150 行长文、Word 标题及 PNG 像素。
- 实际打印、钥匙串授权、复杂排版、大文件、多窗口并发、OCR、文件关联和 AI 服务仍需进一步测试。长文 PDF 按行框、表格行和图片边界分页，超过整页的对象仍可能被切分。IPC 二进制暂用 Base64，大文档会增加内存消耗。独立转换模式的格式范围见[转换引擎说明](../rust/qingye-convert/README.md)。

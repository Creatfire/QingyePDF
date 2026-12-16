# 青页 Rust 转换引擎

在仓库根目录运行 `npm run preview:rust`，生成当前平台的独立预览目录 `dist/rust-preview`。预览包的转换中心、Markdown 编辑器和 Office 打开流程使用 Rust，不随包分发 Pandoc 或 LibreOffice，也不下载它们。桌面外壳和其他 PDF 工具仍使用 Electron 和现有后端。

开发时先执行 `npm run build:rust`，再用 `QINGYE_RUST_ONLY=1 npm run start:electron` 启动独立模式。常规构建保留兼容路径。命令行只创建新文件，输入上限为 128 MiB。下列命令从本目录运行。

```sh
cargo build --release --locked
./target/release/qingye-convert --formats
./target/release/qingye-convert sample.md 阅读笔记.docx --academic --toc
./target/release/qingye-convert 阅读笔记.docx 版式.pdf --layout
./target/release/qingye-convert 阅读笔记.docx 回读.md
./target/release/qingye-convert 论文.md 论文.docx --academic --bib-file 文献.bib --csl 期刊.csl --reference-doc 样式.docx
cargo fmt --check
cargo test --release --locked
cargo clippy --release --locked --all-targets -- -D warnings
../../.backend-build/bin/python -B verify.py
```

## 支持范围

- 转换中心按扩展名识别来源。支持单文件、分别批量转换和通过 Markdown 合并。合并会重排内容，保留版式时使用单文件或分别转换。输出扩展名和版式输入以 `--formats` 为准，扩展名包括别名。
- DOCX、XLSX、PPTX 可选择版式 PDF。Visio 使用矢量绘图路径。字体替换、复杂图表、浮动对象、打印区域和分页仍可能有差异。旧 DOC、PPT、XLS、ODF 主要通过内容重排。WPS 系列仅识别部分兼容容器，Publisher 仅支持部分文件。
- 重排模式按工作表读取值，可能包含隐藏表，不重新计算公式。幻灯片按演示顺序提取内容。重排 PDF 使用本机字体，可通过 QINGYE_FONT 指定字体。Markdown 图片支持文档目录下的 PNG、JPEG 和内嵌数据。HTML 预览中原始 HTML 显示为文字。
- 学术 Word 支持公式、脚注、目录和参考模板。BibTeX 可单独生成文献列表，也可为正文中的 `[@key]` 和 `[@a; @b]` 提供条目。可指定独立 CSL 样式。正文引用识别不包含完整 Pandoc 引用语法。
- XML 仅识别部分 DocBook、JATS、BITS 和 FB2 结构，提取正文、标题、基础强调、列表与表格。跳过外部资源和 FB2 二进制，拒绝自定义实体。RTF 读取段落和简单样式，表格可能退化为文字。
- 复杂标记语言、Pandoc 方言、过滤器、用户脚本、自定义读写器和任意命令行参数尚未完整支持。格式出现在列表中只说明有处理路径。请用代表性文档核对正文、图片、分页和格式。

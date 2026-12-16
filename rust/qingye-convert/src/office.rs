// SPDX-License-Identifier: AGPL-3.0-only
use super::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use calamine::{Reader, open_workbook_auto};
use roxmltree::{Document, Node};
use std::{collections::HashMap, fs::File, io::Read, path::Path};
use zip::ZipArchive;

type Archive = ZipArchive<File>;
fn part(z: &mut Archive, name: &str) -> Result<Vec<u8>> {
    let mut b = Vec::new();
    z.by_name(name)?.take(16777217).read_to_end(&mut b)?;
    if b.len() > 16777216 {
        return Err("Office 部件超过 16 MiB".into());
    }
    Ok(b)
}
fn attr<'a>(n: Node<'a, '_>, key: &str) -> Option<&'a str> {
    n.attributes().find(|a| a.name() == key).map(|a| a.value())
}
fn rels(z: &mut Archive, name: &str) -> Result<HashMap<String, String>> {
    if z.index_for_name(name).is_none() {
        return Ok(HashMap::new());
    }
    let s = String::from_utf8(part(z, name)?)?;
    Ok(Document::parse(&s)?
        .descendants()
        .filter(|n| n.attribute("TargetMode") != Some("External"))
        .filter_map(|n| Some((n.attribute("Id")?.into(), n.attribute("Target")?.into())))
        .collect())
}
fn escape(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if "\\|*_`[]<>#~!".contains(c) {
            out.push('\\')
        }
        out.push(if c == '\n' || c == '\r' { ' ' } else { c })
    }
    out
}
fn table(out: &mut String, rows: impl Iterator<Item = Vec<String>>) {
    for (i, row) in rows.enumerate() {
        out.push_str(&format!("| {} |\n", row.join(" | ")));
        if i == 0 {
            out.push_str(&format!("|{}\n", " --- |".repeat(row.len())))
        }
    }
    out.push('\n')
}
fn sheet(path: &Path) -> Result<Vec<String>> {
    let mut book = open_workbook_auto(path)?;
    let mut pages = vec![];
    for name in book.sheet_names() {
        let r = book.worksheet_range(&name)?;
        if r.get_size().0.saturating_mul(r.get_size().1) > 500000 {
            return Err("表格超过 50 万个单元格".into());
        }
        let mut out = format!("# {}\n\n", escape(&name));
        table(
            &mut out,
            r.rows()
                .map(|row| row.iter().map(|c| escape(&c.to_string())).collect()),
        );
        pages.push(out)
    }
    Ok(pages)
}
fn tagged<'a>(n: Node<'a, 'a>, key: &'static str) -> impl Iterator<Item = Node<'a, 'a>> {
    n.descendants().filter(move |x| x.has_tag_name(key))
}
fn read_page(
    z: &mut Archive,
    file: &str,
    links: HashMap<String, String>,
    ppt: bool,
) -> Result<String> {
    let xml = String::from_utf8(part(z, file)?)?;
    let d = Document::parse(&xml)?;
    let mut out = String::new();
    for n in d.descendants().filter(|n| {
        n.is_element() && (n.has_tag_name("tbl") || n.has_tag_name("p") || n.has_tag_name("pic"))
    }) {
        if n.ancestors()
            .skip(1)
            .any(|p| p.has_tag_name("tbl") || p.has_tag_name("p"))
        {
            continue;
        }
        if n.has_tag_name("tbl") {
            table(
                &mut out,
                tagged(n, "tr").map(|r| {
                    r.children()
                        .filter(|c| c.has_tag_name("tc"))
                        .map(|c| {
                            tagged(c, "t")
                                .filter_map(|t| t.text())
                                .map(escape)
                                .collect()
                        })
                        .collect()
                }),
            );
            continue;
        }
        let level = tagged(n, "outlineLvl")
            .next()
            .and_then(|a| attr(a, "val")?.parse::<usize>().ok())
            .map(|l| l.saturating_add(1))
            .or_else(|| {
                tagged(n, "pStyle")
                    .next()
                    .and_then(|a| attr(a, "val")?.strip_prefix("Heading")?.parse().ok())
            });
        if let Some(l) = level {
            out.push_str(&"#".repeat(l.clamp(1, 6)));
            out.push(' ')
        } else if tagged(n, "numPr").next().is_some() {
            out.push_str("- ")
        }
        for a in n.descendants().filter(|a| a.is_element()) {
            match a.tag_name().name() {
                "t" => {
                    let run = a.parent().unwrap();
                    let has = |key| {
                        tagged(run, key)
                            .any(|v| !matches!(attr(v, "val"), Some("0" | "false" | "off")))
                    };
                    let style = if has("b") {
                        "**"
                    } else if has("i") {
                        "*"
                    } else {
                        ""
                    };
                    out.push_str(style);
                    out.push_str(&escape(a.text().unwrap_or("")));
                    out.push_str(style)
                }
                "br" => out.push_str("  \n"),
                "tab" => out.push(' '),
                "blip" => {
                    if let Some(dest) = attr(a, "embed").and_then(|k| links.get(k)) {
                        let folder = if ppt { "ppt" } else { "word" };
                        let key = if let Some(local) = dest.strip_prefix('/') {
                            local.to_owned()
                        } else {
                            format!("{folder}/{}", dest.trim_start_matches("../"))
                        };
                        if key.starts_with(&format!("{folder}/media/")) {
                            let data = part(z, &key)?;
                            if let Some(kind) = super::picture_type(&data) {
                                if out.len() + data.len() * 2 > 64 << 20 {
                                    return Err("图片总量过大".into());
                                }
                                out.push_str(&format!(
                                    "![图片](data:image/{kind};base64,{})",
                                    STANDARD.encode(data)
                                ))
                            } else {
                                out.push_str("[未支持的图片]")
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        out.push_str("\n\n");
    }
    Ok(out)
}
pub fn archive(path: &Path) -> Result<Archive> {
    let mut z = ZipArchive::new(File::open(path)?)?;
    if z.len() > 10000 {
        return Err("Office 文件包含过多部件".into());
    }
    // Streaming ODF producers use data descriptors. Count inflated bytes instead of
    // interpreting an unavailable total as an oversized archive.
    const LIMIT: u64 = 128 << 20;
    let mut left = LIMIT;
    for i in 0..z.len() {
        let entry = z.by_index(i)?;
        if entry.size() > left {
            return Err("Office 文件解压后过大".into());
        }
        let count = std::io::copy(&mut entry.take(left + 1), &mut std::io::sink())?;
        left = left.checked_sub(count).ok_or("Office 文件解压后过大")?;
    }
    Ok(z)
}
pub fn layout(path: &Path, ext: &str) -> Result<Vec<u8>> {
    use office2pdf::config::{ConvertOptions, Format};
    archive(path)?;
    let fmt = Format::from_extension(ext).ok_or("原版式排版需要 DOCX、XLSX 或 PPTX")?;
    let opts = ConvertOptions {
        last_resort_font_family: Some(
            if cfg!(target_os = "macos") {
                "Heiti SC"
            } else {
                "Microsoft YaHei"
            }
            .into(),
        ),
        ..Default::default()
    };
    let result = office2pdf::convert_bytes(&std::fs::read(path)?, fmt, &opts)?;
    for warning in result.warnings.iter().take(12) {
        eprintln!("{warning:?}")
    }
    Ok(result.pdf)
}
pub fn read(path: &Path, ext: &str) -> Result<Vec<String>> {
    if matches!(ext, "csv" | "tsv") {
        let mut csv = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(if ext == "csv" { b',' } else { b'\t' })
            .from_path(path)?;
        let mut rows = vec![];
        let mut width = 0;
        for r in csv.records() {
            let r = r?;
            width = width.max(r.len());
            rows.push(r.iter().map(escape).collect::<Vec<_>>());
            if rows.len().saturating_mul(width) > 500000 {
                return Err("表格超过 50 万个单元格".into());
            }
        }
        let mut out = String::new();
        table(
            &mut out,
            rows.into_iter().map(|mut row| {
                row.resize(width, String::new());
                row
            }),
        );
        return Ok(vec![out]);
    }
    if ext == "xls" {
        return sheet(path);
    }
    let mut z = archive(path)?;
    if matches!(ext, "xlsx" | "xlsm" | "xlsb" | "xlam" | "ods" | "xltx") {
        return sheet(path);
    }
    if matches!(ext, "docx" | "docm" | "dotx") {
        let links = rels(&mut z, "word/_rels/document.xml.rels")?;
        return Ok(vec![read_page(&mut z, "word/document.xml", links, false)?]);
    }
    let slides = rels(&mut z, "ppt/_rels/presentation.xml.rels")?;
    let xml = String::from_utf8(part(&mut z, "ppt/presentation.xml")?)?;
    let d = Document::parse(&xml)?;
    let mut pages = vec![];
    for s in tagged(d.root(), "sldId") {
        let id = s
            .attributes()
            .find(|a| a.name() == "id" && a.namespace().is_some())
            .ok_or("幻灯片缺少引用")?
            .value();
        let name = slides
            .get(id)
            .ok_or("找不到幻灯片")?
            .rsplit('/')
            .next()
            .unwrap();
        let links = rels(&mut z, &format!("ppt/slides/_rels/{name}.rels"))?;
        pages.push(read_page(
            &mut z,
            &format!("ppt/slides/{name}"),
            links,
            true,
        )?);
    }
    Ok(pages)
}

pub fn open_slides(path: &Path) -> Result<Vec<String>> {
    let mut z = archive(path)?;
    let xml = String::from_utf8(part(&mut z, "content.xml")?)?;
    let doc = Document::parse(&xml)?;
    let mut pages = Vec::new();
    for page in tagged(doc.root(), "page") {
        let mut s = String::new();
        for n in page.descendants().filter(|n| n.is_element()) {
            match n.tag_name().name() {
                "p" | "h" => {
                    if n.has_tag_name("h") {
                        s.push_str("# ")
                    }
                    for t in n.descendants().filter(Node::is_text) {
                        s.push_str(&escape(t.text().unwrap_or("")))
                    }
                    s.push_str("\n\n")
                }
                "image" => {
                    if let Some(key) = attr(n, "href").filter(|key| key.starts_with("Pictures/")) {
                        let data = part(&mut z, key)?;
                        if let Some(kind) = crate::picture_type(&data) {
                            s.push_str(&format!(
                                "![图片](data:image/{kind};base64,{})\n\n",
                                STANDARD.encode(data)
                            ))
                        }
                    }
                }
                _ => {}
            }
            if s.len() > 64 << 20 {
                return Err("幻灯片内容过大".into());
            }
        }
        pages.push(s);
    }
    Ok(pages)
}

// Kingsoft and template extensions can wrap several distinct document containers.
// Dispatch by package content, never interpret an unknown binary as plain text.
pub fn compatible(path: &Path, ext: &str) -> Result<Vec<String>> {
    use office_oxide::{Document as Office, DocumentFormat};
    let mut header = [0; 8];
    File::open(path)?.read_exact(&mut header)?;
    if header.starts_with(b"PK\x03\x04") {
        let z = archive(path)?;
        for (part, kind) in [
            ("word/document.xml", "docx"),
            ("xl/workbook.xml", "xlsx"),
            ("ppt/presentation.xml", "pptx"),
        ] {
            if z.index_for_name(part).is_some() {
                return read(path, kind);
            }
        }
    }
    if header.starts_with(b"{\\rtf") {
        return Ok(vec![crate::formats::rtf(&std::fs::read(path)?)?]);
    }
    if header == [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] {
        let kind = match ext {
            "ppt" | "pot" | "pps" | "dps" => DocumentFormat::Ppt,
            "et" => DocumentFormat::Xls,
            _ => DocumentFormat::Doc,
        };
        let doc = Office::from_reader(File::open(path)?, kind)?;
        let text = doc.to_markdown();
        if let Some(deck) = doc.as_ppt() {
            let mut pages = Vec::new();
            for line in text.lines() {
                if line == format!("## Slide {}", pages.len() + 1)
                    && pages.len() < deck.slides.len()
                {
                    pages.push(String::new())
                }
                if let Some(page) = pages.last_mut() {
                    page.push_str(line);
                    page.push('\n')
                }
            }
            if !pages.is_empty() && pages.len() == deck.slides.len() {
                return Ok(pages);
            }
        }
        if !text.trim().is_empty() {
            return Ok(vec![text]);
        }
    }
    Err("无法读取此二进制文档。请使用兼容引擎或另存为 Office Open XML。".into())
}

pub fn publisher(path: &Path) -> Result<Vec<String>> {
    use unfair_core::model::{Block, Body, Shape};
    let doc = unfair_codec_pub::reader::read(&std::fs::read(path)?)?;
    let Body::Slides(deck) = doc.body else {
        return Err("未找到出版物页面".into());
    };
    let mut pages = Vec::new();
    for slide in deck.slides {
        let mut page = String::new();
        for shape in slide.shapes {
            match shape {
                Shape::TextBox { blocks, .. } => {
                    for b in blocks {
                        if let Block::Paragraph(p) = b {
                            for r in p.runs {
                                page.push_str(&escape(&r.text))
                            }
                            page.push_str("\n\n")
                        }
                    }
                }
                Shape::Image { data, .. } => {
                    if let Some(kind) = crate::picture_type(&data.bytes) {
                        page.push_str(&format!(
                            "![图片](data:image/{kind};base64,{})\n\n",
                            STANDARD.encode(data.bytes)
                        ))
                    }
                }
                _ => {}
            }
        }
        pages.push(page)
    }
    if pages.iter().all(|s| s.trim().is_empty()) {
        return Err("未找到可提取的 Publisher 内容".into());
    }
    Ok(pages)
}

pub fn visio_pdf(file: &Path) -> Result<Vec<u8>> {
    use krilla::{Document as Pdf, geom::Size, page::PageSettings};
    use krilla_svg::SurfaceExt;
    if crate::ext(file) == "vsdx" {
        archive(file)?;
    }
    let d = libvisio_rs::parse(file.to_str().ok_or("路径编码无效")?)?;
    let mut opts = usvg::Options::default();
    opts.image_href_resolver.resolve_string = Box::new(|_, _| None);
    opts.fontdb_mut().load_system_fonts();
    let mut output = Pdf::new();
    let mut count = 0;
    for p in d.pages.iter().filter(|p| !p.background) {
        let bg = d
            .background_map
            .get(&p.index)
            .and_then(|idx| d.pages.iter().find(|b| b.index == *idx));
        let svg = libvisio_rs::svg::render::shapes_to_svg(
            &p.shapes,
            p.width,
            p.height,
            &d.masters,
            &p.connects,
            &d.media,
            &Default::default(),
            bg.map(|b| b.shapes.as_slice()),
            &d.theme_colors,
            &p.layers,
        );
        let tree = usvg::Tree::from_str(&svg, &opts)?;
        let w = tree.size().width() * 0.75;
        let h = tree.size().height() * 0.75;
        let mut page = output.start_page_with(PageSettings::from_wh(w, h).ok_or("无效的绘图尺寸")?);
        let mut surface = page.surface();
        surface
            .draw_svg(
                &tree,
                Size::from_wh(w, h).ok_or("无效的绘图尺寸")?,
                Default::default(),
            )
            .ok_or("绘图无法渲染")?;
        surface.finish();
        page.finish();
        count += 1;
    }
    if count == 0 {
        return Err("没有 Visio 页面".into());
    }
    output
        .finish()
        .map_err(|e| format!("绘图转换失败 {e:?}").into())
}

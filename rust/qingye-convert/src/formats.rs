// SPDX-License-Identifier: AGPL-3.0-only
use crate::{Result, picture, picture_type};
use base64::{Engine, engine::general_purpose::STANDARD};
use ferrodoc::{Format, Wrap, parse_with_media, render_with_media, render_wrapped_with_media};
use md2star_rs::ast::{Block, Image, Inline};
use std::{fs, path::Path};

pub fn markdown(data: &[u8], ext: &str) -> Result<String> {
    let from = Format::parse(ext).ok_or("不支持该输入格式")?;
    let (doc, media) = parse_with_media(data, from)?;
    let mut md = String::from_utf8(render_wrapped_with_media(
        &doc,
        Format::Gfm,
        Wrap::None,
        &|_| None,
    )?)?;
    for (key, bytes) in media {
        if let Some(kind) = picture_type(&bytes) {
            let pattern = format!("]({key})");
            let count = md.matches(&pattern).count();
            if count == 0 {
                continue;
            }
            if md
                .len()
                .saturating_add(count.saturating_mul(bytes.len() * 2))
                > 64 << 20
            {
                return Err("图片总量过大".into());
            }
            md = md.replace(
                &pattern,
                &format!("](data:image/{kind};base64,{})", STANDARD.encode(bytes)),
            );
        }
    }
    Ok(md)
}

pub fn write(text: &str, ext: &str, dir: Option<&Path>, number: bool) -> Result<Vec<u8>> {
    let to = Format::parse(ext).ok_or("不支持该输出格式")?;
    let (mut doc, _) = parse_with_media(text.as_bytes(), Format::PandocMarkdown)?;
    if number {
        ferrodoc::number_sections(&mut doc)
    }
    if to == Format::Latex {
        return Ok(ferrodoc::render_latex_standalone(&doc).into_bytes());
    }
    Ok(render_with_media(&doc, to, &|url| picture(url, dir))?)
}

// Pass only checked data URIs to the writer. Its generic file resolver also accepts
// absolute paths and file URLs, which a document must not be able to choose.
fn embed(img: &mut Image, dir: Option<&Path>) -> Result<()> {
    let Some(b) = picture(&img.src, dir) else {
        return Err("图片不可用，请使用文档目录下的 PNG 或 JPEG".into());
    };
    img.src = format!(
        "data:image/{};base64,{}",
        picture_type(&b).unwrap(),
        STANDARD.encode(b)
    );
    inlines(&mut img.alt, dir)
}
fn inlines(nodes: &mut [Inline], dir: Option<&Path>) -> Result<()> {
    use Inline::*;
    for node in nodes {
        match node {
            Image(i) => embed(i, dir)?,
            Emph(c)
            | Strong(c)
            | Strikeout(c)
            | Superscript(c)
            | Subscript(c)
            | InlineNote(c)
            | Link { text: c, .. } => inlines(c, dir)?,
            _ => {}
        }
    }
    Ok(())
}
fn blocks(nodes: &mut [Block], dir: Option<&Path>) -> Result<()> {
    use Block::*;
    for node in nodes {
        match node {
            Paragraph(c) | Heading { content: c, .. } => inlines(c, dir)?,
            Figure(i) => embed(i, dir)?,
            BlockQuote(c) | Notes(c) | Div { content: c, .. } | FootnoteDef { content: c, .. } => {
                blocks(c, dir)?
            }
            List { items, .. } => {
                for i in items {
                    blocks(&mut i.content, dir)?
                }
            }
            Table {
                headers,
                rows,
                caption,
                ..
            } => {
                for cell in headers.iter_mut().chain(rows.iter_mut().flatten()) {
                    inlines(cell, dir)?
                }
                inlines(caption, dir)?
            }
            _ => {}
        }
    }
    Ok(())
}
pub fn slides_or_word(
    md: &str,
    dir: Option<&Path>,
    ppt: bool,
    toc: bool,
    reference: Option<&Path>,
) -> Result<Vec<u8>> {
    use md2star_rs::{Format, Options, reader, render};
    let mut doc = reader::read(md);
    blocks(&mut doc.blocks, dir)?;
    let mut opts = Options::default();
    opts.offline = true;
    opts.toc = toc;
    if let Some(file) = reference {
        if crate::ext(file) != if ppt { "pptx" } else { "docx" } {
            return Err("模板与目标格式不匹配".into());
        }
        crate::office::archive(file)?;
        opts.reference_doc = Some(fs::read(file)?);
    }
    for bib in std::mem::take(&mut doc.meta.bibliography) {
        let base = dir.ok_or("参考文献必须位于文档目录")?;
        let path = Path::new(&bib);
        if !path.components().all(|c| {
            matches!(
                c,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        }) {
            return Err("参考文献路径无效".into());
        }
        let file = base.join(path).canonicalize()?;
        if !file.starts_with(base)
            || crate::ext(&file) != "bib"
            || !file.is_file()
            || fs::metadata(&file)?.len() > 8 << 20
        {
            return Err("请使用文档目录内的 BibTeX 文件".into());
        }
        opts.bibliography.push(file)
    }
    doc.meta.csl = None;
    let output = render(&doc, if ppt { Format::Pptx } else { Format::Docx }, &opts)?;
    for warning in output.warnings.iter().take(20) {
        eprintln!("{}", warning.message)
    }
    Ok(output.bytes)
}

// Make each input self-contained before combining documents from different directories.
pub fn portable(md: &str, dir: Option<&Path>) -> Result<String> {
    use pulldown_cmark::{Event, Tag};
    let mut result = String::new();
    let mut offset = 0;
    for (event, span) in super::parse(md).into_offset_iter() {
        if let Event::Start(Tag::Image { dest_url, .. }) = event
            && span.start >= offset
            && !dest_url.starts_with("data:")
            && let Some(bytes) = picture(&dest_url, dir)
        {
            result.push_str(&md[offset..span.start]);
            if result.len() + bytes.len() * 2 > 128 << 20 {
                return Err("合并图片总量过大".into());
            }
            result.push_str(&format!(
                "![图片](data:image/{};base64,{})",
                picture_type(&bytes).unwrap(),
                STANDARD.encode(bytes)
            ));
            offset = span.end;
        }
    }
    result.push_str(&md[offset..]);
    Ok(result)
}

// Remove only soft line breaks between East Asian characters. Never rewrite fenced
// content, explicit hard breaks or Markdown block boundaries.
pub fn cjk_lines(input: &str) -> String {
    let input = input.trim_start_matches('\u{feff}');
    let cjk = |c: char| matches!(c,'\u{2e80}'..='\u{9fff}'|'\u{ac00}'..='\u{d7af}'|'\u{f900}'..='\u{faff}'|'\u{ff01}'..='\u{ff60}'|'\u{20000}'..='\u{323af}');
    let mut out = String::new();
    let mut offset = 0;
    for (event, span) in super::parse(input).into_offset_iter() {
        if matches!(event, pulldown_cmark::Event::SoftBreak)
            && input[..span.start].chars().next_back().is_some_and(cjk)
            && input[span.end..].chars().next().is_some_and(cjk)
        {
            out.push_str(&input[offset..span.start]);
            offset = span.end;
        }
    }
    out.push_str(&input[offset..]);
    out
}
pub fn rtf(bytes: &[u8]) -> Result<String> {
    // Omit the optional document properties group, respecting nested and escaped braces.
    let mut data = bytes.to_owned();
    if let Some(start) = data.windows(6).position(|w| w == b"{\\info") {
        let mut depth = 0;
        let mut slash = false;
        for i in start..data.len() {
            if slash {
                slash = false;
                continue;
            }
            match data[i] {
                b'\\' => slash = true,
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        data.drain(start..=i);
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    use rtf_parser_tt::{ControlWord, Lexer, Parser, Token};
    let source = String::from_utf8_lossy(&data);
    let mut tokens = Lexer::scan(&source)?;
    // The parser ignores Par and combines Line with adjacent text in one style run.
    for token in &mut tokens {
        if matches!(token, Token::ControlSymbol((ControlWord::Par, _))) {
            *token = Token::CRLF;
        }
    }
    let doc = Parser::new(tokens).parse()?;
    let mut html = String::from("<p>");
    for block in doc.body {
        let p = block.painter;
        let tags = [
            (p.bold, "strong"),
            (p.italic, "em"),
            (p.strike, "del"),
            (p.superscript, "sup"),
            (p.subscript, "sub"),
            (p.underline, "u"),
        ];
        for (i, part) in block.text.split('\n').enumerate() {
            if i > 0 {
                html.push_str("</p><p>");
            }
            if part.is_empty() {
                continue;
            }
            for (enabled, tag) in tags {
                if enabled {
                    html.push_str(&format!("<{tag}>"));
                }
            }
            html.push_str(
                &part
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;"),
            );
            for (enabled, tag) in tags.into_iter().rev() {
                if enabled {
                    html.push_str(&format!("</{tag}>"));
                }
            }
        }
    }
    html.push_str("</p>");
    markdown(html.as_bytes(), "html")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chinese_breaks() {
        assert_eq!(
            cjk_lines("第一行\n第二行\n\n甲  \n乙\n\n```\n中文\n代码\n```"),
            "第一行第二行\n\n甲  \n乙\n\n```\n中文\n代码\n```"
        );
    }
    #[test]
    fn rtf_breaks() {
        let md = rtf(br"{\rtf1\ansi{\b Report}\par First\line Second\par Third}").unwrap();
        assert_eq!(md.trim(), "**Report**\n\nFirst\n\nSecond\n\nThird");
    }
    #[test]
    fn no_properties() {
        let s = rtf(br"{\rtf1\ansi{\info{\author SECRET}} hello}").unwrap();
        assert!(!s.contains("SECRET") && s.contains("hello"));
    }
}

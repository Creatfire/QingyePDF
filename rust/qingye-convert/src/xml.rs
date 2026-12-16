// SPDX-License-Identifier: AGPL-3.0-only
use crate::{Result, formats};
use roxmltree::{Document, Node, ParsingOptions};
use std::fmt::Write;

// Generate only known elements. Never copy XML attributes, external media or scripts.
fn render(node: Node<'_, '_>, level: usize, depth: usize, out: &mut String) -> Result<()> {
    if depth > 100 || out.len() > 64 << 20 {
        return Err("XML 文档层级或内容超限".into());
    }
    if node.is_text() {
        out.push_str(
            &node
                .text()
                .unwrap_or("")
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;"),
        );
        return Ok(());
    }
    let parent = node
        .parent_element()
        .map(|p| p.tag_name().name())
        .unwrap_or("");
    let name = node.tag_name().name();
    let level = level
        + usize::from(matches!(
            name,
            "section"
                | "sec"
                | "chapter"
                | "book-part"
                | "sect1"
                | "sect2"
                | "sect3"
                | "sect4"
                | "sect5"
        ));
    let tag = match name {
        "binary" | "script" | "style" | "stylesheet" | "journal-meta" | "article-id"
        | "permissions" | "history" | "author-notes" | "source-title-info" | "document-info"
        | "publish-info" | "contrib-group" | "pub-date" | "aff" | "colspec" => return Ok(()),
        "article-title" if parent == "element-citation" || parent == "mixed-citation" => "strong",
        "title" | "article-title" | "book-title" => {
            ["h1", "h2", "h3", "h4", "h5", "h6"][level.min(5)]
        }
        "p" if parent == "title" => "span",
        "para" | "simpara" | "p" | "subtitle" | "v" | "ref" => "p",
        "strong" | "bold" => "strong",
        "emphasis" if node.attribute("role") == Some("bold") => "strong",
        "emphasis" | "italic" => "em",
        "programlisting" | "screen" | "preformat" => "pre",
        "literal" | "code" | "monospace" => "code",
        "list" if node.attribute("list-type") == Some("order") => "ol",
        "itemizedlist" | "list" => "ul",
        "orderedlist" => "ol",
        "listitem" | "list-item" => "li",
        "disp-quote" | "blockquote" | "cite" => "blockquote",
        "table" | "informaltable" => "table",
        "row" | "tr" => "tr",
        "entry" if node.ancestors().any(|p| p.has_tag_name("thead")) => "th",
        "entry" | "td" => "td",
        "thead" | "tbody" | "th" | "sup" | "sub" => name,
        "break" | "empty-line" => {
            out.push_str("<br>");
            return Ok(());
        }
        _ => "",
    };
    if !tag.is_empty() {
        write!(out, "<{tag}>")?;
    }
    for child in node.children() {
        render(child, level, depth + 1, out)?;
    }
    if !tag.is_empty() {
        write!(out, "</{tag}>")?;
    }
    Ok(())
}

pub fn read(source: &str) -> Result<String> {
    let doc = Document::parse_with_options(
        source,
        ParsingOptions {
            // Permit journal DOCTYPE headers, without resolving a DTD or expanding declared entities.
            allow_dtd: !source.contains("<!ENTITY"),
            entity_resolver: None,
            nodes_limit: 500_000,
        },
    )?;
    let root = doc.root_element();
    if !matches!(
        root.tag_name().name(),
        "article" | "book" | "chapter" | "section" | "FictionBook" | "book-part-wrapper" | "set"
    ) {
        return Err("无法识别 XML，请选择 DocBook、JATS、BITS 或 FB2 文档".into());
    }
    let mut html = String::new();
    render(root, 0, 0, &mut html)?;
    let md = formats::markdown(html.as_bytes(), "html")?;
    if md.trim().is_empty() {
        return Err("XML 中没有可读取的正文".into());
    }
    Ok(md)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn structure() {
        let md=read("<book xmlns='http://docbook.org/ns/docbook'><title>青页</title><chapter><title>实验</title><para>内容 &amp; <emphasis role='bold'>重点</emphasis></para><table><thead><row><entry>结果</entry></row></thead><tbody><row><entry>成功</entry></row></tbody></table></chapter></book>").unwrap();
        for s in ["# 青页", "## 实验", "**重点**", "| 结果", "成功"] {
            assert!(md.contains(s), "{md}");
        }
        let fb=read("<FictionBook><body><section><title><p>书名</p></title><p>中文</p></section></body><binary>SECRET</binary></FictionBook>").unwrap();
        assert!(fb.contains("书名") && fb.contains("中文") && !fb.contains("SECRET"));
        assert!(read("<!DOCTYPE article [<!ENTITY x 'unsafe'>]><article>&x;</article>").is_err());
        assert!(read("<config/>").is_err());
        let jats = read(
            r#"<!DOCTYPE article SYSTEM "article.dtd"><article><body><p>正文</p></body></article>"#,
        )
        .unwrap();
        assert_eq!(jats.trim(), "正文");
    }
}

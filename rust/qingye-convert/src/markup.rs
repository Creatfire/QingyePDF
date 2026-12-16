// SPDX-License-Identifier: AGPL-3.0-only
//! Lightweight text writers for the editor's remaining interchange formats.
use pulldown_cmark::{Event::*, Tag, TagEnd};
use std::fmt::Write;

fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
fn rtf_text(s: &str) -> String {
    let mut out = String::new();
    for unit in s.encode_utf16() {
        match unit {
            92 | 123 | 125 => {
                out.push('\\');
                out.push(unit as u8 as char)
            }
            32..=126 => out.push(unit as u8 as char),
            10 => out.push_str("\\line "),
            _ => write!(out, "\\u{}?", unit as i16).unwrap(),
        }
    }
    out
}
pub fn write(md: &str, fmt: &str) -> Vec<u8> {
    let (bold, ital) = match fmt {
        "wiki" => ("'''", "''"),
        "org" => ("*", "/"),
        "textile" => ("*", "_"),
        _ => ("", ""),
    };
    let mut out = String::from(match fmt {
        "rtf" => r"{\rtf1\ansi\uc1\deff0{\fonttbl{\f0\fnil Arial;}}\f0\fs22 ",
        "opml" => {
            r#"<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>青页</title></head><body>"#
        }
        _ => "",
    });
    let mut stack = vec![];
    let mut level = 0usize;
    let mut buf = String::new();
    let mut lists = vec![];
    let mut link = String::new();
    let mut head = false;
    let mut table_cols = 0;
    for ev in super::parse(md) {
        match ev {
            Start(Tag::Heading { level: l, .. }) => level = l as usize,
            Start(Tag::Strong) => buf.push_str(if fmt == "rtf" { r"{\b " } else { bold }),
            End(TagEnd::Strong) => buf.push_str(if fmt == "rtf" { "}" } else { bold }),
            Start(Tag::Emphasis) => buf.push_str(if fmt == "rtf" { r"{\i " } else { ital }),
            End(TagEnd::Emphasis) => buf.push_str(if fmt == "rtf" { "}" } else { ital }),
            Start(Tag::Link { dest_url, .. }) => {
                link = dest_url.to_string();
                buf.push_str(match fmt {
                    "wiki" => "[",
                    "org" => "[[",
                    "textile" => "\"",
                    _ => "",
                });
                if fmt == "org" || fmt == "wiki" {
                    buf.push_str(&link);
                    buf.push_str(if fmt == "org" { "][" } else { " " })
                }
            }
            End(TagEnd::Link) => match fmt {
                "wiki" => buf.push(']'),
                "org" => buf.push_str("]]"),
                "textile" => write!(buf, "\":{link}").unwrap(),
                _ => write!(
                    buf,
                    " ({})",
                    if fmt == "rtf" {
                        rtf_text(&link)
                    } else {
                        link.clone()
                    }
                )
                .unwrap(),
            },
            Start(Tag::List(num)) => lists.push(num),
            End(TagEnd::List(_)) => {
                lists.pop();
            }
            Start(Tag::Item) => {
                let marker = if lists.last().is_some_and(Option::is_some) {
                    "#"
                } else {
                    "*"
                };
                if matches!(fmt, "wiki" | "textile") {
                    buf.push_str(&marker.repeat(lists.len()));
                    buf.push(' ')
                } else if let Some(Some(i)) = lists.last_mut() {
                    write!(buf, "{i}. ").unwrap();
                    *i += 1
                } else {
                    buf.push_str("- ")
                }
            }
            Start(Tag::Table(cols)) => {
                table_cols = cols.len();
                if fmt == "wiki" {
                    out.push_str("{| class=\"wikitable\"\n")
                }
            }
            Start(Tag::TableHead) => head = true,
            Start(Tag::TableRow) if fmt == "wiki" => out.push_str("|-\n"),
            Start(Tag::TableCell) => buf.push_str(match fmt {
                "wiki" if head => "! ",
                "wiki" => "| ",
                "textile" if head => "|_. ",
                "rtf" => r"\tab ",
                _ => "| ",
            }),
            End(TagEnd::TableCell) => buf.push(if fmt == "wiki" { '\n' } else { ' ' }),
            End(TagEnd::Table) if fmt == "wiki" => out.push_str("|}\n"),
            Text(t) | Code(t) | Html(t) | InlineHtml(t) => {
                if fmt == "rtf" {
                    buf.push_str(&rtf_text(&t))
                } else {
                    buf.push_str(&t)
                }
            }
            HardBreak | SoftBreak => buf.push(' '),
            End(
                tag @ (TagEnd::Paragraph
                | TagEnd::Heading(_)
                | TagEnd::Item
                | TagEnd::CodeBlock
                | TagEnd::TableHead
                | TagEnd::TableRow),
            ) => {
                if buf.is_empty() {
                    continue;
                }
                let row = matches!(tag, TagEnd::TableHead | TagEnd::TableRow);
                if row && matches!(fmt, "org" | "textile") {
                    buf.push('|')
                }
                match fmt {
                    "opml" => {
                        if level > 0 {
                            while stack.last().is_some_and(|&l| l >= level) {
                                stack.pop();
                                out.push_str("</outline>")
                            }
                            write!(out, "<outline text=\"{}\">", xml(&buf)).unwrap();
                            stack.push(level);
                        } else {
                            write!(out, "<outline text=\"{}\"/>", xml(&buf)).unwrap()
                        }
                    }
                    "rtf" => {
                        if level > 0 {
                            write!(out, r"{{\b\fs{} {}\par}}", 40 - 2 * level, buf).unwrap()
                        } else {
                            write!(out, r"{}\par ", buf).unwrap()
                        }
                    }
                    "org" if level > 0 => writeln!(out, "{} {buf}", "*".repeat(level)).unwrap(),
                    "wiki" if level > 0 => {
                        writeln!(out, "{0} {buf} {0}", "=".repeat(level)).unwrap()
                    }
                    "textile" if level > 0 => writeln!(out, "h{level}. {buf}\n").unwrap(),
                    _ => {
                        out.push_str(buf.trim_end());
                        out.push('\n');
                        if !row && lists.is_empty() {
                            out.push('\n')
                        }
                    }
                }
                if head && fmt == "org" {
                    writeln!(out, "|{}|", vec!["---"; table_cols].join("+")).unwrap()
                }
                buf.clear();
                level = 0;
                head = false;
            }
            _ => {}
        }
    }
    if fmt == "opml" {
        out.push_str(&"</outline>".repeat(stack.len()));
        out.push_str("</body></opml>")
    }
    if fmt == "rtf" {
        out.push('}')
    }
    out.into_bytes()
}
pub fn outline(xml: &str) -> super::Result<String> {
    let d = roxmltree::Document::parse(xml)?;
    if !d.root_element().has_tag_name("opml") {
        return Err("无效的 OPML 文档".into());
    }
    let mut out = String::new();
    for n in d.descendants().filter(|n| n.has_tag_name("outline")) {
        let level = n
            .ancestors()
            .filter(|a| a.has_tag_name("outline"))
            .take(6)
            .count();
        writeln!(
            out,
            "{} {}\n",
            "#".repeat(level),
            n.attribute("text").unwrap_or("")
        )
        .unwrap();
        if let Some(note) = n.attribute("_note") {
            writeln!(out, "{note}\n").unwrap()
        }
    }
    Ok(out)
}

// A structural import of common text dialects. Keep unknown constructs in the
// source so authors can review them. Never expand includes or execute macros.
pub fn read(text: &str, kind: &str) -> super::Result<String> {
    use regex::Regex;
    let text = text.trim_start_matches('\u{feff}');
    let mut out = String::new();
    let mut lines = text.lines().peekable();
    let tex = matches!(kind, "tex" | "latex");
    let chapters = text.contains(r"\chapter");
    let mut body = !tex || !text.contains(r"\begin{document}");
    let command =
        Regex::new(r"^\\(chapter|section|subsection|subsubsection|paragraph)\*?\{(.*)\}$")?;
    let mut literal = false;
    while let Some(l) = lines.next() {
        let line = l.trim();
        if tex && line == r"\begin{document}" {
            body = true;
            continue;
        }
        if tex && line == r"\end{document}" {
            break;
        }
        if !body {
            continue;
        }
        if (tex && matches!(line, r"\begin{verbatim}" | r"\end{verbatim}"))
            || (kind == "adoc" && line == "----")
            || (kind == "org"
                && (line.to_ascii_lowercase().starts_with("#+begin_src")
                    || line.eq_ignore_ascii_case("#+end_src")))
        {
            literal = !literal;
            out.push_str("\n```\n");
            continue;
        }
        if literal {
            writeln!(out, "{l}")?;
            continue;
        }
        let mut level = 0;
        let mut content = line;
        match kind {
            "org" | "typ" | "wiki" | "adoc" => {
                let token = if kind == "org" { '*' } else { '=' };
                let n = line.chars().take_while(|&c| c == token).count();
                if n > 0 && (line[n..].starts_with(' ') || kind == "wiki") {
                    level = n;
                    content = line[n..].trim();
                    if kind == "wiki" {
                        content = content.trim_end_matches('=').trim()
                    }
                } else if kind == "org" && line.to_lowercase().starts_with("#+title:") {
                    level = 1;
                    content = line[8..].trim()
                }
            }
            "textile"
                if line.starts_with('h')
                    && line.as_bytes().get(1).is_some_and(u8::is_ascii_digit)
                    && line[2..].starts_with(". ") =>
            {
                level = (line.as_bytes()[1] - b'0') as usize;
                content = &line[4..];
            }
            "tex" | "latex" => {
                if let Some(m) = command.captures(line) {
                    level = match &m[1] {
                        "chapter" => 1,
                        "section" => {
                            if chapters {
                                2
                            } else {
                                1
                            }
                        }
                        "subsection" => 2,
                        "subsubsection" => 3,
                        _ => 4,
                    };
                    content = m.get(2).unwrap().as_str();
                } else if let Some(item) = line.strip_prefix(r"\item ") {
                    writeln!(out, "- {}", item)?;
                    continue;
                } else if matches!(
                    line,
                    r"\begin{itemize}"
                        | r"\end{itemize}"
                        | r"\begin{enumerate}"
                        | r"\end{enumerate}"
                ) {
                    out.push('\n');
                    continue;
                }
            }
            "rst" if !line.is_empty() => {
                if let Some(next) = lines.peek() {
                    let rule = next.trim();
                    if let Some(mark) = rule.chars().next()
                        && rule.len() >= 3
                        && rule.chars().all(|c| c == mark)
                        && let Some(i) = "=-~^+\"".find(mark)
                    {
                        level = i + 1;
                        lines.next();
                    }
                }
            }
            _ => {}
        }
        if level > 0 {
            writeln!(out, "{} {content}\n", "#".repeat(level.min(6)))?
        } else {
            writeln!(out, "{l}")?
        }
    }
    if literal {
        out.push_str("\n```\n")
    }
    let substitutions: &[(&str, &str)] = match kind {
        "tex" | "latex" => &[
            (r"\\textbf\{([^{}]+)\}", "**$1**"),
            (r"\\(?:emph|textit)\{([^{}]+)\}", "*$1*"),
            (r"\\href\{([^{}]+)\}\{([^{}]+)\}", "[$2]($1)"),
        ],
        "wiki" => &[
            (r"'''([^'\n]+)'''", "**$1**"),
            (r"''([^'\n]+)''", "*$1*"),
            (r"\[(https?://[^ ]+) ([^\]\n]+)\]", "[$2]($1)"),
        ],
        "org" => &[(r"\[\[([^\]\n]+)\]\[([^\]\n]+)\]\]", "[$2]($1)")],
        "adoc" => &[(r"(https?://[^\s\[]+)\[([^\]\n]+)\]", "[$2]($1)")],
        "textile" => &[(r#""([^"\n]+)":(https?://\S+)"#, "[$1]($2)")],
        "rst" => &[(r"`([^`\n]+) <([^>\n]+)>`_", "[$1]($2)")],
        _ => &[],
    };
    for (pat, replace) in substitutions {
        out = Regex::new(pat)?.replace_all(&out, *replace).into_owned()
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn headings() {
        for (kind, src) in [
            ("tex", r"\section{标题}"),
            ("org", "* 标题"),
            ("wiki", "= 标题 ="),
            ("textile", "h1. 标题"),
            ("rst", "标题\n===="),
            ("typ", "= 标题"),
            ("adoc", "= 标题"),
        ] {
            assert!(read(src, kind).unwrap().starts_with("# 标题"), "{kind}");
        }
    }
}

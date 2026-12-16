// SPDX-License-Identifier: AGPL-3.0-only
use crate::Result;
use hayagriva::{
    BibliographyDriver, BibliographyRequest, CitationItem, CitationRequest, archive,
    citationberg::{IndependentStyle, Style},
    io,
};
use pulldown_cmark::{Event, Tag};
use std::{fmt::Write, fs, path::Path};

fn load(bib: &Path, csl: Option<&Path>) -> Result<(hayagriva::Library, IndependentStyle)> {
    if !bib.is_file() || fs::metadata(bib)?.len() > 8 << 20 {
        return Err("参考文献文件无效或过大".into());
    }
    let library = io::from_biblatex_str(&fs::read_to_string(bib)?)
        .map_err(|e| format!("BibTeX 解析失败：{e:?}"))?;
    let style = if let Some(path) = csl {
        if !path.is_file() || crate::ext(path) != "csl" || fs::metadata(path)?.len() > 4 << 20 {
            return Err("请选择独立的 CSL 样式文件".into());
        }
        IndependentStyle::from_xml(&fs::read_to_string(path)?)?
    } else {
        let Style::Independent(style) = archive::ArchivedStyle::ChicagoAuthorDate.get() else {
            return Err("内置引用样式不可用".into());
        };
        style
    };
    Ok((library, style))
}

pub fn references(bib: &Path, csl: Option<&Path>) -> Result<String> {
    let (library, style) = load(bib, csl)?;
    if library.is_empty() {
        return Err("参考文献库为空".into());
    }
    let locales = archive::locales();
    let mut driver = BibliographyDriver::new();
    for entry in library.iter() {
        driver.citation(CitationRequest::from_items(
            vec![CitationItem::with_entry(entry)],
            &style,
            &locales,
        ));
    }
    let rendered = driver.finish(BibliographyRequest {
        style: &style,
        locale: None,
        locale_files: &locales,
    });
    let mut out = String::new();
    append_references(
        &mut out,
        rendered
            .bibliography
            .ok_or("CSL 样式没有定义参考文献列表")?,
    )?;
    Ok(out.trim_start().to_owned())
}

pub fn format(source: &str, bib: &Path, csl: Option<&Path>) -> Result<String> {
    let (library, style) = load(bib, csl)?;
    let locales = archive::locales();
    let mut driver = BibliographyDriver::new();
    let source = source.trim_start_matches('\u{feff}');
    let mut excluded = crate::parse(source)
        .into_offset_iter()
        .filter_map(|(e, r)| {
            matches!(
                e,
                Event::Code(_)
                    | Event::Start(Tag::CodeBlock(_) | Tag::Link { .. } | Tag::Image { .. })
                    | Event::Html(_)
            )
            .then_some(r)
        })
        .peekable();
    let mut matches = vec![];
    let re = regex::Regex::new(r"\[(@[\p{L}\p{N}_:.+/-]+(?:\s*;\s*@[\p{L}\p{N}_:.+/-]+)*)\]")?;
    for group in re.captures_iter(source) {
        let span = group.get(0).unwrap().range();
        while excluded.peek().is_some_and(|r| r.end <= span.start) {
            excluded.next();
        }
        if excluded.peek().is_some_and(|r| r.start < span.end)
            || source[..span.start].ends_with('\\')
        {
            continue;
        }
        let mut items = vec![];
        for item in group[1].split(';') {
            let key = item.trim().trim_start_matches('@');
            let entry = library
                .get(key)
                .ok_or_else(|| format!("找不到引用条目：{key}"))?;
            items.push(CitationItem::with_entry(entry));
        }
        driver.citation(CitationRequest::from_items(items, &style, &locales));
        matches.push(span);
    }
    if matches.is_empty() {
        return Ok(source.to_owned());
    }
    let rendered = driver.finish(BibliographyRequest {
        style: &style,
        locale: None,
        locale_files: &locales,
    });
    let mut out = String::new();
    let mut offset = 0;
    for (range, cite) in matches.into_iter().zip(rendered.citations) {
        out.push_str(&source[offset..range.start]);
        write!(out, "{:#}", cite.citation)?;
        offset = range.end;
    }
    out.push_str(&source[offset..]);
    if let Some(refs) = rendered.bibliography {
        append_references(&mut out, refs)?;
    }
    Ok(out)
}
fn append_references(out: &mut String, refs: hayagriva::RenderedBibliography) -> Result<()> {
    out.push_str("\n\n## 参考文献\n\n");
    for item in refs.items {
        if let Some(label) = item.first_field {
            write!(out, "{label:#} ")?
        }
        writeln!(out, "{:#}\n", item.content)?;
    }
    Ok(())
}

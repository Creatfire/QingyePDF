// SPDX-License-Identifier: AGPL-3.0-only
mod citations;
mod formats;
mod markup;
mod word;
mod xml;
use pulldown_cmark::{Event, Options as MdOptions, Parser, Tag, TagEnd, html};
use std::{env, fs, io::Write, path::Path, process::ExitCode};

fn parse(input: &str) -> Parser<'_> {
    Parser::new_ext(
        input.trim_start_matches('\u{feff}'),
        MdOptions::ENABLE_TABLES | MdOptions::ENABLE_STRIKETHROUGH,
    )
}

fn page(input: &str, dir: Option<&Path>) -> String {
    let mut out = String::from(
        r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>青页 · 文档预览</title>
<style>
body{margin:4rem auto;padding:0 6%;max-width:44rem;font:17px/1.85 system-ui;color:#24343b}
img{max-width:100%;height:auto}h1,h2{color:#12685c;line-height:1.35}h2{margin-top:2em;font-size:1.3em}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #cddcda;padding:.45em .8em;text-align:left}
th,pre,blockquote{background:#eef6f4}pre,blockquote{padding:1em;margin:1em 0;overflow:auto}
blockquote{border-left:3px solid #238575}a{color:#12685c}
</style><body>"#,
    );
    // Keep raw HTML inert and embed only validated local or inline images.
    let mut link = false;
    let mut embed = false;
    html::push_html(
        &mut out,
        parse(input).filter_map(|event| match event {
            Event::Html(t) | Event::InlineHtml(t) => Some(Event::Text(t)),
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                title,
                id,
            }) => {
                let data = picture(&dest_url, dir);
                embed = data.is_some();
                data.map(|b| {
                    Event::Start(Tag::Image {
                        link_type,
                        dest_url: format!(
                            "data:image/{};base64,{}",
                            picture_type(&b).unwrap(),
                            STANDARD.encode(b)
                        )
                        .into(),
                        title,
                        id,
                    })
                })
            }
            Event::End(TagEnd::Image) => embed.then_some(event),
            Event::Start(Tag::Link { ref dest_url, .. }) => {
                link = ["https://", "http://", "#"]
                    .iter()
                    .any(|p| dest_url.starts_with(p));
                link.then_some(event)
            }
            Event::End(TagEnd::Link) => link.then_some(event),
            _ => Some(event),
        }),
    );
    out.push_str("</body></html>");
    out
}

mod office;
mod pdf;
use base64::{Engine, engine::general_purpose::STANDARD};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn picture_type(b: &[u8]) -> Option<&'static str> {
    let dim = imagesize::blob_size(b).ok()?;
    if dim.width.saturating_mul(dim.height) > 24000000 || dim.width == 0 || dim.height == 0 {
        return None;
    }
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if b.starts_with(b"\xff\xd8\xff") {
        Some("jpeg")
    } else {
        None
    }
}
fn picture(url: &str, dir: Option<&Path>) -> Option<Vec<u8>> {
    let b = if url.starts_with("data:image/") {
        STANDARD.decode(url.split_once(";base64,")?.1).ok()?
    } else {
        let root = dir?.canonicalize().ok()?;
        if !Path::new(url).components().all(|c| {
            matches!(
                c,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        }) {
            return None;
        }
        let file = root.join(url).canonicalize().ok()?;
        let meta = file.metadata().ok()?;
        if !file.starts_with(root) || !meta.is_file() || meta.len() > 16 << 20 {
            return None;
        }
        fs::read(file).ok()?
    };
    picture_type(&b)?;
    Some(b)
}
fn ext(p: &Path) -> String {
    p.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
#[derive(Default)]
struct Options {
    layout: bool,
    toc: bool,
    number: bool,
    academic: bool,
    bibliography: bool,
    bib_file: Option<std::path::PathBuf>,
    csl: Option<std::path::PathBuf>,
    reference: Option<std::path::PathBuf>,
    portable: bool,
    assets: Option<std::path::PathBuf>,
}
fn convert(input: &Path, output: &Path, opts: &Options) -> Result<Vec<u8>> {
    let source = ext(input);
    if input.metadata()?.len() > 128 << 20 {
        return Err("输入文件超过 128 MiB".into());
    }
    let target = ext(output);
    if matches!(source.as_str(), "vsd" | "vsdx") && target == "pdf" {
        return office::visio_pdf(input);
    }
    if opts.layout {
        if target != "pdf" {
            return Err("版式模式仅输出 PDF".into());
        }
        return office::layout(input, &source);
    }
    let markdown = matches!(
        source.as_str(),
        "md" | "markdown" | "mdown" | "mkd" | "mkdn" | "mdwn" | "gfm" | "commonmark"
    );
    let dir = if markdown || matches!(source.as_str(), "html" | "htm") {
        Some(match &opts.assets {
            Some(dir) => dir.canonicalize()?,
            None => input.canonicalize()?.parent().unwrap().to_owned(),
        })
    } else {
        None
    };
    let pages = match source.as_str() {
        "doc" | "dot" | "ppt" | "pps" | "pot" | "wps" | "wpt" | "et" | "dps" => {
            office::compatible(input, &source)?
        }
        "vsd" | "vsdx" => {
            if source == "vsdx" {
                office::archive(input)?;
            }
            let text = libvisio_rs::extract_text(input.to_str().ok_or("路径编码无效")?)?;
            if text.trim().is_empty() {
                return Err("绘图没有文本，请转换为 PDF".into());
            }
            vec![text]
        }
        "pub" => office::publisher(input)?,
        "rtf" => vec![formats::rtf(&fs::read(input)?)?],
        "ott" => {
            office::archive(input)?;
            vec![formats::markdown(&fs::read(input)?, "odt")?]
        }
        "odp" | "otp" => office::open_slides(input)?,
        "ots" | "xlt" => office::read(input, if source == "ots" { "ods" } else { "xls" })?,
        "docx" | "docm" | "dotx" | "xlsx" | "xlsm" | "xls" | "xlsb" | "ods" | "xltx" | "csv"
        | "tsv" | "pptx" | "pptm" | "ppsx" | "potx" => office::read(input, &source)?,
        "odt" | "epub" | "html" | "htm" | "ipynb" | "json" => {
            if matches!(source.as_str(), "odt" | "epub") {
                office::archive(input)?;
            }
            vec![formats::markdown(&fs::read(input)?, &source)?]
        }
        "org" | "tex" | "latex" | "rst" | "textile" | "wiki" | "adoc" | "typ" => {
            vec![markup::read(&fs::read_to_string(input)?, &source)?]
        }
        "dj" | "djot" => {
            let text = fs::read_to_string(input)?;
            let html = jotdown::html::render_to_string(jotdown::Parser::new(&text));
            vec![formats::markdown(html.as_bytes(), "html")?]
        }
        "xml" | "jats" | "bits" | "docbook" | "dbk" | "fb2" => {
            vec![xml::read(&fs::read_to_string(input)?)?]
        }
        "bib" | "bibtex" | "biblatex" => vec![citations::references(input, opts.csl.as_deref())?],
        "opml" => vec![markup::outline(&fs::read_to_string(input)?)?],
        "txt" => vec![fs::read_to_string(input)?],
        _ if markdown => vec![formats::cjk_lines(&fs::read_to_string(input)?)],
        _ => return Err("该输入格式尚未接入青页 Rust".into()),
    };
    if pages.is_empty() {
        return Err("文档没有可转换的页面".into());
    }
    // Bound repeated image references before allocating encoded output or PDF objects.
    let mut image_bytes = 0usize;
    let mut pixels = 0usize;
    let mut total = 0usize;
    for md in &pages {
        total = total.saturating_add(md.len());
        if total > 128 << 20 {
            return Err("转换内容过大".into());
        }
        for event in parse(md) {
            if let Event::Start(Tag::Image { dest_url, .. }) = event
                && let Some(data) = picture(&dest_url, dir.as_deref())
            {
                image_bytes = image_bytes.saturating_add(data.len());
                let size = imagesize::blob_size(&data)?;
                pixels = pixels.saturating_add(size.width * size.height);
                if image_bytes > 64 << 20 || pixels > 100_000_000 {
                    return Err("嵌入图片总量过大".into());
                }
            }
        }
    }
    let joined = pages.join("\n---\n\n");
    let dir = dir.as_deref();
    let cite = opts.bibliography || opts.bib_file.is_some();
    let joined = if cite {
        citations::format(
            &joined,
            &opts
                .bib_file
                .clone()
                .unwrap_or_else(|| input.with_file_name("qy-references.bib")),
            opts.csl.as_deref(),
        )?
    } else {
        joined
    };
    let bytes = match target.as_str() {
        "org" | "wiki" | "textile" | "rtf" | "opml" => markup::write(&joined, &target),
        "md" if opts.portable => {
            formats::portable(joined.trim_start_matches('\u{feff}'), dir)?.into_bytes()
        }
        "md" if markdown => formats::write(&joined, "md", dir, false)?,
        "md" => joined.into_bytes(),
        "html" => page(&joined, dir).into_bytes(),
        "pptx" => formats::slides_or_word(&joined, dir, true, false, opts.reference.as_deref())?,
        "docx" if opts.academic || opts.toc => {
            formats::slides_or_word(&joined, dir, false, opts.toc, opts.reference.as_deref())?
        }
        "tex" | "rst" | "adoc" | "epub" | "odt" | "ipynb" | "gfm" | "json" | "txt"
        | "commonmark" => formats::write(&joined, &target, dir, opts.number)?,
        "docx" => word::document(&joined, dir)?,
        "pdf" => pdf::document(
            if cite {
                std::slice::from_ref(&joined)
            } else {
                &pages
            },
            dir,
            matches!(
                source.as_str(),
                "ppt" | "pps" | "pot" | "dps" | "pptx" | "ppsx" | "odp" | "otp" | "potx" | "pptm"
            ),
        )?,
        _ => return Err("不支持该转换组合".into()),
    };
    Ok(bytes)
}
fn export(input: &Path, output: &Path, opts: &Options) -> Result<()> {
    let bytes = convert(input, output, opts)?;
    let mut file = fs::File::create_new(output)?;
    if let Err(err) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(output);
        return Err(err.into());
    }
    Ok(())
}

fn main() -> ExitCode {
    let args = env::args_os().skip(1).collect::<Vec<_>>();
    if args.len() == 1 && args[0] == "--version" {
        println!("Qingye Rust {}", env!("CARGO_PKG_VERSION"));
        return ExitCode::SUCCESS;
    }
    if args.len() == 1 && args[0] == "--formats" {
        println!(
            "{}",
            serde_json::json!({
             "inputs":["bib","bibtex","biblatex","jats","xml","bits","docbook","dbk","fb2","dj","djot","org","tex","latex","rst","textile","wiki","adoc","typ","wps","wpt","et","dps","vsd","vsdx","pub","opml","doc","dot","ppt","pps","pot","rtf","ott","odp","otp","ots","xlt","md","markdown","mdown","mkd","mkdn","mdwn","gfm","commonmark","html","htm","txt","docx","docm","dotx","xlsx","xls","xlsm","xlsb","xltx","ods","csv","tsv","pptx","pptm","ppsx","potx","epub","odt","ipynb","json"],
             "outputs":["pdf","wiki","textile","opml","rtf","org","docx","md","html","pptx","epub","odt","txt","tex","adoc","rst","ipynb","json","gfm","commonmark"],
             "layout":["docx","xlsx","pptx","vsd","vsdx"]
            })
        );
        return ExitCode::SUCCESS;
    }
    let [input, output, flags @ ..] = args.as_slice() else {
        eprintln!("用法：qingye-convert 输入.md/docx/xlsx/pptx 输出.pdf/docx/html/md");
        return ExitCode::FAILURE;
    };
    let mut opts = Options::default();
    let mut flags = flags.iter();
    while let Some(flag) = flags.next() {
        match flag.to_str() {
            Some("--bib-file") => match flags.next() {
                Some(path) => opts.bib_file = Some(path.into()),
                None => return ExitCode::FAILURE,
            },
            Some("--csl") => match flags.next() {
                Some(path) => opts.csl = Some(path.into()),
                None => return ExitCode::FAILURE,
            },
            Some("--reference-doc") => match flags.next() {
                Some(path) => opts.reference = Some(path.into()),
                None => return ExitCode::FAILURE,
            },
            Some("--assets") => match flags.next() {
                Some(path) => opts.assets = Some(path.into()),
                None => return ExitCode::FAILURE,
            },
            Some("--bibliography") => opts.bibliography = true,
            Some("--portable") => opts.portable = true,
            Some("--layout") => opts.layout = true,
            Some("--toc") => opts.toc = true,
            Some("--academic") => opts.academic = true,
            Some("--number-sections") => opts.number = true,
            _ => {
                eprintln!("不支持该选项");
                return ExitCode::FAILURE;
            }
        }
    }
    match export(Path::new(input), Path::new(output), &opts) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("转换失败：{e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inert_html() {
        let s = page(
            "<script>alert(1)</script>\n\n[x](javascript:bad) ![alt](file:///a) [ok](https://example.org)",
            None,
        );
        assert!(!s.contains("<script") && !s.contains("javascript:") && !s.contains("<img"));
        assert!(s.contains("alt") && s.contains("href=\"https://example.org\""));
    }
    #[test]
    fn keep_existing() {
        let path = env::temp_dir().join(format!("qy-{}.html", std::process::id()));
        fs::File::create_new(&path)
            .unwrap()
            .write_all(b"original")
            .unwrap();
        assert!(export(Path::new("sample.md"), &path, &Options::default()).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        fs::remove_file(path).unwrap();
    }
}

// SPDX-License-Identifier: AGPL-3.0-only
use super::Result;
use krilla::{
    Document,
    color::rgb,
    geom::{PathBuilder, Point, Rect, Size, Transform},
    image::Image,
    page::PageSettings,
    paint::Fill,
    text::{Font, TextDirection},
};
use pulldown_cmark::{Event::*, Tag, TagEnd};
use std::{fs, path::Path};

enum Block {
    Text(String, f32),
    Row(Vec<String>, bool),
    Picture(Image, f32, f32),
}
fn blocks(md: &str, dir: Option<&Path>, width: f32, height: f32) -> Vec<Block> {
    let mut out = vec![];
    let mut line = String::new();
    let mut size = 12.;
    let mut skip = false;
    let mut lists = Vec::new();
    let mut cells = vec![];
    let flush = |line: &mut String, out: &mut Vec<Block>, size| {
        if !line.is_empty() {
            out.push(Block::Text(std::mem::take(line), size))
        }
    };
    for ev in super::parse(md) {
        if skip {
            if matches!(ev, End(TagEnd::Image)) {
                skip = false
            }
            continue;
        }
        match ev {
            Start(Tag::Heading { level, .. }) => {
                size = match level as u8 {
                    1 => 22.,
                    2 => 17.,
                    _ => 14.,
                }
            }
            Start(Tag::List(n)) => lists.push(n),
            End(TagEnd::List(_)) => {
                lists.pop();
            }
            Start(Tag::Item) => {
                flush(&mut line, &mut out, size);
                match lists.last_mut() {
                    Some(Some(i)) => {
                        line.push_str(&format!("{i}. "));
                        *i += 1
                    }
                    _ => line.push_str("• "),
                }
            }
            End(TagEnd::TableCell) => cells.push(std::mem::take(&mut line)),
            End(tag @ (TagEnd::TableRow | TagEnd::TableHead)) => out.push(Block::Row(
                std::mem::take(&mut cells),
                tag == TagEnd::TableHead,
            )),
            Start(Tag::Image { dest_url, .. }) => {
                if let Some(data) = super::picture(&dest_url, dir) {
                    let dim = imagesize::blob_size(&data).unwrap();
                    let scale = 0.75f32
                        .min(width / dim.width as f32)
                        .min((height - 12.) / dim.height as f32);
                    let image = if data[0] == 137 {
                        Image::from_png(data.into(), true)
                    } else {
                        Image::from_jpeg(data.into(), true)
                    };
                    if let Ok(image) = image {
                        flush(&mut line, &mut out, size);
                        out.push(Block::Picture(
                            image,
                            dim.width as f32 * scale,
                            dim.height as f32 * scale,
                        ));
                        skip = true
                    }
                }
            }
            Text(t) | Code(t) | Html(t) | InlineHtml(t) => line.push_str(&t),
            SoftBreak => line.push(' '),
            HardBreak
            | End(TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::CodeBlock | TagEnd::Item) => {
                flush(&mut line, &mut out, size);
                size = 12.
            }
            _ => {}
        }
    }
    flush(&mut line, &mut out, size);
    out
}
fn wrap(face: &ttf_parser::Face<'_>, s: &str, width: f32, size: f32) -> Vec<String> {
    let mut rows = vec![];
    let mut row = String::new();
    let mut x = 0.;
    for c in s.chars() {
        let advance = face
            .glyph_index(c)
            .and_then(|id| face.glyph_hor_advance(id))
            .map_or(size, |a| size * a as f32 / face.units_per_em() as f32);
        if x + advance > width - 3. && !row.is_empty() {
            rows.push(std::mem::take(&mut row));
            x = 0.
        }
        row.push(c);
        x += advance;
    }
    rows.push(row);
    rows
}
fn font_data() -> Result<Vec<u8>> {
    if let Some(path) = std::env::var_os("QINGYE_FONT") {
        return Ok(fs::read(path)?);
    }
    for path in [
        "/System/Library/Fonts/STHeiti Light.ttc",
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simsun.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    ] {
        if let Ok(b) = fs::read(path) {
            return Ok(b);
        }
    }
    Err("找不到中文字体，请设置 QINGYE_FONT 为可嵌入的中文字体文件路径".into())
}
pub fn document(pages: &[String], dir: Option<&Path>, slides: bool) -> Result<Vec<u8>> {
    let data = font_data()?;
    let font = Font::new(data.clone().into(), 0).ok_or("无法加载字体")?;
    let face = ttf_parser::Face::parse(&data, 0)?;
    let mut doc = Document::new();
    let (w, h) = if slides { (960., 540.) } else { (595., 842.) };
    let width = w - 92.;
    for md in pages {
        let mut lines = vec![];
        for block in blocks(md, dir, width, h - 92.) {
            match block {
                Block::Text(s, size) => {
                    for para in s.lines() {
                        lines.extend(
                            wrap(&face, para, width, size)
                                .into_iter()
                                .map(|row| Block::Text(row, size)),
                        );
                    }
                }
                Block::Row(cells, head) => {
                    if cells.len() > 16 {
                        return Err("PDF 表格最多支持 16 列，请改用 HTML 或 Markdown".into());
                    }
                    let col = width / cells.len() as f32;
                    let cells: Vec<_> = cells
                        .iter()
                        .map(|s| wrap(&face, s, col - 8., 10.))
                        .collect();
                    for i in 0..cells.iter().map(Vec::len).max().unwrap_or(0) {
                        lines.push(Block::Row(
                            cells
                                .iter()
                                .map(|v| v.get(i).cloned().unwrap_or_default())
                                .collect(),
                            head,
                        ))
                    }
                }
                other => lines.push(other),
            }
        }
        let mut it = lines.into_iter().peekable();
        loop {
            let mut page = doc.start_page_with(PageSettings::from_wh(w, h).unwrap());
            let mut surface = page.surface();
            let mut y = 46.;
            while let Some(b) = it.peek() {
                let step = match b {
                    Block::Text(_, size) => size * 1.65,
                    Block::Row(..) => 22.,
                    Block::Picture(_, _, height) => height + 10.,
                };
                if y > 46. && y + step > h - 46. {
                    break;
                }
                match it.next().unwrap() {
                    Block::Text(t, size) => {
                        surface.set_fill(Some(Fill {
                            paint: if size > 12. {
                                rgb::Color::new(18, 104, 92)
                            } else {
                                rgb::Color::new(36, 52, 59)
                            }
                            .into(),
                            ..Default::default()
                        }));
                        surface.draw_text(
                            Point::from_xy(46., y + size),
                            font.clone(),
                            size,
                            &t,
                            false,
                            TextDirection::Auto,
                        );
                    }
                    Block::Row(cells, head) => {
                        let col = width / cells.len() as f32;
                        for (i, text) in cells.iter().enumerate() {
                            let x = 46. + col * i as f32;
                            let mut rect = PathBuilder::new();
                            rect.push_rect(Rect::from_xywh(x, y, col - 1., 21.).unwrap());
                            surface.set_fill(Some(Fill {
                                paint: if head {
                                    rgb::Color::new(18, 104, 92)
                                } else {
                                    rgb::Color::new(237, 245, 243)
                                }
                                .into(),
                                ..Default::default()
                            }));
                            surface.draw_path(&rect.finish().unwrap());
                            surface.set_fill(Some(Fill {
                                paint: if head {
                                    rgb::Color::new(255, 255, 255)
                                } else {
                                    rgb::Color::new(36, 52, 59)
                                }
                                .into(),
                                ..Default::default()
                            }));
                            surface.draw_text(
                                Point::from_xy(x + 4., y + 14.),
                                font.clone(),
                                10.,
                                text,
                                false,
                                TextDirection::Auto,
                            );
                        }
                    }
                    Block::Picture(img, iw, ih) => {
                        surface.push_transform(&Transform::from_translate(46., y));
                        surface.draw_image(img, Size::from_wh(iw, ih).unwrap());
                        surface.pop()
                    }
                }
                y += step;
            }
            surface.finish();
            page.finish();
            if it.peek().is_none() {
                break;
            }
        }
    }
    doc.finish()
        .map_err(|e| format!("PDF 生成失败 {e:?}").into())
}

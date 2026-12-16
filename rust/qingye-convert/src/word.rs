// SPDX-License-Identifier: AGPL-3.0-only
use pulldown_cmark::{Event::*, Tag, TagEnd};
use std::io::{Cursor, Write};
use zip::{ZipWriter, write::SimpleFileOptions};

const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;

pub fn document(md: &str, dir: Option<&std::path::Path>) -> zip::result::ZipResult<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let mut media = vec![];
    let xml = render(md, dir, &mut media);
    let mut links = String::from(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    );
    for (i, b) in media.iter().enumerate() {
        let name = format!("media/image{}.{}", i + 1, super::picture_type(b).unwrap());
        zip.start_file(
            format!("word/{name}"),
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
        )?;
        zip.write_all(b)?;
        links.push_str(&format!(r#"<Relationship Id="img{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{name}"/>"#,i+1));
    }
    links.push_str("</Relationships>");
    for (path, text) in [
        ("[Content_Types].xml", TYPES),
        ("_rels/.rels", RELS),
        ("word/document.xml", xml.as_str()),
        ("word/_rels/document.xml.rels", links.as_str()),
    ] {
        zip.start_file(
            path,
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
        )?;
        zip.write_all(text.as_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

#[derive(Default)]
struct Body {
    xml: String,
    paragraph: bool,
    heading: u8,
    header: bool,
    bold: u32,
    italic: u32,
    strike: u32,
    lists: Vec<Option<u64>>,
    marker: String,
    code: bool,
    quote: u32,
}
impl Body {
    fn open(&mut self) {
        if self.paragraph {
            return;
        }
        self.paragraph = true;
        let indent = (self.lists.len() + self.quote as usize) * 320;
        self.xml.push_str(&format!(r#"<w:p><w:pPr><w:spacing w:after="140" w:line="330" w:lineRule="auto"/><w:ind w:left="{indent}"/>"#));
        if self.heading > 0 {
            self.xml
                .push_str(&format!(r#"<w:outlineLvl w:val="{}"/>"#, self.heading - 1));
        }
        self.xml.push_str("</w:pPr>");
        if !self.marker.is_empty() {
            let marker = std::mem::take(&mut self.marker);
            self.text(&marker, false);
        }
    }
    fn close(&mut self) {
        if self.paragraph {
            self.xml.push_str("</w:p>");
            self.paragraph = false
        }
    }
    fn text(&mut self, s: &str, mono: bool) {
        self.open();
        let x = &mut self.xml;
        let font = if mono || self.code {
            "Consolas"
        } else {
            "Calibri"
        };
        x.push_str(&format!(
            r#"<w:r><w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="微软雅黑"/>"#
        ));
        if self.bold > 0 || self.heading > 0 || self.header {
            x.push_str("<w:b/>")
        }
        if self.italic > 0 {
            x.push_str("<w:i/>")
        }
        if self.strike > 0 {
            x.push_str("<w:strike/>")
        }
        if self.heading > 0 || self.header || self.quote > 0 {
            x.push_str(r#"<w:color w:val="12685C"/>"#)
        }
        let size = [22, 38, 30, 26, 24, 23, 22][self.heading as usize];
        x.push_str(&format!(
            r#"<w:sz w:val="{size}"/></w:rPr><w:t xml:space="preserve">"#
        ));
        for c in s.chars() {
            match c {
                '<' => x.push_str("&lt;"),
                '>' => x.push_str("&gt;"),
                '&' => x.push_str("&amp;"),
                '\n' => x.push_str(r#"</w:t><w:br/><w:t xml:space="preserve">"#),
                '\t' => x.push_str(r#"</w:t><w:tab/><w:t xml:space="preserve">"#),
                '\0'..='\x1f' | '\u{fffe}' | '\u{ffff}' => x.push('�'),
                _ => x.push(c),
            }
        }
        x.push_str("</w:t></w:r>");
    }
}

fn render(md: &str, dir: Option<&std::path::Path>, media: &mut Vec<Vec<u8>>) -> String {
    let mut b = Body::default();
    b.xml.push_str(r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#);
    let mut skip = false;
    for event in super::parse(md) {
        if skip {
            if matches!(event, End(TagEnd::Image)) {
                skip = false
            }
            continue;
        }
        if let Start(Tag::Image { ref dest_url, .. }) = event
            && let Some(data) = super::picture(dest_url, dir)
        {
            let dim = imagesize::blob_size(&data).unwrap();
            let scale = 9525f64
                .min(5300000. / dim.width as f64)
                .min(7600000. / dim.height as f64);
            let (cx, cy) = (
                (dim.width as f64 * scale) as u64,
                (dim.height as f64 * scale) as u64,
            );
            media.push(data);
            let id = media.len();
            b.open();
            b.xml.push_str(&format!(r#"<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:inline><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{id}" name="Image {id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="{id}" name="Image"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img{id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"#));
            skip = true;
            continue;
        }
        match event {
            Start(Tag::Heading { level, .. }) => {
                b.close();
                b.heading = level as u8;
            }
            End(TagEnd::Heading(_)) => {
                b.close();
                b.heading = 0
            }
            Start(Tag::BlockQuote(_)) => {
                b.close();
                b.quote += 1
            }
            End(TagEnd::BlockQuote(_)) => {
                b.close();
                b.quote -= 1
            }
            Start(Tag::CodeBlock(_)) => {
                b.close();
                b.code = true
            }
            End(TagEnd::CodeBlock) => {
                b.close();
                b.code = false
            }
            Start(Tag::Strong) => b.bold += 1,
            End(TagEnd::Strong) => b.bold -= 1,
            Start(Tag::Emphasis) => b.italic += 1,
            End(TagEnd::Emphasis) => b.italic -= 1,
            Start(Tag::Strikethrough) => b.strike += 1,
            End(TagEnd::Strikethrough) => b.strike -= 1,
            Start(Tag::List(n)) => {
                b.close();
                b.lists.push(n)
            }
            End(TagEnd::List(_)) => {
                b.close();
                b.lists.pop();
            }
            Start(Tag::Item) => {
                b.close();
                b.marker = match b.lists.last_mut() {
                    Some(Some(i)) => {
                        let m = format!("{i}. ");
                        *i += 1;
                        m
                    }
                    _ => "• ".into(),
                };
            }
            End(TagEnd::Item) => {
                b.close();
                b.marker.clear()
            }
            End(TagEnd::Paragraph) => b.close(),
            Start(Tag::Table(cols)) => {
                b.close();
                b.xml
                    .push_str(r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>"#);
                for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
                    b.xml.push_str(&format!(
                        r#"<w:{edge} w:val="single" w:sz="5" w:color="BDD2CD"/>"#
                    ));
                }
                b.xml.push_str("</w:tblBorders></w:tblPr><w:tblGrid>");
                for _ in &cols {
                    b.xml
                        .push_str(&format!(r#"<w:gridCol w:w="{}"/>"#, 9000 / cols.len()))
                }
                b.xml.push_str("</w:tblGrid>");
            }
            Start(Tag::TableHead) => {
                b.header = true;
                b.xml.push_str("<w:tr>")
            }
            Start(Tag::TableRow) => b.xml.push_str("<w:tr>"),
            Start(Tag::TableCell) => {
                b.xml.push_str("<w:tc>");
                if b.header {
                    b.xml
                        .push_str(r#"<w:tcPr><w:shd w:fill="E5F3F0"/></w:tcPr>"#)
                }
                b.open()
            }
            End(TagEnd::TableCell) => {
                b.close();
                b.xml.push_str("</w:tc>")
            }
            End(TagEnd::TableHead | TagEnd::TableRow) => {
                b.header = false;
                b.xml.push_str("</w:tr>")
            }
            End(TagEnd::Table) => b.xml.push_str("</w:tbl><w:p/>"),
            Text(t) | Html(t) | InlineHtml(t) => b.text(&t, false),
            Code(t) => b.text(&t, true),
            SoftBreak | HardBreak => b.text("\n", false),
            Rule => {
                b.close();
                b.text("────────────", false);
                b.close()
            }
            _ => {}
        }
    }
    b.close();
    b.xml.push_str(
        r#"<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>"#,
    );
    b.xml
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn word_text() {
        let x = render("# 青页\n\n**A & B**\n\n3. 甲\n4. 乙", None, &mut vec![]);
        for t in ["青页", "<w:b/>", "A &amp; B", "3. ", "4. "] {
            assert!(x.contains(t))
        }
    }
    #[test]
    fn table() {
        let x = render("|甲|乙|\n|-|-|\n|一||", None, &mut vec![]);
        assert_eq!(x.matches("<w:tc>").count(), 4);
        assert_eq!(x.matches("</w:tr>").count(), 2);
    }
}

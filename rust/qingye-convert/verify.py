"""Cross-reader smoke tests. Run with the project's backend test environment."""
from pathlib import Path
import os
import subprocess
import tempfile

import docx
import openpyxl
import pptx
import pymupdf

root = Path(__file__).resolve().parent
binary = root / "target/release" / ("qingye-convert.exe" if os.name == "nt" else "qingye-convert")


def run(folder):
    def convert(source, target, success=True, flags=()):
        result = subprocess.run([binary, folder/source, folder/target, *flags], capture_output=True,
                                env={**os.environ, "PATH": ""}, timeout=30)
        assert (result.returncode == 0) == success, (source, target, result.stderr)
        return folder/target

    def pdf(source, target, expected, flags=()):
        with pymupdf.open(convert(source, target, flags=flags)) as doc:
            assert len(doc) == len(expected), (target, len(doc))
            for page, text in zip(doc, expected):
                assert text in page.get_text(), (target, page.get_text()[:150])
                assert page.get_fonts()
            print(target, len(doc), "pages")

    (folder/"笔记.md").write_text((root/"sample.md").read_text(encoding="utf8") +
                                 "\n\n![插图](图.png)\n", encoding="utf8")
    (folder/"图.png").write_bytes((root/"../../docs/images/notes-split.png").read_bytes())
    word = docx.Document(convert("笔记.md", "笔记.docx"))
    assert len(word.inline_shapes) == 1 and len(word.tables[0].rows) == 3
    assert "data:image/png;base64," in convert("笔记.md", "笔记.html").read_text(encoding="utf8")
    assert "data:image/png;base64," in convert("笔记.docx", "回读.md").read_text(encoding="utf8")
    pdf("笔记.md", "笔记.pdf", ["青页阅读笔记"])
    pdf("笔记.docx", "回读.pdf", ["校对清单"])
    with pymupdf.open(folder/"回读.pdf") as doc:
        assert doc[0].get_images() and doc[0].get_drawings()
    doc = docx.Document()
    doc.add_heading("实验报告", 1)
    doc.add_paragraph("中文正文与 A & B")
    doc.add_table(rows=2, cols=2).cell(1, 1).text = "结果"
    doc.save(folder/"报告.docx")
    text = convert("报告.docx", "报告.md").read_text(encoding="utf8")
    assert "# 实验报告" in text and "结果" in text and "A & B" in text
    workbook = openpyxl.Workbook()
    workbook.active.title = "第一表"
    workbook.active.append(["姓名", "分数"])
    workbook.active.append(["小青", 98])
    workbook.create_sheet("第二表").append(["复核", "通过"])
    workbook.save(folder/"表格.xlsx")
    assert "小青 | 98" in convert("表格.xlsx", "表格.md").read_text(encoding="utf8")
    pdf("表格.xlsx", "表格.pdf", ["小青", "通过"])
    slides = pptx.Presentation()
    for title in ["讨论", "开场"]:
        slide = slides.slides.add_slide(slides.slide_layouts[0])
        slide.shapes.title.text = title
    order = slides.slides._sldIdLst
    order.insert(0, order[1])
    slides.save(folder/"演示.pptx")
    pdf("演示.pptx", "演示.pdf", ["开场", "讨论"])
    layout = ("--layout",)
    pdf("报告.docx", "报告-版式.pdf", ["实验报告"], layout)
    pdf("表格.xlsx", "表格-版式.pdf", ["小青", "通过"], layout)
    pdf("演示.pptx", "演示-版式.pdf", ["开场", "讨论"], layout)
    with pymupdf.open(folder/"演示-版式.pdf") as doc:
        assert all(abs(page.rect.width/page.rect.height - 4/3) < .01 for page in doc)
    original = (folder/"笔记.pdf").read_bytes()
    convert("笔记.md", "笔记.pdf", False)
    assert original == (folder/"笔记.pdf").read_bytes()
    (folder/"损坏.docx").write_bytes(b"bad archive")
    assert not convert("损坏.docx", "损坏.pdf", False).exists()
    (folder/"长文.md").write_text(("中文换行测试 " * 40 + "\n\n") * 40 + "文末", encoding="utf8")
    with pymupdf.open(convert("长文.md", "长文.pdf")) as doc:
        assert len(doc) > 1 and "文末" in doc[-1].get_text()
    print("Office, image, PDF pagination and output protection checks passed")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        run(Path(directory))

# SPDX-License-Identifier: AGPL-3.0-only
"""Offline document operations. Each invocation owns one isolated job directory."""
import csv
import base64
import contextlib
import datetime
import difflib
import gc
import html
import io
import json
import math
import re
import sys
import zipfile
from pathlib import Path

import pymupdf as fitz

fitz.TOOLS.mupdf_display_errors(False)
fitz.TOOLS.mupdf_display_warnings(False)

def progress(done,total,label=''):
    print('QINGYE_PROGRESS '+json.dumps({'done':done,'total':total,'label':label},ensure_ascii=True),file=sys.stderr,flush=True)


def safe_tessdata(folder):
    # Tesseract opens traineddata with narrow fopen(); in the frozen build a
    # non-ASCII path (e.g. a Chinese install folder) cannot be opened at all.
    if not folder or str(folder).isascii():
        return folder
    import hashlib
    import shutil
    import tempfile
    key = hashlib.sha256(str(folder).encode('utf-8')).hexdigest()[:16]
    for base in (Path(tempfile.gettempdir()), Path('C:/ProgramData/QingyePDF')):
        if not str(base).isascii():
            continue
        try:
            target = base / ('qingye-tessdata-' + key)
            target.mkdir(parents=True, exist_ok=True)
            for source in Path(folder).glob('*.traineddata'):
                copy = target / source.name
                if not copy.is_file() or copy.stat().st_size != source.stat().st_size:
                    shutil.copyfile(source, copy)
            return target
        except OSError:
            continue
    raise ValueError('本地 OCR 语言目录路径无法被识别引擎读取，请把程序放到纯英文路径。')

def deskew_angle(image):
    # ponytail: projection profile detects modest text-page skew (±5°), not arbitrary photo perspective.
    sample=image.convert('L');sample.thumbnail((800,800));binary=sample.point(lambda x:0 if x<160 else 255).convert('1')
    bits=[i.bit_count() for i in range(256)]
    def score(angle):
        rotated=binary.rotate(angle,resample=0,expand=False,fillcolor=1);stride=(rotated.width+7)//8;data=rotated.tobytes();counts=[]
        for row in range(rotated.height):counts.append(sum(8-bits[b] for b in data[row*stride:(row+1)*stride]))
        average=sum(counts)/len(counts);return sum((n-average)**2 for n in counts)/len(counts)
    base=score(0);angle=max((step*.5 for step in range(-10,11)),key=score)
    return angle if abs(angle)>=.5 and score(angle)>base*1.03 else 0


def pages(spec, count):
    if not spec or str(spec).strip().lower() in ('all', '全部', '*'):
        return list(range(count))
    result = []
    for part in str(spec).replace('，', ',').split(','):
        match = re.fullmatch(r'\s*(\d+)(?:\s*-\s*(\d+))?\s*', part)
        if not match:
            raise ValueError('页码格式：1-3,5,8；留空表示全部页面。')
        first, last = int(match[1]), int(match[2] or match[1])
        if not 1 <= first <= count or not 1 <= last <= count:
            raise ValueError(f'页码应在 1–{count} 之间。')
        step = 1 if last >= first else -1
        result.extend(range(first - 1, last - 1 + step, step))
    return result


def number(value, low, high, default):
    value = float(default if value is None or value == '' else value)
    if not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f'数值应在 {low}–{high} 之间。')
    return value


def color(value='#b91c1c'):
    if not re.fullmatch(r'#[0-9a-fA-F]{6}', value):
        raise ValueError('颜色格式无效。')
    return tuple(int(value[i:i + 2], 16) / 255 for i in (1, 3, 5))


def region(page, values):
    values = values or [0.15, 0.15, 0.75, 0.3]
    if len(values) != 4:
        raise ValueError('请框选一个有效区域。')
    x0, y0, x1, y1 = [number(v, 0, 1, 0) for v in values]
    if x1 - x0 < 0.002 or y1 - y0 < 0.002:
        raise ValueError('所选区域太小。')
    r = page.rect
    return fitz.Rect(x0 * r.width, y0 * r.height, x1 * r.width, y1 * r.height) * page.derotation_matrix


MOVABLE_ANNOTS = ('Square', 'Circle', 'FreeText', 'Stamp', 'Text', 'Caret', 'FileAttachment', 'Sound')
FILLABLE_ANNOTS = ('Square', 'Circle', 'Polygon', 'FreeText', 'Line', 'PolyLine')
BORDERED_ANNOTS = ('Square', 'Circle', 'Line', 'Polygon', 'PolyLine', 'Ink', 'FreeText')

# kind: (downsample when above this DPI, target DPI, JPEG quality); bitonal quality is ignored.
COMPRESS_PROFILES = {
    'small': {'color': (150, 96, 45), 'gray': (150, 96, 45), 'bitonal': (300, 200, 0)},
    'balanced': {'color': (225, 150, 65), 'gray': (225, 150, 65), 'bitonal': (450, 300, 0)},
    'quality': {'color': (300, 220, 82), 'gray': (300, 220, 82), 'bitonal': (600, 400, 0)},
}


def template_values(doc, request):
    """Values for stamp / watermark / page-number templates: {page} {total} {file} {date} {time}
    {title} {author} {subject} {bates}. Bates numbers count the stamped pages from batesStart."""
    now = datetime.datetime.now()
    meta = doc.metadata or {}
    return {
        'total': str(len(doc)), 'file': str(request.get('fileName', ''))[:200],
        'date': now.strftime('%Y-%m-%d'), 'time': now.strftime('%H:%M'),
        'title': meta.get('title') or '', 'author': meta.get('author') or '', 'subject': meta.get('subject') or '',
        'bates_start': int(number(request.get('batesStart'), 0, 10**12, 1)), 'bates_digits': int(number(request.get('batesDigits'), 1, 12, 6)),
        'bates_prefix': str(request.get('batesPrefix', ''))[:40], 'bates_suffix': str(request.get('batesSuffix', ''))[:40],
    }


def fill_template(text, values, index, ordinal):
    bates = values['bates_prefix'] + str(values['bates_start'] + ordinal).zfill(values['bates_digits']) + values['bates_suffix']
    fields = {'page': str(index + 1), 'bates': bates, **{k: v for k, v in values.items() if not k.startswith('bates_')}}
    return re.sub(r'\{(page|total|file|date|time|title|author|subject|bates)\}', lambda m: fields[m.group(1)], text)


def display_fraction(page, rect):
    """Inverse of region(): an unrotated page rect as fractions of the displayed page."""
    r = fitz.Rect(rect) * page.rotation_matrix
    w, h = page.rect.width, page.rect.height
    return [round(max(0, min(1, v)), 5) for v in (r.x0 / w, r.y0 / h, r.x1 / w, r.y1 / h)]


def clear_overlaps(page, rects):
    """Annotations, form fields and links that touch a redaction area are removed whole, so their
    notes, values and appearance streams cannot keep the redacted content. Others stay live."""
    hit = lambda box: any(fitz.Rect(box).intersects(r) for r in rects)
    removed = 0
    for annot in list(page.annots() or []):
        if hit(annot.rect):
            page.delete_annot(annot)
            removed += 1
    for widget in list(page.widgets() or []):
        if hit(widget.rect):
            page.delete_widget(widget)
            removed += 1
    for link in page.get_links():
        if hit(link['from']):
            page.delete_link(link)
            removed += 1
    return removed


REDACT_PRESETS = {
    'mobile': r'(?<!\d)1[3-9]\d{9}(?!\d)',
    'phone': r'(?<!\d)0\d{2,3}-\d{7,8}(?!\d)',
    'idcard': r'(?<![\dXx])\d{6}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dXx])',
    'bankcard': r'(?<!\d)\d{4}(?:[ -]?\d{4}){3}(?:[ -]?\d{1,3})?(?!\d)',
    'email': r'[\w.+-]+@[\w-]+(?:\.[\w-]+)+',
    'url': r'(?:https?://|www\.)[^\s<>"\'，。；]+',
    'money': r'[¥￥$€£]\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:元|万元|亿元|美元|USD|RMB|CNY)',
    'date': r'\d{4}\s?[-/.年]\s?\d{1,2}\s?[-/.月]\s?\d{1,2}\s?日?',
}


def redact_matchers(request):
    flags = 0 if request.get('caseSensitive') else re.IGNORECASE
    matchers = []
    for term in (request.get('terms') or [])[:200]:
        term = str(term).strip()
        if term:
            matchers.append(re.compile(re.escape(term), flags))
    for name in (request.get('presets') or []):
        if name not in REDACT_PRESETS:
            raise ValueError('未知的查找规则。')
        matchers.append(re.compile(REDACT_PRESETS[name]))
    for pattern in (request.get('patterns') or [])[:50]:
        try:
            matchers.append(re.compile(str(pattern)[:500], flags))
        except re.error as error:
            raise ValueError(f'正则表达式有误：{error}')
    if not matchers:
        raise ValueError('请输入要查找的文字或选择查找规则。')
    return matchers


def find_text(page, matchers):
    """Yields (matched text, [rect per line]) using character boxes, so CJK text and matches
    inside a line are located exactly. Lines are joined with '\\n' and never matched across."""
    chars, boxes = [], []
    for block in page.get_text('rawdict', flags=fitz.TEXT_PRESERVE_WHITESPACE | fitz.TEXT_PRESERVE_LIGATURES)['blocks']:
        for line in block.get('lines', []):
            for span in line['spans']:
                for ch in span['chars']:
                    chars.append(ch['c'])
                    boxes.append(fitz.Rect(ch['bbox']))
            chars.append('\n')
            boxes.append(None)
    text = ''.join(chars)
    seen = set()
    for matcher in matchers:
        for m in matcher.finditer(text):
            if m.end() <= m.start() or (m.start(), m.end()) in seen:
                continue
            seen.add((m.start(), m.end()))
            rects, current = [], None
            for box in boxes[m.start():m.end()]:
                if box is None:
                    if current is not None:
                        rects.append(current)
                    current = None
                elif not box.is_empty:
                    current = fitz.Rect(box) if current is None else current | box
            if current is not None:
                rects.append(current)
            if rects:
                yield m.group(0).replace('\n', ' '), rects


def open_pdf(file, password=''):
    doc = fitz.open(file)
    if doc.needs_pass and not doc.authenticate(password):
        doc.close()
        raise ValueError('PDF 密码不正确，请输入该文件的密码。')
    return doc


def save(doc, target, **options):
    doc.save(target, garbage=4, deflate=True, use_objstms=1,
             encryption=options.pop('encryption', fitz.PDF_ENCRYPT_NONE), **options)


def text_box(page, rect, text, request, border=False):
    size = number(request.get('size'), 6, 100, 18)
    opacity = number(request.get('opacity'), 0.05, 1, 1)
    ink = request.get('color', '#b91c1c')
    color(ink)
    if border:
        page.draw_rect(rect, color=color(ink), width=2, stroke_opacity=opacity)
        rect = rect + (6, 6, -6, -6)
    # MuPDF's HTML renderer includes fallback CJK fonts; no system font dependency.
    css = f'body {{font-family:sans-serif;font-size:{size}pt;color:{ink};margin:0;}}'
    spare, scale = page.insert_htmlbox(rect, '<div>' + html.escape(text).replace('\n', '<br>') + '</div>', css=css, opacity=opacity)
    if spare < 0:
        raise ValueError('文字无法放入所选区域，请扩大区域或缩小字号。')


def sharpen_images(doc, request):
    from PIL import Image, ImageFilter
    levels = {'mild': (1.0, 80, 2), 'standard': (1.5, 150, 3), 'strong': (2.0, 220, 3)}
    level = request.get('strength', 'standard')
    if level not in levels:
        raise ValueError('请选择轻度、标准或较强锐化。')
    images = {}
    # An image object can be shared by several pages, so sharpen the whole
    # document and replace each embedded image once, preserving page structure.
    for index, page in enumerate(doc):
        for item in page.get_images(full=True):
            images.setdefault(item[0], (index, item[1], item[2], item[3]))
    for step, (xref, (index, mask, width, height)) in enumerate(images.items()):
        progress(step, len(images), '锐化 PDF 图像')
        if width * height > 40_000_000:
            raise ValueError('嵌入图像超过 4000 万像素，请先降低图像尺寸。')
        pix = fitz.Pixmap(doc, xref)
        if mask:
            pix = fitz.Pixmap(pix, fitz.Pixmap(doc, mask))
        if pix.colorspace.n != 3:
            pix = fitz.Pixmap(fitz.csRGB, pix)
        image = Image.open(io.BytesIO(pix.tobytes('png'))).convert('RGBA' if pix.alpha else 'RGB')
        alpha = image.getchannel('A') if pix.alpha else None
        enhanced = image.convert('RGB').filter(ImageFilter.UnsharpMask(*levels[level]))
        if alpha is not None:
            enhanced.putalpha(alpha)
        buffer = io.BytesIO()
        enhanced.save(buffer, format='PNG')
        doc[index].replace_image(xref, stream=buffer.getvalue())
    progress(len(images), len(images), '锐化完成')
    return len(images)


# A page counts as searchable only when it has real body text. A scan whose only text is a page
# number or a stamp (little text, mostly image) is 'mixed' and still gets recognised.
MIXED_TEXT_CHARS = 40
def page_text_state(page):
    chars = len(re.sub(r'\s+', '', page.get_text()))
    if not chars:
        return 'scan', 0, 0.0
    area = abs(page.rect) or 1
    cover = min(1.0, sum(abs(fitz.Rect(info['bbox']) & page.rect) for info in page.get_image_info()) / area)
    return ('mixed' if chars < MIXED_TEXT_CHARS and cover >= 0.5 else 'text'), chars, round(cover, 3)


def ocr_region(doc, index, request):
    """Recognises only the given region (display fractions) of one page; returns True if text was added."""
    tessdata = request.get('tessdata')
    page = doc[index]
    clip = region(page, request.get('region'))
    pix = page.get_pixmap(dpi=300, alpha=False, annots=False, clip=clip)
    with fitz.open(stream=pix.pdfocr_tobytes(language='chi_sim+eng', tessdata=tessdata), filetype='pdf') as layer:
        if not layer[0].get_text().strip():
            return False
        for image in layer[0].get_images():
            layer[0].delete_image(image[0])
        page.show_pdf_page(clip, layer, 0)
    return True


# ——— Visual page manager (0.20) ———
# A plan is the final page list: {'src': 0, 'page': i, 'rotate': deg} takes page i of this document
# (src 1… = the extra PDFs in request['inputs']), {'blank': True, 'like': i} inserts an empty page the
# size of page i of this document. Pages may repeat (copies) or be left out (deleted).
def build_plan(doc, plan, request):
    if not isinstance(plan, list) or not 0 < len(plan) <= 20000:
        raise ValueError('页面计划为空或过长。')
    sources = [doc]
    with contextlib.ExitStack() as stack:
        for path in request.get('inputs', []):
            sources.append(stack.enter_context(open_pdf(Path(path), request.get('mergePassword', ''))))
        result = fitz.open()
        first_of = {}
        for step, entry in enumerate(plan):
            if step % 20 == 0:
                progress(step, len(plan), '整理页面')
            if not isinstance(entry, dict):
                raise ValueError('页面计划无效。')
            if entry.get('blank'):
                like = doc[int(number(entry.get('like'), 0, len(doc) - 1, 0))].rect
                result.new_page(width=like.width, height=like.height)
                continue
            src = int(number(entry.get('src'), 0, len(sources) - 1, 0))
            source = sources[src]
            page = int(number(entry.get('page'), 0, len(source) - 1, 0))
            result.insert_pdf(source, from_page=page, to_page=page)
            rotate = int(number(entry.get('rotate'), -270, 270, 0))
            if rotate % 90:
                raise ValueError('旋转角度应为 90 的倍数。')
            if rotate:
                added = result[len(result) - 1]
                added.set_rotation((added.rotation + rotate) % 360)
            if src == 0:
                first_of.setdefault(page, len(result) - 1)
        if not len(result):
            raise ValueError('至少保留一页。')
        result.set_metadata({k: v for k, v in doc.metadata.items() if isinstance(v, str) and v and k not in ('format', 'encryption')})
        # Bookmarks follow their page to its first new position; bookmarks of removed pages are dropped.
        toc, previous = [], 0
        for level, title, page in doc.get_toc():
            if page - 1 not in first_of:
                continue
            level = min(level, previous + 1)
            toc.append([level, title, first_of[page - 1] + 1])
            previous = level
        result.set_toc(toc)
        return result


def split_groups(doc, request):
    groups = request.get('groups')
    if not isinstance(groups, list) or not 0 < len(groups) <= 2000:
        raise ValueError('拆分分组无效。')
    names = request.get('names') if isinstance(request.get('names'), list) else []
    clean = []
    for n, group in enumerate(groups):
        pages_ = [int(number(p, 0, len(doc) - 1, 0)) for p in group] if isinstance(group, list) else []
        if not pages_:
            raise ValueError('拆分分组不能为空。')
        name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', '_', str(names[n]) if n < len(names) else '').strip()[:80] or f'part-{n + 1:03d}'
        clean.append((name, pages_))
    return clean


# Annotation tags (0.20) live in the annotation dictionary under a private key, so they travel with
# the PDF and other readers simply ignore them.
TAG_KEY = 'QingyeTags'
def annot_tags(doc, xref):
    kind, value = doc.xref_get_key(xref, TAG_KEY)
    return [t for t in (value or '').split('\x1f') if t] if kind == 'string' else []


def set_annot_tags(doc, xref, tags):
    clean = list(dict.fromkeys(str(t).strip()[:40] for t in tags if str(t).strip()))[:20]
    doc.xref_set_key(xref, TAG_KEY, fitz.get_pdf_str('\x1f'.join(clean)) if clean else 'null')


def ocr_note(stats):
    parts = [f"已为 {len(stats['recognized'])} 页添加可选择的中英文文字层（原页面保留）"]
    if stats.get('skipped'):
        parts.append(f"跳过 {len(stats['skipped'])} 页已有正文的页面")
    if stats.get('empty'):
        parts.append(f"{len(stats['empty'])} 页未识别到文字（第 {'、'.join(map(str, stats['empty'][:8]))}{' 等' if len(stats['empty']) > 8 else ''} 页）")
    return '；'.join(parts) + '。识别内容请复核。'


def add_ocr_layer(doc, selected, request, stats=None):
    tessdata = request.get('tessdata')
    if not tessdata or not (Path(tessdata) / 'chi_sim.traineddata').is_file():
        raise ValueError('本地 OCR 语言资源缺失。')
    stats = stats if stats is not None else {}
    stats.update(recognized=[], skipped=[], empty=[])
    if request.get('region') is not None:
        if len(selected) != 1:
            raise ValueError('区域识别一次只处理一页。')
        (stats['recognized'] if ocr_region(doc, selected[0], request) else stats['empty']).append(selected[0] + 1)
        return len(stats['recognized'])
    recognized = 0
    for step, index in enumerate(selected):
        progress(step, len(selected), '识别扫描文字')
        page = doc[index]
        if page_text_state(page)[0] == 'text' and not request.get('force'):
            stats['skipped'].append(index + 1)
            continue
        if page.rect.width * page.rect.height * (200 / 72) ** 2 > 40_000_000:
            raise ValueError('扫描页超过 4000 万像素，请先降低页面尺寸。')
        rotation = page.rotation
        with contextlib.ExitStack() as stack:
            candidates = []
            for display_rotation in dict.fromkeys((0, rotation)):
                page.set_rotation(display_rotation)
                try:
                    pix = page.get_pixmap(dpi=200, alpha=False, annots=False)
                finally:
                    page.set_rotation(rotation)
                layer = stack.enter_context(fitz.open(stream=pix.pdfocr_tobytes(language='chi_sim+eng', tessdata=tessdata), filetype='pdf'))
                text = layer[0].get_text().strip()
                # ponytail: compare coherent word lengths for raw/display
                # orientations; this is a fallback heuristic, not confidence.
                score = sum(len(word) ** 2 for word in re.findall(r'[A-Za-z0-9\u4e00-\u9fff]{3,}', text))
                candidates.append((score, layer, display_rotation, text))
            _, layer, text_rotation, text = max(candidates, key=lambda item: item[0])
            if not text:
                stats['empty'].append(index + 1)
                continue
            # Transfer only invisible OCR text. The original scan, vectors,
            # annotations, widgets and intrinsic rotation remain in the PDF.
            for image in layer[0].get_images():
                layer[0].delete_image(image[0])
            page.show_pdf_page(page.rect * page.derotation_matrix, layer, 0, rotate=text_rotation)
            recognized += 1
            stats['recognized'].append(index + 1)
    progress(len(selected), len(selected), '文字识别完成')
    return recognized


def export(doc, request, output):
    selected = pages(request.get('pages'), len(doc))
    fmt = request.get('format', 'png')
    target = output / ('result.' + ('zip' if fmt in ('png', 'jpg', 'svg') else fmt))
    note = ''
    if fmt in ('png', 'jpg', 'svg'):
        dpi = number(request.get('dpi'), 36, 300, 144)
        with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as z:
            for step,index in enumerate(selected):
                progress(step,len(selected),'导出页面')
                page = doc[index]
                if fmt == 'svg':
                    data = page.get_svg_image().encode('utf-8')
                else:
                    if page.rect.width * page.rect.height * (dpi / 72) ** 2 > 40_000_000:
                        raise ValueError('单页图像超过 4000 万像素，请降低 DPI。')
                    pix = page.get_pixmap(dpi=int(dpi), alpha=False)
                    data = pix.tobytes('jpeg' if fmt == 'jpg' else 'png')
                z.writestr(f'page-{index + 1:05d}.{fmt}', data)
    elif fmt in ('txt', 'html'):
        if fmt == 'txt':
            text = '\n\f\n'.join(doc[i].get_text(sort=True) for i in selected)
        else:
            text = '<!doctype html><meta charset="UTF-8"><title>PDF 导出</title><style>body{background:#ddd}.page{margin:20px auto;background:white}</style>'
            text += ''.join(doc[i].get_text('html') for i in selected)
        target.write_text(text, encoding='utf-8')
    elif fmt == 'docx':
        from docx import Document
        from docx.shared import Inches
        word = Document()
        for n, i in enumerate(selected):
            progress(n,len(selected),'转换 Word')
            if n:
                word.add_page_break()
            page = doc[i]
            for block in page.get_text('blocks', sort=True):
                if block[6] == 0:
                    word.add_paragraph(block[4].strip())
            for image in page.get_images(full=True):
                extracted = doc.extract_image(image[0])
                try:
                    word.add_picture(io.BytesIO(extracted['image']), width=Inches(5.5))
                except Exception:
                    pass  # Unsupported image encodings do not prevent text conversion.
        word.save(target)
        note = 'Word 为可编辑文本与图片转换；复杂版式、公式和分栏不保证保真。'
    elif fmt in ('xlsx', 'csv'):
        from openpyxl import Workbook
        book = Workbook()
        book.remove(book.active)
        rows_all = []
        for i in selected:
            progress(selected.index(i),len(selected),'转换表格')
            rows = []
            for table in doc[i].find_tables().tables:
                rows.extend(table.extract())
                rows.append([])
            if not rows:
                rows = [[line] for line in doc[i].get_text(sort=True).splitlines()]
            sheet = book.create_sheet(f'Page {i + 1}')
            for row in rows:
                # Prevent spreadsheet formula execution from document text.
                safe = ["'" + cell if isinstance(cell, str) and cell.startswith(('=', '+', '-', '@')) else cell for cell in row]
                sheet.append(safe)
                rows_all.append(safe)
        if fmt == 'xlsx':
            book.save(target)
        else:
            with target.open('w', encoding='utf-8-sig', newline='') as file:
                csv.writer(file).writerows(rows_all)
        note = '优先识别表格；未识别到表格时逐行导出文本。'
    elif fmt == 'pptx':
        from pptx import Presentation
        from pptx.util import Inches
        dpi = number(request.get('dpi'), 36, 300, 144)
        deck = Presentation()
        first = doc[selected[0]].rect
        deck.slide_width = Inches(first.width / 72)
        deck.slide_height = Inches(first.height / 72)
        for i in selected:
            progress(selected.index(i),len(selected),'转换幻灯片')
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            page = doc[i]
            if page.rect.width * page.rect.height * (dpi / 72) ** 2 > 40_000_000:
                raise ValueError('单页图像超过 4000 万像素，请降低 DPI。')
            pix = page.get_pixmap(dpi=int(dpi), alpha=False)
            # The slide size follows the first page; other pages keep their own proportions and are
            # centred (portrait pages in a landscape deck get side margins instead of being stretched).
            scale = min(deck.slide_width / page.rect.width, deck.slide_height / page.rect.height)
            width, height = int(page.rect.width * scale), int(page.rect.height * scale)
            slide.shapes.add_picture(io.BytesIO(pix.tobytes('png')), (deck.slide_width - width) // 2, (deck.slide_height - height) // 2, width=width, height=height)
        deck.save(target)
        note = 'PowerPoint 每页转换为图像幻灯片，保持视觉版式，文字不能单独编辑。'
    else:
        raise ValueError('不支持的导出格式。')
    return {'files': [target.name], 'note': note}


def import_document(file, output):
    extension = file.suffix.lower()
    if extension in ('.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp'):
        from PIL import Image, ImageSequence
        pdf = fitz.open()
        with Image.open(file) as image:
            for frame in ImageSequence.Iterator(image):
                bitmap = frame.convert('RGB')
                buffer = io.BytesIO()
                bitmap.save(buffer, format='PNG')
                page = pdf.new_page(width=bitmap.width * .75, height=bitmap.height * .75)
                page.insert_image(page.rect, stream=buffer.getvalue())
        save(pdf, output / 'result.pdf')
        pdf.close()
        return {'files': ['result.pdf'], 'note': '图像已转换为 PDF。'}
    if extension not in ('.docx', '.xlsx', '.pptx', '.txt', '.html', '.htm', '.epub', '.xps', '.cbz', '.svg'):
        raise ValueError('支持现代 Office 格式 DOCX/XLSX/PPTX、图像、TXT、HTML、EPUB、XPS、CBZ 与 SVG。')
    # Standard open-source MuPDF imports Office as reflowed HTML, not its commercial Pro renderer.
    if extension in ('.txt', '.html', '.htm'):
        content = file.read_text(encoding='utf-8-sig')
        if extension == '.txt':
            content = '<pre style="white-space:pre-wrap">' + html.escape(content) + '</pre>'
        # Restrict HTML to text when importing; never fetch external resources.
        if extension in ('.html', '.htm'):
            from lxml import html as lh
            content = '<div>' + html.escape(lh.fromstring(content).text_content()).replace('\n', '<br>') + '</div>'
        stream = io.BytesIO()
        writer = fitz.DocumentWriter(stream)
        story = fitz.Story(html=content)
        more = True
        while more:
            device = writer.begin_page(fitz.Rect(0, 0, 595, 842))
            more, _ = story.place(fitz.Rect(40, 40, 555, 802))
            story.draw(device)
            writer.end_page()
        writer.close()
        (output / 'result.pdf').write_bytes(stream.getvalue())
    else:
        with fitz.open(file) as source:
            (output / 'result.pdf').write_bytes(source.convert_to_pdf())
    return {'files': ['result.pdf'], 'note': 'Office 输入采用内容重排，原分页和复杂版式可能变化。' if extension in ('.docx', '.xlsx', '.pptx') else ''}


def recolor_annot(annot, stroke):
    # A text box has no stroke colour in PyMuPDF: its colour is the text colour (DA), set by update().
    if annot.type[1] == 'FreeText':
        annot.update(text_color=stroke)
        return True
    annot.set_colors(stroke=stroke)
    return False


def embed_freetext_appearances(doc):
    changed = 0
    for page in doc:
        for annot in list(page.annots() or []):
            text = annot.info.get('content', '')
            if annot.type[1] != 'FreeText' or not any(ord(c) > 255 for c in text):
                continue
            da = doc.xref_get_key(annot.xref, 'DA')[1]
            size_match = re.search(r'([\d.]+)\s+Tf', da)
            size = float(size_match[1]) if size_match else 12
            color_match = re.search(r'([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg', da)
            color = tuple(float(c) for c in color_match.groups()) if color_match else (0, 0, 0)
            css_color = '#' + ''.join(f'{round(max(0, min(1, c))*255):02x}' for c in color)
            body = '<p>' + html.escape(text).replace('\n', '<br>') + '</p>'
            rich = page.add_freetext_annot(annot.rect, body, richtext=True,
                style=f'font-family:sans-serif;font-size:{size or 12}pt;color:{css_color};margin:0',
                fill_color=annot.colors.get('fill'), rotate=annot.rotation)
            # Keep the original annotation identity/content; embed a portable appearance.
            doc.xref_set_key(annot.xref, 'AP', doc.xref_get_key(rich.xref, 'AP')[1])
            page.delete_annot(rich)
            changed += 1
    return changed


def process(request, input_file, output):
    output.mkdir(parents=True, exist_ok=True)
    action = request.get('action')
    if action in ('ocr', 'ocr-layer', 'scan'):
        relocated = safe_tessdata(request.get('tessdata'))
        if relocated is not None:
            request = {**request, 'tessdata': str(relocated)}
    progress(0,1,action or '本地处理')
    if action == 'import':
        return import_document(input_file, output)
    with open_pdf(input_file, request.get('password', '')) as doc:
        encrypted=doc.xref_get_key(-1,'Encrypt')[0]!='null'
        owner=bool(doc.authenticate(request.get('password',''))&4) if encrypted else True
        if encrypted and not owner:
            if action in ('export','notes-export','compare','ocr','ocr-layer','scan') and not doc.permissions&fitz.PDF_PERM_COPY:
                raise ValueError('该 PDF 不允许复制 / 转换内容，请输入管理密码。')
            if action == 'normalize-annotations' and not doc.permissions&fitz.PDF_PERM_ANNOTATE:
                raise ValueError('该 PDF 不允许修改批注，请输入管理密码。')
            if action not in ('inspect','export','notes-export','compare','decrypt','normalize-annotations') and not doc.permissions&fitz.PDF_PERM_MODIFY:
                raise ValueError('该 PDF 不允许编辑，请输入管理密码。')
        if action == 'normalize-annotations':
            if not embed_freetext_appearances(doc):
                return {'unchanged': True}
            doc.subset_fonts()
            doc.save(output / 'result.pdf', garbage=3, deflate=True, encryption=fitz.PDF_ENCRYPT_KEEP)
            return {'files': ['result.pdf']}
        if action == 'inspect':
            index = int(number(request.get('page'), 1, len(doc), 1)) - 1
            page = doc[index]
            blocks = []
            readable=not encrypted or owner or bool(doc.permissions&fitz.PDF_PERM_COPY)
            for block in page.get_text('blocks', sort=True) if readable else []:
                if block[6] == 0:
                    r = fitz.Rect(block[:4]) * page.rotation_matrix
                    blocks.append({'text': block[4], 'rect': [r.x0 / page.rect.width, r.y0 / page.rect.height, r.x1 / page.rect.width, r.y1 / page.rect.height]})
            data={'toc': doc.get_toc(), 'metadata': doc.metadata, 'pages': len(doc), 'blocks': blocks, 'encrypted': encrypted}
            if request.get('imageRects'):
                data['images']=[list(fitz.Rect(image['bbox'])*~page.transformation_matrix) for image in page.get_image_info()][:2000]
                if request.get('imageRects')=='all':
                    data['imagePages']=[[list(fitz.Rect(image['bbox'])*~p.transformation_matrix) for image in p.get_image_info()][:2000] for p in doc]
            if request.get('annotations') and readable:
                notes=[]
                for n,p in enumerate(doc):
                    for a in p.annots() or []:
                        if a.type[1] in ('Popup','Link'):continue
                        stroke=a.colors.get('stroke') or a.colors.get('fill') or []
                        tint='#'+''.join(f'{max(0,min(255,round(c*255))):02x}' for c in stroke[:3]) if len(stroke)>=3 else ''
                        excerpt=p.get_textbox(a.rect).strip() if a.type[1] in ('Highlight','Underline','StrikeOut','Squiggly') else ''
                        notes.append({'page':n+1,'type':a.type[1],'text':a.info.get('content',''),'excerpt':excerpt,'color':tint,'rect':list(a.rect*~p.transformation_matrix),'xref':a.xref,'tags':annot_tags(doc,a.xref),'author':a.info.get('title',''),'modified':a.info.get('modDate','')})
                data['notes']=notes
            if request.get('headings') and readable:
                lines=[];sizes={}
                for n,p in enumerate(doc):
                    for b in p.get_text('dict',flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)['blocks']:
                        for line in b.get('lines',[]):
                            spans=line['spans'];text=''.join(s['text'] for s in spans).strip()
                            if not text:continue
                            size=round(max(s['size'] for s in spans),1);sizes[size]=sizes.get(size,0)+len(text);lines.append((n+1,text,size))
                body=max(sizes,key=sizes.get) if sizes else 12
                candidates=[(n,t,z) for n,t,z in lines if len(t)<=100 and (z>=body*1.18 or re.match(r'^(第[一二三四五六七八九十百\d]+[章节篇部]|\d+(?:\.\d+){0,3}[、.\s])',t))]
                levels=sorted({z for _,_,z in candidates},reverse=True)[:5];headings=[];previous=0
                for n,t,z in candidates[:1000]:
                    level=min((levels.index(z)+1 if z in levels else len(levels) or 1),previous+1)
                    if headings and headings[-1][1:]==[t,n]:continue
                    headings.append([level,t,n]);previous=level
                data['headings']=headings
            return {'data':data,'files':[]}
        if action == 'notes-export':
            from docx import Document
            word=Document();word.add_heading('PDF 批注摘录',0)
            for note in request.get('notes',[]):
                word.add_heading(f"第 {note['page']} 页 · {note['type']}",2)
                if note.get('excerpt'):word.add_paragraph(note['excerpt'],style='Quote')
                if note.get('text'):word.add_paragraph(note['text'])
                if note.get('color'):word.add_paragraph('颜色：'+note['color'])
            word.save(output/'result.docx');return {'files':['result.docx']}
        if action == 'export':
            return export(doc, request, output)
        if action == 'compare':
            sources=request.get('inputs', [])
            if len(sources)!=1:
                raise ValueError('比较需要另一个 PDF。')
            with open_pdf(Path(sources[0]),request.get('password','')) as other:
                if other.xref_get_key(-1,'Encrypt')[0]!='null' and not other.authenticate(request.get('password',''))&4 and not other.permissions&fitz.PDF_PERM_COPY:raise ValueError('比较文档不允许复制，请输入管理密码。')
                chunks=['<!doctype html><meta charset="UTF-8"><title>PDF 文字差异</title><style>table{width:100%;font:13px monospace}.diff_add{background:#bbefcc}.diff_sub{background:#f7bdc1}.diff_chg{background:#f7e5a2}td{white-space:pre-wrap}body{padding:20px}</style><h1>逐页文字差异报告</h1><p>仅比较提取的文字；图像与版式差异请并排检查。</p>']
                offset=int(number(request.get('offset'),-100000,100000,0));visual=request.get('visual',False)
                if abs(offset)>=max(len(doc),len(other)):raise ValueError('页差过大，两份文档没有可比较的页面。')
                if visual:chunks=['<!doctype html><meta charset="UTF-8"><title>PDF 图像差异</title><style>body{font:14px sans-serif;padding:20px}img{max-width:32%;vertical-align:top;border:1px solid #aaa}</style><h1>页面图像差异报告</h1><p>96 DPI 渲染、左上角对齐；红色显示像素差异。字体抗锯齿、版式移动和尺寸变化也会产生差异。</p>']
                indexes=pages(request.get('pages'),len(doc)) if request.get('pages') else list(range(max(len(doc),len(other)-offset)))
                if visual and len(indexes)>200:raise ValueError('图像比较一次最多 200 页，请指定页码范围。')
                for step,i in enumerate(indexes):
                    progress(step,len(indexes),'比较页面');j=i+offset
                    left=doc[i].get_text(sort=True).splitlines() if i<len(doc) else []
                    right=other[j].get_text(sort=True).splitlines() if 0<=j<len(other) else []
                    if not visual:chunks.append(f'<h2>当前第 {i+1} 页 / 对比第 {j+1} 页</h2>'+difflib.HtmlDiff(wrapcolumn=80).make_table(left,right,fromdesc='当前文档',todesc='比较文档',context=True,numlines=3));continue
                    from PIL import Image,ImageChops
                    images=[]
                    for source,pno in [(doc,i),(other,j)]:
                        if 0<=pno<len(source):
                            p=source[pno]
                            if p.rect.width*p.rect.height*(96/72)**2>15_000_000:raise ValueError('比较页面超过 1500 万像素。')
                            images.append(Image.open(io.BytesIO(p.get_pixmap(dpi=96,alpha=False).tobytes('png'))).convert('RGB'))
                        else:images.append(None)
                    size=(max(im.width for im in images if im),max(im.height for im in images if im));aligned=[]
                    for im in images:
                        canvas=Image.new('RGB',size,'white')
                        if im:canvas.paste(im,(0,0))
                        aligned.append(canvas)
                    diff=ImageChops.difference(*aligned).convert('L').point(lambda v:255 if v>24 else 0);marked=Image.composite(Image.new('RGB',size,'#ff5555'),aligned[0],diff)
                    count=diff.histogram()[255];chunks.append(f'<h2>当前第 {i+1} 页 / 对比第 {j+1} 页 · 差异像素 {count}</h2>')
                    for im in [*aligned,marked]:
                        buffer=io.BytesIO();im.save(buffer,format='PNG');chunks.append('<img src="data:image/png;base64,'+base64.b64encode(buffer.getvalue()).decode()+'">')
                (output/'result.html').write_text(''.join(chunks),encoding='utf-8')
            return {'files':['result.html'],'note':'已导出图像差异标记报告。' if visual else '已导出逐页文字差异报告。'}
        selected = pages(request.get('pages'), len(doc))
        # Odd / even pages (Xodo page subset) count real page numbers, not positions in the range.
        subset = request.get('subset', 'all')
        if subset in ('odd', 'even'):
            selected = [i for i in selected if (i + 1) % 2 == (1 if subset == 'odd' else 0)]
            if not selected:
                raise ValueError('所选页码范围内没有' + ('奇数' if subset == 'odd' else '偶数') + '页。')
        stamp_vars = template_values(doc, request)
        target = output / 'result.pdf'
        note = ''
        data = None
        if action == 'encrypt':
            user = str(request.get('userPassword', ''))
            owner = str(request.get('ownerPassword', ''))
            if not owner or len(user.encode()) > 127 or len(owner.encode()) > 127:
                raise ValueError('必须设置管理密码，密码最多为 127 个 UTF-8 字节。')
            if owner == user:
                raise ValueError('管理密码应与打开密码不同。')
            permissions = fitz.PDF_PERM_ACCESSIBILITY
            for name, flag in [('print', fitz.PDF_PERM_PRINT | fitz.PDF_PERM_PRINT_HQ), ('copy', fitz.PDF_PERM_COPY), ('edit', fitz.PDF_PERM_MODIFY | fitz.PDF_PERM_ANNOTATE | fitz.PDF_PERM_FORM)]:
                if request.get(name, True):
                    permissions |= flag
            save(doc, target, encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw=owner, user_pw=user, permissions=permissions)
            return {'files': ['result.pdf'], 'note': '已使用 AES-256 加密；权限限制依赖阅读器遵守。'}
        elif action == 'decrypt':
            # A supplied open password is insufficient to remove owner restrictions.
            if encrypted and not owner:
                raise ValueError('移除权限限制需要该 PDF 的管理密码。')
        elif action == 'organize':
            mode = request.get('mode', 'extract')
            if mode in ('extract', 'reorder'):
                if len(set(selected))!=len(selected):
                    result=fitz.open()
                    for step,index in enumerate(selected):
                        progress(step,len(selected),'复制页面');result.insert_pdf(doc,from_page=index,to_page=index,final=step==len(selected)-1)
                    result.set_metadata({k:v for k,v in doc.metadata.items() if isinstance(v,str) and v and k not in ('format','encryption')})
                    toc=[];previous=0
                    for level,title,page in doc.get_toc():
                        if page-1 not in selected:continue
                        level=min(level,previous+1);toc.append([level,title,selected.index(page-1)+1]);previous=level
                    result.set_toc(toc);save(result,target);result.close();return {'files':['result.pdf']}
                doc.select(selected)
            elif mode == 'delete':
                if len(set(selected)) == len(doc):
                    raise ValueError('至少保留一页。')
                doc.delete_pages(sorted(set(selected)))
            elif mode == 'rotate':
                angle = int(number(request.get('angle'), -270, 270, 90))
                if angle % 90:
                    raise ValueError('旋转角度应为 90 的倍数。')
                for i in selected:
                    doc[i].set_rotation((doc[i].rotation + angle) % 360)
            elif mode == 'blank':
                doc.new_page(pno=int(number(request.get('position'), 0, len(doc), len(doc))))
            elif mode == 'split':
                with zipfile.ZipFile(output / 'result.zip', 'w', zipfile.ZIP_DEFLATED) as z:
                    for i in selected:
                        piece = fitz.open()
                        piece.insert_pdf(doc, from_page=i, to_page=i)
                        z.writestr(f'page-{i + 1:05d}.pdf', piece.tobytes(garbage=4, deflate=True))
                        piece.close()
                return {'files': ['result.zip'], 'note': '已将每页分别拆为 PDF。'}
            elif mode == 'merge':
                for source in request.get('inputs', []):
                    with open_pdf(Path(source), request.get('mergePassword', '')) as other:
                        doc.insert_pdf(other)
            else:
                raise ValueError('不支持的页面操作。')
        elif action == 'pages-plan':
            result = build_plan(doc, request.get('plan'), request)
            save(result, target)
            count = len(result)
            result.close()
            return {'files': ['result.pdf'], 'note': f'页面已整理，共 {count} 页。'}
        elif action == 'pages-split':
            used = set()
            with zipfile.ZipFile(output / 'result.zip', 'w', zipfile.ZIP_DEFLATED) as z:
                groups = split_groups(doc, request)
                for n, (name, group) in enumerate(groups):
                    progress(n, len(groups), '拆分文档')
                    piece = build_plan(doc, [{'src': 0, 'page': p} for p in group], {})
                    unique, k = name, 2
                    while unique.lower() in used:
                        unique, k = f'{name}-{k}', k + 1
                    used.add(unique.lower())
                    z.writestr(unique + '.pdf', piece.tobytes(garbage=4, deflate=True))
                    piece.close()
            return {'files': ['result.zip'], 'note': f'已拆分为 {len(groups)} 个 PDF。'}
        elif action == 'pages-images':
            count, seen = 0, set()
            with zipfile.ZipFile(output / 'result.zip', 'w', zipfile.ZIP_DEFLATED) as z:
                for step, index in enumerate(selected):
                    progress(step, len(selected), '提取图片')
                    for image in doc[index].get_images(full=True):
                        if image[0] in seen:
                            continue
                        seen.add(image[0])
                        try:
                            extracted = doc.extract_image(image[0])
                        except Exception:
                            continue
                        if not extracted or not extracted.get('image') or extracted.get('width', 0) < 8:
                            continue
                        count += 1
                        z.writestr(f"page-{index + 1:04d}-image-{count:04d}.{extracted.get('ext', 'png')}", extracted['image'])
            if not count:
                (output / 'result.zip').unlink(missing_ok=True)
                return {'files': [], 'unchanged': True, 'note': '所选页面没有可提取的图片。'}
            return {'files': ['result.zip'], 'note': f'已提取 {count} 张图片。'}
        elif action == 'outline':
            toc = request.get('toc', [])
            if not isinstance(toc, list) or len(toc) > 10000:
                raise ValueError('大纲条目无效或过多。')
            validated = []
            previous = 0
            for row in toc:
                level = int(number(row[0], 1, 32, 1))
                if level > previous + 1:
                    raise ValueError('大纲层级不能跳级，首条必须是一级。')
                title = str(row[1]).strip()[:500]
                if not title:
                    raise ValueError('大纲标题不能为空。')
                validated.append([level, title, int(number(row[2], 1, len(doc), 1))])
                previous = level
            doc.set_toc(validated)
        elif action == 'compress':
            profile = COMPRESS_PROFILES.get(request.get('profile'))
            if profile:
                # Colour, grey and bitonal images get their own threshold / target (Xodo profiles):
                # only images sharper than the threshold are downsampled.
                for kind, (threshold, target_dpi, quality) in profile.items():
                    doc.rewrite_images(dpi_threshold=threshold, dpi_target=target_dpi, quality=quality, color=kind == 'color', gray=kind == 'gray', bitonal=kind == 'bitonal')
                note = '已按“' + {'small': '最小文件', 'balanced': '平衡', 'quality': '高质量'}[request.get('profile')] + '”方案重压缩图像。'
            elif request.get('lossy'):
                dpi = int(number(request.get('dpi'), 50, 300, 144))
                quality = int(number(request.get('quality'), 10, 100, 65))
                doc.rewrite_images(dpi_threshold=dpi + 20, dpi_target=dpi, quality=quality)
                note = '图像已重压缩，清晰度可能下降。'
            doc.subset_fonts()
        elif action == 'sharpen':
            count = sharpen_images(doc, request)
            if not count:
                return {'files': [], 'unchanged': True, 'note': '没有可锐化的嵌入图像；矢量文字和图形保持原样。'}
            note = f'已锐化 {count} 个嵌入图像；保留文字、页面和批注。'
        elif action == 'ocr-layer':
            stats = {}
            count = add_ocr_layer(doc, selected, request, stats)
            if not count:
                return {'files': [], 'unchanged': True, 'data': stats, 'note': '所选区域没有识别到文字。' if request.get('region') is not None else '这些页面已有正文文字层，或没有识别到可用文字。'}
            data = stats
            note = ocr_note(stats)
        elif action == 'flatten':
            doc.bake(annots=True, widgets=True)
        elif action == 'scan':
            from PIL import Image,ImageOps
            result=fitz.open();tessdata=request.get('tessdata')
            for index,p in enumerate(doc):
                progress(index,len(doc),'优化扫描页')
                if index not in selected:result.insert_pdf(doc,from_page=index,to_page=index);continue
                if p.rect.width*p.rect.height*(200/72)**2>40_000_000:raise ValueError('扫描页超过 4000 万像素，请先裁剪或降低页面尺寸。')
                pix=p.get_pixmap(dpi=200,alpha=False);image=Image.open(io.BytesIO(pix.tobytes('png'))).convert('RGB')
                angle=int(number(request.get('angle'),0,270,0))
                if angle%90:raise ValueError('扫描旋转角度应为 90 的倍数。')
                if angle:image=image.rotate(-angle,expand=True,fillcolor='white')
                if request.get('deskew'):image=image.rotate(deskew_angle(image),resample=Image.Resampling.BICUBIC,expand=False,fillcolor='white')
                if request.get('clean'):image=ImageOps.autocontrast(image,cutoff=1);image=image.point(lambda v:255 if v>int(number(request.get('whiteThreshold'),180,250,235)) else v)
                if request.get('gray'):image=image.convert('L')
                buffer=io.BytesIO();image.save(buffer,format='PNG')
                if request.get('recognize'):
                    ocr_image=fitz.Pixmap(buffer.getvalue())
                    if ocr_image.n!=3:ocr_image=fitz.Pixmap(fitz.csRGB,ocr_image)
                    ocr_image.set_dpi(200,200)
                    with fitz.open(stream=ocr_image.pdfocr_tobytes(language='chi_sim+eng',tessdata=tessdata),filetype='pdf') as piece:result.insert_pdf(piece)
                else:
                    page=result.new_page(width=image.width*72/200,height=image.height*72/200);page.insert_image(page.rect,stream=buffer.getvalue())
            result.set_toc(doc.get_toc());save(result,target);result.close();return {'files':['result.pdf'],'note':'已按 200 DPI 重新生成扫描页；原页面编辑对象与批注外观已栅格化，请检查纠偏及 OCR 结果。'}
        elif action == 'ocr':
            # 0.20: same behaviour as recognising in the viewer — the original pages, vectors and
            # annotations stay; only an invisible text layer is added. Re-rendering pages as images
            # is the separate 扫描修复 (scan) action.
            stats = {}
            add_ocr_layer(doc, selected, request, stats)
            if not stats['recognized']:
                return {'files': [], 'unchanged': True, 'data': stats, 'note': ocr_note(stats)}
            data = stats
            note = ocr_note(stats)
        elif action == 'redact-find':
            # Read-only: where the given terms / patterns occur, as display-fraction rects per line.
            matchers = redact_matchers(request)
            hits, limit = [], 2000
            for index in selected:
                page = doc[index]
                for text, rects in find_text(page, matchers):
                    if len(hits) >= limit:
                        break
                    hits.append({'page': index + 1, 'text': text[:200], 'rects': [display_fraction(page, r) for r in rects]})
            return {'files': [], 'data': {'hits': hits, 'truncated': len(hits) >= limit}, 'note': f'找到 {len(hits)} 处匹配。'}
        elif action == 'redact' and request.get('marks') is not None:
            # Regions chosen in the viewer or from search hits, possibly on several pages.
            marks = request.get('marks')
            if not isinstance(marks, list) or not 0 < len(marks) <= 5000:
                raise ValueError('请至少选择一处要涂黑的内容。')
            fill = color(request.get('fill', '#000000'))
            by_page = {}
            for mark in marks:
                index = int(number(mark.get('page'), 1, len(doc), 1)) - 1
                by_page.setdefault(index, []).extend(mark.get('rects') or [])
            removed = 0
            for index, values in by_page.items():
                page = doc[index]
                rects = [region(page, r) for r in values[:2000]]
                removed += clear_overlaps(page, rects)
                for r in rects:
                    page.add_redact_annot(r, fill=fill)
                page.apply_redactions(images=2, graphics=2, text=0)  # blank covered pixels, drop touched line art, remove text
            doc.scrub(clean_pages=True, hidden_text=True, redactions=False, remove_links=False, reset_fields=False)
            count = sum(len(v) for v in by_page.values())
            note = f'已永久删除 {len(by_page)} 页上 {count} 处区域内的文字、图像与相交图形' + (f'，并移除 {removed} 个相交的批注 / 表单 / 链接' if removed else '') + '；同时清理元数据、附件与脚本。请检查结果。'
        elif action == 'draw':
            # Shapes drawn in the viewer, written as standard annotations other readers can edit.
            shape = request.get('shape')
            if shape not in ('rect', 'ellipse', 'line', 'arrow', 'cloud', 'note'):
                raise ValueError('不支持的图形。')
            page = doc[int(number(request.get('page'), 1, len(doc), 1)) - 1]
            if shape == 'note':
                # A comment placed on the page: a standard sticky note (Text annotation).
                text = str(request.get('text', '')).strip()[:10000]
                if not text:
                    raise ValueError('评论内容不能为空。')
                x, y = (request.get('points') or [[0.5, 0.5]])[0]
                point = fitz.Point(number(x, 0, 1, 0.5) * page.rect.width, number(y, 0, 1, 0.5) * page.rect.height) * page.derotation_matrix
                annot = page.add_text_annot(point, text, icon='Comment')
            elif shape in ('line', 'arrow'):
                points = request.get('points') or []
                if len(points) != 2:
                    raise ValueError('请拖动画出直线。')
                p1, p2 = [fitz.Point(number(x, 0, 1, 0) * page.rect.width, number(y, 0, 1, 0) * page.rect.height) * page.derotation_matrix for x, y in points]
                if abs(p1 - p2) < 2:
                    raise ValueError('线条太短。')
                annot = page.add_line_annot(p1, p2)
                if shape == 'arrow':
                    annot.set_line_ends(fitz.PDF_ANNOT_LE_NONE, fitz.PDF_ANNOT_LE_OPEN_ARROW)
            else:
                rect = region(page, request.get('rect'))
                annot = page.add_circle_annot(rect) if shape == 'ellipse' else page.add_rect_annot(rect)
            fill = request.get('fill')
            annot.set_colors(stroke=color(request.get('color', '#d9482b')), fill=color(fill) if fill and shape not in ('line', 'arrow', 'note') else None)
            if shape != 'note':
                annot.set_border(width=number(request.get('width'), 0.5, 12, 2), clouds=2 if shape == 'cloud' else -1)
            opacity = number(request.get('opacity'), 0.1, 1, 1)
            if opacity < 1:
                annot.set_opacity(opacity)
            now = fitz.get_pdf_now()
            annot.set_info(content=str(request.get('text', ''))[:10000], title=str(request.get('author', ''))[:200], creationDate=now, modDate=now)
            annot.update()
        elif action == 'annot-update':
            # Edit an annotation already in the file (0.19): move / resize boxes, move line ends,
            # change colours, width, opacity and the note. Text markup keeps its quads (it follows text).
            page = doc[int(number(request.get('page'), 1, len(doc), 1)) - 1]
            xref = int(number(request.get('xref'), 1, 10**9, 0))
            annot = next((a for a in page.annots() or [] if a.xref == xref), None)
            if annot is None:
                raise ValueError('找不到这条批注，可能已被删除。')
            kind = annot.type[1]
            if request.get('rect') is not None:
                if kind not in MOVABLE_ANNOTS:
                    raise ValueError('这类批注不能移动或缩放。')
                annot.set_rect(region(page, request.get('rect')))
            if request.get('points') is not None:
                if kind != 'Line' or len(request.get('points')) != 2:
                    raise ValueError('只有直线可以移动端点。')
                ends = [fitz.Point(number(x, 0, 1, 0) * page.rect.width, number(y, 0, 1, 0) * page.rect.height) * page.derotation_matrix * ~page.transformation_matrix for x, y in request.get('points')]
                doc.xref_set_key(annot.xref, 'L', '[%g %g %g %g]' % (ends[0].x, ends[0].y, ends[1].x, ends[1].y))
                annot = next(a for a in page.annots() if a.xref == xref)
            text_color = None
            if request.get('color') and kind == 'FreeText':
                text_color = color(request.get('color'))  # applied by the update() below
                if 'fill' in request:
                    annot.set_colors(fill=color(request['fill']) if request.get('fill') else None)
            elif request.get('color'):
                stroke = color(request.get('color'))
                if 'fill' in request and kind in FILLABLE_ANNOTS:
                    annot.set_colors(stroke=stroke, fill=color(request['fill']) if request.get('fill') else None)
                else:
                    annot.set_colors(stroke=stroke)
            elif 'fill' in request and kind in FILLABLE_ANNOTS:
                annot.set_colors(fill=color(request['fill']) if request.get('fill') else None)
            if request.get('width') is not None and kind in BORDERED_ANNOTS:
                annot.set_border(width=number(request.get('width'), 0.5, 12, 2))
            if request.get('opacity') is not None:
                annot.set_opacity(number(request.get('opacity'), 0.1, 1, 1))
            if request.get('text') is not None:
                annot.set_info(content=str(request.get('text'))[:10000], modDate=fitz.get_pdf_now())
            if text_color:
                annot.update(text_color=text_color)
                embed_freetext_appearances(doc)  # update() drew CJK text with a Latin font
            else:
                annot.update()
            note = '已修改批注。'
        elif action == 'annot-batch':
            # Several annotations at once (0.20 annotation panel): colour, tags to add / remove.
            items = request.get('items') or []
            if not isinstance(items, list) or not 0 < len(items) <= 5000:
                raise ValueError('请先选择批注。')
            add, drop = request.get('addTags') or [], set(request.get('removeTags') or [])
            stroke = color(request.get('color')) if request.get('color') else None
            changed, freetext = 0, False
            for item in items:
                page = doc[int(number(item.get('page'), 1, len(doc), 1)) - 1]
                xref = int(number(item.get('xref'), 1, 10**9, 0))
                annot = next((a for a in page.annots() or [] if a.xref == xref), None)
                if annot is None:
                    continue
                if stroke:
                    annot.set_info(modDate=fitz.get_pdf_now())
                    if recolor_annot(annot, stroke):
                        freetext = True
                    else:
                        annot.update()
                if add or drop:
                    set_annot_tags(doc, xref, [t for t in annot_tags(doc, xref) if t not in drop] + list(add))
                changed += 1
            if not changed:
                raise ValueError('找不到所选批注，可能已被删除。')
            if freetext:
                embed_freetext_appearances(doc)  # update() drew CJK text with a Latin font
            note = f'已修改 {changed} 条批注。'
        elif action == 'annot-delete':
            items = request.get('items') or []
            if not isinstance(items, list) or not 0 < len(items) <= 5000:
                raise ValueError('请先选择要删除的批注。')
            deleted = 0
            for item in items:
                page = doc[int(number(item.get('page'), 1, len(doc), 1)) - 1]
                xref = int(number(item.get('xref'), 1, 10**9, 0))
                annot = next((a for a in page.annots() or [] if a.xref == xref), None)
                if annot is not None:
                    page.delete_annot(annot)
                    deleted += 1
            if not deleted:
                return {'files': [], 'unchanged': True, 'note': '所选批注已不存在。'}
            note = f'已删除 {deleted} 条批注。'
        elif action == 'markup':
            # Text markup from a viewer selection: one standard annotation per page whose quads
            # follow each selected line (rects are fractions of the displayed page, like 'rect').
            kind = request.get('annotation')
            method = {'highlight': 'add_highlight_annot', 'underline': 'add_underline_annot', 'strikeout': 'add_strikeout_annot', 'squiggly': 'add_squiggly_annot'}.get(kind)
            marks = request.get('marks') or []
            if not method or not isinstance(marks, list) or not 0 < len(marks) <= 200:
                raise ValueError('无效的文字批注。')
            ink = color(request.get('color', '#d9482b'))
            text = str(request.get('text', ''))[:10000]
            author = str(request.get('author', ''))[:200]
            opacity = number(request.get('opacity'), 0.1, 1, 1)
            now = fitz.get_pdf_now()
            for mark in marks:
                index = int(number(mark.get('page'), 1, len(doc), 1)) - 1
                page = doc[index]
                rects = [region(page, r) for r in (mark.get('rects') or [])[:500]]
                if not rects:
                    raise ValueError('没有选中的文字。')
                annot = getattr(page, method)([r.quad for r in rects])
                annot.set_colors(stroke=ink)
                if opacity < 1:
                    annot.set_opacity(opacity)
                annot.set_info(content=text, title=author, creationDate=now, modDate=now)
                annot.update()
        elif action in ('redact', 'text', 'stamp', 'image', 'page-stamp', 'number', 'watermark', 'shape', 'annotation', 'form', 'crop'):
            for i in selected:
                page = doc[i]
                if action == 'redact':
                    clear_overlaps(page, [region(page, request.get('rect'))])
                rect = region(page, request.get('rect'))
                ink = color(request.get('color', '#b91c1c'))
                text = str(request.get('text', ''))[:10000]
                if action in ('redact', 'text'):
                    page.add_redact_annot(rect, fill=(0, 0, 0) if action == 'redact' else (1, 1, 1))
                    page.apply_redactions(images=2 if action == 'redact' else 0, graphics=2 if action == 'redact' else 0, text=0)
                    if action == 'text':
                        text_box(page, rect, text, request)
                elif action in ('stamp', 'watermark', 'text', 'number'):
                    if action != 'text':
                        text = fill_template(text, stamp_vars, i, selected.index(i))
                    text_box(page, rect, text, request, border=action == 'stamp')
                elif action == 'image':
                    file = request.get('asset')
                    if not file:
                        raise ValueError('请选择图片印章。')
                    # MuPDF keeps proportions on its own; the explicit centered fit
                    # keeps the placement independent of MuPDF's internal choice,
                    # and keep_proportion=False gives the deliberate stretch mode.
                    keep = bool(request.get('keepRatio', True))
                    placed = rect
                    if keep:
                        from PIL import Image
                        with Image.open(file) as picture:
                            ratio = picture.width / picture.height
                        if rect.width / rect.height > ratio:
                            width = rect.height * ratio
                            placed = fitz.Rect(rect.x0 + (rect.width - width) / 2, rect.y0, rect.x0 + (rect.width + width) / 2, rect.y1)
                        else:
                            height = rect.width / ratio
                            placed = fitz.Rect(rect.x0, rect.y0 + (rect.height - height) / 2, rect.x1, rect.y0 + (rect.height + height) / 2)
                    page.insert_image(placed, filename=file, keep_proportion=keep)
                elif action == 'page-stamp':
                    sources=request.get('inputs',[])
                    if len(sources)!=1:
                        raise ValueError('页面印章需要选择一个 PDF 来源。')
                    with open_pdf(Path(sources[0]),request.get('password','')) as source:
                        source.bake(annots=True,widgets=True)
                        pno=int(number(request.get('stampPage'),1,len(source),1))-1
                        page.show_pdf_page(rect,source,pno=pno)
                elif action == 'shape':
                    mode = request.get('shape', 'rect')
                    draw = {'rect': page.draw_rect, 'ellipse': page.draw_oval}.get(mode)
                    if mode == 'line':
                        page.draw_line(rect.top_left, rect.bottom_right, color=ink, width=2)
                    elif draw:
                        draw(rect, color=ink, width=2, fill=ink if request.get('fill') else None, fill_opacity=.2)
                    else:
                        raise ValueError('不支持的图形。')
                elif action == 'annotation':
                    method = {'highlight': page.add_highlight_annot, 'underline': page.add_underline_annot, 'strikeout': page.add_strikeout_annot}.get(request.get('annotation', 'underline'))
                    if not method:
                        raise ValueError('不支持的批注。')
                    annot = method(rect)
                    annot.set_colors(stroke=ink)
                    annot.set_info(content=text, creationDate=fitz.get_pdf_now(), modDate=fitz.get_pdf_now())
                    annot.update()
                elif action == 'form':
                    widget = fitz.Widget()
                    widget.field_name = (text or 'field') + f'_{i + 1}'
                    widget.field_type = fitz.PDF_WIDGET_TYPE_CHECKBOX if request.get('fieldType') == 'checkbox' else fitz.PDF_WIDGET_TYPE_TEXT
                    widget.rect = rect
                    widget.field_value = ''
                    widget.border_width = 1
                    page.add_widget(widget)
                elif action == 'crop':
                    mode = request.get('cropMode', 'region')
                    if mode == 'reset':
                        page.set_cropbox(page.mediabox)
                    elif mode == 'auto':
                        # Tight box around everything painted on the page (text, images, vector art).
                        box = fitz.Rect()
                        for _kind, bbox in page.get_bboxlog():
                            r = fitz.Rect(bbox)
                            if r.is_valid and not r.is_empty and r.width < page.mediabox.width * 1.5:
                                box |= r
                        if box.is_empty:
                            continue
                        margin = number(request.get('margin'), 0, 144, 12)
                        box = (box * page.derotation_matrix if page.rotation else box) + (-margin, -margin, margin, margin)
                        page.set_cropbox(box & page.mediabox)
                    else:
                        page.set_cropbox(rect)
            if action == 'redact':
                doc.scrub(clean_pages=True, hidden_text=True, redactions=False, remove_links=False, reset_fields=False)
                note = '框选区域的文字、图像与相交图形已删除；同时清理元数据、附件与脚本。请检查导出副本。'
        else:
            raise ValueError('不支持的文档操作。')
        save(doc, target)
        if action == 'compress' and target.stat().st_size >= input_file.stat().st_size:
            target.write_bytes(input_file.read_bytes())
            note = '未获得更小文件，已保留原始数据与质量。'
        return {'files': ['result.pdf'], 'note': note, **({'data': data} if data is not None else {})}


if __name__ == '__main__':
    if len(sys.argv) >= 2 and sys.argv[1] == '--daemon':
        # Node writes UTF-8 job lines; on Windows a piped stdin otherwise decodes with the ANSI
        # code page, which breaks job paths under a non-ASCII user name.
        sys.stdin.reconfigure(encoding='utf-8')
        proto_out = sys.stdout
        proto_out.write(json.dumps({'ready': True}, ensure_ascii=True) + '\n')
        proto_out.flush()
        jobs_done = 0
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id = None
            try:
                msg = json.loads(line)
                req_id = msg.get('id')
                job = json.loads(Path(msg['job']).read_text(encoding='utf-8-sig'))
                with contextlib.redirect_stdout(sys.stderr):
                    result = process(job['request'], Path(job['input']), Path(job['output']))
                progress(1, 1, '完成')
                proto_out.write(json.dumps({'id': req_id, 'ok': True, **result}, ensure_ascii=True) + '\n')
            except Exception as error:
                proto_out.write(json.dumps({'id': req_id, 'ok': False, 'error': str(error)}, ensure_ascii=True) + '\n')
            proto_out.flush()
            jobs_done += 1
            if jobs_done % 10 == 0:
                gc.collect()
    else:
        try:
            job = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8-sig'))
            with contextlib.redirect_stdout(sys.stderr):
                result = process(job['request'], Path(job['input']), Path(job['output']))
            progress(1,1,'完成')
            print(json.dumps({'ok': True, **result}, ensure_ascii=True))
        except Exception as error:
            print(json.dumps({'ok': False, 'error': str(error)}, ensure_ascii=True))
            sys.exit(1)

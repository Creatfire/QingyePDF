import { createOutlineEditor } from './outline.mjs';
import { userError } from './errors.mjs';
import { TOOLS, TOOL_GROUPS, DEFAULT_COMMON, tool, toolForAction, needsPdf, searchTools, pushRecent, togglePin, validIds, MAX_PINNED } from './tool-registry.mjs';
export function createTools({ current, sessions, guard, commit, api, addDocuments, status, compare, applyEdit, openPages, openConverter = () => {}, taskCenter, taskSummary = () => '', onBusyChange=()=>{}, onPinsChange=()=>{} }) {
  const $=id=>document.getElementById(id);
  const dialog=document.createElement('dialog');dialog.id='toolsDialog';dialog.setAttribute('closedby','any');
  dialog.setAttribute('aria-labelledby','toolsTitle');
  dialog.innerHTML=`<header class="toolsHeading"><button id="toolBack" type="button" data-icon="left" title="返回全部工具" hidden>全部工具</button><div class="toolsTitleBox"><h2 id="toolsTitle" data-icon="tools">工具</h2><span id="toolDocument"></span></div><div class="toolsQuick"><button id="toolPin" type="button" data-icon="bookmark" aria-pressed="false" hidden>固定到工具栏</button><button id="toolDock" type="button" class="iconOnly" data-icon="layout"></button></div><button id="closeTools" data-icon="x" title="关闭 · Esc" aria-label="关闭工具"></button></header>
    <section id="toolHome" aria-label="全部工具"><label class="toolSearch"><input id="toolSearch" type="search" autocomplete="off" placeholder="搜索工具，例如“水印”“密码”“拆分”" aria-label="搜索工具"></label><div id="toolRecentBox"><h3>最近使用</h3><div id="toolRecent" class="toolRecent"></div></div><div id="toolGroups" class="toolGroups"></div><p class="toolHint">替换原文、单个印章、图形和高亮在页面上直接完成：使用工具栏的“编辑”和“批注”。编辑目录在侧栏大纲里。</p></section>
    <div id="toolDetail"><label class="toolActionLabel" hidden>操作 <select id="toolAction">
      <optgroup label="转换与处理"><option value="export">PDF 转换 / 导出</option><option value="import">Office / 图片转 PDF</option><option value="organize">合并、拆分与页面管理</option><option value="compress">压缩 PDF</option><option value="ocr">中英文 OCR</option><option value="compare">导出文字差异报告</option></optgroup>
      <optgroup label="编辑与印章"><option value="text">替换区域内原文</option><option value="redact">永久涂黑 / 删除敏感内容</option><option value="stamp">文字印章</option><option value="image">图片印章</option><option value="page-stamp">PDF 页面印章</option><option value="watermark">文字水印</option><option value="number">页码 / 页眉页脚</option><option value="shape">矩形、椭圆与直线</option><option value="annotation">下划线 / 删除线 / 高亮</option><option value="form">创建表单字段</option><option value="crop">修改 PDF 裁剪区域</option><option value="flatten">扁平化批注与表单</option><option value="outline">编辑 PDF 大纲</option></optgroup>
      <optgroup label="安全"><option value="encrypt">密码加密与权限</option><option value="decrypt">移除密码（需管理密码）</option></optgroup><optgroup label="扫描件"><option value="sharpen">PDF 图像锐化</option><option value="scan">扫描件纠偏与背景清理</option></optgroup>
    </select></label>
    <p id="toolHint" class="toolHint"></p>
    <div class="toolsColumns"><div id="toolFields">
      <label data-for="export organize compress ocr scan compare text redact stamp image page-stamp watermark number shape annotation form crop">页码范围 <input id="toolPages" placeholder="留空表示全部；例如 1-3,5"></label>
      <label data-for="import">Office 文件的版式 <select id="toolOfficeLayout"><option value="layout">自动排版（优先青页 Rust）</option><option value="libreoffice">LibreOffice 兼容排版</option><option value="reflow">内容重排（只取文字和图片，分页会变化）</option></select></label>
      <label data-for="export">导出格式 <select id="toolFormat"><option value="docx">Word DOCX · 可编辑文本与图片</option><option value="xlsx">Excel XLSX · 表格 / 逐行文本</option><option value="pptx">PowerPoint PPTX · 每页图像</option><option value="png">PNG 图像 ZIP</option><option value="jpg">JPEG 图像 ZIP</option><option value="svg">SVG 页面 ZIP</option><option value="html">HTML</option><option value="txt">纯文本 TXT</option><option value="csv">CSV 表格 / 文本</option></select></label>
      <label data-for="export compress" data-formats="png jpg pptx">图像 DPI <input id="toolDpi" type="number" min="36" max="300" value="144"></label>
      <div data-for="organize" class="toolOpenPages"><button id="toolOpenPages" type="button" data-icon="pages">打开可视化页面管理</button><span>缩略图网格中拖动排序、旋转、复制、删除、插入其他 PDF、拆分</span></div>
      <label data-for="organize">页面操作 <select id="toolPageMode"><option value="extract">提取指定页面</option><option value="reorder">按所填页码重排 / 复制页面</option><option value="delete">删除指定页面</option><option value="rotate">永久旋转指定页面</option><option value="blank">插入空白页</option><option value="split">每页拆成独立 PDF（ZIP）</option><option value="merge">合并其他已打开的 PDF</option></select></label>
      <label data-for="organize">旋转角度 <select id="toolAngle"><option value="90">顺时针 90°</option><option value="180">180°</option><option value="270">顺时针 270°</option></select></label>
      <label data-for="organize">空白页插入位置 <input id="toolPosition" type="number" min="0" value="0" title="0 表示文档开头；1 表示第 1 页之后"></label>
      <label data-for="organize compare page-stamp">合并 / 比较 / 印章来源 <select id="toolOther" multiple aria-label="其他已打开文档"></select></label>
      <label data-for="page-stamp">来源 PDF 的页码 <input id="toolStampPage" type="number" min="1" value="1"></label>
      <div data-for="compare"><label><input id="compareVisual" type="checkbox">标记图像差异（96 DPI，一次最多 200 页）</label><label>对比文档页差 <input id="toolCompareOffset" type="number" value="0"></label></div>
      <label data-for="compress">压缩方案 <select id="toolCompressProfile"><option value="">只做无损清理（或下方自定义）</option><option value="quality">高质量 · 超过 300 DPI 才降采样</option><option value="balanced">平衡 · 超过 225 DPI 降到 150 DPI</option><option value="small">最小文件 · 降到约 96 DPI</option></select></label>
      <label data-for="compress" class="toolCheck"><input id="toolLossy" type="checkbox">降低图像分辨率与质量（有损压缩）</label>
      <label data-for="compress">JPEG 质量 10–100 <input id="toolQuality" type="number" min="10" max="100" value="65"></label>
      <label data-for="ocr" class="toolCheck"><input id="toolForceOcr" type="checkbox">已有正文的页面也识别（可能出现重复文字）</label>
      <label data-for="ocr" class="toolCheck"><input id="toolOcrRegion" type="checkbox">只识别框选区域（当前页）</label>
      <label data-for="sharpen">锐化程度 <select id="toolSharpen"><option value="mild">轻度</option><option value="standard" selected>标准</option><option value="strong">较强</option></select></label>
      <div data-for="scan"><label>顺时针旋转 <select id="scanAngle"><option value="0">不旋转</option><option value="90">90°</option><option value="180">180°</option><option value="270">270°</option></select></label><label><input id="scanDeskew" type="checkbox" checked>自动纠正轻微倾斜（±5°）</label><label><input id="scanClean" type="checkbox" checked>清理浅色背景</label><label><input id="scanGray" type="checkbox">转换为灰度</label><label><input id="scanRecognize" type="checkbox" checked>重新识别中英文文字</label></div>
      <label data-for="text stamp watermark number annotation form">文字 <textarea id="toolText" rows="3" placeholder="印章文字、替换文本、批注内容或字段名称"></textarea></label>
      <label data-for="stamp image page-stamp watermark number shape crop">应用到 <select id="toolSubset"><option value="all">所选范围内的全部页</option><option value="odd">仅奇数页</option><option value="even">仅偶数页</option></select></label>
      <details data-for="stamp watermark number" class="stampVars"><summary>变量与贝茨编号</summary><p class="toolHint">文字中可以使用：<code>{page}</code> 页码、<code>{total}</code> 总页数、<code>{file}</code> 文件名、<code>{date}</code> 日期、<code>{time}</code> 时间、<code>{title}</code> 标题、<code>{author}</code> 作者、<code>{bates}</code> 贝茨编号。</p><div class="stampVarButtons" role="group" aria-label="插入变量"><button type="button" data-var="{page}">页码</button><button type="button" data-var="{total}">总页数</button><button type="button" data-var="{file}">文件名</button><button type="button" data-var="{date}">日期</button><button type="button" data-var="{bates}">贝茨编号</button></div><div class="batesFields"><label>前缀 <input id="batesPrefix" maxlength="40" placeholder="例如：QY-"></label><label>起始号 <input id="batesStart" type="number" min="0" value="1"></label><label>位数 <input id="batesDigits" type="number" min="1" max="12" value="6"></label><label>后缀 <input id="batesSuffix" maxlength="40"></label></div></details>
      <label data-for="text stamp watermark number">字号 pt <input id="toolSize" type="number" min="6" max="100" value="18"></label>
      <label data-for="text stamp watermark number shape annotation">颜色 <input id="toolColor" type="color" value="#b91c1c"></label>
      <label data-for="stamp watermark number">透明度 0.05–1 <input id="toolOpacity" type="number" min="0.05" max="1" step="0.05" value="1"></label>
      <label data-for="shape">图形 <select id="toolShape"><option value="rect">矩形</option><option value="ellipse">椭圆</option><option value="line">直线</option></select></label>
      <label data-for="shape" class="toolCheck"><input id="toolFill" type="checkbox">填充图形</label>
      <label data-for="annotation">批注类型 <select id="toolAnnotation"><option value="underline">下划线</option><option value="strikeout">删除线</option><option value="highlight">高亮</option></select></label>
      <div data-for="redact" class="redactFind"><p class="toolHint">可以拖动框选一个区域，也可以按内容查找后逐条确认（勾选的结果会全部涂黑）。</p><label>查找文字（每行一个）<textarea id="redactTerms" rows="2" placeholder="例如：客户姓名"></textarea></label><div class="redactPresets" role="group" aria-label="常用格式"><label><input type="checkbox" value="mobile">手机号</label><label><input type="checkbox" value="phone">固定电话</label><label><input type="checkbox" value="idcard">身份证号</label><label><input type="checkbox" value="bankcard">银行卡号</label><label><input type="checkbox" value="email">邮箱</label><label><input type="checkbox" value="url">网址</label><label><input type="checkbox" value="money">金额</label><label><input type="checkbox" value="date">日期</label></div><label>正则表达式（可选）<input id="redactPattern" spellcheck="false" placeholder="例如：合同编号\\s*\\w+"></label><label class="toolCheck"><input id="redactCase" type="checkbox">区分大小写</label><label>涂黑颜色 <input id="redactFill" type="color" value="#000000"></label><div class="navigationOptions"><button id="redactFind" data-icon="search">查找</button><button id="redactClear">清除结果</button></div><div id="redactHits" class="redactHits" role="group" aria-label="查找结果"></div></div>
      <label data-for="crop">裁剪方式 <select id="toolCropMode"><option value="region">按框选区域裁剪</option><option value="auto">自动裁到内容（文字、图片与图形）</option><option value="reset">移除全部裁剪，恢复完整页面</option></select></label>
      <label data-for="crop">自动裁剪留白 pt <input id="toolCropMargin" type="number" min="0" max="144" value="12"></label>
      <label data-for="stamp">标准印章 <select id="stampPreset"><option value="">自定义文字</option><option value="已审核|#1d7a57">已审核</option><option value="同意|#1d7a57">同意</option><option value="已完成|#1d7a57">已完成</option><option value="已付款|#1d7a57">已付款</option><option value="机密|#c62828">机密</option><option value="绝密|#c62828">绝密</option><option value="作废|#c62828">作废</option><option value="不同意|#c62828">不同意</option><option value="草稿|#1565c0">草稿</option><option value="仅供参考|#1565c0">仅供参考</option><option value="副本|#1565c0">副本</option><option value="待审核|#ef6c00">待审核</option><option value="请签字|#ef6c00">请签字</option><option value="{date}|#6a1b9a">日期章</option></select></label>
      <label data-for="form">字段类型 <select id="toolFieldType"><option value="text">文本输入框</option><option value="checkbox">复选框</option></select></label>
      <div data-for="image import"><button id="pickToolAsset" data-icon="open">选择文件…</button><span id="toolAssetName"></span></div>
    <label data-for="image" class="toolCheck"><input id="toolKeepRatio" type="checkbox" checked>保持图片比例（框内居中，不拉伸）</label>
      <div data-for="stamp image"><label>常用印章 <select id="stampLibrary"><option value="">选择已保存印章</option></select></label><div class="navigationOptions"><button id="saveStamp">保存到印章库</button><button id="removeStamp">删除选中印章</button><button id="dateStamp">今日日期章</button></div></div>
      <label data-for="encrypt">打开密码 <input id="toolUserPassword" type="password" autocomplete="new-password"></label>
      <label data-for="encrypt">管理密码（必填）<input id="toolOwnerPassword" type="password" autocomplete="new-password"></label>
      <div data-for="encrypt" class="navigationOptions"><label><input id="toolAllowPrint" type="checkbox" checked>允许打印</label><label><input id="toolAllowCopy" type="checkbox" checked>允许复制</label><label><input id="toolAllowEdit" type="checkbox" checked>允许编辑</label></div>
      <label>源 PDF 密码（如有）<input id="toolPassword" type="password" autocomplete="off" placeholder="移除限制需填写管理密码"></label>
      <div data-for="outline"><button id="readOutline">重新读取文档目录</button><div id="outlineEditor"></div><details><summary>按文本批量填写</summary><label>每行：层级 | 页码 | 标题<textarea id="toolOutline" rows="6" spellcheck="false"></textarea></label><button id="importOutlineText">导入到目录草稿</button></details></div>
      <label data-for="export compress ocr scan sharpen flatten encrypt decrypt stamp watermark number" class="toolCheck"><input id="toolBatch" type="checkbox">批量处理全部已打开文档</label>
    </div><section id="toolPreviewSection"><label>预览页码 <input id="toolPreviewPage" type="number" min="1" value="1"><button id="refreshToolPreview">刷新</button></label><p class="toolHint">按原 PDF 方向预览。拖动框选区域；相同相对位置应用到指定页。</p><div id="toolCanvasWrap"><canvas id="toolCanvas"></canvas><div id="toolSelection"></div></div><div id="regionFields"><label>左 % <input id="regionLeft" type="number" min="0" max="100"></label><label>上 % <input id="regionTop" type="number" min="0" max="100"></label><label>右 % <input id="regionRight" type="number" min="0" max="100"></label><label>下 % <input id="regionBottom" type="number" min="0" max="100"></label></div><div data-for="text"><button id="readTextBlocks">读取本页原文块</button><select id="toolBlocks" aria-label="原文块"><option value="">选择原文区域</option></select></div></section></div>
    <p id="toolChangeSummary" class="toolHint"></p><footer class="toolsFooter"><div><progress id="jobProgress" max="1" value="0" hidden></progress><span id="toolProgress" role="status"></span></div><div class="spacer"></div><button id="retryTools" hidden>重试失败项</button><button id="cancelTools" hidden>取消任务</button><button id="applyToolDraft" data-icon="check">应用到当前文档 · 可撤销</button><button id="executeTool" class="primary" data-icon="drop">处理并导出副本</button></footer></div>`;
  document.body.append(dialog);
  if (api.rustOnly) $('toolOfficeLayout').querySelector('option[value="libreoffice"]')?.remove();
  function setBusy(value){busy=value;dialog.closedBy=value?'none':docked()?'closerequest':'any';onBusyChange();if(value)status('本地处理正在进行，完成后可保存。');}
  const regions=new Set(['text','redact','stamp','image','page-stamp','watermark','number','shape','annotation','form','crop']);
  // OCR uses the region picker only when "只识别框选区域" is ticked.
  const usesRegion=a=>regions.has(a)||(a==='ocr'&&$('toolOcrRegion')?.checked);
  const hints={
    export:'完全本地转换。DOCX 导出可编辑文字与图片；XLSX 识别表格；PPTX 为页面图像。复杂版式和公式不保证保真。',
    import:'Office、图片、文本、HTML、EPUB、XPS、CBZ、SVG 转 PDF。Office 文件默认用 LibreOffice 保留原版式，与直接打开的结果一致；也可以选择内容重排。',
    organize:'页码可重复或倒序，例如 3,1-2,2。合并按列表中选中的文档顺序追加；原文件保留。',
    compress:'清理未使用对象并压缩流、字体。可选图像降采样；无法变小时保留原始数据。',
    ocr:'本地中英文 OCR：保留原页面、矢量与批注，只补充透明的可搜索文字层。只有页码等少量文字的扫描页也会识别。需要重新生成更清晰的页面图像，请用“扫描件纠偏与背景清理”并勾选识别文字。',
    scan:'按 200 DPI 重新生成所选页面，可纠正 ±5° 文本页倾斜、清理浅色背景、手动旋转，并重新 OCR。原页面对象和批注将变为图像外观；照片、彩色图表请关闭背景清理。',
    sharpen:'增强整份 PDF 内嵌图像的边缘，保留文字、页面和批注；不恢复已丢失的细节。较强锐化可能带来光晕或噪点，建议先用标准档检查输出。',
    text:'删除框选区域内的原文字，再写入替换文本。不是 Word 式段落编辑；字体和布局可能变化。',
    redact:'永久删除所选区域内的文字、图像与相交图形；与区域相交的批注、表单和链接会被移除，其他批注保留；同时清理元数据、附件与脚本。导出或应用后请检查结果。',
    stamp:'在框选区域写入带边框的文字印章，不是证书数字签名。',
    image:'将本地图片作为印章写入框选区域，默认保持图片比例、在框内居中，不是证书数字签名。',
    'page-stamp':'将另一个已打开 PDF 的指定页面缩放到框选区域，作为矢量页面印章。',
    number:'使用 {page} 与 {total} 作为页码占位符，框选页眉或页脚区域。',
    watermark:'在所选页面的框选区域写入文字水印，可调整透明度。',
    shape:'在框选区域绘制图形；直线连接区域的左上与右下。',
    annotation:'对框选区域添加可被其他阅读器识别的标准 PDF 批注。',
    form:'在框选区域创建可填写的文本或复选框字段，字段名按页码区分。',
    crop:'设置页面的 CropBox：按框选区域、自动裁到内容，或移除全部裁剪；可只作用于奇数页或偶数页（如书籍的左右页）。区域外内容仍在文件中，删除敏感内容请用永久涂黑。',
    flatten:'将批注、可视签名和表单外观写入页面，不再作为可编辑批注或字段。',
    outline:'直接修改章节标题和页码。选择左侧把手可调整层级、绑定当前页或删除分支；拖动把手移动整个分支。自动识别结果可编辑，导出副本后生效。',
    encrypt:'使用 AES-256。打开密码可留空；管理密码必须填写且与打开密码不同。权限限制依赖阅读器遵守。',
    decrypt:'输入该 PDF 的管理密码后导出不加密副本；不会尝试破解密码。',
    compare:'导出逐页文字或图像差异 HTML。页差用于对齐不同封面页；图像比较按左上角对齐，字体抗锯齿与排版移动也会产生差异。',
  };
  let toolSession,asset,blocks=[],rect=[.15,.15,.75,.3],previewTask,previewTicket=0,busy=false,canceled=false,activeJob,failed=[],retryState;
  api.onJobProgress((id,data)=>{if(id!==activeJob)return;$('jobProgress').max=Math.max(1,data.total);$('jobProgress').value=data.done;$('toolProgress').textContent=`${data.label||'处理中'} · ${data.done} / ${data.total}`;});
  const action=()=>$('toolAction').value;
  async function snapshot(s){commit(s);return s.app.pdfDocument.annotationStorage.size?await s.app.pdfDocument.saveDocument():await s.app.pdfDocument.getData();}
  async function inspect(s=toolSession){return api.toolsJob(s.id,await snapshot(s),{action:'inspect',page:Number($('toolPreviewPage').value)||1,password:$('toolPassword').value});}
  function selection(){
    const box=$('toolSelection');Object.assign(box.style,{left:rect[0]*100+'%',top:rect[1]*100+'%',width:(rect[2]-rect[0])*100+'%',height:(rect[3]-rect[1])*100+'%'});
    ['regionLeft','regionTop','regionRight','regionBottom'].forEach((id,i)=>{$(id).value=Math.round(rect[i]*1000)/10;});
  }
  // Resize the selection to the picked picture's aspect ratio, contain-fitted
  // inside the current box on the actual first-page geometry, centered.
  async function fitRectToAsset(){
    if(action()!=='image'||!asset?.width||!asset?.height||!toolSession)return;
    const viewport=(await toolSession.app.pdfDocument.getPage(1)).getViewport({scale:1});
    const [x0,y0,x1,y1]=rect,boxW=(x1-x0)*viewport.width,boxH=(y1-y0)*viewport.height,ratio=asset.width/asset.height;
    let w=boxW,h=boxH;if(boxW/boxH>ratio)w=boxH*ratio;else h=boxW/ratio;
    const cx=(x0+x1)/2,cy=(y0+y1)/2;
    rect=[Math.max(0,cx-w/2/viewport.width),Math.max(0,cy-h/2/viewport.height),Math.min(1,cx+w/2/viewport.width),Math.min(1,cy+h/2/viewport.height)];
    selection();updateSummary();
  }
  async function preview(){
    if(!usesRegion(action())||!toolSession)return;
    const myTicket=++previewTicket;previewTask?.cancel();
    const pageNumber=Math.max(1,Math.min(toolSession.app.pagesCount,Number($('toolPreviewPage').value)||1));$('toolPreviewPage').value=pageNumber;
    const page=await toolSession.app.pdfDocument.getPage(pageNumber);if(myTicket!==previewTicket)return;
    const original=page.getViewport({scale:1}),maxWidth=docked()?Math.max(200,dialog.clientWidth-56):500;const viewport=page.getViewport({scale:Math.min(maxWidth/original.width,(docked()?420:340)/original.height)});
    const canvas=$('toolCanvas');canvas.width=viewport.width;canvas.height=viewport.height;$('toolCanvasWrap').style.width=viewport.width+'px';
    previewTask=page.render({canvasContext:canvas.getContext('2d'),viewport});
    try{await previewTask.promise;}catch(e){if(e.name!=='RenderingCancelledException')throw e;}
    selection();drawHits();
  }
  const outlineEditor=createOutlineEditor({container:$('outlineEditor'),currentPage:()=>toolSession.app.pdfViewer.currentPageNumber,pageCount:()=>toolSession.app.pagesCount,guard,generate:async()=>{const r=await api.toolsJob(toolSession.id,await snapshot(toolSession),{action:'inspect',headings:true,password:$('toolPassword').value});return r.data.headings;}});
  async function populateOutline(){const result=await inspect();outlineEditor.set(result.data.toc);$('toolOutline').value=result.data.toc.map(([level,title,page])=>`${level} | ${page} | ${title}`).join('\n');}
  // ——— Redaction by content (0.14): hits from the backend, confirmed one by one ———
  let redactHits=[];
  const chosenHits=()=>redactHits.filter(h=>h.checked);
  function drawHits(){
    const wrap=$('toolCanvasWrap');wrap.querySelectorAll('.toolHit').forEach(e=>e.remove());$('toolSelection').hidden=action()==='redact'&&chosenHits().length>0;
    if(action()!=='redact')return;const page=Number($('toolPreviewPage').value)||1;
    for(const h of chosenHits())if(h.page===page)for(const [x0,y0,x1,y1]of h.rects){const d=document.createElement('div');d.className='toolHit';Object.assign(d.style,{left:x0*100+'%',top:y0*100+'%',width:(x1-x0)*100+'%',height:(y1-y0)*100+'%'});wrap.append(d);}
  }
  function renderHits(note){
    const list=$('redactHits');list.replaceChildren();
    if(!redactHits.length){if(note){const p=document.createElement('p');p.className='toolHint';p.textContent=note;list.append(p);}drawHits();updateSummary();return;}
    const head=document.createElement('label');head.className='redactHitsHead';const all=document.createElement('input');all.type='checkbox';all.checked=redactHits.every(h=>h.checked);all.onchange=()=>{for(const h of redactHits)h.checked=all.checked;renderHits(note);};head.append(all,' 全选 · 共 '+redactHits.length+' 处，已选 '+chosenHits().length+' 处');list.append(head);
    redactHits.forEach(h=>{const row=document.createElement('label');row.className='redactHit';const box=document.createElement('input');box.type='checkbox';box.checked=h.checked;box.onchange=()=>{h.checked=box.checked;renderHits(note);};const where=document.createElement('button');where.type='button';where.textContent='第 '+h.page+' 页';where.onclick=e=>{e.preventDefault();$('toolPreviewPage').value=h.page;guard(preview);};const text=document.createElement('span');text.textContent=h.text;row.append(box,where,text);list.append(row);});
    drawHits();updateSummary();
  }
  async function findRedactions(){
    if(!toolSession)throw new Error('请先打开 PDF。');
    const terms=$('redactTerms').value.split('\n').map(t=>t.trim()).filter(Boolean),presets=[...dialog.querySelectorAll('.redactPresets input:checked')].map(i=>i.value),patterns=$('redactPattern').value.trim()?[$('redactPattern').value.trim()]:[];
    const result=await api.toolsJob(toolSession.id,await snapshot(toolSession),{action:'redact-find',pages:$('toolPages').value,terms,presets,patterns,caseSensitive:$('redactCase').checked,password:$('toolPassword').value});
    redactHits=result.data.hits.map(h=>({...h,checked:true}));
    renderHits(result.data.truncated?'结果过多，只显示前 2000 处；请缩小页码范围或查找条件。':'没有找到匹配的内容。');
    if(redactHits.length){$('toolPreviewPage').value=redactHits[0].page;await preview();}
  }
  $('redactFind').onclick=()=>guard(findRedactions);
  $('stampPreset').onchange=()=>{const [text,tint]=($('stampPreset').value||'').split('|');if(!text)return;$('toolText').value=text;$('toolColor').value=tint;updateSummary();};
  $('toolCropMode').onchange=()=>{$('toolCropMargin').disabled=$('toolCropMode').value!=='auto';$('toolSelection').hidden=$('toolCropMode').value!=='region';};
  dialog.querySelector('.stampVarButtons').onclick=e=>{const v=e.target.closest('button')?.dataset.var;if(!v)return;const t=$('toolText'),at=t.selectionStart??t.value.length;t.setRangeText(v,at,t.selectionEnd??at,'end');t.focus();updateSummary();};
  $('toolCompressProfile').onchange=()=>{const on=!!$('toolCompressProfile').value;for(const id of ['toolLossy','toolDpi','toolQuality'])$(id).disabled=on;};
  $('redactClear').onclick=()=>{redactHits=[];renderHits();};
  $('toolOpenPages').onclick=()=>guard(async()=>{const s=toolSession;if(!s)throw new Error('请先打开 PDF。');dialog.close();openPages(s);});
  // Fields that only some export formats use (data-formats) are hidden for the others, e.g. the image
  // DPI does nothing for Word, Excel, SVG, text or HTML.
  function syncFormatFields(){if(action()!=='export')return;for(const element of dialog.querySelectorAll('[data-formats]'))element.hidden=!element.dataset.formats.split(' ').includes($('toolFormat').value);}
  $('toolOcrRegion').addEventListener('change',()=>guard(async()=>{const on=usesRegion(action());$('toolPreviewSection').hidden=!on;if(on){$('toolPreviewPage').value=String(toolSession?.app.pdfViewer.currentPageNumber||1);await preview();}updateSummary();}));
  $('toolFormat').addEventListener('change',()=>{syncFormatFields();updateSummary();});
  async function changed(){
    const a=action();$('toolHint').textContent=hints[a];$('applyToolDraft').hidden=!['organize','outline','text','stamp','image','watermark','shape','annotation','redact','number','crop','sharpen'].includes(a);
    showDetail(a);
    for(const element of dialog.querySelectorAll('[data-for]'))element.hidden=!element.dataset.for.split(' ').includes(a);
    syncFormatFields();
    $('toolPreviewSection').hidden=!usesRegion(a);$('executeTool').disabled=a!=='import'&&!toolSession;
    $('toolPages').value=usesRegion(a)?String(toolSession?.app.pdfViewer.currentPageNumber||1):'';
    if(a==='number')$('toolText').value='{page} / {total}';else if(a==='stamp')$('toolText').value='已审核';else if(a==='watermark')$('toolText').value='水印';else if(a==='form')$('toolText').value='字段';else $('toolText').value='';
    if(a==='number')rect=[.4,.92,.65,.98];else if(a==='watermark')rect=[.2,.4,.8,.55];else rect=[.15,.15,.75,.3];
    $('toolOther').replaceChildren();for(const s of sessions.values())if(s!==toolSession&&s.loaded){const o=document.createElement('option');o.value=s.id;o.textContent=s.name;$('toolOther').append(o);}
    if(a==='outline'&&toolSession)await populateOutline();
    if(['stamp','image'].includes(a))await refreshStamps();
    if(a==='image')await fitRectToAsset();
    if(usesRegion(a))await preview();updateSummary();
  }
  // ——— Tool center (0.21): the home grid, pins, recent tools, docking ———
  // Pins, recent tools and the docking choice are per-machine conveniences kept in localStorage.
  const stored=(key,fallback)=>{try{const v=JSON.parse(localStorage.getItem(key));return v??fallback;}catch{return fallback;}};
  const store=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{}};
  let recent=validIds(stored('qingye.tools.recent',[])),pins=validIds(stored('qingye.tools.pinned',[])),view='home',activeTool=null;
  const dockPreferred=()=>stored('qingye.tools.docked',true)!==false;
  function docked(){return dialog.classList.contains('docked');}
  function remember(id){recent=pushRecent(recent,id);store('qingye.tools.recent',recent);}
  function setPins(next){pins=next;store('qingye.tools.pinned',pins);onPinsChange(pins);if(dialog.open)syncPin();if(view==='home'&&dialog.open)renderHome();}
  function pin(id){if(!pins.includes(id)&&pins.length>=MAX_PINNED)throw new Error(`最多固定 ${MAX_PINNED} 个工具，请先取消一个。`);setPins(togglePin(pins,id));}
  function syncPin(){const b=$('toolPin');b.hidden=view!=='detail'||!activeTool;if(b.hidden)return;const on=pins.includes(activeTool);b.setAttribute('aria-pressed',String(on));b.textContent=on?'已固定到工具栏':'固定到工具栏';}
  function syncDock(){const b=$('toolDock'),on=dockPreferred();b.hidden=!toolSession;b.setAttribute('aria-pressed',String(on));b.title=on?'改为居中的窗口':'停靠在窗口右侧';b.setAttribute('aria-label',b.title);}
  function card(t){
    const box=document.createElement('div');box.className='toolCard';
    const main=document.createElement('button');main.type='button';main.className='toolCardMain';main.dataset.icon=t.icon;main.dataset.toolId=t.id;
    const name=document.createElement('strong');name.textContent=t.label;const desc=document.createElement('small');desc.textContent=t.desc;main.append(name,desc);
    main.disabled=needsPdf(t)&&!toolSession;if(main.disabled)main.title='请先打开 PDF';
    main.onclick=()=>guard(()=>launch(t.id));
    const on=pins.includes(t.id),star=document.createElement('button');star.type='button';star.className='toolCardPin iconOnly';star.dataset.icon='bookmark';star.setAttribute('aria-pressed',String(on));
    star.title=on?'取消固定':'固定到工具栏';star.setAttribute('aria-label',(on?'取消固定 ':'固定到工具栏 ')+t.label);star.onclick=()=>guard(()=>pin(t.id));
    box.append(main,star);return box;
  }
  function renderHome(){
    const query=$('toolSearch').value.trim(),groups=$('toolGroups');groups.replaceChildren();
    const recentTools=recent.map(tool).filter(Boolean);$('toolRecentBox').hidden=!!query||!recentTools.length;
    $('toolRecent').replaceChildren(...recentTools.slice(0,4).map(card));
    const section=(title,list)=>{if(!list.length)return;const g=document.createElement('section');g.className='toolGroup';const h=document.createElement('h3');h.textContent=title;g.append(h,...list.map(card));groups.append(g);};
    if(query){const found=searchTools(query);if(found.length)section('搜索结果',found);else{const p=document.createElement('p');p.className='toolHint';p.textContent='没有找到匹配的工具。';groups.append(p);}return;}
    for(const [id,label]of TOOL_GROUPS)section(label,TOOLS.filter(t=>t.group===id&&!t.hidden));
  }
  $('toolSearch').addEventListener('input',renderHome);
  $('toolSearch').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();dialog.querySelector('#toolGroups .toolCardMain:not(:disabled)')?.click();}});
  function showHome(){
    view='home';activeTool=null;$('toolHome').hidden=false;$('toolDetail').hidden=true;$('toolBack').hidden=true;
    $('toolsTitle').textContent='工具';syncPin();renderHome();
  }
  function showDetail(a){
    view='detail';$('toolHome').hidden=true;$('toolDetail').hidden=false;$('toolBack').hidden=false;
    if(!activeTool||tool(activeTool)?.action!==a)activeTool=toolForAction(a)?.id||null;
    $('toolsTitle').textContent=tool(activeTool)?.label||$('toolAction').selectedOptions[0]?.textContent||'工具';syncPin();
  }
  // Docked (default when a PDF is open): a non-modal panel on the right, so the page stays visible.
  function present(){
    const dock=!!toolSession&&dockPreferred();
    if(dialog.open&&docked()!==dock)dialog.close();
    dialog.classList.toggle('docked',dock);document.body.classList.toggle('toolsDocked',dock);
    dialog.closedBy=busy?'none':dock?'closerequest':'any';
    if(!dialog.open){if(dock)dialog.show();else dialog.showModal();}
    syncDock();
  }
  // close fires after a later present() may have shown the panel again; keep the class then.
  dialog.addEventListener('close',()=>{if(!dialog.open)document.body.classList.remove('toolsDocked');});
  dialog.addEventListener('keydown',e=>{if(e.key==='Escape'&&docked()&&!busy&&!e.defaultPrevented&&!e.target.closest('select,[role=listbox]')){e.preventDefault();close();}});
  async function open(next,{toolId}={}){
    if(busy)return;toolSession=current()?.loaded?current():null;
    $('toolDocument').textContent=toolSession?.name||'请先打开 PDF，或选择文件转换为 PDF';
    $('toolProgress').textContent='';$('toolBatch').checked=false;failed=[];retryState=null;$('retryTools').hidden=true;
    $('toolPreviewPage').value=toolSession?.app.pdfViewer.currentPageNumber||1;
    $('toolPassword').value='';$('toolUserPassword').value='';$('toolOwnerPassword').value='';
    if(next===undefined){$('toolSearch').value='';present();showHome();$('toolSearch').focus();return;}
    const action=toolSession?next:'import',entry=tool(toolId)?.action===action?tool(toolId):toolForAction(action);
    activeTool=entry?.id||null;$('toolAction').value=action;present();await changed();
    if(entry?.preset?.format){$('toolFormat').value=entry.preset.format;syncFormatFields();updateSummary();}
    if(entry)remember(entry.id);
  }
  // Every entry of the tool table: toolbox actions open their form, the others run directly.
  async function launch(id){
    const t=tool(id);if(!t)return;
    if(!t.run)return open(t.action,{toolId:id});
    const s=current()?.loaded?current():null;if(t.run!=='converter'&&!s)throw new Error('请先打开 PDF。');
    if(busy&&t.run!=='converter')throw new Error('本地处理正在进行，请等待完成。');
    remember(id);if(dialog.open&&!busy)dialog.close();
    if(t.run==='pages')return openPages(s);
    if(t.run==='converter')return openConverter();
    if(t.run==='compare')return compareSideBySide(s);
  }
  async function compareSideBySide(s=current()){
    if(!s?.loaded)throw new Error('请先打开 PDF。');
    const other=[...sessions.values()].find(x=>x!==s&&x.loaded);if(!other)throw new Error('请先打开另一个 PDF 文档。');
    if(dialog.open&&!busy)dialog.close();return compare(s.id,other.id);
  }
  async function newWindow(s=current()){if(!s?.loaded)throw new Error('请先打开 PDF。');if(s.dirty)throw new Error('请先保存当前批注，再在新窗口中打开。');await api.newWindow(s.id);}
  // A docked panel follows the active tab; a running job keeps its document.
  function sync(){
    if(!dialog.open||busy||!docked())return;const c=current();if(c&&!c.loaded)return;// a document still opening syncs again once loaded
    const s=c||null;if(s===toolSession)return;
    if(!s){dialog.close();return;}
    toolSession=s;$('toolDocument').textContent=s.name;$('toolPreviewPage').value=s.app.pdfViewer.currentPageNumber||1;
    if(view==='detail')guard(changed);else renderHome();
  }
  $('toolBack').onclick=()=>{if(!busy)showHome();};
  $('toolPin').onclick=()=>guard(()=>{if(activeTool)pin(activeTool);});
  $('toolDock').onclick=()=>guard(async()=>{if(busy)return;store('qingye.tools.docked',!dockPreferred());const keep=view;present();if(keep==='detail')await changed();else showHome();});
  function request(){
    const a=action();
    const r={action:a,pages:$('toolPages').value,password:$('toolPassword').value,rect:[...rect],format:$('toolFormat').value,officeLayout:$('toolOfficeLayout').value,dpi:Number($('toolDpi').value),mode:$('toolPageMode').value,angle:Number($('toolAngle').value),position:Number($('toolPosition').value),lossy:$('toolLossy').checked,quality:Number($('toolQuality').value),force:$('toolForceOcr').checked,...(a==='ocr'&&$('toolOcrRegion').checked?{region:[...rect],pages:String(Math.max(1,Number($('toolPreviewPage').value)||1))}:{}),text:$('toolText').value,size:Number($('toolSize').value),color:$('toolColor').value,opacity:Number($('toolOpacity').value),shape:$('toolShape').value,fill:$('toolFill').checked,annotation:$('toolAnnotation').value,fieldType:$('toolFieldType').value,userPassword:$('toolUserPassword').value,ownerPassword:$('toolOwnerPassword').value,print:$('toolAllowPrint').checked,copy:$('toolAllowCopy').checked,edit:$('toolAllowEdit').checked,assetToken:asset?.token,keepRatio:$('toolKeepRatio').checked};
    if(a==='page-stamp')r.stampPage=Number($('toolStampPage').value);
    if(a==='scan')Object.assign(r,{angle:Number($('scanAngle').value),deskew:$('scanDeskew').checked,clean:$('scanClean').checked,gray:$('scanGray').checked,recognize:$('scanRecognize').checked});
    if(a==='sharpen')Object.assign(r,{pages:'',strength:$('toolSharpen').value});
    if(a==='compare')Object.assign(r,{visual:$('compareVisual').checked,offset:Number($('toolCompareOffset').value)});
    if(a==='outline')r.toc=outlineEditor.get();
    if(['stamp','image','page-stamp','watermark','number','shape','crop'].includes(a))r.subset=$('toolSubset').value;
    if(a==='crop')Object.assign(r,{cropMode:$('toolCropMode').value,margin:Number($('toolCropMargin').value)||0});
    if(['stamp','watermark','number'].includes(a))Object.assign(r,{fileName:toolSession?.name||'',batesPrefix:$('batesPrefix').value,batesStart:Number($('batesStart').value)||0,batesDigits:Number($('batesDigits').value)||6,batesSuffix:$('batesSuffix').value});
    if(a==='compress'&&$('toolCompressProfile').value)r.profile=$('toolCompressProfile').value;
    if(a==='redact'){r.fill=$('redactFill').value;if(chosenHits().length)r.marks=chosenHits().map(h=>({page:h.page,rects:h.rects}));}
    return r;
  }
  // One text node per fixed phrase, so the interface language can translate each; values stay as typed.
  function updateSummary(){try{const r=request(),part=(text,value)=>{const n=document.createElement('span');n.textContent=text;if(value)n.translate=false;return n;};
    $('toolChangeSummary').replaceChildren(part('操作摘要：'),part($('toolAction').selectedOptions[0].textContent),part(' · 页码：'),r.pages?part(r.pages,true):part('全部'),
      ...(r.text?[part(' · 文字：'),part(r.text.slice(0,70),true)]:[]),...(r.toc?[part(' · '+r.toc.length+' ',true),part('个章节')]:[]),part('。处理并导出副本不会覆盖源文件。'));}catch{}}
  dialog.addEventListener('input',updateSummary);dialog.addEventListener('change',updateSummary);
  // A job captures everything it needs from the dialog when it is started, so it can wait in the
  // task center queue (0.20) while another job runs and the dialog shows something else.
  let lastOutput='',lastOpened=[],lastResult=null;
  // Synchronous unless a batch folder must be picked, so a single job marks the toolbox busy at once.
  function prepare(retry=false){
    const r=retry?retryState.request:request();if(r.action!=='import'&&!toolSession)throw new Error('请先打开 PDF。');
    if(['image','import'].includes(r.action)&&!asset)throw new Error('请先选择文件。');
    const selected=Array.from($('toolOther').selectedOptions).map(o=>sessions.get(o.value)).filter(Boolean);
    if(['compare','page-stamp'].includes(r.action)&&selected.length!==1)throw new Error('此操作需要选择一个其他文档。');
    if(r.action==='organize'&&r.mode==='merge'&&!selected.length)throw new Error('请选择至少一个待合并文档。');
    const batch=$('toolBatch').checked&&!$('toolBatch').closest('[data-for]').hidden;
    const targets=retry?failed.map(id=>sessions.get(id)).filter(s=>s?.loaded):batch?[...sessions.values()].filter(s=>s.loaded):[toolSession];
    const job={r,selected,batch,token:retry?retryState.token:null,targets,retry,asset,label:$('toolAction').selectedOptions[0]?.textContent||r.action};
    if(!batch||retry)return job;
    return api.batchFolder().then(token=>token?{...job,token}:null);
  }
  async function execute(retry=false){
    let job=prepare(retry);if(job instanceof Promise)job=await job;if(!job)return;
    if(busy&&taskCenter){const doc=job.targets.map(s=>s?.name||job.asset?.name).filter(Boolean).join('、');taskCenter.enqueue({label:job.label,doc,run:async()=>{while(busy)await new Promise(r=>setTimeout(r,150));await run(job);}});$('toolProgress').textContent='已加入任务队列，可在状态栏的“任务”中查看。';return;}
    if(busy)return;
    await run(job);
  }
  async function run({r,selected,batch,token,targets,retry,asset:jobAsset,label}){
    setBusy(true);dialog.classList.add('toolBusy');$('executeTool').disabled=true;$('closeTools').disabled=true;
    canceled=false;$('cancelTools').hidden=false;$('jobProgress').hidden=false;$('retryTools').hidden=true;
    failed=[];retryState={request:r,token};
    const task=taskCenter?.begin({label,doc:targets.map(s=>s?.name||jobAsset?.name).filter(Boolean).join('、'),cancel:()=>{canceled=true;if(activeJob)return api.cancelJob(activeJob);}});
    try{
      const reports=[];
      for(let n=0;n<targets.length;n++){
        if(canceled)break;
        const s=targets[n];$('toolProgress').textContent=`正在处理 ${n+1} / ${targets.length}：${s?.name||jobAsset.name}`;
        activeJob=crypto.randomUUID();const job={...r,batchToken:token,jobId:activeJob};if(task){task.jobId=activeJob;task.progress(n,targets.length,`正在处理 ${n+1} / ${targets.length}：${s?.name||jobAsset.name}`);}
        if((r.action==='organize'&&r.mode==='merge')||['compare','page-stamp'].includes(r.action)){job.mergeInputs=[];for(const other of selected)job.mergeInputs.push({id:other.id,bytes:await snapshot(other)});}
        let result;try{result=await api.toolsJob(s?.id,s?await snapshot(s):null,job);}catch(error){if(canceled)break;if(!batch&&!retry){task?.fail(error);throw error;}failed.push(s.id);reports.push(`${s.name}：失败 · ${userError(error)}`);task?.item(`${s.name}：失败 · ${userError(error)}`,false);continue;}
        if(result.canceled){$('toolProgress').textContent='已取消导出';task?.cancelled();return;}
        if(result.unchanged){reports.push(result.note);task?.item(`${s?.name||jobAsset?.name}：未改变 · ${result.note||''}`);continue;}
        if(result.opened?.length)await addDocuments(result.opened);
        reports.push(result.path||'已生成结果');if(result.note)reports.push(result.note);
        task?.item(`${s?.name||jobAsset?.name}：${result.path||'已生成结果'}${result.note?' · '+result.note:''}`);if(task&&result.path)lastOutput=result.path;if(task)lastResult=result;if(task&&result.opened?.length)lastOpened=result.opened;
      }
      $('toolProgress').textContent=(canceled?'已取消任务；已输出的副本保留。\n':'')+reports.join('\n');status(canceled?'任务已取消':failed.length?'部分任务失败，可重试':'本地处理完成');
      const done=targets.length-failed.length,again=failed.slice(),state={request:r,token};
      task?.finish({canceled,failed:failed.length,path:lastOutput,opened:lastOpened,note:reports.at(-1)||'',summary:targets.length>1?`已处理 ${done} 个文件`+(failed.length?` · 失败 ${failed.length} 个`:''):taskSummary(lastResult),retry:failed.length?()=>{failed=again;retryState=state;return execute(true);}:null});lastOutput='';lastOpened=[];lastResult=null;
      $('toolPassword').value='';$('toolUserPassword').value='';$('toolOwnerPassword').value='';
    }finally{setBusy(false);activeJob=null;dialog.classList.remove('toolBusy');$('executeTool').disabled=false;$('closeTools').disabled=false;$('cancelTools').hidden=true;$('jobProgress').hidden=true;$('retryTools').hidden=!failed.length;}
  }
  $('applyToolDraft').onclick=()=>guard(async()=>{if(busy||!toolSession)return;const r=request();if(r.action==='organize'&&r.mode==='merge'){r.mergeInputs=[];for(const option of $('toolOther').selectedOptions){const other=sessions.get(option.value);r.mergeInputs.push({id:other.id,bytes:await snapshot(other)});}}setBusy(true);$('applyToolDraft').disabled=true;try{await applyEdit(toolSession,r,$('toolAction').selectedOptions[0].textContent+' · '+(r.pages||'全部页')+(r.action==='outline'?' · '+r.toc.length+' 个章节':''));dialog.close();}finally{setBusy(false);$('applyToolDraft').disabled=false;}});
  const close=()=>{if(!busy)dialog.close();};
  $('toolAction').onchange=()=>guard(changed);
  $('executeTool').onclick=()=>guard(execute);$('closeTools').onclick=close;dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
  $('cancelTools').onclick=()=>{canceled=true;if(activeJob)api.cancelJob(activeJob).catch(console.warn);$('toolProgress').textContent='正在取消…';};$('retryTools').onclick=()=>guard(()=>execute(true));
  $('pickToolAsset').onclick=()=>guard(async()=>{const picked=await api.pickAsset(action()==='import'?'import':'image');if(picked){asset=picked;$('toolAssetName').textContent=picked.name;if(action()==='image')await fitRectToAsset();}});
  async function refreshStamps(){const list=await api.stampLibrary('list');$('stampLibrary').replaceChildren();const empty=document.createElement('option');empty.value='';empty.textContent='选择已保存印章';$('stampLibrary').append(empty);for(const stamp of list){const o=document.createElement('option');o.value=stamp.id;o.textContent=stamp.name;$('stampLibrary').append(o);}}
  $('saveStamp').onclick=()=>guard(async()=>{const r=request();await api.stampLibrary('add',{...r,kind:action()==='image'?'image':'stamp',name:action()==='image'?asset?.name:r.text.slice(0,30)||'文字印章',width:asset?.width,height:asset?.height});await refreshStamps();$('toolProgress').textContent='已保存到本机印章库';});
  $('removeStamp').onclick=()=>guard(async()=>{if(!$('stampLibrary').value)return;await api.stampLibrary('remove',$('stampLibrary').value);await refreshStamps();});
  $('stampLibrary').onchange=()=>guard(async()=>{if(!$('stampLibrary').value)return;const stamp=await api.stampLibrary('load',$('stampLibrary').value);$('toolAction').value=stamp.kind;await changed();if(stamp.asset){asset=stamp.asset;$('toolAssetName').textContent=asset.name;await fitRectToAsset();}else for(const [key,id]of [['text','toolText'],['size','toolSize'],['color','toolColor'],['opacity','toolOpacity']])$(id).value=stamp.settings[key];});
  $('dateStamp').onclick=()=>guard(async()=>{$('toolAction').value='stamp';await changed();const now=new Date();$('toolText').value=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;});
  $('readOutline').onclick=()=>guard(populateOutline);$('importOutlineText').onclick=()=>guard(()=>{outlineEditor.set($('toolOutline').value.split('\n').filter(x=>x.trim()).map(line=>{const [level,page,...title]=line.split('|');if(!title.length)throw new Error('目录格式：层级 | 页码 | 标题');return[Number(level.trim()),title.join('|').trim(),Number(page.trim())];}));});
  $('refreshToolPreview').onclick=()=>guard(preview);$('toolPreviewPage').onchange=()=>guard(preview);
  $('readTextBlocks').onclick=()=>guard(async()=>{const result=await inspect();blocks=result.data.blocks;$('toolBlocks').replaceChildren();const empty=document.createElement('option');empty.value='';empty.textContent='选择原文区域';$('toolBlocks').append(empty);blocks.forEach((b,i)=>{const o=document.createElement('option');o.value=i;o.textContent=b.text.replace(/\s+/g,' ').slice(0,80);$('toolBlocks').append(o);});});
  $('toolBlocks').onchange=()=>{if($('toolBlocks').value==='')return;const b=blocks[Number($('toolBlocks').value)];rect=b.rect.map(x=>Math.max(0,Math.min(1,x)));$('toolText').value=b.text;selection();};
  for(const id of ['regionLeft','regionTop','regionRight','regionBottom'])$(id).onchange=()=>{rect=['regionLeft','regionTop','regionRight','regionBottom'].map(id=>Number($(id).value)/100);selection();};
  const wrap=$('toolCanvasWrap');let start;
  const point=e=>{const box=wrap.getBoundingClientRect();return[Math.max(0,Math.min(1,(e.clientX-box.left)/box.width)),Math.max(0,Math.min(1,(e.clientY-box.top)/box.height))];};
  wrap.onpointerdown=e=>{start=point(e);wrap.setPointerCapture(e.pointerId);e.preventDefault();};
  wrap.onpointermove=e=>{if(!start)return;const end=point(e);rect=[Math.min(start[0],end[0]),Math.min(start[1],end[1]),Math.max(start[0],end[0]),Math.max(start[1],end[1])];selection();};
  wrap.onpointerup=()=>{start=null;};wrap.onpointercancel=()=>{start=null;};
  return {open,launch,execute,snapshot,outlineEditor,sync,compareSideBySide,newWindow,pin,pins:()=>pins.slice(),recent:()=>recent.slice(),common:()=>pins.length?pins.slice():DEFAULT_COMMON.slice(),isOpen:()=>dialog.open,close,isBusy:()=>busy};
}

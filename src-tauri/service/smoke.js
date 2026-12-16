(async () => {
  const log = (message) => window.__TAURI_INTERNALS__.invoke('report', { message });
  const wait = async (test) => {
    for (let i = 0; i < 200; i++) {
      if (test()) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error('timeout ' + test + ' ' + document.body.innerText.slice(-260));
  };
  try {
    await log('smoke: renderer ready');
    await wait(() => window.qingye);
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    await wait(() => [...qingye.sessions.values()].some((s) => s.name === '打开测试.md'));
    await log('smoke: file argument');
    const info = await desktop.converterInfo();
    if (!info.rustOnly || !info.nativeInputs.includes('pptx')) throw Error('Missing Rust');
    const paste = await desktop.mdPasteHtml('<p><b>青页</b></p>', '');
    if (!paste.includes('青页')) throw Error('Clipboard');
    await log('smoke: Rust and HTML paste');
    const [doc] = await desktop.example();
    if (!(doc.bytes instanceof Uint8Array)) throw Error('Invalid bytes');
    const inspected = await desktop.toolsJob(doc.id, doc.bytes, { action: 'inspect' });
    await log('smoke: PDF backend ' + inspected.data.pages);

    const timer = setTimeout(() => {
      const frame = document.querySelector('.viewerPanel iframe');
      const viewer = frame?.contentWindow?.PDFViewerApplication;
      log('smoke: PDF load pending ' + JSON.stringify({
        browser: navigator.userAgent, state: frame?.contentDocument?.readyState,
        initialized: viewer?.initialized, pages: viewer?.pdfDocument?.numPages,
        dom: frame?.contentDocument?.body?.innerText?.slice(-180),
      }));
    }, 12000);
    try {
      await qingye.addDocuments([doc]);
    } finally {
      clearTimeout(timer);
    }
    await wait(
      () =>
        document.querySelector('.viewerPanel iframe')?.contentDocument?.querySelector('.page canvas')?.width >
        0,
    );
    await log('smoke: PDF canvas');
    const session = qingye.sessions.get(doc.id);
    await qingye.applyEdit(session, { action: 'organize', mode: 'delete', pages: '2' }, '删除第 2 页');
    if (session.app.pagesCount !== inspected.data.pages - 1) throw Error('page delete');
    const saved = await desktop.save(doc.id, await qingye.tools.snapshot(session), true, false);
    if (!saved?.path) throw Error('PDF save');
    await log('smoke: PDF save');
    await qingye.historyStep();
    if (session.app.pagesCount !== inspected.data.pages) throw Error('undo');
    await log('smoke: PDF edit and undo');
    const md = await desktop.markdownExample();
    await qingye.addDocuments(Array.isArray(md) ? md : [md]);
    await wait(() => [...document.querySelectorAll('.mdPanel')].some((p) => p.innerText.length > 50));
    await log('smoke: Markdown');
    const id = (Array.isArray(md) ? md[0] : md).id;
    const { buildExport } = await import(new URL('markdown/export.mjs', location.href).href);
    const { html } = await buildExport('pdf', { text: '# 青页测试\n\n中文正文', name: 'sample.md' });
    await desktop.saveMarkdown(id, '# 青页测试\n\n中文正文', true);
    await log('smoke: Markdown save');
    await desktop.mdPandocExport(id, 'docx', '# 青页测试', '', { toc: true });
    await log('smoke: Word export');
    const [converted] = await desktop.open();
    if (!converted?.converted || new TextDecoder().decode(converted.bytes.slice(0, 5)) !== '%PDF-')
      throw Error('Office open');
    await log('smoke: Office open');
    await desktop.mdExportPdf(id, html, { pageNumbers: true });
    await log('smoke: PDF export');
    await desktop.mdExportImage(id, html, { width: 800 });
    await log('smoke: PNG export');
    const [longDoc] = await desktop.newMarkdown();
    const rows = Array.from({length:150}, (_, i) => '中文正文 Line ' + String(i).padStart(3, '0') + ' END');
    const longExport = await buildExport('pdf',{text:rows.join('\n\n'),name:'long.md'});
    await desktop.mdExportPdf(longDoc.id,longExport.html,{pageNumbers:true});
    await log('smoke: long PDF');
    document.getElementById('convertButton').click();
    await wait(() => document.getElementById('convertTo').options.length >= 20);
    await log('smoke: PASS');
  } catch (e) {
    await log('smoke: FAIL ' + e.message + ' ' + e.stack);
  }
})();

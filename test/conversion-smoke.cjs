const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
exports.run = async ({ window, app, dialog, diagnostics, output }) => {
  await fs.mkdir(output, { recursive: true }); const run = source => window.webContents.executeJavaScript(source, true), pause = ms => new Promise(r => setTimeout(r, ms));
  const until = async source => { for (let n = 0; n < 160; n++) { if (await run(source)) return; await pause(100); } throw new Error('Conversion UI timed out: ' + source); };
  const oldOpen = dialog.showOpenDialog, oldSave = dialog.showSaveDialog;
  const input = path.join(output, '中文文档.md'); await fs.writeFile(input, '# 青页转换测试\n\n中文段落、**bold** 和公式 $\\frac{a}{b}$.\n\n- 项目一\n- 项目二\n');
  const info = await run('desktop.converterInfo()'); if (!info.rustOnly) { assert.equal(info.bundled, true); assert.equal(info.version, 'pandoc 3.12'); assert.equal(info.readers.length, 51); assert.equal(info.writers.filter(f => !f.startsWith('rust-')).length, 76); } else { assert.ok(info.rust);assert.ok(info.writers.every(w => w.startsWith('rust-'))); }
  const rust = info.rust ? ['rust-pdf','rust-html','rust-docx'] : [];
  if (info.rust) for (const f of [...rust,'rust-md']) assert.ok(info.writers.includes(f));
  const report = { version: app.getVersion(), engine: info.version, rustOnly:!!info.rustOnly, readers: info.rustOnly ? info.nativeInputs.length : info.readers.length, writers: info.writers.length, exports: {} };
  try {
    await run('document.getElementById("convertButton").click()'); await until('document.getElementById("convertTo").options.length === ' + (info.writers.length + (info.rustOnly ? 0 : 3)));
    assert.equal(await run('document.getElementById("converterDialog").open'), true); assert.equal(await run('document.getElementById("convertFrom").options.length'), info.rustOnly ? 1 : 52);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
    await run('document.getElementById("convertPickInputs").click()'); await until('document.querySelectorAll("#convertFiles li").length === 1');
    await pause(700); await fs.writeFile(path.join(output, 'conversion-center.png'), (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
    const formats = info.rustOnly ? [...rust,'rust-epub','rust-odt','rust-pptx','rust-academic'] : [...rust, 'docx', 'odt', 'epub3', 'html5', 'pdf-chromium', 'chunkedhtml'];
    for (const format of formats) {
      const ext = { 'rust-academic':'docx','rust-epub':'epub','rust-odt':'odt','rust-pptx':'pptx','rust-docx':'docx','rust-pdf':'pdf','rust-html':'html',epub3: 'epub', html5: 'html', 'pdf-chromium': 'pdf', chunkedhtml: 'zip' }[format] || format, target = path.join(output, 'converted-' + format + '.' + ext);
      await run(`(() => { const el = document.getElementById('convertTo'); el.value = ${JSON.stringify(format)}; el.dispatchEvent(new Event('change')); })()`);
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
      await run('document.getElementById("convertPickOutput").click()'); await until('!!document.getElementById("convertOutput").textContent');
      await run('document.getElementById("convertStart").click()'); await until('!document.getElementById("convertStart").disabled');
      assert.equal(await run('document.getElementById("convertStatus").textContent'), '转换完成', await run('document.getElementById("convertLog").textContent'));
      const bytes = await fs.readFile(target); assert.ok(bytes.length > 100); if (format === 'pdf-chromium' || format === 'rust-pdf') assert.equal(bytes.subarray(0, 4).toString(), '%PDF'); if (format === 'chunkedhtml') assert.equal(bytes.readUInt32LE(), 0x04034b50);
      report.exports[format] = { bytes: bytes.length, path: target };
    }
    // A failed run must keep the user's previously successful file.
    if (!info.rustOnly) {
    const last = report.exports.chunkedhtml.path, saved = await fs.readFile(last);
    await run('document.getElementById("convertArgs").value = JSON.stringify(["--nonexistent-qingye-option"]); document.getElementById("convertStart").click()');
    await until('!document.getElementById("convertStart").disabled'); assert.equal(await run('document.getElementById("convertStatus").textContent'), '转换失败'); assert.deepEqual(await fs.readFile(last), saved); report.failedOutputPreserved = true;
    }
    if (info.rust) {
      const reverse = path.join(output, 'rust-roundtrip.md');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [report.exports['rust-docx'].path] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: reverse });
      await run('document.getElementById("convertPickInputs").click()');
      await until('document.getElementById("convertFiles").textContent.includes("converted-rust-docx.docx")');
      await run('document.getElementById("convertTo").value="rust-md"; document.getElementById("convertTo").dispatchEvent(new Event("change"));document.getElementById("convertPickOutput").click()');
      await until('!!document.getElementById("convertOutput").textContent');
      await run('document.getElementById("convertStart").click()');
      await until('!document.getElementById("convertStart").disabled');
      assert.match(await fs.readFile(reverse, 'utf8'), /青页转换测试/);
      report.rustRoundtrip = true;
      if (info.rustOnly) {
        assert.equal((await run('desktop.mdPandocInfo("")')).native,true);
        const pasted = await run('desktop.mdPasteHtml("<h1>青页</h1><p><b>验证</b></p>", "")');
        assert.match(pasted, /# 青页/); assert.match(pasted, /\*\*验证\*\*/);
        const imported = await run('desktop.mdPandocImport("")');
        assert.match(imported.text,/青页转换测试/);
        const layout = path.join(output,'layout.pdf');
        dialog.showSaveDialog = async () => ({canceled:false,filePath:layout});
        await run('document.getElementById("convertTo").value="rust-layout"; document.getElementById("convertTo").dispatchEvent(new Event("change"));document.getElementById("convertPickOutput").click()');
        await until('!!document.getElementById("convertOutput").textContent');
        await run('document.getElementById("convertStart").click()');
        await until('!document.getElementById("convertStart").disabled');
        assert.equal((await fs.readFile(layout)).subarray(0,5).toString(),'%PDF-');
        report.nativeLayoutAndPaste = true;
      }
    }
    await run('document.getElementById("convertArgs").value = "[]"; document.getElementById("convertClose").click()');
    assert.equal(await run('document.getElementById("converterDialog").open'), false);
    assert.equal((await run('desktop.mdPandocInfo("")')).bundled, true); report.markdownBundledEngine = true;
    await run('qingye.i18n.setLanguage("en")'); await run('document.getElementById("convertButton").click()');
    await until('document.getElementById("converterTitle").textContent === "Document conversion"'); report.english = true;
    await run('document.getElementById("convertClose").click(); qingye.i18n.setLanguage("zh-CN")');
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n'); diagnostics.success(); return report;
  } finally { dialog.showOpenDialog = oldOpen; dialog.showSaveDialog = oldSave; }
};

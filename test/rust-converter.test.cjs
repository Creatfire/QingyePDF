// Integration boundary: an absent Rust executable is allowed in the legacy build.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
process.env.QINGYE_RUST_ONLY = '1';
const native = require('../rust-engine.cjs');
const engine = require('../pandoc-engine.cjs');
const office = require('../office-convert.cjs');
const {readZip, TARGETS} = require('../pandoc-markdown.cjs');
const skip = !require('node:fs').existsSync(native.executable) && 'Run npm run build:rust first';
const source = '# 青页\n\n第一行\n第二行\n\n## 小节\n\n**正文** 和 $x^2$。\n\n- 摘录\n';
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'qy-strict-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
test('independent center never probes or downloads legacy engines', {skip}, async () => {
  const info = await engine.centerInfo();
  assert.ok(info.rustOnly && info.writers.every(w=>w.startsWith('rust-')));
  assert.equal(office.sofficePath(),null);
  assert.equal((await require('../markdown-tools.cjs').findPandoc()).found,false);
  assert.deepEqual([...office.OFFICE_EXTENSIONS].filter(e=>!info.nativeInputs.includes(e.slice(1))),[]);
  const html = await fs.readFile(path.join(__dirname,'fixtures','word-clipboard.html'),'utf8');
  const md = await native.paste(html);
  assert.match(md, /^# 季度报告\n\n\*\*重点\*\* 和 \*说明\*/);
  assert.match(md, /1\. 第一项\n    - 子项\n2\. 第二项/);
  assert.match(md,/\| 指标 \| 数值 \|/);
});
test('every editor export reaches a real native writer through the IPC handler', {skip}, async t=>{
  const dir=await temp(t), handlers={};
  let target;
  const record={kind:'markdown',name:'note.md',path:path.join(dir,'note.md')};
  const ctx={documentById:()=>record,handle:(k,v)=>{handlers[k]=v;},app:{getPath:()=>dir},getWindow:()=>({webContents:{on(){}}}),
    dialog:{showSaveDialog:async()=>({filePath:target})},...require('../core.cjs')};
  require('../markdown-ipc.cjs').register(ctx);
  for(const fmt of Object.keys(TARGETS)){
    const ext=({mediawiki:'wiki',latex:'tex',asciidoc:'adoc'})[fmt]||fmt;
    target=path.join(dir,'文章.'+ext);
    const result=await handlers['markdown-pandoc-export']('id',fmt,source+'\n引用[^1]\n\n[^1]: 脚注\n','',{toc:true});
    assert.equal(result.engine,'rust');
    const bytes=await fs.readFile(target);
    assert.ok(bytes.length>20,fmt);
    if(['docx','pptx','odt','epub'].includes(fmt))assert.ok(readZip(bytes).length>2,fmt);
    if(fmt==='docx'){
      const xml=readZip(bytes).find(e=>e.name==='word/document.xml').data.toString();
      assert.match(xml,/第一行第二行/);assert.match(xml,/m:oMath/);assert.match(xml,/footnoteReference/);assert.match(xml,/TOC /);
    }
  }
});
test('direct Office opening, cache, merge, cancellation and batch isolation', {skip}, async t=>{
  const dir=await temp(t);
  const doc=path.join(dir,'研究.docx'),md=path.join(dir,'笔记.md'),bad=path.join(dir,'损坏.docx');
  await fs.writeFile(doc,(await native.convert({source,from:'md',to:'docx'})).bytes);
  await fs.writeFile(md,'# 合并章节');await fs.writeFile(bad,'bad');
  const opts={cacheDir:path.join(dir,'cache'),ensureEngine:()=>assert.fail('unexpected download')};
  const r=await office.toPdf(doc,opts);
  assert.equal(r.engine.layout,true); assert.equal(r.bytes.subarray(0,5).toString(),'%PDF-');
  assert.equal((await office.toPdf(doc,opts)).cached,true);
  await assert.rejects(office.toPdf(doc,{...opts,signal:AbortSignal.abort()}),{code:'OFFICE_CANCELED'});
  const target=path.join(dir,'merged.html');
  await engine.convertFile({inputs:[doc,md],target,to:'rust-html'});
  const html=await fs.readFile(target,'utf8');
  assert.ok(html.indexOf('第一行')>=0&&html.indexOf('合并章节')>html.indexOf('第一行'));
  await assert.rejects(engine.convertFile({inputs:[bad],target,to:'rust-layout'}));
  assert.equal(await fs.readFile(target,'utf8'),html);
  const batch=await engine.convertBatch({inputs:[doc,bad,doc],directory:dir,to:'rust-md'});
  assert.deepEqual(batch.items.map(i=>i.status),['success','failed','success']);
  assert.notEqual(batch.items[0].path,batch.items[2].path);
});
test('Rust applies bibliography, custom CSL, Word references and preserves code spans', {skip}, async t=>{
  const dir=await temp(t);
  const input=path.join(dir,'sample.md'),bib=path.join(dir,'library.bib'),csl=path.join(dir,'journal.csl');
  await fs.writeFile(input,'# 实验\n\n引用 [@sample]。\n\n`[@unresolved]`');
  await fs.writeFile(bib,'@book{sample, author={Jane Doe}, title={Reference Example}, year={2024}, publisher={Qingye}}');
  await fs.writeFile(csl,'<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0"><info><title>Qingye Test</title><id>http://example.invalid/qy</id><updated>2026-01-01T00:00:00Z</updated></info><citation><layout prefix="[" suffix="]"><text variable="title"/></layout></citation><bibliography><layout><text variable="title"/></layout></bibliography></style>');
  const target=path.join(dir,'paper.html');
  await engine.convertFile({inputs:[input],target,to:'rust-html',extraArgs:['--bibliography',bib,'--csl',csl]});
  const html=await fs.readFile(target,'utf8');
  assert.match(html,/\[Reference Example\]/);assert.match(html,/<code>\[@unresolved\]<\/code>/);
  const listing=path.join(dir,'list.md');
  await engine.convertFile({inputs:[bib],target:listing,to:'rust-md',extraArgs:['--csl',csl]});
  const refs=await fs.readFile(listing,'utf8');
  assert.match(refs,/参考文献/);assert.match(refs,/Reference Example/);assert.doesNotMatch(refs,/Jane/);
  const template=path.join(dir,'theme.docx');
  await fs.writeFile(template,(await native.convert({from:'md',source,to:'docx',flags:['--academic']})).bytes);
  const dest=path.join(dir,'result.docx');
  await engine.convertFile({inputs:[input],target:dest,to:'rust-academic',extraArgs:['--reference-doc',template,'--bibliography',bib]});
  assert.match(readZip(await fs.readFile(dest)).find(e=>e.name==='word/document.xml').data.toString(),/Reference Example/);
});
test('structured XML inputs preserve headings and inline emphasis', {skip}, async ()=>{
  const source='<article><front><article-meta><title-group><article-title>研究报告</article-title></title-group></article-meta></front><body><sec><title>结论</title><p>正文 <bold>通过</bold></p></sec></body></article>';
  for (const from of ['jats','xml']) {
    const {bytes}=await native.convert({from,source,to:'md'});
    assert.match(bytes.toString(),/# 研究报告[\s\S]*## 结论[\s\S]*正文 \*\*通过\*\*/);
  }
  await assert.rejects(native.convert({source:'<settings/>',from:'xml',to:'md'}));
});

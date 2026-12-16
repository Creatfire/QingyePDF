// SPDX-License-Identifier: AGPL-3.0-only
import AppKit
import CryptoKit
import PDFKit
import Security
import UniformTypeIdentifiers
import Vision
import WebKit

let op = CommandLine.arguments[1]
let input = FileHandle.standardInput.readDataToEndOfFile()
func fail(_ text: String) -> Never {
  FileHandle.standardError.write(Data(text.utf8))
  exit(1)
}
func reply(_ object: [String: Any]) -> Never {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { fail("无效的结果") }
  FileHandle.standardOutput.write(data)
  exit(0)
}
if op == "decode-image" {
  guard let source = CGImageSourceCreateWithData(input as CFData, nil),
    let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
    let width = props[kCGImagePropertyPixelWidth] as? Int,
    let height = props[kCGImagePropertyPixelHeight] as? Int,
    height > 0, width > 0, width <= 40_000_000 / height,
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
    let bytes = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
  else { fail("无法读取图像或图像过大") }
  FileHandle.standardOutput.write(bytes)
  exit(0)
}
if op == "encrypt" || op == "decrypt" {
  let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.qingye.pdf.tauri",
    kSecAttrAccount as String: "local-encryption",
  ]
  var result: CFTypeRef?
  var read = query
  read[kSecReturnData as String] = true
  let status = SecItemCopyMatching(read as CFDictionary, &result)
  let key: SymmetricKey
  if status == errSecItemNotFound && op == "encrypt" {
    key = SymmetricKey(size: .bits256)
    var add = query
    add[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
    guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else { fail("钥匙串保存失败") }
  } else {
    guard status == errSecSuccess, let bytes = result as? Data else { fail("无法读取钥匙串") }
    key = SymmetricKey(data: bytes)
  }
  do {
    let data =
      try op == "encrypt"
      ? AES.GCM.seal(input, using: key).combined!
      : AES.GCM.open(AES.GCM.SealedBox(combined: input), using: key)
    FileHandle.standardOutput.write(data)
    exit(0)
  } catch { fail("加解密失败") }
}
let params = (try? JSONSerialization.jsonObject(with: input) as? [String: Any]) ?? [:]
func str(_ key: String) -> String { params[key] as? String ?? "" }
func number(_ key: String, _ fallback: CGFloat) -> CGFloat {
  (params[key] as? NSNumber).map { CGFloat($0.doubleValue) } ?? fallback
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
switch op {
case "ocr":
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
  request.usesLanguageCorrection = false
  if let region = params["region"] as? [Double], region.count == 4 {
    request.regionOfInterest = CGRect(
      x: region[0], y: 1 - region[3], width: region[2] - region[0], height: region[3] - region[1])
  }
  guard let image = Data(base64Encoded: str("bytes")) else { fail("无法读取页面") }
  do {
    try VNImageRequestHandler(data: image, options: [:]).perform([request])
    let lines: [[String: Any]] = (request.results ?? []).compactMap { obs in
      guard let text = obs.topCandidates(1).first?.string else { return nil }
      let b = obs.boundingBox
      return ["text": text, "rect": [b.minX, 1 - b.maxY, b.maxX, 1 - b.minY]]
    }
    reply(["lines": lines])
  } catch { fail(error.localizedDescription) }
case "print":
  guard let data = Data(base64Encoded: str("bytes")), let pdf = PDFDocument(data: data),
    let job = pdf.printOperation(
      for: NSPrintInfo.shared, scalingMode: .pageScaleDownToFit, autoRotate: true)
  else { fail("无法打印 PDF") }
  job.showsPrintPanel = true
  app.activate(ignoringOtherApps: true)
  reply(["printed": job.run()])
case "open", "save":
  let panel: NSSavePanel = op == "open" ? NSOpenPanel() : NSSavePanel()
  panel.title = str("title")
  let properties = params["properties"] as? [String] ?? []
  if let open = panel as? NSOpenPanel {
    open.allowsMultipleSelection = properties.contains("multiSelections")
    open.canChooseDirectories = properties.contains("openDirectory")
    open.canChooseFiles = !open.canChooseDirectories || properties.contains("openFile")
  }
  if !str("defaultPath").isEmpty {
    let file = URL(fileURLWithPath: str("defaultPath"))
    panel.directoryURL = file.hasDirectoryPath ? file : file.deletingLastPathComponent()
    if op == "save" { panel.nameFieldStringValue = file.lastPathComponent }
  }
  let exts = (params["filters"] as? [[String: Any]] ?? []).flatMap {
    $0["extensions"] as? [String] ?? []
  }
  if !exts.isEmpty && !exts.contains("*") {
    panel.allowedContentTypes = exts.compactMap { UTType(filenameExtension: $0) }
  }
  app.activate(ignoringOtherApps: true)
  guard panel.runModal() == .OK else { reply(["canceled": true, "filePaths": []]) }
  if let open = panel as? NSOpenPanel {
    reply(["canceled": false, "filePaths": open.urls.map { $0.path }])
  }
  reply(["canceled": false, "filePath": panel.url!.path])
case "message":
  let alert = NSAlert()
  alert.messageText = str("message")
  alert.informativeText = str("detail")
  alert.alertStyle = str("type") == "warning" ? .warning : .informational
  for (i, label) in (params["buttons"] as? [String] ?? ["好"]).enumerated() {
    let button = alert.addButton(withTitle: label)
    button.keyEquivalent =
      i == (params["defaultId"] as? Int ?? 0)
      ? "\r" : (i == params["cancelId"] as? Int ? "\u{1b}" : "")
  }
  if !str("checkboxLabel").isEmpty {
    alert.showsSuppressionButton = true
    alert.suppressionButton?.title = str("checkboxLabel")
    alert.suppressionButton?.state = params["checkboxChecked"] as? Bool == true ? .on : .off
  }
  app.activate(ignoringOtherApps: true)
  reply([
    "response": alert.runModal().rawValue - 1000,
    "checkboxChecked": alert.suppressionButton?.state == .on,
  ])
case "trash":
  do {
    try FileManager.default.trashItem(at: URL(fileURLWithPath: str("path")), resultingItemURL: nil)
    reply([:])
  } catch { fail(error.localizedDescription) }
case "learn":
  NSSpellChecker.shared.learnWord(str("word"))
  reply([:])
case "png", "pdf": break
default: fail("未知操作")
}

final class Renderer: NSObject, WKNavigationDelegate {
  let web: WKWebView
  let size: CGSize
  let margins: [String: Double]
  let contentWidth: CGFloat
  override init() {
    let sizes = [
      "A4": [595.28, 841.89], "A3": [841.89, 1190.55], "A5": [419.53, 595.28],
      "Letter": [612, 792], "Legal": [612, 1008], "Tabloid": [792, 1224],
    ]
    let dims = sizes[str("pageSize")] ?? sizes["A4"]!
    let landscape = params["landscape"] as? Bool == true
    size = CGSize(width: dims[landscape ? 1 : 0], height: dims[landscape ? 0 : 1])
    margins = params["margins"] as? [String: Double] ?? [:]
    contentWidth = max(72, size.width - 72 * ((margins["left"] ?? 0) + (margins["right"] ?? 0)))
    let width = op == "pdf" ? contentWidth * 96 / 72 : number("width", 900)
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .nonPersistent()
    cfg.defaultWebpagePreferences.allowsContentJavaScript = false
    web = WKWebView(frame: CGRect(x: 0, y: 0, width: width, height: 1), configuration: cfg)
    super.init()
    web.navigationDelegate = self
  }
  func start() {
    guard let html = try? String(contentsOfFile: str("file"), encoding: .utf8) else {
      fail("无法读取导出内容")
    }
    let policy =
      #"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">"#
    web.loadHTMLString("<!doctype html>" + policy + html, baseURL: nil)
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    decisionHandler(action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
      self.web.evaluateJavaScript("Math.ceil(document.documentElement.scrollHeight)") { res, err in
        guard let h = res as? NSNumber else { fail(err?.localizedDescription ?? "页面高度异常") }

        let height = max(1, CGFloat(h.doubleValue))
        if op == "pdf" {
          self.paginate()
          return
        }
        guard height <= 30000 else { fail("文档高度超过图片上限，请选择 PDF 导出") }
        self.web.setFrameSize(NSSize(width: self.web.frame.width, height: height))
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { self.export() }
      }
    }
  }
  func export() {
    if op == "png" {
      let cfg = WKSnapshotConfiguration()
      cfg.snapshotWidth = NSNumber(value: Double(web.frame.width))
      web.takeSnapshot(with: cfg) { image, error in
        guard let image,
          let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(self.web.frame.width),
            pixelsHigh: Int(self.web.frame.height),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0), let ctx = NSGraphicsContext(bitmapImageRep: bitmap)
        else { fail(error?.localizedDescription ?? "图片渲染失败") }
        // WKWebView snapshots carry the current monitor's backing scale.
        // Export the requested pixel width even on a Retina display.
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = ctx
        ctx.imageInterpolation = .high
        image.draw(in: NSRect(origin: .zero, size: self.web.frame.size))
        NSGraphicsContext.restoreGraphicsState()
        guard let png = bitmap.representation(using: .png, properties: [:]) else { fail("图片编码失败") }
        reply(["bytes": png.base64EncodedString()])
      }
      return
    }
  }
  // Measure text fragments and table rows in WebKit's CSS coordinate space.
  // A break inside a fragment moves up to the nearest available gap.
  func paginate() {
    let available = size.height - 72 * ((margins["top"] ?? 0) + (margins["bottom"] ?? 0))
    let limit = floor(available * web.frame.width / contentWidth)
    guard limit >= 32 && limit.isFinite else { fail("页面边距过大") }
    let measure = """
      (() => {
        const limit=\(Int(limit)), height=Math.ceil(document.documentElement.scrollHeight);
        const rects=[], forced=[];
        const add=r=>{
          if(r.height>0 && r.height<limit)rects.push([Math.floor(r.top),Math.ceil(r.bottom)]);
        };
        const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
        const range=document.createRange();
        while(walk.nextNode()){
          if(!walk.currentNode.nodeValue.trim())continue;
          range.selectNodeContents(walk.currentNode);
          for(const r of range.getClientRects())add(r);
        }
        for(const el of document.querySelectorAll('img,svg,tr,pre,h1,h2,h3,h4,h5,h6,.katex-display')){
          add(el.getBoundingClientRect());
        }
        for(const el of document.querySelectorAll('[style*="break"],.page-break')){
          const style=getComputedStyle(el),r=el.getBoundingClientRect();
          if(el.matches('.page-break')||['always','page'].includes(style.breakBefore))forced.push(Math.floor(r.top));
          if(['always','page'].includes(style.breakAfter))forced.push(Math.ceil(r.bottom));
        }
        forced.sort((a,b)=>a-b);
        rects.sort((a,b)=>a[0]-b[0]);
        const spans=[];
        for(const [a,b] of rects){
          const prev=spans[spans.length-1];
          if(prev && prev[1]>a)prev[1]=Math.max(prev[1],b);
          else spans.push([a,b]);
        }
        const ends=[];
        let index=0,br=0;
        for(let start=0;start<height;){
          let end=Math.min(start+limit,height);
          while(forced[br]<=start)br++;
          if(forced[br]<end)end=forced[br];
          while(index<spans.length && spans[index][1]<=end)index++;
          const overlap=spans[index];
          if(overlap && overlap[0]>start && overlap[0]<end)end=overlap[0];
          ends.push(end);
          start=end;
        }
        return ends;
      })()
      """
    web.evaluateJavaScript(measure) { value, error in
      guard let ends = value as? [NSNumber], !ends.isEmpty else {
        fail(error?.localizedDescription ?? "分页失败")
      }
      let bytes = NSMutableData()
      var rect = CGRect(origin: .zero, size: self.size)
      guard let consumer = CGDataConsumer(data: bytes),
        let pdf = CGContext(consumer: consumer, mediaBox: &rect, nil)
      else { fail("无法创建 PDF") }
      self.drawPage(0, ends, pdf, bytes)
    }
  }
  func drawPage(_ i: Int, _ ends: [NSNumber], _ pdf: CGContext, _ bytes: NSMutableData) {
    let start = i == 0 ? 0 : CGFloat(ends[i - 1].doubleValue)
    let height = CGFloat(ends[i].doubleValue) - start
    let config = WKPDFConfiguration()
    config.rect = CGRect(x: 0, y: start, width: web.frame.width, height: height)
    web.createPDF(configuration: config) { result in
      guard case .success(let data) = result, let provider = CGDataProvider(data: data as CFData),
        let source = CGPDFDocument(provider), let page = source.page(at: 1)
      else { fail("第 \(i+1) 页渲染失败") }
      let box = page.getBoxRect(.mediaBox)
      let scale = self.contentWidth / box.width
      let x = 72 * (self.margins["left"] ?? 0)
      let top = 72 * (self.margins["top"] ?? 0)
      pdf.beginPDFPage(nil)
      pdf.saveGState()
      pdf.translateBy(x: x, y: self.size.height - top - box.height * scale)
      pdf.scaleBy(x: scale, y: scale)
      pdf.drawPDFPage(page)
      pdf.restoreGState()
      if params["displayHeaderFooter"] as? Bool == true {
        let line = CTLineCreateWithAttributedString(
          NSAttributedString(
            string: "\(i+1) / \(ends.count)", attributes: [.font: NSFont.systemFont(ofSize: 9)]))
        pdf.textPosition = CGPoint(x: self.size.width / 2 - 12, y: 12)
        CTLineDraw(line, pdf)
      }
      pdf.endPDFPage()
      if i + 1 < ends.count {
        self.drawPage(i + 1, ends, pdf, bytes)
      } else {
        pdf.closePDF()
        reply(["bytes": bytes.base64EncodedString()])
      }
    }
  }
}
let renderer = Renderer()
renderer.start()
DispatchQueue.main.asyncAfter(deadline: .now() + 35) { fail("网页导出超时") }
app.run()

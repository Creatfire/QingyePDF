// SPDX-License-Identifier: AGPL-3.0-only
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

static class Program {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 180000000 };
    static Dictionary<string,object> args;
    static string Get(string key) => args.TryGetValue(key, out var value) ? value as string ?? "" : "";
    static string[] List(string key) => args.TryGetValue(key, out var v)
        ? ((System.Collections.IEnumerable)v).Cast<string>().ToArray() : Array.Empty<string>();

    [STAThread]
    static int Main(string[] commands) {
        try {
            var op = commands.Single();
            using var input = new MemoryStream();
            Console.OpenStandardInput().CopyTo(input);
            var bytes = input.ToArray();
            if (op == "encrypt" || op == "decrypt") {
                var result = op == "encrypt" ? ProtectedData.Protect(bytes,null,DataProtectionScope.CurrentUser)
                    : ProtectedData.Unprotect(bytes,null,DataProtectionScope.CurrentUser);
                Console.OpenStandardOutput().Write(result,0,result.Length);
                return 0;
            }
            if (op == "decode-image") {
                using var image = Decode(bytes).GetAwaiter().GetResult();
                using var png = new InMemoryRandomAccessStream();
                var encoder = BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId,png).AsTask().GetAwaiter().GetResult();
                encoder.SetSoftwareBitmap(image);
                encoder.FlushAsync().AsTask().GetAwaiter().GetResult();
                png.Seek(0);
                png.AsStreamForRead().CopyTo(Console.OpenStandardOutput());
                return 0;
            }
            args = Json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(bytes));
            Application.EnableVisualStyles();
            var reply = Handle(op);
            using var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            output.Write(Json.Serialize(reply));
            return 0;
        } catch (Exception e) {
            using var error = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false));
            error.Write(e.Message);
            return 1;
        }
    }
    static object Handle(string op) {
        string path = Get("path"), title = Get("title");
        switch(op) {
            case "open":
            case "save":
                var props = List("properties");
                if (props.Contains("openDirectory")) {
                    using var picker = new FolderBrowserDialog { Description = title };
                    bool cancel = picker.ShowDialog() != DialogResult.OK;
                    return new { canceled=cancel, filePaths=cancel ? Array.Empty<string>() : new[]{picker.SelectedPath} };
                }
                using (FileDialog dialog = op == "save" ? (FileDialog)new SaveFileDialog()
                    : new OpenFileDialog { Multiselect=props.Contains("multiSelections") }) {
                    dialog.Title = title;
                    var initial = Get("defaultPath");
                    if (Directory.Exists(initial)) dialog.InitialDirectory = initial;
                    else { dialog.FileName = Path.GetFileName(initial); dialog.InitialDirectory = Path.GetDirectoryName(initial) ?? ""; }
                    if (args.ContainsKey("filters")) {
                        var filters = Json.Deserialize<Filter[]>(Json.Serialize(args["filters"]));
                        dialog.Filter = string.Join("|", filters.Select(f => f.name.Replace("|","") + "|" +
                            string.Join(";", f.extensions.Select(x => "*." + x))));
                    }
                    bool cancel = dialog.ShowDialog() != DialogResult.OK;
                    return new { canceled=cancel, filePaths=cancel ? Array.Empty<string>() : dialog.FileNames,
                        filePath=cancel ? null : dialog.FileName };
                }
            case "message":
                using (var box = new Form { Text=title, StartPosition=FormStartPosition.CenterScreen, Width=540, Height=240 }) {
                    var row = new FlowLayoutPanel { Dock=DockStyle.Bottom, Height=48 };
                    var choices = List("buttons");
                    if (choices.Length == 0) choices = new[]{"确定"};
                    int response = args.ContainsKey("cancelId") ? Convert.ToInt32(args["cancelId"]) : choices.Length-1;
                    for (int i=0; i<choices.Length; i++) {
                        int index=i;
                        var button = new Button { Text=choices[i], AutoSize=true };
                        button.Click += (_,__) => { response=index; box.Close(); };
                        row.Controls.Add(button);
                    }
                    box.Controls.Add(new TextBox { Multiline=true, ReadOnly=true, Dock=DockStyle.Fill,
                        ScrollBars=ScrollBars.Vertical, Text=Get("message")+"\r\n"+Get("detail") });
                    box.Controls.Add(row);
                    box.ShowDialog();
                    return new { response, checkboxChecked=false };
                }
            case "trash":
                FileSystem.DeleteFile(path, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                return true;
            case "launch":
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(path) { UseShellExecute=true });
                return true;
            case "ocr": return Recognize().GetAwaiter().GetResult();
            case "print": case "pdf": case "png": return Render(op);
            default: throw new NotSupportedException(op);
        }
    }
    public class Filter { public string name {get;set;} public string[] extensions {get;set;} }

    static async System.Threading.Tasks.Task<SoftwareBitmap> Decode(byte[] bytes) {
        using var stream = new InMemoryRandomAccessStream();
        using var writer = new DataWriter(stream);
        writer.WriteBytes(bytes);
        await writer.StoreAsync();
        writer.DetachStream();
        stream.Seek(0);
        var decoder = await BitmapDecoder.CreateAsync(stream);
        if ((long)decoder.PixelWidth * decoder.PixelHeight > 40000000) throw new Exception("图片过大");
        return await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied);
    }
    static async System.Threading.Tasks.Task<object> Recognize() {
        using var bitmap = await Decode(Convert.FromBase64String(Get("bytes")));
        var engine = OcrEngine.TryCreateFromUserProfileLanguages() ?? throw new Exception("请安装 Windows OCR 语言包");
        var result = await engine.RecognizeAsync(bitmap);
        var region = args.ContainsKey("region") ? Json.Deserialize<double[]>(Json.Serialize(args["region"])) : null;
        var lines = result.Lines.SelectMany(l => l.Words).Select(word => {
            var b=word.BoundingRect;
            return new {text=word.Text, rect=new[]{b.Left/bitmap.PixelWidth,b.Top/bitmap.PixelHeight,
                b.Right/bitmap.PixelWidth,b.Bottom/bitmap.PixelHeight}};
        }).Where(w => region == null || (w.rect[2]>=region[0] && w.rect[3]>=region[1] &&
            w.rect[0]<=region[2] && w.rect[1]<=region[3])).ToArray();
        return new {lines};
    }

    static object Render(string op) {
        var dir = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),Guid.NewGuid().ToString("N"))).FullName;
        string pdf = Path.Combine(dir,"print.pdf");
        try {
            if (op=="print") File.WriteAllBytes(pdf,Convert.FromBase64String(Get("bytes")));
            var source = new Uri(op=="print" ? pdf : Path.GetFullPath(Get("file")));
            using var form = new Form { ShowInTaskbar=false, StartPosition=FormStartPosition.Manual,
                Left=-30000, Top=-30000, FormBorderStyle=FormBorderStyle.None,
                Width=op=="png" ? Convert.ToInt32(args["width"]) : 900, Height=1100 };
            using var view = new WebView2 { Dock=DockStyle.Fill };
            form.Controls.Add(view);
            object result=null;
            Exception failure=null;
            form.Shown += async (_,__) => {
                try {
                    var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"QingyePDF-Tauri","Render");
                    await view.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null,profile));
                    var web=view.CoreWebView2;
                    web.Settings.IsScriptEnabled=false;
                    web.NewWindowRequested += (s,e) => e.Handled=true;
                    web.NavigationStarting += (s,e) => e.Cancel=new Uri(e.Uri)!=source;
                    web.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
                    web.WebResourceRequested += (s,e) => {
                        var uri=new Uri(e.Request.Uri);
                        if (uri!=source && !uri.Scheme.Equals("data") && !uri.Scheme.Equals("blob"))
                            e.Response=web.Environment.CreateWebResourceResponse(null,403,"Forbidden","");
                    };
                    var loaded = new System.Threading.Tasks.TaskCompletionSource<bool>();
                    web.NavigationCompleted += (s,e) => loaded.TrySetResult(e.IsSuccess);
                    view.Source=source;
                    if (!await loaded.Task) throw new Exception("打开打印内容失败");
                    if (op=="print") {
                        web.ShowPrintUI(CoreWebView2PrintDialogKind.System);
                        form.ShowInTaskbar=true; form.Left=100; form.Top=100; form.FormBorderStyle=FormBorderStyle.Sizable;
                        result=new {printed=true};
                        return;
                    }
                    if (op=="pdf") {
                        if (!await web.PrintToPdfAsync(pdf)) throw new Exception("PDF 导出失败");
                        result=new {bytes=Convert.ToBase64String(File.ReadAllBytes(pdf))};
                    } else {
                        int height=Convert.ToInt32(await web.ExecuteScriptAsync("document.documentElement.scrollHeight"));
                        if (height>16000 || height* (long)view.Width>40000000) throw new Exception("图片过大，请分段导出");
                        form.Height=height;
                        await System.Threading.Tasks.Task.Delay(150);
                        using var image=new MemoryStream();
                        await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,image);
                        result=new {bytes=Convert.ToBase64String(image.ToArray())};
                    }
                } catch(Exception e) { failure=e; }
                form.Close();
            };
            Application.Run(form);
            if (failure!=null) throw failure;
            return result;
        } finally { try { Directory.Delete(dir,true); } catch(IOException) {} }
    }
}

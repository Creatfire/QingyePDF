// SPDX-License-Identifier: AGPL-3.0-only
// This process owns the existing document/session handlers. Only its parent owns a WebView.
'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { EventEmitter } = require('node:events');
const { spawn, execFile, execFileSync } = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const { createInterface } = require('node:readline');
const out = process.stdout.write.bind(process.stdout);
console.log = console.info = console.debug = console.error;
process.resourcesPath = path.dirname(__dirname);
process.env.PORTABLE_EXECUTABLE_FILE = process.env.QY_DESKTOP;
const win = process.platform === 'win32';
const data = win
  ? path.join(process.env.APPDATA, 'QingyePDF-Tauri')
  : path.join(os.homedir(), 'Library', 'Application Support', 'QingyePDF-Tauri');
const paths = { userData: data, documents: path.join(os.homedir(), 'Documents') };
const app = Object.assign(new EventEmitter(), {
  isPackaged: true,
  getPath: (k) => paths[k],
  setPath: (k, v) => {
    paths[k] = v;
  },
  getVersion: () => require('./package.json').version,
  getAppPath: () => __dirname,
  requestSingleInstanceLock: () => true,
  whenReady: () => Promise.resolve(),
  commandLine: { appendSwitch() {} },
  exit: (code) => process.exit(code),
  relaunch: ({ args }) => spawn(process.env.QY_DESKTOP, args, { detached: true, stdio: 'ignore' }).unref(),
  quit() {
    let canceled = false;
    app.emit('before-quit', {
      preventDefault() {
        canceled = true;
      },
    });
    if (!canceled) {
      app.emit('will-quit');
      process.exit(0);
    }
  },
});
// Walk bytes before JSON.stringify can invoke Buffer.toJSON() and allocate an
// array of numbers for every byte of a PDF.
function encode(value) {
  if (!value || typeof value !== 'object') return value;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes = Buffer.from(value.buffer || value, value.byteOffset, value.byteLength);
    return { __qyBytes: bytes.toString('base64') };
  }
  if (typeof value.toJSON === 'function') return value.toJSON();
  if (Array.isArray(value)) return value.map(encode);
  const result = Object.create(null);
  for (const key of Object.keys(value)) result[key] = encode(value[key]);
  return result;
}
function send(packet) {
  out(JSON.stringify(encode(packet)) + '\n');
}
const action = (action, value) => send({ type: 'window', action, value });
const handlers = new Map();
const ipcMain = Object.assign(new EventEmitter(), { handle: (id, fn) => handlers.set(id, fn) });
let main;
const session = {
  fromPartition: () => ({ fetch: global.fetch }),
  defaultSession: {
    addWordToSpellCheckerDictionary: (word) => native('learn', { word }),
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    webRequest: { onBeforeRequest() {} },
  },
};
const protocol = { registerSchemesAsPrivileged() {}, handle() {} };
const helper = path.join(process.resourcesPath, win ? 'native.exe' : 'native');
async function native(op, options) {
  const proc = exec(helper, [op], { maxBuffer: 128 * 1024 * 1024 });
  proc.child.stdin.end(JSON.stringify(options));
  return JSON.parse((await proc).stdout);
}
const dialog = {
  showOpenDialog: (...args) => native('open', args.at(-1)),
  showSaveDialog: (...args) => native('save', args.at(-1)),
  showMessageBox: (...args) => native('message', args.at(-1)),
  showErrorBox: (title, message) => native('message', { title, message }),
};
const shell = {
  openExternal: async (url) => {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) throw Error('未知链接');
    if (win) await native('launch', { path: url });
    else await exec('/usr/bin/open', [url]);
  },
  openPath: async (p) => {
    if (win) await native('launch', { path: p });
    else await exec('/usr/bin/open', ['--', p]);
    return '';
  },
  showItemInFolder: (p) => (win ? exec('explorer.exe', ['/select,', p]) : exec('/usr/bin/open', ['-R', p])),
  trashItem: (p) => native('trash', { path: p }),
};
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.visible = true;
    this.focused = true;
    this.webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: 'qingye://app/ui/index.html' },
      session: session.defaultSession,
      send: (channel, ...args) => send({ type: 'event', channel, args }),
      setWindowOpenHandler() {},
      printToPDF: async (opts) =>
        Buffer.from((await native('pdf', { file: this.file, ...opts })).bytes, 'base64'),
      captureDocument: async () => {
        const image = await native('png', { file: this.file, width: options.width });
        return Buffer.from(image.bytes, 'base64');
      },
      replaceMisspelling: (word) => send({ type: 'edit', command: 'insertText', word }),
    });
    for (const command of ['copy', 'paste', 'cut', 'selectAll', 'undo', 'redo', 'pasteAndMatchStyle'])
      this.webContents[command] = () => send({ type: 'edit', command });
    if (!main) main = this;
  }
  async loadFile(file) {
    this.file = file;
  }
  async loadURL() {
    this.emit('ready-to-show');
  }
  isDestroyed() {
    return !!this.destroyed;
  }
  destroy() {
    this.destroyed = true;
  }
  isFullScreen() {
    return !!this.fullscreen;
  }
  isMaximized() {
    return !!this.maximized;
  }
  isAlwaysOnTop() {
    return !!this.pin;
  }
  isMinimized() {
    return !!this.minimized;
  }
  isFocused() {
    return this.focused;
  }
  isVisible() {
    return this.visible;
  }
  setAlwaysOnTop(v) {
    this.pin = v;
    action('pin', v);
  }
  setTitle(t) {
    action('title', t);
  }
  setFullScreen(v) {
    this.fullscreen = v;
    action('fullscreen', v);
    this.emit(v ? 'enter-full-screen' : 'leave-full-screen');
  }
  maximize() {
    action('maximize');
  }
  unmaximize() {
    action('unmaximize');
  }
  minimize() {
    this.minimized = true;
    action('minimize');
  }
  restore() {
    this.minimized = false;
    action('restore');
  }
  focus() {
    action('focus');
  }
  hide() {
    this.visible = false;
    action('hide');
  }
  show() {
    this.visible = true;
    action('show');
  }
  close() {
    let canceled = false;
    this.emit('close', {
      preventDefault() {
        canceled = true;
      },
    });
    if (!canceled) app.quit();
  }
}
const menuActions = new Map();
const Menu = {
  buildFromTemplate: (items) => items,
  setApplicationMenu(items) {
    menuActions.clear();
    const menus = items.map((menu, i) => ({
      ...menu,
      submenu: (menu.submenu || []).map((entry, j) => {
        const id = 'qy-' + i + '-' + j;
        if (win && entry.role === 'togglefullscreen') {
          menuActions.set(id, () => main.setFullScreen(!main.isFullScreen()));
          return { ...entry, role: undefined, id };
        }
        if (entry.click) menuActions.set(id, entry.click);
        return { ...entry, id };
      }),
    }));
    send({ type: 'menu', menus });
  },
};
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => execFileSync(helper, ['encrypt'], { input: text }),
  decryptString: (bytes) => execFileSync(helper, ['decrypt'], { input: bytes, encoding: 'utf8' }),
};
module.exports = { BrowserWindow, Menu, app, ipcMain, dialog, shell, session, safeStorage, protocol };
ipcMain.handle('native-print', (_, bytes) =>
  native('print', { bytes: require('./core.cjs').pdfBytes(bytes).toString('base64') }),
);
ipcMain.handle('native-print-html', async (_, html) => {
  if (typeof html !== 'string' || html.length > 128 * 1024 * 1024) throw Error('打印内容无效');
  const file = await require('./markdown-tools.cjs').tempHtml(html);
  try {
    const pdf = await native('pdf', { file, margins: { top: 0.65, bottom: 0.65, left: 0.65, right: 0.65 } });
    return await native('print', pdf);
  } finally {
    await fs.promises.rm(file, { force: true });
  }
});
require('./main.cjs');
async function receive(m) {
  if (m.event) {
    if (m.event === 'test-end' && process.env.QY_TAURI_TEST === '1') {
      app.emit('will-quit');
      process.exit(m.ok ? 0 : 1);
    }
    if (m.event === 'menu') menuActions.get(m.id)?.();
    if (m.event === 'close') main.close();
    if (m.event === 'quit') {
      app.emit('before-quit', { preventDefault() {} });
      main.close();
    }
    if (m.event === 'activate') app.emit('activate');
    if (m.event === 'drop') app.emit('second-instance', {}, ['app', ...m.paths]);
    if (m.event === 'focus') {
      main.focused = m.value;
      main.emit(m.value ? 'focus' : 'blur');
    }
    if (m.event === 'resize') {
      if (main.fullscreen !== m.fullscreen) {
        main.fullscreen = m.fullscreen;
        main.emit(m.fullscreen ? 'enter-full-screen' : 'leave-full-screen');
      }
      if (main.maximized !== m.maximized) {
        main.maximized = m.maximized;
        main.emit(m.maximized ? 'maximize' : 'unmaximize');
      }
    }
    return;
  }
  const { id, channel, args } = m;
  try {
    const event = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    if (channel === 'ready' && process.env.QY_TAURI_TEST === '1')
      setTimeout(() => send({ type: 'test' }), 400);
    if (['ready', 'finish-close'].includes(channel)) ipcMain.emit(channel, event);
    else if (!handlers.has(channel) || channel === 'drop') throw Error('未注册的桌面操作 ' + channel);
    const result = await handlers.get(channel)?.(event, ...args);
    send({ id, result });
  } catch (e) {
    send({ id, error: e.message });
  }
}
createInterface({ input: process.stdin })
  .on('line', (line) =>
    receive(
      JSON.parse(line, (_, v) =>
        v && typeof v.__qyBytes === 'string' && Object.keys(v).length === 1
          ? Buffer.from(v.__qyBytes, 'base64')
          : v,
      ),
    ),
  )
  .on('close', () => app.quit());

// Loaded before the shared preload API. The WebView has no filesystem or Node access.
((install) => {
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
  const report = (message) => invoke('report', { message: String(message).slice(0, 1500) });
  addEventListener(
    'error',
    (e) => report([e.message, e.filename, e.lineno, e.error?.stack, e.target?.src].join(' ')),
    true,
  );
  addEventListener('unhandledrejection', (e) => report(e.reason?.stack || e.reason));
  const pending = new Map(),
    listeners = new Map();
  let serial = 0;
  const encode = (value) => {
    if (value instanceof ArrayBuffer) value = new Uint8Array(value);
    if (!ArrayBuffer.isView(value)) {
      if (!value || typeof value !== 'object') return value;
      if (typeof value.toJSON === 'function') return value.toJSON();
      if (Array.isArray(value)) return value.map(encode);
      const result = Object.create(null);
      for (const key of Object.keys(value)) result[key] = encode(value[key]);
      return result;
    }
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (bytes.toBase64) return { __qyBytes: bytes.toBase64() };
    let data = '';
    for (let n = 0; n < bytes.length; n += 24576)
      data += btoa(String.fromCharCode(...bytes.subarray(n, n + 24576)));
    return { __qyBytes: data };
  };
  function decode(value) {
    if (!value || typeof value !== 'object') return value;
    if (typeof value.__qyBytes === 'string' && Object.keys(value).length === 1)
      return Uint8Array.fromBase64
        ? Uint8Array.fromBase64(value.__qyBytes)
        : Uint8Array.from(atob(value.__qyBytes), (c) => c.charCodeAt(0));
    for (const key of Object.keys(value)) value[key] = decode(value[key]);
    return value;
  }
  window.__qyReceive = (packet) => {
    if (packet.type === 'edit') return document.execCommand(packet.command, false, packet.word);
    if (packet.type === 'event') {
      for (const fn of listeners.get(packet.channel) || []) fn(null, ...decode(packet.args));
      return;
    }
    const p = pending.get(packet.id);
    if (!p) return;
    pending.delete(packet.id);
    if (packet.error) p.reject(new Error(packet.error));
    else p.resolve(decode(packet.result));
  };
  function request(channel, ...args) {
    const id = ++serial;
    return new Promise((resolve, reject) => {
      const payload = encode(args);
      pending.set(id, { resolve, reject });
      invoke('dispatch', { id, channel, args: payload }).catch((e) => {
        pending.delete(id);
        reject(new Error(String(e)));
      });
    });
  }
  const ipcRenderer = {
    invoke: request,
    send: request,
    sendSync: () => ({ style: 'unified' }),
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    removeListener(name, fn) {
      listeners.get(name)?.delete(fn);
    },
  };
  const process = { platform: 'darwin', argv: ['--qingye-rust-only'] };
  const contextBridge = {
    exposeInMainWorld(name, api) {
      api.printPdf = (bytes) => request('native-print', bytes);
      api.printMarkdown = (html) => request('native-print-html', html);
      Object.defineProperty(window, name, { value: Object.freeze(api) });
    },
  };
  const webUtils = {
    getPathForFile() {
      throw new Error('请将文件拖到主窗口');
    },
  };
  addEventListener('mousedown', (e) => {
    if (
      e.button === 0 &&
      e.target.closest('.titlebarDrag,#titlebar') &&
      !e.target.closest('button,input,a,.tab,[contenteditable]')
    )
      invoke('drag');
  });
  // Packaged as an IIFE with a second argument containing the shared preload definitions.
  install(contextBridge, ipcRenderer, webUtils, process);
})(/* PRELOAD */);

// Shared DOM / clipboard / HTML helpers used across UI modules.
export const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Writes text (and optionally HTML) to the clipboard, using navigator.clipboard for plain text
// when no custom HTML MIME flavor is needed, with a synthetic copy fallback.
export function writeClipboard({ text = '', html = '' } = {}, host = document.body) {
  const area = document.createElement('textarea');
  area.value = html ? (text || ' ') : text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  host.append(area);
  area.select();
  const handler = html ? e => { e.preventDefault(); e.clipboardData.setData('text/plain', text); e.clipboardData.setData('text/html', html); } : null;
  if (handler) document.addEventListener('copy', handler, { once: true, capture: true });
  try { document.execCommand('copy'); } finally { if (handler) document.removeEventListener('copy', handler, true); area.remove(); }
}

export async function copyPlainText(text, host = document.body) {
  try { await navigator.clipboard.writeText(text); }
  catch { writeClipboard({ text }, host); }
}

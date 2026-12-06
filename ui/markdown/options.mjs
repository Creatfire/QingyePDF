// Lightweight shared Markdown options and heading slug helper.
// Kept free of vendor imports so startup and UI chrome never pull in markdown-it/KaTeX/hljs.
export function slug(text) {
  return String(text).trim().toLowerCase().replace(/[\s]+/g, '-').replace(/[^\p{L}\p{N}\-_]/gu, '').replace(/-+/g, '-') || 'section';
}

export const renderOptions = { smartPunctuation: false, preserveBreaks: false, mathNumbering: 'none', epoch: 0 };

const listeners = new Set();
export function onRenderOptionsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setRenderOptions(next = {}) {
  const smart = !!next.smartPunctuation, breaks = !!next.preserveBreaks;
  const numbering = ['ams', 'all'].includes(next.mathNumbering) ? next.mathNumbering : 'none';
  if (smart === renderOptions.smartPunctuation && breaks === renderOptions.preserveBreaks && numbering === renderOptions.mathNumbering) return false;
  Object.assign(renderOptions, { smartPunctuation: smart, preserveBreaks: breaks, mathNumbering: numbering, epoch: renderOptions.epoch + 1 });
  for (const fn of listeners) fn(renderOptions);
  return true;
}

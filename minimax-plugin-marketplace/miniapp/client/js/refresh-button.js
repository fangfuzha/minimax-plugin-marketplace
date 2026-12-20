// Shared refresh button markup for panel, logs, source card and storage controls.
import { esc } from './dom.js';
import { ICONS } from './icons.js';
import { refreshWidthAttr } from './state.js';

function refreshButtonHtml(spec) {
  var s = spec || {};
  var attrs = ' data-action="' + esc(s.action) + '"';
  if (s.dataId !== undefined && s.dataId !== null) attrs += ' data-id="' + esc(s.dataId) + '"';
  attrs += ' data-focus-key="' + esc(s.focusKey) + '"';
  if (s.disabled) attrs += ' disabled';
  if (s.busy) attrs += ' aria-busy="true" aria-label="' + esc(s.busyLabel) + '"' + refreshWidthAttr(s.widthKey);
  return '<button type="button" class="btn btn-secondary btn-sm"' + attrs + '>' + (s.busy ? ICONS.refresh : esc(s.label)) + '</button>';
}

export { refreshButtonHtml };

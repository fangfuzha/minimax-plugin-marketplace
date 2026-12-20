import { ICONS } from './icons.js';
import { state, ui, confirmKind } from './state.js';

function $(id) { return document.getElementById(id); }
function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function iconImgHtml(url, variant, initial) {
  return '<img class="icon-img' + (variant ? ' icon-img-' + variant : '') + '" src="' + esc(url) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-initial="' + initial + '">';
}
function iconHtml(url, label, darkUrl) {
  var initial = esc(initialOf(label));
  var light = typeof url === 'string' && url.trim() ? url.trim() : '';
  var dark = typeof darkUrl === 'string' && darkUrl.trim() ? darkUrl.trim() : '';
  if (!light && !dark) {
    return '<span class="icon-box"><span class="icon-fallback" aria-hidden="true">' + initial + '</span></span>';
  }
  var imgs;
  if (light && dark) imgs = iconImgHtml(light, 'light', initial) + iconImgHtml(dark, 'dark', initial);
  else imgs = iconImgHtml(light || dark, '', initial);
  return '<span class="icon-box">' + imgs + '<span class="icon-fallback" hidden aria-hidden="true">' + initial + '</span></span>';
}
function initialOf(text) {
  var s = String(text || '?').trim();
  return s ? s.charAt(0).toUpperCase() : '?';
}
function loadingHtml(text) {
  return '<div class="loading-box" role="status"><span class="spinner" aria-hidden="true"></span><span>' + esc(text) + '</span></div>';
}
function skeletonHtml() {
  var card = '<div class="skeleton-card" aria-hidden="true"><span class="skeleton skeleton-icon"></span><span class="skeleton skeleton-line"></span><span class="skeleton skeleton-line short"></span><span class="skeleton skeleton-line"></span></div>';
  return '<div class="skeleton-grid" aria-hidden="true">' + card + card + card + card + card + card + '</div>';
}
function stateIcon(name) {
  return '<span class="state-icon" aria-hidden="true">' + (ICONS[name] || ICONS.empty) + '</span>';
}
function stateBoxHtml(spec) {
  var s = spec || {};
  var html = '<div class="state-box' + (s.error ? ' state-error' : '') + '">' + stateIcon(s.icon || 'empty');
  if (s.title) html += '<h3>' + esc(s.title) + '</h3>';
  if (s.body) html += '<p>' + esc(s.body) + '</p>';
  if (s.action) {
    var action = s.action;
    html += '<button type="button" class="btn ' + (action.variant || 'btn-secondary') + '" data-action="' + esc(action.action) + '"' + (action.attrs ? ' ' + action.attrs : '') + '>' + esc(action.label) + '</button>';
  }
  if (s.actionsHtml) html += s.actionsHtml;
  return html + '</div>';
}

function captureFocusKey() {
  var a = document.activeElement;
  return a && a.getAttribute ? a.getAttribute('data-focus-key') : null;
}
function hasFocusKey(root, key) {
  if (!root || !key) return false;
  var nodes = root.querySelectorAll('[data-focus-key]');
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].getAttribute('data-focus-key') === key) return true;
  }
  return false;
}
function lookupFocusKey(root, key) {
  if (!root || !key || typeof root.querySelectorAll !== 'function') return null;
  var nodes = root.querySelectorAll('[data-focus-key]');
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].getAttribute('data-focus-key') === key) return nodes[i];
  }
  return null;
}
function restoreFocusKey(root, key) {
  var node = lookupFocusKey(root, key);
  if (!node || node.disabled) return false;
  node.focus();
  return true;
}
// Focus the [data-focus-key] control and report what happened so callers can keep
// their own fallback: 'focused' | 'disabled' | 'missing'.
function focusKey(root, key) {
  var node = lookupFocusKey(root, key);
  if (!node) return 'missing';
  if (node.disabled || typeof node.focus !== 'function') return 'disabled';
  node.focus();
  return 'focused';
}

// Keep Tab inside the active modal: wrap from the last control to the first (and back
// with Shift). Invisible or stub elements without layout are treated as visible.
function trapFocus(event, container) {
  if (!container || typeof container.querySelectorAll !== 'function') return;
  var candidates = container.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
  var focusables = [];
  for (var i = 0; i < candidates.length; i++) {
    var visible = typeof candidates[i].getClientRects === 'function' ? candidates[i].getClientRects().length > 0 : true;
    if (visible) focusables.push(candidates[i]);
  }
  if (!focusables.length) {
    event.preventDefault();
    if (typeof container.focus === 'function') container.focus();
    return;
  }
  var first = focusables[0];
  var last = focusables[focusables.length - 1];
  var active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !container.contains(active)) {
      event.preventDefault();
      if (typeof last.focus === 'function') last.focus();
    }
  } else if (active === last || !container.contains(active)) {
    event.preventDefault();
    if (typeof first.focus === 'function') first.focus();
  }
}

// Roving tabindex math shared by tablists, settings/sources nav and radio groups.
// Returns -1 for keys the caller does not handle; callers decide which keys to pass.
function nextNavIndex(key, index, length) {
  if (!length || length < 1) return -1;
  var idx = typeof index === 'number' ? index : -1;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (idx + 1) % length;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (idx - 1 + length) % length;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return -1;
}

// Shared role="tab" button template. Callers pass attrs (data-action/data-*-tab)
// so each view keeps its own dispatch literals; id precedes aria-selected/tabindex.
function tabButtonHtml(spec) {
  var s = spec || {};
  var selected = !!s.selected;
  return '<button type="button" class="' + (s.className || '') + '" role="tab" id="' + esc(s.id) + '"' +
    (s.ariaControls ? ' aria-controls="' + esc(s.ariaControls) + '"' : '') +
    ' aria-selected="' + (selected ? 'true' : 'false') + '" tabindex="' + (selected ? '0' : '-1') + '"' +
    (s.attrs ? ' ' + s.attrs : '') +
    (s.focusKey ? ' data-focus-key="' + esc(s.focusKey) + '"' : '') + '>' +
    (s.innerHtml || '') + '</button>';
}

// Single source of truth for the background inertness of every overlay.
function syncAppInert() {
  var app = $('app');
  if (!app) return;
  app.inert = !!(state.drawer || confirmKind() || ui.colorPickerOpen || ui.sourceDetail);
}

export { $, esc, iconHtml, initialOf, loadingHtml, skeletonHtml, stateIcon, stateBoxHtml, captureFocusKey, hasFocusKey, restoreFocusKey, focusKey, trapFocus, nextNavIndex, tabButtonHtml, syncAppInert };

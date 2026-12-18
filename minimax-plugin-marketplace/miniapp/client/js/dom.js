import { ICONS } from './icons.js';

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
function restoreFocusKey(root, key) {
  if (!root || !key) return false;
  var nodes = root.querySelectorAll('[data-focus-key]');
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].getAttribute('data-focus-key') === key) {
      if (!nodes[i].disabled) { nodes[i].focus(); return true; }
      return false;
    }
  }
  return false;
}

export { $, esc, iconHtml, initialOf, loadingHtml, skeletonHtml, stateIcon, captureFocusKey, hasFocusKey, restoreFocusKey };

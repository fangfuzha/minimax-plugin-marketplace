// Custom macOS-style color picker modal (shared by accent, foreground and background settings).
import { $, esc } from './dom.js';
import { ICONS } from './icons.js';
import { t } from './i18n/index.js';

var pickerState = null;

function normalizeHex(value) {
  if (typeof value !== 'string') return '';
  var s = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) {
    s = '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) + s.charAt(3) + s.charAt(3);
  }
  return /^#[0-9a-f]{6}$/.test(s) ? s : '';
}
function hexToRgb(hex) {
  var normalized = normalizeHex(hex) || '#000000';
  return [
    parseInt(normalized.slice(1, 3), 16) / 255,
    parseInt(normalized.slice(3, 5), 16) / 255,
    parseInt(normalized.slice(5, 7), 16) / 255
  ];
}
function channelHex(n) {
  var v = Math.max(0, Math.min(255, Math.round(n)));
  var s = v.toString(16);
  return s.length < 2 ? '0' + s : s;
}
function rgbToHex(rgb) {
  return '#' + channelHex(rgb[0] * 255) + channelHex(rgb[1] * 255) + channelHex(rgb[2] * 255);
}
function rgbToHsv(rgb) {
  var r = rgb[0], g = rgb[1], b = rgb[2];
  var max = Math.max(r, g, b);
  var min = Math.min(r, g, b);
  var d = max - min;
  var h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  if (h < 0) h += 360;
  var s = max === 0 ? 0 : d / max;
  return { h: h, s: s, v: max };
}
function hsvToRgb(h, s, v) {
  var hh = ((h % 360) + 360) % 360;
  var c = v * s;
  var x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  var m = v - c;
  var r = 0, g = 0, b = 0;
  if (hh < 60) { r = c; g = x; b = 0; }
  else if (hh < 120) { r = x; g = c; b = 0; }
  else if (hh < 180) { r = 0; g = c; b = x; }
  else if (hh < 240) { r = 0; g = x; b = c; }
  else if (hh < 300) { r = x; g = 0; b = c; }
  else { r = c; g = 0; b = x; }
  return [r + m, g + m, b + m];
}
function hsvToHex(h, s, v) {
  return rgbToHex(hsvToRgb(h, s, v));
}
function clamp01(n) {
  return Math.max(0, Math.min(1, n));
}
function titleKeyFor(kind) {
  if (kind === 'foreground') return 'colorPicker.titleForeground';
  if (kind === 'background') return 'colorPicker.titleBackground';
  return 'colorPicker.titleAccent';
}
function triggerKeyFor(kind) {
  if (kind === 'foreground') return 'settings-foreground-custom';
  if (kind === 'background') return 'settings-appearance-custom';
  return 'accent-custom';
}
function currentHex() {
  if (!pickerState) return '#000000';
  if (pickerState.hex) return pickerState.hex;
  return hsvToHex(pickerState.h, pickerState.s, pickerState.v);
}
function pickerHtml() {
  var state = pickerState;
  var preview = currentHex();
  var sPct = Math.round(state.s * 100);
  var vPct = Math.round(state.v * 100);
  return '<div class="settings-head picker-head">' +
      '<h2 id="color-picker-title">' + esc(t(titleKeyFor(state.kind))) + '</h2>' +
      '<button type="button" class="icon-btn" data-action="close-color-picker" aria-label="' + esc(t('colorPicker.close')) + '" data-focus-key="picker-close">' + ICONS.close + '</button>' +
    '</div>' +
    '<div class="picker-body">' +
      '<div class="picker-sv" id="picker-sv" tabindex="0" role="slider" aria-label="' + esc(t('colorPicker.saturationBrightness')) + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + sPct + '" aria-valuetext="' + esc(t('colorPicker.svValue', { s: sPct, v: vPct })) + '">' +
        '<span class="picker-sv-thumb" id="picker-sv-thumb" aria-hidden="true"></span>' +
      '</div>' +
      '<div class="picker-row">' +
        '<label class="picker-label" for="picker-hue">' + esc(t('colorPicker.hue')) + '</label>' +
        '<input type="range" id="picker-hue" class="picker-hue" min="0" max="360" step="1" value="' + Math.round(state.h) + '" aria-label="' + esc(t('colorPicker.hue')) + '">' +
      '</div>' +
      '<div class="picker-row">' +
        '<span class="picker-preview" id="picker-preview" role="img" aria-label="' + esc(t('colorPicker.preview')) + '" style="background: ' + esc(preview) + '"></span>' +
        '<label class="picker-label picker-hex-label" for="picker-hex">' + esc(t('colorPicker.hexLabel')) + '</label>' +
        '<input type="text" id="picker-hex" class="picker-hex-input" value="' + esc(preview.toUpperCase()) + '" maxlength="7" spellcheck="false" autocomplete="off" aria-label="' + esc(t('colorPicker.hex')) + '" aria-invalid="false">' +
      '</div>' +
      '<p class="picker-error" id="picker-hex-error" role="alert" hidden></p>' +
    '</div>' +
    '<div class="dialog-actions picker-actions">' +
      '<button type="button" class="btn btn-secondary" data-action="cancel-color-picker" data-focus-key="picker-cancel">' + esc(t('common.cancel')) + '</button>' +
      '<button type="button" class="btn btn-primary" data-action="confirm-color-picker" data-focus-key="picker-confirm">' + esc(t('colorPicker.confirm')) + '</button>' +
    '</div>';
}
function syncVisuals(options) {
  var dialog = $('color-picker-dialog');
  if (!dialog || !pickerState) return;
  var state = pickerState;
  var hex = state.hex || hsvToHex(state.h, state.s, state.v);
  var sv = dialog.querySelector('#picker-sv');
  var thumb = dialog.querySelector('#picker-sv-thumb');
  var hue = dialog.querySelector('#picker-hue');
  var preview = dialog.querySelector('#picker-preview');
  var hexInput = dialog.querySelector('#picker-hex');
  if (sv && sv.style) {
    sv.style.background = 'linear-gradient(to top, #000, rgba(0, 0, 0, 0)), linear-gradient(to right, #fff, rgba(255, 255, 255, 0)), hsl(' + Math.round(state.h) + ', 100%, 50%)';
    var sPct = Math.round(state.s * 100);
    var vPct = Math.round(state.v * 100);
    sv.setAttribute('aria-valuenow', String(sPct));
    sv.setAttribute('aria-valuetext', t('colorPicker.svValue', { s: sPct, v: vPct }));
  }
  if (thumb && thumb.style) {
    thumb.style.left = (state.s * 100) + '%';
    thumb.style.top = ((1 - state.v) * 100) + '%';
  }
  if (hue) hue.value = String(Math.round(state.h));
  if (preview && preview.style) preview.style.background = hex;
  if (hexInput && (!options || options.syncInput !== false)) hexInput.value = hex.toUpperCase();
}
function setHexInvalid(invalid) {
  if (!pickerState) return;
  var dialog = $('color-picker-dialog');
  if (!dialog) return;
  pickerState.hexInvalid = !!invalid;
  var hexInput = dialog.querySelector('#picker-hex');
  var error = dialog.querySelector('#picker-hex-error');
  var confirmBtn = dialog.querySelector('[data-action="confirm-color-picker"]');
  if (hexInput) {
    hexInput.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    if (hexInput.classList && typeof hexInput.classList.toggle === 'function') hexInput.classList.toggle('invalid', !!invalid);
  }
  if (error) {
    error.hidden = !invalid;
    error.textContent = invalid ? t('colorPicker.invalidHex') : '';
  }
  if (confirmBtn) confirmBtn.disabled = !!invalid;
}
function applyFromHexInput(raw) {
  if (!pickerState) return;
  var normalized = normalizeHex(raw);
  if (!normalized) {
    setHexInvalid(true);
    return;
  }
  var hsv = rgbToHsv(hexToRgb(normalized));
  if (hsv.s > 0.0001) pickerState.h = hsv.h;
  pickerState.s = hsv.s;
  pickerState.v = hsv.v;
  pickerState.hex = normalized;
  setHexInvalid(false);
  syncVisuals({ syncInput: false });
}
function applyFromHsv() {
  if (!pickerState) return;
  pickerState.hex = hsvToHex(pickerState.h, pickerState.s, pickerState.v);
  setHexInvalid(false);
  syncVisuals();
}
function updateFromPointer(sv, event) {
  if (!pickerState || !sv || typeof sv.getBoundingClientRect !== 'function') return;
  var rect = sv.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return;
  pickerState.s = clamp01((event.clientX - rect.left) / rect.width);
  pickerState.v = 1 - clamp01((event.clientY - rect.top) / rect.height);
  applyFromHsv();
}
function wirePickerDialog(dialog) {
  var sv = dialog.querySelector('#picker-sv');
  var hue = dialog.querySelector('#picker-hue');
  var hexInput = dialog.querySelector('#picker-hex');
  if (sv && typeof sv.addEventListener === 'function') {
    sv.addEventListener('pointerdown', function (event) {
      if (!pickerState) return;
      event.preventDefault();
      pickerState.pointerId = event.pointerId;
      if (typeof sv.setPointerCapture === 'function') {
        try { sv.setPointerCapture(event.pointerId); } catch (e) {}
      }
      if (typeof sv.focus === 'function') sv.focus();
      updateFromPointer(sv, event);
    });
    sv.addEventListener('pointermove', function (event) {
      if (!pickerState || pickerState.pointerId === null || pickerState.pointerId === undefined) return;
      if (event.pointerId !== pickerState.pointerId) return;
      updateFromPointer(sv, event);
    });
    var endPointer = function (event) {
      if (!pickerState || pickerState.pointerId === null || pickerState.pointerId === undefined) return;
      if (event && event.pointerId !== undefined && event.pointerId !== pickerState.pointerId) return;
      if (typeof sv.releasePointerCapture === 'function') {
        try { sv.releasePointerCapture(pickerState.pointerId); } catch (e) {}
      }
      pickerState.pointerId = null;
    };
    sv.addEventListener('pointerup', endPointer);
    sv.addEventListener('pointercancel', endPointer);
    sv.addEventListener('keydown', function (event) {
      if (!pickerState) return;
      var key = event.key;
      var step = event.shiftKey ? 0.1 : 0.02;
      if (key === 'ArrowLeft') pickerState.s = clamp01(pickerState.s - step);
      else if (key === 'ArrowRight') pickerState.s = clamp01(pickerState.s + step);
      else if (key === 'ArrowUp') pickerState.v = clamp01(pickerState.v + step);
      else if (key === 'ArrowDown') pickerState.v = clamp01(pickerState.v - step);
      else return;
      event.preventDefault();
      applyFromHsv();
    });
  }
  if (hue && typeof hue.addEventListener === 'function') {
    hue.addEventListener('input', function () {
      if (!pickerState) return;
      var value = Number(hue.value);
      pickerState.h = isFinite(value) ? Math.max(0, Math.min(360, value)) : 0;
      applyFromHsv();
    });
    hue.addEventListener('change', function () {
      if (!pickerState) return;
      var value = Number(hue.value);
      pickerState.h = isFinite(value) ? Math.max(0, Math.min(360, value)) : 0;
      applyFromHsv();
    });
  }
  if (hexInput && typeof hexInput.addEventListener === 'function') {
    hexInput.addEventListener('input', function () { applyFromHexInput(hexInput.value); });
    hexInput.addEventListener('change', function () {
      if (!pickerState) return;
      var normalized = normalizeHex(hexInput.value);
      if (normalized) {
        hexInput.value = normalized.toUpperCase();
        applyFromHexInput(normalized);
      } else {
        setHexInvalid(true);
      }
    });
    hexInput.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (!pickerState || pickerState.hexInvalid) return;
      confirmColorPicker();
    });
  }
}
function openColorPicker(options) {
  var layer = $('color-picker-layer');
  var dialog = $('color-picker-dialog');
  var app = $('app');
  if (!layer || !dialog) return;
  var opts = options || {};
  var kind = opts.kind === 'background' ? 'background' : (opts.kind === 'foreground' ? 'foreground' : 'accent');
  var fallbackHex = kind === 'foreground' ? '#1d1d1f' : (kind === 'background' ? '#f5f5f7' : '#007aff');
  var hex = normalizeHex(opts.initialHex) || fallbackHex;
  var hsv = rgbToHsv(hexToRgb(hex));
  pickerState = {
    kind: kind,
    h: hsv.h,
    s: hsv.s,
    v: hsv.v,
    hex: hex,
    hexInvalid: false,
    pointerId: null,
    onConfirm: typeof opts.onConfirm === 'function' ? opts.onConfirm : null
  };
  if (app) app.inert = true;
  layer.hidden = false;
  dialog.innerHTML = pickerHtml();
  wirePickerDialog(dialog);
  setHexInvalid(false);
  syncVisuals();
  var sv = dialog.querySelector('#picker-sv');
  if (sv && typeof sv.focus === 'function') sv.focus();
  else if (typeof dialog.focus === 'function') dialog.focus();
}
function closeColorPicker() {
  var layer = $('color-picker-layer');
  var dialog = $('color-picker-dialog');
  var settingsPanel = $('panel-settings');
  var app = $('app');
  var kind = pickerState ? pickerState.kind : null;
  pickerState = null;
  if (layer) layer.hidden = true;
  if (dialog) dialog.innerHTML = '';
  if (app) app.inert = false;
  if (kind) {
    var target = settingsPanel ? settingsPanel.querySelector('[data-focus-key="' + triggerKeyFor(kind) + '"]') : null;
    if (target && typeof target.focus === 'function') target.focus();
    else {
      var settingsTab = $('tab-settings');
      if (settingsTab && typeof settingsTab.focus === 'function') settingsTab.focus();
    }
  }
}
function cancelColorPicker() {
  if (!pickerState) return;
  closeColorPicker();
}
function confirmColorPicker() {
  if (!pickerState || pickerState.hexInvalid) return;
  var hex = pickerState.hex;
  var onConfirm = pickerState.onConfirm;
  closeColorPicker();
  if (typeof onConfirm === 'function') onConfirm(hex);
}
function isColorPickerOpen() {
  return !!pickerState;
}
function handleColorPickerKey(event) {
  if (!pickerState) return false;
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelColorPicker();
    return true;
  }
  if (event.key !== 'Tab') return false;
  var dialog = $('color-picker-dialog');
  if (!dialog) return false;
  var candidates = dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
  var focusables = [];
  for (var i = 0; i < candidates.length; i++) {
    if (typeof candidates[i].getClientRects === 'function' ? candidates[i].getClientRects().length > 0 : true) focusables.push(candidates[i]);
  }
  if (!focusables.length) {
    event.preventDefault();
    if (typeof dialog.focus === 'function') dialog.focus();
    return true;
  }
  var first = focusables[0];
  var last = focusables[focusables.length - 1];
  var active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !dialog.contains(active)) { event.preventDefault(); last.focus(); }
  } else if (active === last || !dialog.contains(active)) {
    event.preventDefault();
    first.focus();
  }
  return true;
}

export {
  normalizeHex,
  hexToRgb,
  rgbToHsv,
  hsvToRgb,
  hsvToHex,
  openColorPicker,
  closeColorPicker,
  cancelColorPicker,
  confirmColorPicker,
  isColorPickerOpen,
  handleColorPickerKey
};

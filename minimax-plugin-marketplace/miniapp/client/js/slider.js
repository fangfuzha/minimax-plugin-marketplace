// Reusable custom slider component (role="slider"): track + thumb, pointer and keyboard driven.
// Pure functions only: no DOM globals are referenced at module top level.
var DEFAULT_MIN = 0;
var DEFAULT_MAX = 100;
var DEFAULT_STEP = 1;

function escapeAttr(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toNumber(value, fallback) {
  var n = Number(value);
  return isFinite(n) ? n : fallback;
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function roundValue(value) {
  return Math.round(value * 1000) / 1000;
}

function normalizeRange(options) {
  var opts = options || {};
  var min = toNumber(opts.min, DEFAULT_MIN);
  var max = toNumber(opts.max, DEFAULT_MAX);
  if (max < min) {
    var swap = min;
    min = max;
    max = swap;
  }
  var step = toNumber(opts.step, DEFAULT_STEP);
  if (!(step > 0)) step = DEFAULT_STEP;
  return { min: min, max: max, step: step };
}

function snapValue(raw, min, max, step) {
  var snapped = Math.round((raw - min) / step) * step + min;
  return roundValue(clampNumber(snapped, min, max));
}

function sliderHtml(options) {
  var opts = options || {};
  var range = normalizeRange(opts);
  var value = snapValue(toNumber(opts.value, range.min), range.min, range.max, range.step);
  var className = typeof opts.className === 'string' && opts.className ? ' ' + opts.className : '';
  var attrs = ' id="' + escapeAttr(opts.id) + '" class="slider' + escapeAttr(className) + '"' +
    ' role="slider" tabindex="0" aria-orientation="horizontal"' +
    ' aria-valuemin="' + escapeAttr(range.min) + '"' +
    ' aria-valuemax="' + escapeAttr(range.max) + '"' +
    ' aria-valuenow="' + escapeAttr(value) + '"';
  if (opts.valueText !== undefined && opts.valueText !== null && opts.valueText !== '') {
    attrs += ' aria-valuetext="' + escapeAttr(opts.valueText) + '"';
  }
  if (opts.ariaLabel) attrs += ' aria-label="' + escapeAttr(opts.ariaLabel) + '"';
  if (opts.ariaLabelledBy) attrs += ' aria-labelledby="' + escapeAttr(opts.ariaLabelledBy) + '"';
  if (opts.ariaDescribedBy) attrs += ' aria-describedby="' + escapeAttr(opts.ariaDescribedBy) + '"';
  return '<div' + attrs + '><span class="slider-thumb" aria-hidden="true"></span></div>';
}

function updateSlider(root, options) {
  if (!root) return;
  var opts = options || {};
  var min = toNumber(opts.min, DEFAULT_MIN);
  var max = toNumber(opts.max, DEFAULT_MAX);
  if (max < min) {
    var swap = min;
    min = max;
    max = swap;
  }
  var value = roundValue(clampNumber(toNumber(opts.value, min), min, max));
  if (typeof root.setAttribute === 'function') {
    root.setAttribute('aria-valuenow', String(value));
    if (opts.valueText !== undefined && opts.valueText !== null && opts.valueText !== '') {
      root.setAttribute('aria-valuetext', String(opts.valueText));
    }
  }
  var thumb = typeof root.querySelector === 'function' ? root.querySelector('.slider-thumb') : null;
  if (thumb && thumb.style) {
    var pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
    thumb.style.left = Math.round(clampNumber(pct, 0, 100) * 100) / 100 + '%';
  }
}

function wireSlider(root, options) {
  if (!root || typeof root.addEventListener !== 'function') return;
  var opts = options || {};
  var range = normalizeRange(opts);
  var pageStep = toNumber(opts.pageStep, 10);
  var activePointerId = null;
  var dragging = false;

  function currentValue() {
    var raw = typeof opts.getValue === 'function' ? opts.getValue() : range.min;
    return roundValue(clampNumber(toNumber(raw, range.min), range.min, range.max));
  }
  function valueText(value) {
    return typeof opts.formatValue === 'function' ? opts.formatValue(value) : undefined;
  }
  function apply(value) {
    var next = roundValue(clampNumber(value, range.min, range.max));
    if (typeof opts.setValue === 'function') opts.setValue(next);
    updateSlider(root, { min: range.min, max: range.max, value: next, valueText: valueText(next) });
  }
  function valueFromPointer(event) {
    if (typeof root.getBoundingClientRect !== 'function') return null;
    var rect = root.getBoundingClientRect();
    if (!rect || !rect.width) return null;
    var ratio = clampNumber((event.clientX - rect.left) / rect.width, 0, 1);
    return snapValue(range.min + ratio * (range.max - range.min), range.min, range.max, range.step);
  }

  root.addEventListener('pointerdown', function (event) {
    if (!event) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    dragging = true;
    activePointerId = event.pointerId === undefined ? null : event.pointerId;
    if (activePointerId !== null && typeof root.setPointerCapture === 'function') {
      try { root.setPointerCapture(activePointerId); } catch (e) {}
    }
    if (typeof root.focus === 'function') root.focus();
    var value = valueFromPointer(event);
    if (value !== null) apply(value);
  });
  root.addEventListener('pointermove', function (event) {
    if (!event || !dragging) return;
    if (event.pointerId !== undefined && event.pointerId !== activePointerId) return;
    var value = valueFromPointer(event);
    if (value !== null) apply(value);
  });
  function endPointer(event) {
    if (!dragging) return;
    if (event && event.pointerId !== undefined && activePointerId !== null && event.pointerId !== activePointerId) return;
    if (activePointerId !== null && typeof root.releasePointerCapture === 'function') {
      try { root.releasePointerCapture(activePointerId); } catch (e) {}
    }
    dragging = false;
    activePointerId = null;
  }
  root.addEventListener('pointerup', endPointer);
  root.addEventListener('pointercancel', endPointer);

  root.addEventListener('keydown', function (event) {
    if (!event) return;
    var key = event.key;
    var multiplier = event.shiftKey ? 10 : 1;
    var next = null;
    if (key === 'ArrowRight' || key === 'ArrowUp') next = currentValue() + range.step * multiplier;
    else if (key === 'ArrowLeft' || key === 'ArrowDown') next = currentValue() - range.step * multiplier;
    else if (key === 'PageUp') next = currentValue() + pageStep;
    else if (key === 'PageDown') next = currentValue() - pageStep;
    else if (key === 'Home') next = range.min;
    else if (key === 'End') next = range.max;
    else return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    apply(next);
  });
}

export { sliderHtml, updateSlider, wireSlider };

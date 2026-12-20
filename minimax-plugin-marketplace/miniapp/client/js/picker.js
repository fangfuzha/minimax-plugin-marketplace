// Reusable custom dropdown picker shared by the market filters and settings selects.
import { ui } from './state.js';
import { $, esc } from './dom.js';
import { ICONS } from './icons.js';


function normalizeOptions(options) {
  return (Array.isArray(options) ? options : []).map(function (opt) {
    var value = opt && opt.value !== undefined && opt.value !== null ? String(opt.value) : '';
    var label = opt && opt.label !== undefined && opt.label !== null ? String(opt.label) : value;
    return { value: value, label: label };
  });
}
function findLabel(options, value) {
  var wanted = value === undefined || value === null ? '' : String(value);
  for (var i = 0; i < options.length; i++) if (options[i].value === wanted) return options[i].label;
  return options.length ? options[0].label : '';
}
function pickerMenuHtml(options, selectedValue, pickerId) {
  var list = normalizeOptions(options);
  var selected = selectedValue === undefined || selectedValue === null ? '' : String(selectedValue);
  return list.map(function (opt, index) {
    var isSelected = opt.value === selected;
    return '<button type="button" class="picker-option' + (isSelected ? ' is-selected' : '') + '"' +
      ' role="option" aria-selected="' + (isSelected ? 'true' : 'false') + '" tabindex="-1"' +
      ' data-action="pick-option" data-picker-id="' + esc(pickerId) + '" data-value="' + esc(opt.value) + '"' +
      ' data-focus-key="picker-option-' + esc(pickerId) + '-' + index + '">' +
      '<span class="picker-option-label">' + esc(opt.label) + '</span>' +
      '<span class="picker-option-check" aria-hidden="true">' + (isSelected ? ICONS.check : '') + '</span>' +
    '</button>';
  }).join('');
}

// Menus are looked up through the trigger's data-picker-menu so a picker can reuse an existing id.
function menuIdFor(pickerId) {
  var trigger = pickerId ? $(pickerId) : null;
  var menuId = trigger && typeof trigger.getAttribute === 'function' ? trigger.getAttribute('data-picker-menu') : null;
  return menuId || ((pickerId || '') + '-menu');
}

// In-place sync for pickers declared statically in index.html (the market filters).
function syncPicker(spec) {
  var cfg = spec || {};
  var pickerId = cfg.pickerId;
  if (!pickerId) return;
  var trigger = $(pickerId);
  var menu = $(menuIdFor(pickerId));
  var valueEl = $(pickerId + '-value');
  if (!trigger || !menu || !valueEl) return;
  var options = normalizeOptions(cfg.options);
  var open = !!cfg.open;
  var sig = JSON.stringify(options) + '|' + String(cfg.value === undefined || cfg.value === null ? '' : cfg.value);
  var focusInMenu = !!(typeof document !== 'undefined' && document.activeElement && typeof menu.contains === 'function' && menu.contains(document.activeElement));
  if (menu.getAttribute('data-sig') !== sig) {
    menu.innerHTML = pickerMenuHtml(options, cfg.value, pickerId);
    menu.setAttribute('data-sig', sig);
    if (open && focusInMenu && typeof menu.querySelector === 'function') {
      var selectedOption = menu.querySelector('.picker-option.is-selected');
      if (selectedOption && typeof selectedOption.focus === 'function') selectedOption.focus();
    }
  }
  valueEl.textContent = findLabel(options, cfg.value);
  var ariaLabel = cfg.ariaLabel || '';
  menu.setAttribute('aria-label', ariaLabel);
  trigger.setAttribute('aria-label', ariaLabel);
  menu.hidden = !open;
  trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) positionPickerMenu(pickerId);
}

// Full picker markup for dynamically rendered pickers (settings).
function pickerHtml(spec) {
  var cfg = spec || {};
  var id = cfg.id || '';
  var menuId = cfg.menuId || (id + '-menu');
  var options = normalizeOptions(cfg.options);
  var open = !!cfg.open;
  var labelledBy = cfg.ariaLabelledBy || '';
  var ariaLabel = cfg.ariaLabel || '';
  var rootClass = cfg.rootClass ? ' ' + cfg.rootClass : '';
  var triggerAttrs = '';
  if (ariaLabel) triggerAttrs += ' aria-label="' + esc(ariaLabel) + '"';
  if (labelledBy) triggerAttrs += ' aria-labelledby="' + esc(labelledBy) + '"';
  if (cfg.focusKey) triggerAttrs += ' data-focus-key="' + esc(cfg.focusKey) + '"';
  if (cfg.disabled) triggerAttrs += ' disabled';
  var menuAttrs = labelledBy ? ' aria-labelledby="' + esc(labelledBy) + '"' : (ariaLabel ? ' aria-label="' + esc(ariaLabel) + '"' : '');
  var triggerInner = typeof cfg.triggerInnerHtml === 'string'
    ? cfg.triggerInnerHtml
    : '<span class="picker-value" id="' + esc(id) + '-value">' + esc(findLabel(options, cfg.value)) + '</span>' +
      '<span class="picker-chevron" aria-hidden="true">' + ICONS.chevron + '</span>';
  var menuInner = typeof cfg.menuInnerHtml === 'string' ? cfg.menuInnerHtml : pickerMenuHtml(options, cfg.value, id);
  return '<div class="picker' + rootClass + '" data-picker-root="' + esc(id) + '"' + (cfg.rootAttrs ? ' ' + cfg.rootAttrs : '') + '>' +
    '<button type="button" id="' + esc(id) + '" class="picker-trigger" data-action="toggle-picker" data-picker-id="' + esc(id) + '" data-picker-menu="' + esc(menuId) + '" aria-haspopup="listbox" aria-expanded="' + (open ? 'true' : 'false') + '" aria-controls="' + esc(menuId) + '"' + triggerAttrs + '>' +
      triggerInner +
    '</button>' +
    '<div class="picker-menu" id="' + esc(menuId) + '" role="listbox"' + menuAttrs + (open ? '' : ' hidden') + '>' + menuInner + '</div>' +
  '</div>';
}

function focusPickerTrigger(pickerId) {
  var trigger = $(pickerId);
  if (trigger && typeof trigger.focus === 'function') trigger.focus();
}

function closePicker(restoreFocus) {
  var id = ui.openPicker;
  if (!id) return false;
  ui.openPicker = null;
  var trigger = $(id);
  var menu = $(menuIdFor(id));
  if (trigger && typeof trigger.setAttribute === 'function') trigger.setAttribute('aria-expanded', 'false');
  if (menu) menu.hidden = true;
  if (restoreFocus) focusPickerTrigger(id);
  return true;
}

function togglePicker(pickerId) {
  if (!pickerId) return false;
  if (ui.openPicker === pickerId) {
    closePicker(true);
    return false;
  }
  if (ui.openPicker) closePicker(false);
  ui.openPicker = pickerId;
  var trigger = $(pickerId);
  var menu = $(menuIdFor(pickerId));
  if (trigger && typeof trigger.setAttribute === 'function') trigger.setAttribute('aria-expanded', 'true');
  if (menu) menu.hidden = false;
  positionPickerMenu(pickerId);
  if (menu && typeof menu.querySelector === 'function') {
    var option = menu.querySelector('.picker-option.is-selected');
    if (!option && typeof menu.querySelectorAll === 'function') {
      var all = menu.querySelectorAll('[data-action="pick-option"]');
      option = all && all.length ? all[0] : null;
    }
    if (option && typeof option.focus === 'function') option.focus();
  }
  return true;
}

// Keeps an open menu inside the viewport: right-aligns near the right edge and flips above near the bottom.
function positionPickerMenu(pickerId) {
  if (!pickerId || typeof window === 'undefined') return false;
  var trigger = $(pickerId);
  var menu = $(menuIdFor(pickerId));
  if (!trigger || !menu || typeof trigger.getBoundingClientRect !== 'function') return false;
  var rect = trigger.getBoundingClientRect() || {};
  var menuRect = typeof menu.getBoundingClientRect === 'function' ? menu.getBoundingClientRect() : null;
  var menuWidth = menuRect && menuRect.width ? menuRect.width : (menu.offsetWidth || rect.width || 0);
  var menuHeight = menuRect && menuRect.height ? menuRect.height : (menu.offsetHeight || 0);
  var vw = window.innerWidth || 0;
  var vh = window.innerHeight || 0;
  var margin = 8;
  var right = typeof rect.right === 'number' ? rect.right : (rect.left || 0) + (rect.width || 0);
  var top = typeof rect.top === 'number' ? rect.top : 0;
  var bottom = typeof rect.bottom === 'number' ? rect.bottom : top + (rect.height || 0);
  if (typeof menu.setAttribute !== 'function' || typeof menu.removeAttribute !== 'function') return true;
  if (vw > 0 && right + menuWidth > vw - margin) menu.setAttribute('data-align', 'end');
  else menu.removeAttribute('data-align');
  if (vh > 0 && menuHeight > 0 && bottom + 4 + menuHeight > vh - margin && top - 4 - menuHeight >= margin) menu.setAttribute('data-flip', 'up');
  else menu.removeAttribute('data-flip');
  return true;
}

function optionButtons(menu) {
  if (!menu || typeof menu.querySelectorAll !== 'function') return [];
  var nodes = menu.querySelectorAll('[data-action="pick-option"]');
  return nodes ? Array.prototype.slice.call(nodes) : [];
}
function handlePickerKey(event) {
  if (!event || !event.key) return false;
  if (event.key === 'Escape' && ui.openPicker) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    closePicker(true);
    return true;
  }
  var target = event.target;
  var action = target && typeof target.getAttribute === 'function' ? target.getAttribute('data-action') : null;
  if (!ui.openPicker) {
    if (action === 'toggle-picker' && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      togglePicker(target.getAttribute('data-picker-id'));
      return true;
    }
    return false;
  }
  var menu = $(menuIdFor(ui.openPicker));
  var options = optionButtons(menu);
  if (!options.length) return false;
  if (action === 'pick-option' && ['ArrowDown', 'ArrowUp', 'Home', 'End'].indexOf(event.key) !== -1) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    var idx = options.indexOf(target);
    if (idx === -1) idx = 0;
    if (event.key === 'ArrowDown') idx = (idx + 1) % options.length;
    else if (event.key === 'ArrowUp') idx = (idx - 1 + options.length) % options.length;
    else if (event.key === 'Home') idx = 0;
    else idx = options.length - 1;
    if (options[idx] && typeof options[idx].focus === 'function') options[idx].focus();
    return true;
  }
  if (event.key === 'Tab') {
    closePicker(false);
    return false;
  }
  return false;
}

export { pickerMenuHtml, syncPicker, pickerHtml, focusPickerTrigger, closePicker, togglePicker, handlePickerKey, positionPickerMenu };

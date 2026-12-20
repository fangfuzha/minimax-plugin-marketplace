import { ui, env, ACCENT_ORDER, ACCENTS, APPEARANCE_MODES, FOREGROUND_MODES, LANG_MODES } from '../state.js';
import { $, esc, captureFocusKey, focusKey, nextNavIndex, tabButtonHtml } from '../dom.js';
import { ICONS } from '../icons.js';
import { t, setLangMode } from '../i18n/index.js';
import { setAccent, setAppearance, setBackgroundCustom, setForeground, setForegroundCustom, getEffectiveAccentHex, getEffectiveForegroundHex, getDefaultBackgroundHex, normalizeHexColor, isHexColor } from '../theme.js';
import { openColorPicker } from '../color-picker.js';
import { networkSectionHtml } from './settings/network-section.js';
import { syncSectionHtml } from './settings/sync-section.js';
import { storageSectionHtml } from './settings/storage-section.js';
import { aboutSectionHtml } from './settings/about-section.js';
import { loadSettingsBundle } from './settings/actions.js';
import { renderUpdateIndicators } from '../update-indicator.js';

var SETTINGS_SECTIONS = [
  { id: 'appearance', labelKey: 'settings.tabAppearance' },
  { id: 'network', labelKey: 'settings.tabNetwork' },
  { id: 'sync', labelKey: 'settings.tabSync' },
  { id: 'storage', labelKey: 'settings.tabStorage' },
  { id: 'about', labelKey: 'settings.tabAbout' }
];
function normalizeSettingsSection(section) {
  for (var i = 0; i < SETTINGS_SECTIONS.length; i++) {
    if (SETTINGS_SECTIONS[i].id === section) return section;
  }
  return 'appearance';
}
function settingsNavHtml(active) {
  var items = SETTINGS_SECTIONS.map(function (section) {
    var selected = section.id === active;
    var dot = section.id === 'sync'
      ? '<span class="nav-update-dot" id="settings-sync-update-dot" aria-hidden="true"' + (ui.marketUpdate.updateAvailable ? '' : ' hidden') + '></span>'
      : '';
    return tabButtonHtml({
      className: 'settings-nav-item',
      id: 'settings-tab-' + section.id,
      ariaControls: 'settings-pane-' + section.id,
      selected: selected,
      attrs: 'data-action="set-settings-section" data-settings-tab="' + esc(section.id) + '"',
      focusKey: 'settings-section-' + section.id,
      innerHtml: esc(t(section.labelKey)) + dot
    });
  }).join('');
  return '<nav class="settings-nav" id="settings-nav" role="tablist" aria-label="' + esc(t('settings.navLabel')) + '">' + items + '</nav>';
}
function settingsPaneHtml(id, active, inner) {
  var hidden = id !== active;
  return '<div class="settings-pane" id="settings-pane-' + esc(id) + '" role="tabpanel" aria-labelledby="settings-tab-' + esc(id) + '" data-settings-pane="' + esc(id) + '"' + (hidden ? ' hidden' : '') + '>' + inner + '</div>';
}

function segmentedOptionHtml(spec) {
  var s = spec || {};
  return '<button type="button" class="segmented-option" role="radio" aria-checked="' + (s.checked ? 'true' : 'false') + '" tabindex="' + (s.checked ? '0' : '-1') + '" data-action="' + esc(s.action) + '" ' + s.dataAttr + '="' + esc(s.value) + '" data-focus-key="' + esc(s.focusPrefix + s.value) + '">' +
    '<span>' + esc(t(s.labelKey)) + '</span>' +
    '<span class="segmented-check" aria-hidden="true">' + ICONS.check + '</span>' +
  '</button>';
}
function settingsHtml() {
  var customAccentActive = isHexColor(env.accentMode);
  var customAccentValue = getEffectiveAccentHex();
  var accentOptions = ACCENT_ORDER.map(function (value) {
    var checked = env.accentMode === value;
    return '<button type="button" class="accent-option" role="radio" aria-checked="' + (checked ? 'true' : 'false') + '" tabindex="' + (checked ? '0' : '-1') + '" data-action="set-accent" data-accent-value="' + esc(value) + '" data-focus-key="accent-' + esc(value) + '">' +
      '<span class="accent-swatch accent-swatch-' + esc(value) + '" aria-hidden="true"></span>' +
      '<span class="accent-name">' + esc(t(ACCENTS[value].labelKey)) + '</span>' +
      '<span class="accent-check" aria-hidden="true">' + ICONS.check + '</span>' +
    '</button>';
  }).join('');
  accentOptions += '<button type="button" class="accent-option accent-option-custom" role="radio" aria-checked="' + (customAccentActive ? 'true' : 'false') + '" tabindex="' + (customAccentActive ? '0' : '-1') + '" data-action="set-accent" data-accent-value="' + esc(customAccentValue) + '" data-focus-key="accent-custom" data-accent-custom-option>' +
    '<span class="accent-swatch accent-swatch-custom" aria-hidden="true" style="background: ' + esc(customAccentValue) + '"></span>' +
    '<span class="accent-name">' + esc(t('settings.accent.custom')) + '</span>' +
    '<span class="accent-check" aria-hidden="true">' + ICONS.check + '</span>' +
  '</button>';
  var foregroundOptions = FOREGROUND_MODES.map(function (mode) {
    return segmentedOptionHtml({ checked: env.foregroundMode === mode.value, action: 'set-foreground', dataAttr: 'data-foreground-mode', value: mode.value, focusPrefix: 'settings-foreground-', labelKey: mode.labelKey });
  }).join('');
  var appearanceOptions = APPEARANCE_MODES.map(function (mode) {
    return segmentedOptionHtml({ checked: env.appearanceMode === mode.value, action: 'set-appearance', dataAttr: 'data-appearance-mode', value: mode.value, focusPrefix: 'settings-appearance-', labelKey: mode.labelKey });
  }).join('');
  var langOptions = LANG_MODES.map(function (mode) {
    return segmentedOptionHtml({ checked: env.langMode === mode.value, action: 'set-lang', dataAttr: 'data-lang-mode', value: mode.value, focusPrefix: 'settings-lang-', labelKey: mode.labelKey });
  }).join('');
  var active = normalizeSettingsSection(ui.settingsSection);
  var appearanceHtml =
      '<section class="settings-group">' +
        '<h3 class="settings-group-title" id="settings-foreground-title">' + esc(t('settings.foregroundTitle')) + '</h3>' +
        '<div class="settings-card">' +
          '<div class="segmented segmented-foreground" role="radiogroup" aria-labelledby="settings-foreground-title" data-group="foreground">' + foregroundOptions + '</div>' +
        '</div>' +
      '</section>' +
      '<section class="settings-group">' +
        '<h3 class="settings-group-title" id="settings-appearance-title">' + esc(t('settings.appearanceTitle')) + '</h3>' +
        '<div class="settings-card">' +
          '<div class="segmented segmented-appearance" role="radiogroup" aria-labelledby="settings-appearance-title" data-group="appearance">' + appearanceOptions + '</div>' +
        '</div>' +
      '</section>' +
      '<section class="settings-group">' +
        '<h3 class="settings-group-title" id="settings-accent-title">' + esc(t('settings.accentTitle')) + '</h3>' +
        '<div class="settings-card">' +
          '<div class="accent-grid" role="radiogroup" aria-labelledby="settings-accent-title" data-group="accent">' + accentOptions + '</div>' +
        '</div>' +
      '</section>' +
      '<section class="settings-group">' +
        '<h3 class="settings-group-title" id="settings-lang-title">' + esc(t('settings.langTitle')) + '</h3>' +
        '<div class="settings-card"><div class="segmented" role="radiogroup" aria-labelledby="settings-lang-title" data-group="lang">' + langOptions + '</div></div>' +
      '</section>';
  return '<div class="settings-body">' +
      settingsNavHtml(active) +
      settingsPaneHtml('appearance', active, appearanceHtml) +
      settingsPaneHtml('network', active, networkSectionHtml()) +
      settingsPaneHtml('sync', active, syncSectionHtml()) +
      settingsPaneHtml('storage', active, storageSectionHtml()) +
      settingsPaneHtml('about', active, aboutSectionHtml()) +
    '</div>';
}
function syncRadioGroup(scope, group, dataAttr, activeValue) {
  var radios = scope.querySelectorAll('[data-group="' + group + '"] [role="radio"]');
  for (var i = 0; i < radios.length; i++) {
    var radio = radios[i];
    var checked = activeValue === radio.getAttribute(dataAttr);
    radio.setAttribute('aria-checked', checked ? 'true' : 'false');
    radio.setAttribute('tabindex', checked ? '0' : '-1');
  }
}
function syncSettingsCustomControls(root) {
  var scope = root || document;
  var customAccentActive = isHexColor(env.accentMode);
  var accentValue = getEffectiveAccentHex();
  var radios = scope.querySelectorAll('[data-group="accent"] [role="radio"]');
  for (var i = 0; i < radios.length; i++) {
    var radio = radios[i];
    var isCustom = radio.getAttribute('data-accent-custom-option') !== null;
    var value = radio.getAttribute('data-accent-value');
    var checked = isCustom ? customAccentActive : (env.accentMode === value);
    radio.setAttribute('aria-checked', checked ? 'true' : 'false');
    radio.setAttribute('tabindex', checked ? '0' : '-1');
    if (isCustom) {
      radio.setAttribute('data-accent-value', accentValue);
      var swatch = radio.querySelector('.accent-swatch-custom');
      if (swatch && swatch.style) swatch.style.background = accentValue;
    }
  }
  syncRadioGroup(scope, 'foreground', 'data-foreground-mode', env.foregroundMode);
  syncRadioGroup(scope, 'appearance', 'data-appearance-mode', env.appearanceMode);
}
function activateAccentOption(target, options) {
  if (!target) return;
  var openPicker = !options || options.openPicker !== false;
  var isCustom = target.getAttribute('data-accent-custom-option') !== null;
  if (!isCustom) {
    setAccent(target.getAttribute('data-accent-value'));
    return;
  }
  var initialHex = getEffectiveAccentHex();
  setAccent(initialHex, { render: false });
  syncSettingsCustomControls(document);
  if (openPicker) {
    openColorPicker({
      kind: 'accent',
      initialHex: initialHex,
      onConfirm: function (hex) { setAccent(hex); }
    });
  }
}
function activateForegroundOption(mode, options) {
  var openPicker = !options || options.openPicker !== false;
  if (mode !== 'custom') {
    setForeground(mode);
    return;
  }
  var initialHex = normalizeHexColor(env.foregroundCustom) || getEffectiveForegroundHex();
  setForegroundCustom(initialHex, { render: false });
  syncSettingsCustomControls(document);
  if (openPicker) {
    openColorPicker({
      kind: 'foreground',
      initialHex: initialHex,
      onConfirm: function (hex) { setForegroundCustom(hex); }
    });
  }
}
function activateAppearanceOption(mode, options) {
  var openPicker = !options || options.openPicker !== false;
  if (mode !== 'custom') {
    setAppearance(mode);
    return;
  }
  var initialHex = normalizeHexColor(env.backgroundCustom) || getDefaultBackgroundHex();
  setBackgroundCustom(initialHex, { render: false });
  syncSettingsCustomControls(document);
  if (openPicker) {
    openColorPicker({
      kind: 'background',
      initialHex: initialHex,
      onConfirm: function (hex) { setBackgroundCustom(hex); }
    });
  }
}
function renderSettings() {
  var panel = $('panel-settings');
  if (!panel) return;
  var key = ui.focusSettings || captureFocusKey();
  ui.focusSettings = null;
  panel.innerHTML = settingsHtml();
  renderUpdateIndicators();
  if (!key) return;
  // Busy controls are disabled during a rerender; keep the key so the next render restores focus.
  if (focusKey(panel, key) === 'disabled') ui.focusSettings = key;
}
function setSettingsSection(section) {
  var next = normalizeSettingsSection(section);
  ui.settingsSection = next;
  ui.focusSettings = 'settings-section-' + next;
  renderSettings();
}
function enterSettings() {
  ui.settingsSection = normalizeSettingsSection(ui.settingsSection);
  ui.focusSettings = null;
  ui.settingsError = null;
  ui.settingsStorageError = null;
  ui.settingsAboutError = null;
  ui.settingsErrors = {};
  ui.settingsNotices = {};
  ui.settingsDrafts.githubProxyUrls = null;
  ui.selfUpdateLinkReport = null;
  ui.syncError = null;
  ui.syncReport = null;
  ui.selfUpdateCheck = null;
  ui.selfUpdateResult = null;
  ui.settingsStorageReport = null;
  ui.aboutReport = null;
  renderSettings();
  if (typeof fetch === 'function' && typeof document !== 'undefined' && document.body) {
    loadSettingsBundle();
  }
}
function handleSettingsRadioKey(event) {
  var key = event.key;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Home' && key !== 'End') return false;
  var active = document.activeElement;
  if (!active || !active.getAttribute || active.getAttribute('role') !== 'radio') return false;
  var group = active.closest ? active.closest('[role="radiogroup"]') : null;
  if (!group) return false;
  var groupName = group.getAttribute('data-group');
  var options = group.querySelectorAll('[role="radio"]');
  var idx = -1;
  for (var i = 0; i < options.length; i++) {
    if (options[i] === active) { idx = i; break; }
  }
  if (idx === -1) return false;
  var next = nextNavIndex(key, idx, options.length);
  if (next === -1) return false;
  event.preventDefault();
  var target = options[next];
  if (groupName === 'accent') activateAccentOption(target, { openPicker: false });
  else if (groupName === 'foreground') activateForegroundOption(target.getAttribute('data-foreground-mode'), { openPicker: false });
  else if (groupName === 'appearance') activateAppearanceOption(target.getAttribute('data-appearance-mode'), { openPicker: false });
  else if (groupName === 'lang') setLangMode(target.getAttribute('data-lang-mode'));
  if (groupName !== 'lang' && document.contains && document.contains(target) && typeof target.focus === 'function') {
    target.focus();
  }
  return true;
}

export { SETTINGS_SECTIONS, settingsHtml, syncSettingsCustomControls, activateAccentOption, activateForegroundOption, activateAppearanceOption, renderSettings, enterSettings, setSettingsSection, handleSettingsRadioKey };

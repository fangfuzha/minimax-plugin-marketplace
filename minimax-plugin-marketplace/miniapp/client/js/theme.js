import { env, ui, KEY_ACCENT, KEY_APPEARANCE, KEY_BACKGROUND, KEY_FOREGROUND, KEY_FOREGROUND_COLOR, ACCENTS, hooks } from './state.js';
import { normalizeLang, effectiveLang, applyLanguage } from './i18n/index.js';

var DEFAULT_CUSTOM_ACCENT = '#007aff';
var SYSTEM_ACCENT_LIGHT = '#007aff';
var SYSTEM_ACCENT_DARK = '#0a84ff';
var FALLBACK_BG_LIGHT = '#f5f5f7';
var FALLBACK_BG_DARK = '#1e1e1e';
var ACCENT_PRESET_HEX = {
  purple: '#af52de',
  pink: '#ff2d55',
  orange: '#ff9500',
  green: '#34c759'
};
var LIGHT_TONE_LUMINANCE = 0.179;
var MIN_TEXT_CONTRAST = 4.5;
var FOREGROUND_TEXT_DARK = '#1d1d1f';
var FOREGROUND_TEXT_LIGHT = '#f5f5f7';
var FOREGROUND_DARK_VARS = {
  '--mcode-text': '#1d1d1f',
  '--mcode-text-muted': '#6e6e73',
  '--mcode-text-subtle': '#86868b'
};
var FOREGROUND_LIGHT_VARS = {
  '--mcode-text': '#f5f5f7',
  '--mcode-text-muted': '#a1a1a6',
  '--mcode-text-subtle': '#8e8e93'
};
var CUSTOM_ACCENT_VARS = [
  '--mcode-accent',
  '--mcode-accent-rgb',
  '--mcode-accent-hover',
  '--mcode-accent-text',
  '--mcode-primary-action-text'
];
var CUSTOM_BACKGROUND_VARS = [
  '--mcode-bg',
  '--mcode-bg-secondary',
  '--mcode-surface',
  '--mcode-surface-muted',
  '--mcode-surface-hover',
  '--mcode-control-bg',
  '--mcode-control-border',
  '--mcode-sidebar-bg',
  '--mcode-toolbar-bg',
  '--mcode-drawer-bg',
  '--mcode-text',
  '--mcode-text-muted',
  '--mcode-text-subtle',
  '--mcode-border',
  '--mcode-border-strong',
  '--mcode-separator',
  '--mcode-code-bg',
  '--mcode-segmented-bg',
  '--mcode-scroll-thumb'
];
var CUSTOM_FOREGROUND_VARS = [
  '--mcode-text',
  '--mcode-text-muted',
  '--mcode-text-subtle'
];

function normalizeHexColor(value) {
  if (typeof value !== 'string') return '';
  var s = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) {
    s = '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) + s.charAt(3) + s.charAt(3);
  }
  return /^#[0-9a-f]{6}$/.test(s) ? s : '';
}
function isHexColor(value) {
  return !!normalizeHexColor(value);
}
function isPresetAccent(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ACCENTS, value);
}
function systemAccentHex() {
  return isDarkTheme() ? SYSTEM_ACCENT_DARK : SYSTEM_ACCENT_LIGHT;
}
function presetAccentHex(value) {
  if (Object.prototype.hasOwnProperty.call(ACCENT_PRESET_HEX, value)) return ACCENT_PRESET_HEX[value];
  return systemAccentHex();
}
function normalizeAccentMode(value) {
  if (typeof value !== 'string') return '';
  var raw = value.trim();
  if (raw === 'system' || raw === 'blue') return 'system';
  if (raw === 'purple' || raw === 'pink' || raw === 'orange' || raw === 'green') return raw;
  return normalizeHexColor(raw);
}
function getEffectiveAccentHex() {
  if (isHexColor(env.accentMode)) return normalizeHexColor(env.accentMode);
  if (env.accentMode === 'system' || !Object.prototype.hasOwnProperty.call(ACCENT_PRESET_HEX, env.accentMode)) return systemAccentHex();
  return presetAccentHex(env.accentMode);
}
function hexToRgb(hex) {
  var normalized = normalizeHexColor(hex) || '#000000';
  return [
    parseInt(normalized.slice(1, 3), 16),
    parseInt(normalized.slice(3, 5), 16),
    parseInt(normalized.slice(5, 7), 16)
  ];
}
function channelHex(n) {
  var v = Math.max(0, Math.min(255, Math.round(n)));
  var s = v.toString(16);
  return s.length < 2 ? '0' + s : s;
}
function rgbToHex(rgb) {
  return '#' + channelHex(rgb[0]) + channelHex(rgb[1]) + channelHex(rgb[2]);
}
function mixRgb(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ];
}
function rgbChannels(rgb) {
  return Math.round(rgb[0]) + ', ' + Math.round(rgb[1]) + ', ' + Math.round(rgb[2]);
}
function rgbaFromRgb(rgb, alpha) {
  return 'rgba(' + Math.round(rgb[0]) + ', ' + Math.round(rgb[1]) + ', ' + Math.round(rgb[2]) + ', ' + alpha + ')';
}
function linearChannel(v) {
  var c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function relativeLuminance(rgb) {
  return 0.2126 * linearChannel(rgb[0]) + 0.7152 * linearChannel(rgb[1]) + 0.0722 * linearChannel(rgb[2]);
}
function contrastRatio(a, b) {
  var la = relativeLuminance(a);
  var lb = relativeLuminance(b);
  var lighter = Math.max(la, lb);
  var darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}
function ensureMinLuminance(rgb, min) {
  var out = rgb.slice();
  var i = 0;
  while (relativeLuminance(out) < min && i < 24) {
    out = mixRgb(out, [255, 255, 255], 0.12);
    i++;
  }
  return out;
}
function ensureMaxLuminance(rgb, max) {
  var out = rgb.slice();
  var i = 0;
  while (relativeLuminance(out) > max && i < 24) {
    out = mixRgb(out, [0, 0, 0], 0.12);
    i++;
  }
  return out;
}
function roundRgb(rgb) {
  return [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])];
}
function ensureContrast(rgb, bgRgb, towardsWhite, minRatio) {
  // Work on quantized channels so the hex value we finally emit still meets the ratio.
  var out = roundRgb(rgb);
  var bg = roundRgb(bgRgb);
  var target = towardsWhite ? [255, 255, 255] : [0, 0, 0];
  var goal = minRatio + 0.05;
  var i = 0;
  while (contrastRatio(out, bg) < goal && i < 60) {
    out = roundRgb(mixRgb(out, target, 0.06));
    i++;
  }
  i = 0;
  while (contrastRatio(out, bg) < minRatio && i < 20) {
    out = roundRgb(mixRgb(out, target, 0.03));
    i++;
  }
  return out;
}

function pickOnAccentText(rgb) {
  var lum = relativeLuminance(rgb);
  var white = [255, 255, 255];
  var dark = [29, 29, 31];
  var primary = lum > 0.45 ? dark : white;
  if (contrastRatio(rgb, primary) < 3) {
    var alternate = primary === white ? dark : white;
    if (contrastRatio(rgb, alternate) > contrastRatio(rgb, primary)) primary = alternate;
  }
  return rgbToHex(primary);
}
function deriveAccentVars(hex, isDark) {
  var base = hexToRgb(hex);
  var effective = isDark ? ensureMinLuminance(base, 0.14) : ensureMaxLuminance(base, 0.5);
  var hover = isDark ? mixRgb(effective, [255, 255, 255], 0.16) : mixRgb(effective, [0, 0, 0], 0.14);
  var textBg = hexToRgb(isDark ? '#2c2c2e' : '#f5f5f7');
  var text = ensureContrast(effective, textBg, isDark, 4.5);
  return {
    '--mcode-accent': rgbToHex(effective),
    '--mcode-accent-rgb': rgbChannels(effective),
    '--mcode-accent-hover': rgbToHex(hover),
    '--mcode-accent-text': rgbToHex(text),
    '--mcode-primary-action-text': pickOnAccentText(effective)
  };
}

function clearCustomVars(names) {
  var root = document.documentElement;
  if (!root || !root.style) return;
  for (var i = 0; i < names.length; i++) {
    if (typeof root.style.removeProperty === 'function') root.style.removeProperty(names[i]);
  }
}
function setCustomVars(vars) {
  var root = document.documentElement;
  if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
  var keys = Object.keys(vars);
  for (var i = 0; i < keys.length; i++) root.style.setProperty(keys[i], vars[keys[i]]);
}

function isDarkTheme() {
  var root = document.documentElement;
  var attr = root && root.dataset ? root.dataset.theme : null;
  if (attr === 'dark') return true;
  if (attr === 'light') return false;
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return !!window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
  } catch (e) {}
  return false;
}

function loadAccent() {
  try {
    var raw = localStorage.getItem(KEY_ACCENT);
    if (raw) {
      var normalized = normalizeAccentMode(raw);
      if (normalized) {
        if (isHexColor(normalized)) env.accentCustom = normalized;
        if (normalized !== raw) { try { localStorage.setItem(KEY_ACCENT, normalized); } catch (e) {} }
        return normalized;
      }
    }
  } catch (e) {}
  return 'system';
}
function saveAccent() {
  try { localStorage.setItem(KEY_ACCENT, env.accentMode); } catch (e) {}
}
function applyAccent() {
  var root = document.documentElement;
  var mode = env.accentMode;
  if (isHexColor(mode)) {
    var hex = normalizeHexColor(mode);
    if (root.dataset) root.dataset.accent = 'custom';
    setCustomVars(deriveAccentVars(hex, isDarkTheme()));
    return;
  }
  if (root.dataset) root.dataset.accent = isPresetAccent(mode) ? mode : 'system';
  clearCustomVars(CUSTOM_ACCENT_VARS);
}
function setAccent(value, options) {
  var next = normalizeAccentMode(value);
  if (!next) return;
  if (env.accentMode === next) {
    if (isHexColor(next)) env.accentCustom = next;
    return;
  }
  env.accentMode = next;
  if (isHexColor(next)) env.accentCustom = next;
  saveAccent();
  applyAccent();
  var rerender = !options || options.render !== false;
  if (rerender) {
    ui.focusSettings = 'accent-' + (isHexColor(next) ? 'custom' : next);
    if (typeof hooks.renderSettings === 'function') hooks.renderSettings();
  }
}

function normalizeAppearance(value) {
  return (value === 'auto' || value === 'light' || value === 'dark' || value === 'custom') ? value : 'auto';
}
function loadAppearance() {
  try {
    var raw = localStorage.getItem(KEY_APPEARANCE);
    if (raw === 'auto' || raw === 'light' || raw === 'dark' || raw === 'custom') return raw;
  } catch (e) {}
  return 'auto';
}
function saveAppearance() {
  try { localStorage.setItem(KEY_APPEARANCE, env.appearanceMode); } catch (e) {}
}
function applyAppearance() {
  var root = document.documentElement;
  var mode = env.appearanceMode;
  if (mode === 'custom') {
    var bgHex = normalizeHexColor(env.backgroundCustom);
    if (bgHex) {
      var derived = deriveBackgroundVars(bgHex);
      root.dataset.theme = derived.tone;
      applyBackground();
      applyAccent();
      applyForeground();
      return;
    }
    mode = 'auto';
  }
  clearCustomBackground();
  if (mode === 'light' || mode === 'dark') {
    root.dataset.theme = mode;
  } else if (env.hostTheme === 'light' || env.hostTheme === 'dark') {
    root.dataset.theme = env.hostTheme;
  } else {
    // No host theme snapshot: let CSS prefers-color-scheme media queries decide.
    if (root.dataset) delete root.dataset.theme;
    else if (root.removeAttribute) root.removeAttribute('data-theme');
  }
  applyAccent();
  applyForeground();
}
function setAppearance(value) {
  if (value !== 'auto' && value !== 'light' && value !== 'dark' && value !== 'custom') return;
  if (env.appearanceMode === value) return;
  if (value === 'custom' && !normalizeHexColor(env.backgroundCustom)) {
    env.backgroundCustom = getDefaultBackgroundHex();
    saveBackground();
  }
  env.appearanceMode = value;
  saveAppearance();
  applyAppearance();
  ui.focusSettings = 'settings-appearance-' + value;
  if (typeof hooks.renderSettings === 'function') hooks.renderSettings();
}

function deriveBackgroundVars(hex) {
  var base = hexToRgb(hex);
  var tone = relativeLuminance(base) > LIGHT_TONE_LUMINANCE ? 'light' : 'dark';
  var isLight = tone === 'light';
  var i = 0;
  if (isLight) {
    while (relativeLuminance(base) < 0.26 && i < 24) { base = mixRgb(base, [255, 255, 255], 0.12); i++; }
  } else {
    while (relativeLuminance(base) > 0.09 && i < 24) { base = mixRgb(base, [0, 0, 0], 0.12); i++; }
  }
  var white = [255, 255, 255];
  var black = [0, 0, 0];
  var bgSecondary = mixRgb(base, isLight ? black : white, isLight ? 0.05 : 0.06);
  var surface = mixRgb(base, white, isLight ? 0.80 : 0.09);
  var surfaceMuted = mixRgb(base, isLight ? black : white, isLight ? 0.03 : 0.16);
  var surfaceHover = mixRgb(base, isLight ? black : white, isLight ? 0.09 : 0.20);
  var controlBg = mixRgb(base, white, isLight ? 0.92 : 0.16);
  var sidebarBase = mixRgb(base, white, isLight ? 0.55 : 0.08);
  var toolbarBase = mixRgb(base, isLight ? white : black, isLight ? 0.75 : 0.04);
  var drawerBase = mixRgb(base, white, isLight ? 0.88 : 0.10);
  var textRef = surfaceHover;
  var textStart = isLight ? [29, 29, 31] : [245, 245, 247];
  var textMutedStart = isLight ? [95, 95, 99] : [184, 184, 189];
  var textSubtleStart = isLight ? [116, 116, 121] : [152, 152, 157];
  var text = ensureContrast(textStart, textRef, !isLight, MIN_TEXT_CONTRAST);
  var textMuted = ensureContrast(textMutedStart, textRef, !isLight, MIN_TEXT_CONTRAST);
  var textSubtle = ensureContrast(textSubtleStart, textRef, !isLight, MIN_TEXT_CONTRAST);
  return {
    tone: tone,
    vars: {
      '--mcode-bg': rgbToHex(base),
      '--mcode-bg-secondary': rgbToHex(bgSecondary),
      '--mcode-surface': rgbToHex(surface),
      '--mcode-surface-muted': rgbToHex(surfaceMuted),
      '--mcode-surface-hover': rgbToHex(surfaceHover),
      '--mcode-control-bg': rgbToHex(controlBg),
      '--mcode-control-border': isLight ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.16)',
      '--mcode-sidebar-bg': rgbaFromRgb(sidebarBase, isLight ? 0.82 : 0.78),
      '--mcode-toolbar-bg': rgbaFromRgb(toolbarBase, isLight ? 0.86 : 0.82),
      '--mcode-drawer-bg': rgbaFromRgb(drawerBase, 0.94),
      '--mcode-text': rgbToHex(text),
      '--mcode-text-muted': rgbToHex(textMuted),
      '--mcode-text-subtle': rgbToHex(textSubtle),
      '--mcode-border': isLight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.12)',
      '--mcode-border-strong': isLight ? 'rgba(0, 0, 0, 0.28)' : 'rgba(255, 255, 255, 0.32)',
      '--mcode-separator': isLight ? 'rgba(0, 0, 0, 0.09)' : 'rgba(255, 255, 255, 0.10)',
      '--mcode-code-bg': isLight ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.08)',
      '--mcode-segmented-bg': isLight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.08)',
      '--mcode-scroll-thumb': isLight ? 'rgba(0, 0, 0, 0.22)' : 'rgba(255, 255, 255, 0.24)'
    }
  };
}
function loadBackground() {
  try {
    var raw = localStorage.getItem(KEY_BACKGROUND);
    var hex = normalizeHexColor(raw);
    if (hex) return hex;
  } catch (e) {}
  return '';
}
function saveBackground() {
  try {
    if (env.backgroundCustom) localStorage.setItem(KEY_BACKGROUND, env.backgroundCustom);
    else localStorage.removeItem(KEY_BACKGROUND);
  } catch (e) {}
}
function getDefaultBackgroundHex() {
  return isDarkTheme() ? FALLBACK_BG_DARK : FALLBACK_BG_LIGHT;
}
function clearCustomBackground() {
  var root = document.documentElement;
  clearCustomVars(CUSTOM_BACKGROUND_VARS);
  if (root && root.dataset) {
    delete root.dataset.bgCustom;
    delete root.dataset.bgTone;
  }
  if (root && root.style && typeof root.style.removeProperty === 'function') root.style.removeProperty('color-scheme');
}
function applyBackground() {
  var root = document.documentElement;
  var hex = normalizeHexColor(env.backgroundCustom);
  if (!hex) {
    clearCustomBackground();
    applyForeground();
    return;
  }
  var derived = deriveBackgroundVars(hex);
  if (root.dataset) {
    root.dataset.bgCustom = '1';
    root.dataset.bgTone = derived.tone;
  }
  setCustomVars(derived.vars);
  if (root.style && typeof root.style.setProperty === 'function') root.style.setProperty('color-scheme', derived.tone);
  applyForeground();
}
function getEffectiveBackgroundHex() {
  var saved = normalizeHexColor(env.backgroundCustom);
  if (env.appearanceMode === 'custom' && saved) return saved;
  if (env.appearanceMode === 'light') return FALLBACK_BG_LIGHT;
  if (env.appearanceMode === 'dark') return FALLBACK_BG_DARK;
  return getDefaultBackgroundHex();
}
function setBackgroundCustom(value, options) {
  var hex = value ? normalizeHexColor(value) : '';
  if (!hex) return;
  env.backgroundCustom = hex;
  env.appearanceMode = 'custom';
  saveBackground();
  saveAppearance();
  applyAppearance();
  var rerender = !options || options.render !== false;
  if (rerender) {
    ui.focusSettings = 'settings-appearance-custom';
    if (typeof hooks.renderSettings === 'function') hooks.renderSettings();
  }
}

function normalizeForeground(value) {
  return (value === 'auto' || value === 'light' || value === 'dark' || value === 'custom') ? value : 'auto';
}
function loadForeground() {
  try {
    var raw = localStorage.getItem(KEY_FOREGROUND);
    if (raw === 'auto' || raw === 'light' || raw === 'dark' || raw === 'custom') return raw;
  } catch (e) {}
  return 'auto';
}
function saveForeground() {
  try { localStorage.setItem(KEY_FOREGROUND, env.foregroundMode); } catch (e) {}
}
function loadForegroundColor() {
  try {
    var raw = localStorage.getItem(KEY_FOREGROUND_COLOR);
    var hex = normalizeHexColor(raw);
    if (hex) return hex;
  } catch (e) {}
  return '';
}
function saveForegroundColor() {
  try {
    if (env.foregroundCustom) localStorage.setItem(KEY_FOREGROUND_COLOR, env.foregroundCustom);
    else localStorage.removeItem(KEY_FOREGROUND_COLOR);
  } catch (e) {}
}
function deriveForegroundVars(hex) {
  var normalized = normalizeHexColor(hex);
  if (!normalized) return {};
  var rgb = hexToRgb(normalized);
  return {
    '--mcode-text': normalized,
    '--mcode-text-muted': rgbaFromRgb(rgb, 0.72),
    '--mcode-text-subtle': rgbaFromRgb(rgb, 0.56)
  };
}
function getDefaultForegroundHex() {
  if (env.appearanceMode === 'custom') {
    var bgHex = normalizeHexColor(env.backgroundCustom);
    if (bgHex) return deriveBackgroundVars(bgHex).vars['--mcode-text'];
  }
  return isDarkTheme() ? FOREGROUND_TEXT_LIGHT : FOREGROUND_TEXT_DARK;
}
function getEffectiveForegroundHex() {
  var saved = normalizeHexColor(env.foregroundCustom);
  if (env.foregroundMode === 'custom' && saved) return saved;
  if (env.foregroundMode === 'dark') return FOREGROUND_TEXT_DARK;
  if (env.foregroundMode === 'light') return FOREGROUND_TEXT_LIGHT;
  return getDefaultForegroundHex();
}
function applyForeground() {
  var mode = env.foregroundMode;
  if (mode === 'custom') {
    var hex = normalizeHexColor(env.foregroundCustom);
    if (hex) {
      setCustomVars(deriveForegroundVars(hex));
      return;
    }
    mode = 'auto';
  }
  if (mode === 'dark') {
    setCustomVars(FOREGROUND_DARK_VARS);
    return;
  }
  if (mode === 'light') {
    setCustomVars(FOREGROUND_LIGHT_VARS);
    return;
  }
  var bgHex = normalizeHexColor(env.backgroundCustom);
  if (env.appearanceMode === 'custom' && bgHex) {
    var derived = deriveBackgroundVars(bgHex).vars;
    setCustomVars({
      '--mcode-text': derived['--mcode-text'],
      '--mcode-text-muted': derived['--mcode-text-muted'],
      '--mcode-text-subtle': derived['--mcode-text-subtle']
    });
    return;
  }
  clearCustomVars(CUSTOM_FOREGROUND_VARS);
}
function setForeground(value) {
  if (value !== 'auto' && value !== 'light' && value !== 'dark' && value !== 'custom') return;
  var seeded = false;
  if (value === 'custom' && !normalizeHexColor(env.foregroundCustom)) {
    env.foregroundCustom = getDefaultForegroundHex();
    saveForegroundColor();
    seeded = true;
  }
  if (env.foregroundMode === value && !seeded) return;
  env.foregroundMode = value;
  saveForeground();
  applyForeground();
  ui.focusSettings = 'settings-foreground-' + value;
  if (typeof hooks.renderSettings === 'function') hooks.renderSettings();
}
function setForegroundCustom(value, options) {
  var hex = value ? normalizeHexColor(value) : '';
  if (!hex) return;
  env.foregroundCustom = hex;
  env.foregroundMode = 'custom';
  saveForegroundColor();
  saveForeground();
  applyForeground();
  var rerender = !options || options.render !== false;
  if (rerender) {
    ui.focusSettings = 'settings-foreground-custom';
    if (typeof hooks.renderSettings === 'function') hooks.renderSettings();
  }
}

function watchSystemTheme() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  try {
    var query = window.matchMedia('(prefers-color-scheme: dark)');
    var handler = function () { applyAccent(); applyForeground(); };
    if (typeof query.addEventListener === 'function') query.addEventListener('change', handler);
    else if (typeof query.addListener === 'function') query.addListener(handler);
  } catch (e) {}
}

function setupHostUi() {
  var hostUi = window.miniapp && window.miniapp.host && window.miniapp.host.ui;
  if (!hostUi) return;
  function apply(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    if (snapshot.theme === 'light' || snapshot.theme === 'dark') {
      env.hostTheme = snapshot.theme;
      if (env.appearanceMode === 'auto') applyAppearance();
    }
    if (typeof snapshot.language === 'string' && snapshot.language) {
      var next = normalizeLang(snapshot.language);
      if (next !== env.hostLanguage) {
        env.hostLanguage = next;
        if (env.langMode === 'auto' && effectiveLang() !== env.currentLang) applyLanguage();
      }
    }
  }
  try {
    if (typeof hostUi.getState === 'function') {
      Promise.resolve(hostUi.getState()).then(apply).catch(function () {});
    }
    if (typeof hostUi.subscribe === 'function') {
      var sub = hostUi.subscribe(apply, { onError: function () {} });
      window.addEventListener('pagehide', function () {
        if (sub && typeof sub.dispose === 'function') {
          try { sub.dispose(); } catch (e) {}
        }
      }, { once: true });
    }
  } catch (e) {}
}

export {
  DEFAULT_CUSTOM_ACCENT,
  SYSTEM_ACCENT_LIGHT,
  SYSTEM_ACCENT_DARK,
  normalizeAccentMode,
  normalizeHexColor,
  isHexColor,
  isPresetAccent,
  getEffectiveAccentHex,
  deriveAccentVars,
  deriveBackgroundVars,
  isDarkTheme,
  loadAccent,
  saveAccent,
  applyAccent,
  setAccent,
  normalizeAppearance,
  loadAppearance,
  saveAppearance,
  applyAppearance,
  setAppearance,
  loadBackground,
  saveBackground,
  applyBackground,
  clearCustomBackground,
  setBackgroundCustom,
  getEffectiveBackgroundHex,
  getDefaultBackgroundHex,
  normalizeForeground,
  loadForeground,
  saveForeground,
  loadForegroundColor,
  saveForegroundColor,
  deriveForegroundVars,
  applyForeground,
  setForeground,
  setForegroundCustom,
  getEffectiveForegroundHex,
  getDefaultForegroundHex,
  watchSystemTheme,
  setupHostUi
};

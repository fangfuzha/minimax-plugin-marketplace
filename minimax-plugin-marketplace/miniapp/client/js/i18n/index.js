import { env, ui, KEY_LANG, firstText, hooks } from '../state.js';
import { zh } from './zh.js';
import { en } from './en.js';

const I18N = { zh, en };

function t(key, vars) {
  var dict = I18N[env.currentLang] || I18N.zh;
  var template = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
  if (template === undefined) {
    template = Object.prototype.hasOwnProperty.call(I18N.zh, key) ? I18N.zh[key] : key;
  }
  if (!vars) return template;
  return String(template).replace(/\{(\w+)\}/g, function (match, name) {
    return Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match;
  });
}

function normalizeLang(value) {
  return /^zh/i.test(String(value || '')) ? 'zh' : 'en';
}
function effectiveLang() {
  if (env.langMode === 'zh' || env.langMode === 'en') return env.langMode;
  if (env.hostLanguage) return env.hostLanguage;
  var nav = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en';
  return normalizeLang(nav);
}

function loadLangMode() {
  try {
    var raw = localStorage.getItem(KEY_LANG);
    if (raw === 'auto' || raw === 'zh' || raw === 'en') return raw;
  } catch (e) {}
  return 'auto';
}
function saveLangMode() {
  try { localStorage.setItem(KEY_LANG, env.langMode); } catch (e) {}
}

function setLangMode(value) {
  env.langMode = (value === 'auto' || value === 'zh' || value === 'en') ? value : 'auto';
  saveLangMode();
  ui.focusSettings = 'settings-lang-' + env.langMode;
  applyLanguage();
}

function mappedError(code) {
  if (!code) return '';
  var key = 'errors.' + code;
  var dict = I18N[env.currentLang] || I18N.zh;
  if (Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
  if (/^HTTP_\d+$/.test(code)) return t('errors.HTTP_STATUS', { status: code.slice(5) });
  return '';
}

function errorText(err) {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (typeof err === 'object') {
    var code = typeof err.code === 'string' ? err.code : '';
    if (code === 'already-installed' || code === 'already_installed') {
      var details = err.details || null;
      var info = details && details.error && typeof details.error === 'object' ? details.error : (details && typeof details === 'object' ? details : {});
      var installedVer = firstText(info.installedVersion, details && details.installedVersion, info.version, err.installedVersion, '');
      return t('install.alreadyInstalled', { installed: installedVer ? t('install.alreadyInstalledVersion', { version: installedVer }) : '' });
    }
    var mapped = mappedError(code);
    if (mapped) return mapped;
    return firstText(err.message, err.reason, err.code, t('common.unknownError'));
  }
  return String(err);
}
function sourceErrorDescriptor(source) {
  if (!source || !source.error) return null;
  if (typeof source.error === 'string') {
    return { code: typeof source.errorCode === 'string' ? source.errorCode : '', message: source.error };
  }
  if (typeof source.error === 'object') {
    return {
      code: firstText(source.errorCode, source.error.code, ''),
      message: firstText(source.error.message, ''),
      reason: firstText(source.error.reason, '')
    };
  }
  return { code: typeof source.errorCode === 'string' ? source.errorCode : '', message: String(source.error) };
}
function sourceErrorText(source) {
  var desc = sourceErrorDescriptor(source);
  return desc ? errorText(desc) : '';
}
function sourceDisplayName(source) {
  return source && source.name ? source.name : t('common.unnamedSource');
}

function errVar(err) {
  return { __error: err || null };
}
function resolveStatusVar(value) {
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, '__error')) {
    return errorText(value.__error);
  }
  return value;
}

function syncStaticText() {
  var nodes = document.querySelectorAll('[data-i18n]');
  for (var i = 0; i < nodes.length; i++) {
    nodes[i].textContent = t(nodes[i].getAttribute('data-i18n'));
  }
  var placeholders = document.querySelectorAll('[data-i18n-placeholder]');
  for (var j = 0; j < placeholders.length; j++) {
    placeholders[j].setAttribute('placeholder', t(placeholders[j].getAttribute('data-i18n-placeholder')));
  }
  var labels = document.querySelectorAll('[data-i18n-aria-label]');
  for (var k = 0; k < labels.length; k++) {
    labels[k].setAttribute('aria-label', t(labels[k].getAttribute('data-i18n-aria-label')));
  }
}

function applyLanguage() {
  env.currentLang = effectiveLang();
  document.documentElement.lang = env.currentLang === 'zh' ? 'zh-CN' : 'en';
  document.title = t('app.title');
  syncStaticText();
  if (typeof hooks.rerenderAll === 'function') hooks.rerenderAll();
}

export { t, normalizeLang, effectiveLang, loadLangMode, saveLangMode, setLangMode, mappedError, errorText, sourceErrorDescriptor, sourceErrorText, sourceDisplayName, errVar, resolveStatusVar, syncStaticText, applyLanguage };

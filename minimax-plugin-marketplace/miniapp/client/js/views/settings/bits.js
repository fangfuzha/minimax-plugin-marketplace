// Shared settings fragments: field errors/notices, switches, status lines and placeholders.
import { ui } from '../../state.js';
import { esc } from '../../dom.js';
import { t, errorText } from '../../i18n/index.js';

function errorHtml(field) {
  var err = ui.settingsErrors[field];
  if (!err) return '';
  return '<p class="settings-error" role="alert">' + esc(errorText(err)) + '</p>';
}
function noticeHtml(key) {
  var notice = ui.settingsNotices[key];
  if (!notice) return '';
  return '<p class="settings-notice" role="status">' + esc(t(notice)) + '</p>';
}
function switchHtml(setting, checked, labelId, disabled) {
  return '<button type="button" class="switch' + (checked ? ' switch-on' : '') + '" role="switch" aria-checked="' + (checked ? 'true' : 'false') + '" aria-labelledby="' + esc(labelId) + '" data-action="toggle-setting" data-setting="' + esc(setting) + '" data-focus-key="settings-' + esc(setting) + '"' + (disabled ? ' disabled' : '') + '>' +
    '<span class="switch-thumb" aria-hidden="true"></span>' +
  '</button>';
}
function statusHtml(text, kind) {
  return '<p class="settings-status settings-status-' + (kind || 'success') + '" role="status">' + esc(text) + '</p>';
}
function placeholderHtml(text) {
  return '<div class="settings-placeholder" role="status"><span class="spinner" aria-hidden="true"></span><span>' + esc(text) + '</span></div>';
}
function placeholderErrorHtml(text, action, focusKey) {
  return '<div class="settings-placeholder settings-placeholder-error" role="alert"><span>' + esc(text) + '</span>' +
    '<button type="button" class="btn btn-secondary btn-sm" data-action="' + esc(action) + '" data-focus-key="' + esc(focusKey) + '">' + esc(t('common.retry')) + '</button></div>';
}

export { errorHtml, noticeHtml, switchHtml, statusHtml, placeholderHtml, placeholderErrorHtml };

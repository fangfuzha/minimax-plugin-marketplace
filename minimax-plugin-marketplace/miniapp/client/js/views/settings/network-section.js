// Settings section: GitHub proxies (one URL per line) and token.
import { ui, SCHEME_PREFIX } from '../../state.js';
import { esc } from '../../dom.js';
import { pickerHtml } from '../../picker.js';
import { t, errorText } from '../../i18n/index.js';
import { errorHtml, noticeHtml, placeholderHtml, placeholderErrorHtml } from './bits.js';

var DOWNLOAD_METHOD_KEYS = {
  auto: 'settings.network.downloadMethodAuto',
  http: 'settings.network.downloadMethodHttp',
  git: 'settings.network.downloadMethodGit',
  gh: 'settings.network.downloadMethodGh'
};
var DOWNLOAD_METHODS = ['auto', 'http', 'git', 'gh'];

function downloadMethodRowHtml(s) {
  var raw = s ? s.downloadMethod : 'auto';
  var current = DOWNLOAD_METHODS.indexOf(raw) !== -1 ? raw : 'auto';
  var options = DOWNLOAD_METHODS.map(function (value) {
    return { value: value, label: t(DOWNLOAD_METHOD_KEYS[value]) };
  });
  return '<div class="settings-row settings-row-stack">' +
    '<label class="settings-label" id="settings-download-method-label">' + esc(t('settings.network.downloadMethodLabel')) + '</label>' +
    pickerHtml({
      id: 'settings-download-method',
      options: options,
      value: current,
      open: ui.openPicker === 'settings-download-method',
      ariaLabelledBy: 'settings-download-method-label',
      focusKey: 'settings-download-method',
      disabled: !!ui.settingsBusy.downloadMethod,
      rootClass: 'settings-picker',
      rootAttrs: 'data-setting-picker="downloadMethod"'
    }) +
    errorHtml('downloadMethod') +
  '</div>';
}

function networkSectionHtml() {
  var s = ui.settingsData;
  var loading = ui.settingsLoading && !s;
  var body = '';
  if (loading) {
    body = placeholderHtml(t('settings.loading'));
  } else if (!s) {
    var err = ui.settingsError ? errorText(ui.settingsError) : t('settings.loadFailed');
    body = placeholderErrorHtml(err, 'retry-settings', 'retry-settings');
  } else {
    var proxyBusy = !!ui.settingsBusy.githubProxyUrls;
    var tokenBusy = !!ui.settingsBusy.githubToken;
    var draftProxy = ui.settingsDrafts.githubProxyUrls;
    var storedProxies = Array.isArray(s.githubProxyUrls) ? s.githubProxyUrls.join('\n') : '';
    var proxyValue = draftProxy !== null && draftProxy !== undefined ? draftProxy : storedProxies;
    var configured = s.githubTokenConfigured === true;
    var tokenPlaceholder = configured ? t('settings.network.tokenKeepPlaceholder') : t('settings.network.tokenPlaceholder');
    var proxyError = ui.settingsErrors.githubProxyUrls;
    body =
      downloadMethodRowHtml(s) +
      '<div class="settings-divider" aria-hidden="true"></div>' +
      '<div class="settings-row settings-row-stack">' +
        '<label class="settings-label" for="settings-github-proxies">' + esc(t('settings.network.proxyLabel')) + '</label>' +
        '<textarea id="settings-github-proxies" class="settings-input settings-textarea" rows="3" placeholder="' + esc(t('settings.network.proxyPlaceholder', { scheme: SCHEME_PREFIX })) + '" data-setting-input="githubProxyUrls" data-focus-key="settings-proxy" autocomplete="off" spellcheck="false" aria-invalid="' + (proxyError ? 'true' : 'false') + '">' + esc(proxyValue) + '</textarea>' +
        (proxyBusy ? '<span class="settings-busy" role="status">' + esc(t('common.refreshing')) + '</span>' : '') +
        errorHtml('githubProxyUrls') +
      '</div>' +
      '<div class="settings-divider" aria-hidden="true"></div>' +
      '<div class="settings-row settings-row-stack">' +
        '<div class="settings-label-line">' +
          '<label class="settings-label" for="settings-github-token">' + esc(t('settings.network.tokenLabel')) + '</label>' +
          '<span class="pill ' + (configured ? 'pill-success' : 'pill-muted') + '">' + esc(configured ? t('settings.network.tokenConfigured') : t('settings.network.tokenNotConfigured')) + '</span>' +
        '</div>' +
        '<div class="settings-input-row">' +
          '<input id="settings-github-token" class="settings-input" type="password" value="" placeholder="' + esc(tokenPlaceholder) + '" data-setting-input="githubToken" data-focus-key="settings-token" autocomplete="off" spellcheck="false" aria-invalid="' + (ui.settingsErrors.githubToken ? 'true' : 'false') + '">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-action="clear-github-token" data-focus-key="settings-token-clear"' + (configured && !tokenBusy ? '' : ' disabled') + '>' + esc(t('settings.network.clearToken')) + '</button>' +
        '</div>' +
        (tokenBusy ? '<span class="settings-busy" role="status">' + esc(t('common.refreshing')) + '</span>' : '') +
        errorHtml('githubToken') +
        noticeHtml('token') +
      '</div>' +
      noticeHtml('network');
  }
  return '<section class="settings-group" data-settings-section="network">' +
    '<h3 class="settings-group-title" id="settings-network-title">' + esc(t('settings.networkTitle')) + '</h3>' +
    '<div class="settings-card settings-card-padded">' + body + '</div>' +
  '</section>';
}

export { networkSectionHtml };

// Settings section: about metadata and source repository.
import { ui } from '../../state.js';
import { esc } from '../../dom.js';
import { t, errorText } from '../../i18n/index.js';
import { statusHtml, placeholderHtml, placeholderErrorHtml } from './bits.js';

function aboutReportHtml() {
  var report = ui.aboutReport;
  if (!report) return '';
  if (report.kind === 'opened') {
    return statusHtml(t('settings.about.openDone'), 'success');
  }
  return statusHtml(t('settings.about.openFailed', { reason: report.reason || '' }), 'error');
}

function aboutSectionHtml() {
  var about = ui.settingsAbout;
  var loading = ui.settingsAboutLoading && !about;
  var body = '';
  if (loading) {
    body = placeholderHtml(t('settings.loading'));
  } else if (!about) {
    var err = ui.settingsAboutError ? errorText(ui.settingsAboutError) : t('settings.aboutLoadFailed');
    body = placeholderErrorHtml(err, 'retry-about', 'settings-about-retry');
  } else {
    var name = about.displayName || t('settings.about.name');
    var version = about.version || '—';
    var repoUrl = typeof about.repoUrl === 'string' ? about.repoUrl : '';
    var busy = !!ui.aboutBusy;
    body =
      '<div class="about-head">' +
        '<span class="about-name">' + esc(name) + '</span>' +
        '<span class="pill pill-muted">' + esc(t('common.version', { version: version })) + '</span>' +
      '</div>' +
      '<p class="about-desc">' + esc(t('settings.about.description')) + '</p>' +
      '<div class="settings-row settings-row-stack">' +
        '<span class="settings-label">' + esc(t('settings.about.repoLabel')) + '</span>' +
        '<span class="about-repo-url" title="' + esc(repoUrl) + '">' + esc(repoUrl || '—') + '</span>' +
      '</div>' +
      '<div class="settings-row settings-row-inline">' +
        '<div class="settings-row-main"></div>' +
        '<button type="button" class="btn btn-secondary btn-sm" data-action="open-repo" data-focus-key="settings-open-repo"' + (busy ? ' disabled' : '') + '>' + esc(busy ? t('settings.about.openingRepo') : t('settings.about.openRepo')) + '</button>' +
      '</div>' +
      aboutReportHtml();
  }
  return '<section class="settings-group" data-settings-section="about">' +
    '<h3 class="settings-group-title" id="settings-about-title">' + esc(t('settings.aboutTitle')) + '</h3>' +
    '<div class="settings-card settings-card-padded">' + body + '</div>' +
  '</section>';
}

export { aboutSectionHtml };

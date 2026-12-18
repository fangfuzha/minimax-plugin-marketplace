// Settings section: about metadata and source repository.
import { ui } from '../../state.js';
import { esc } from '../../dom.js';
import { t, errorText } from '../../i18n/index.js';

function aboutReportHtml() {
  var report = ui.aboutReport;
  if (!report) return '';
  if (report.kind === 'opened') {
    return '<p class="settings-status settings-status-success" role="status">' + esc(t('settings.about.openDone')) + '</p>';
  }
  return '<p class="settings-status settings-status-error" role="status">' + esc(t('settings.about.openFailed', { reason: report.reason || '' })) + '</p>';
}

function aboutSectionHtml() {
  var about = ui.settingsAbout;
  var loading = ui.settingsAboutLoading && !about;
  var body = '';
  if (loading) {
    body = '<div class="settings-placeholder" role="status"><span class="spinner" aria-hidden="true"></span><span>' + esc(t('settings.loading')) + '</span></div>';
  } else if (!about) {
    var err = ui.settingsAboutError ? errorText(ui.settingsAboutError) : t('settings.aboutLoadFailed');
    body = '<div class="settings-placeholder settings-placeholder-error" role="alert"><span>' + esc(err) + '</span>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-action="retry-about" data-focus-key="settings-about-retry">' + esc(t('common.retry')) + '</button></div>';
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

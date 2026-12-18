// Sidebar and settings red-dot indicator for an available marketplace self-update.
import { ui } from './state.js';
import { t } from './i18n/index.js';

function updateAvailable() {
  return !!(ui.marketUpdate && ui.marketUpdate.updateAvailable === true);
}
function updateVersion() {
  return ui.marketUpdate && ui.marketUpdate.latestVersion ? String(ui.marketUpdate.latestVersion) : '?';
}
function renderUpdateIndicators() {
  if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return;
  var available = updateAvailable();
  ['settings-update-dot', 'settings-sync-update-dot'].forEach(function (id) {
    var dot = document.getElementById(id);
    if (dot) dot.hidden = !available;
  });
  var note = document.getElementById('settings-update-note');
  if (note) {
    note.textContent = available ? t('update.available', { version: updateVersion() }) : '';
    note.hidden = !available;
  }
  var tab = document.getElementById('tab-settings');
  if (tab) {
    if (available) {
      tab.setAttribute('title', t('update.availableTitle'));
      tab.setAttribute('aria-describedby', 'settings-update-note');
    } else {
      tab.removeAttribute('title');
      tab.removeAttribute('aria-describedby');
    }
  }
}

export { renderUpdateIndicators, updateAvailable };

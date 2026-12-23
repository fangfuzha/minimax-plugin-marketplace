// Shared, escaped rendering for the MiniApp permission audit returned by the backend.
import { esc } from './dom.js';
import { t } from './i18n/index.js';

var RISK_LEVELS = ['high', 'medium', 'low'];

function normalizeRisk(risk) {
  return risk === 'high' || risk === 'low' ? risk : 'medium';
}
function permissionLabel(entry) {
  if (entry.domain === 'connector') return t('perms.audit.connector', { provider: entry.item });
  var key = 'perms.audit.' + entry.id;
  var text = t(key);
  return text === key ? t('perms.audit.unknown', { id: entry.id }) : text;
}
function riskPill(risk) {
  var level = normalizeRisk(risk);
  var key = 'perms.risk.' + level;
  return '<span class="risk-pill risk-' + level + '">' + esc(t(key)) + '</span>';
}
function truncateMiddle(value, max) {
  var text = String(value);
  var limit = typeof max === 'number' && max > 4 ? max : 12;
  if (text.length <= limit) return text;
  return text.slice(0, limit) + '…';
}
function auditEntries(audit) {
  if (!audit || typeof audit !== 'object') return [];
  var list = Array.isArray(audit.permissions) ? audit.permissions : [];
  return list.filter(function (entry) { return entry && typeof entry === 'object'; }).map(function (entry) {
    var domain = typeof entry.domain === 'string' ? entry.domain : '';
    var item = typeof entry.item === 'string' ? entry.item : '';
    return {
      domain: domain,
      item: item,
      id: typeof entry.id === 'string' && entry.id ? entry.id : domain + ':' + item,
      risk: normalizeRisk(entry.risk)
    };
  });
}
// Highest risk (and count) for compact badges on rows and overviews.
function auditRiskSummary(audit) {
  var entries = auditEntries(audit);
  var risk = null;
  for (var i = 0; i < entries.length; i++) {
    if (risk === null || RISK_LEVELS.indexOf(entries[i].risk) < RISK_LEVELS.indexOf(risk)) risk = entries[i].risk;
  }
  return { count: entries.length, risk: risk };
}
function permissionAuditHtml(audit, minHostVersion, sourceCommit) {
  if (!audit || typeof audit !== 'object') return '';
  var entries = auditEntries(audit);
  var html = '<div class="audit-block">';
  html += '<p class="block-label">' + esc(t('perms.auditTitle')) + '</p>';
  if (entries.length) {
    html += '<ul class="audit-list">' + entries.map(function (entry) {
      var descKey = entry.domain === 'connector' ? 'perms.audit.desc.connector' : 'perms.audit.desc.' + entry.id;
      var desc = t(descKey);
      return '<li class="audit-item">' + riskPill(entry.risk) +
        '<span class="audit-name">' + esc(permissionLabel(entry)) + '</span>' +
        (desc !== descKey ? '<span class="audit-desc muted small">' + esc(desc) + '</span>' : '') +
        '<code class="audit-id">' + esc(entry.id) + '</code></li>';
    }).join('') + '</ul>';
  } else {
    html += '<p class="audit-empty muted small">' + esc(t('perms.auditNone')) + '</p>';
  }
  if (audit.permissionsValid === false) {
    html += '<p class="audit-warn" role="alert">' + esc(t('perms.auditMalformed')) + '</p>';
  } else if (audit.permissionsKnown === false) {
    html += '<p class="audit-warn">' + esc(t('perms.auditUnknownNote')) + '</p>';
  }
  var unknown = Array.isArray(audit.unknownPermissions)
    ? audit.unknownPermissions.filter(function (item) { return typeof item === 'string' && item; })
    : [];
  if (unknown.length) {
    html += '<p class="audit-unknown muted small">' + esc(t('perms.auditUnknown', { list: unknown.join(', ') })) + '</p>';
  }
  if (typeof minHostVersion === 'string' && minHostVersion) {
    html += '<p class="audit-meta">' + esc(t('perms.minHostVersion', { version: minHostVersion })) + '</p>';
  }
  if (typeof sourceCommit === 'string' && sourceCommit) {
    html += '<p class="audit-meta">' + esc(t('perms.sourceCommitLabel')) +
      '<code class="audit-commit" title="' + esc(sourceCommit) + '">' + esc(truncateMiddle(sourceCommit, 12)) + '</code></p>';
  }
  html += '</div>';
  return html;
}

export { permissionAuditHtml, auditRiskSummary, normalizeRisk };

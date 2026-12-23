// Minimal, dependency-free Markdown renderer for plugin README content.
// Raw HTML is always escaped; links and images are restricted to http/https.

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

var SAFE_PROTOCOLS = ['http:', 'https:'];
var MAX_BLOCKQUOTE_DEPTH = 16;

// Resolves a Markdown target against the README URL and accepts only safe, credential-free http(s).
function resolveUrl(raw, baseUrl) {
  var value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  var parsed;
  try {
    parsed = baseUrl ? new URL(value, baseUrl) : new URL(value);
  } catch (e) {
    return '';
  }
  if (SAFE_PROTOCOLS.indexOf(parsed.protocol) === -1) return '';
  if (parsed.username || parsed.password) return '';
  return parsed.href;
}

function emphasis(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_([^_\n]+)_/g, '$1<em>$2</em>');
}

function imageHtml(alt, rawUrl, baseUrl) {
  var href = resolveUrl(rawUrl, baseUrl);
  var label = typeof alt === 'string' ? alt : '';
  if (!href) return escapeHtml(label);
  return '<img class="md-img" src="' + escapeHtml(href) + '" alt="' + escapeHtml(label) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
}

function linkHtml(label, rawUrl, baseUrl) {
  var inner = renderInline(label, baseUrl);
  var href = resolveUrl(rawUrl, baseUrl);
  if (!href) return inner;
  return '<button type="button" class="text-link md-link" data-action="open-detail-url" data-url="' + escapeHtml(href) + '" title="' + escapeHtml(href) + '">' + inner + '</button>';
}

var INLINE_RE = new RegExp(
  /(\x60+)([\s\S]*?)\1/.source + '|' +
  /\[\s*!\[([^\]]*)\]\(\s*([^)\s]*)\s*\)\s*\]\(\s*([^)\s]*)\s*\)/.source + '|' +
  /!\[([^\]]*)\]\(\s*([^)\s]*)(?:\s+["']([^"']*)["'])?\s*\)/.source + '|' +
  /\[([^\]]*)\]\(\s*([^)\s]*)(?:\s+["']([^"']*)["'])?\s*\)/.source + '|' +
  /<([a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]+)>/.source,
  'g'
);

function renderInline(raw, baseUrl) {
  var text = typeof raw === 'string' ? raw : '';
  var out = '';
  var last = 0;
  var match;
  // A fresh regex per call keeps recursive inline rendering from sharing lastIndex state.
  var re = new RegExp(INLINE_RE.source, 'g');
  while ((match = re.exec(text))) {
    out += emphasis(escapeHtml(text.slice(last, match.index)));
    if (match[1] !== undefined) {
      out += '<code class="md-code">' + escapeHtml(match[2].replace(/^ | $/g, '')) + '</code>';
    } else if (match[3] !== undefined) {
      // [![alt](image)](target): keep the safe image, drop the wrapping link.
      out += imageHtml(match[3], match[4], baseUrl);
    } else if (match[6] !== undefined) {
      out += imageHtml(match[6], match[7], baseUrl);
    } else if (match[9] !== undefined) {
      out += linkHtml(match[9], match[10], baseUrl);
    } else if (match[12] !== undefined) {
      var auto = resolveUrl(match[12], baseUrl);
      out += auto
        ? '<button type="button" class="text-link md-link" data-action="open-detail-url" data-url="' + escapeHtml(auto) + '" title="' + escapeHtml(auto) + '">' + escapeHtml(match[12]) + '</button>'
        : escapeHtml('<' + match[12] + '>');
    }
    last = re.lastIndex;
  }
  out += emphasis(escapeHtml(text.slice(last)));
  return out;
}

function matchListItem(line) {
  var m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
  if (!m) return null;
  return {
    indent: m[1].replace(/\t/g, '  ').length,
    ordered: /\d/.test(m[2]),
    content: m[3],
  };
}

function isBlockStart(line) {
  return /^ {0,3}(\x60{3,}|~{3,})/.test(line) ||
    /^ {0,3}#{1,6}\s+/.test(line) ||
    /^ {0,3}>/.test(line) ||
    /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line) ||
    matchListItem(line) !== null;
}

var TABLE_DELIM_CELL = /^:?-+:?$/;

// Splits a GFM table row on unescaped pipes that are not inside a code span.
// An escaped pipe (\|) is always a literal pipe, even inside a code span.
function splitTableRow(line) {
  var text = String(line === null || line === undefined ? '' : line).trim();
  var cells = [];
  var current = '';
  var codeTicks = 0;
  var separated = false;
  var leadingPipe = false;
  var trailingPipe = false;
  var i = 0;
  while (i < text.length) {
    var ch = text.charAt(i);
    if (ch === '\\' && text.charAt(i + 1) === '|') {
      current += '|';
      i += 2;
      continue;
    }
    if (ch === '\x60') {
      var run = 1;
      while (text.charAt(i + run) === '\x60') run += 1;
      current += text.slice(i, i + run);
      if (!codeTicks) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      i += run;
      continue;
    }
    if (ch === '|' && !codeTicks) {
      cells.push(current);
      current = '';
      separated = true;
      if (i === 0) leadingPipe = true;
      if (i === text.length - 1) trailingPipe = true;
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  cells.push(current);
  if (leadingPipe) cells.shift();
  if (trailingPipe && cells.length) cells.pop();
  return { cells: cells, separated: separated };
}

// Maps a delimiter row to per-column alignment, or null when it is not a valid delimiter row.
function tableAlignments(cells) {
  var alignments = [];
  for (var i = 0; i < cells.length; i++) {
    var cell = cells[i].trim();
    if (!TABLE_DELIM_CELL.test(cell)) return null;
    var left = cell.charAt(0) === ':';
    var right = cell.charAt(cell.length - 1) === ':';
    alignments.push(left && right ? 'center' : right ? 'right' : 'left');
  }
  return alignments;
}

// Returns { header, alignments } only when the line at start is a table header followed by a valid delimiter row.
function matchTable(lines, start) {
  if (start + 1 >= lines.length) return null;
  var header = splitTableRow(lines[start]);
  if (!header.separated) return null;
  var alignments = tableAlignments(splitTableRow(lines[start + 1]).cells);
  if (!alignments || !alignments.length || alignments.length !== header.cells.length) return null;
  return { header: header.cells, alignments: alignments };
}

function renderTable(header, alignments, rows, baseUrl) {
  function cellHtml(tag, text, align) {
    return '<' + tag + ' class="md-' + tag + ' md-align-' + align + '">' +
      renderInline(typeof text === 'string' ? text.trim() : '', baseUrl) + '</' + tag + '>';
  }
  var head = '<thead><tr>' + header.map(function (text, index) {
    return cellHtml('th', text, alignments[index]);
  }).join('') + '</tr></thead>';
  var body = '<tbody>' + rows.map(function (row) {
    return '<tr>' + alignments.map(function (align, index) {
      return cellHtml('td', row[index], align);
    }).join('') + '</tr>';
  }).join('') + '</tbody>';
  return '<div class="md-table-wrap"><table class="md-table">' + head + body + '</table></div>';
}

function parseListItems(lines, start, baseUrl, depth) {
  var first = matchListItem(lines[start]);
  var baseIndent = first.indent;
  var ordered = first.ordered;
  var items = [];
  var i = start;
  while (i < lines.length) {
    var line = lines[i];
    var m = matchListItem(line);
    if (m && m.indent === baseIndent) {
      if (m.ordered !== ordered) break;
      items.push([m.content]);
      i += 1;
      continue;
    }
    if (m && m.indent < baseIndent) break;
    if (m && m.indent > baseIndent) {
      if (!items.length) break;
      items[items.length - 1].push(line);
      i += 1;
      continue;
    }
    if (!line.trim()) {
      var next = lines[i + 1];
      if (next === undefined) { i += 1; break; }
      var nextItem = matchListItem(next);
      if ((nextItem && nextItem.indent >= baseIndent) || /^\s{2,}/.test(next)) {
        items[items.length - 1].push('');
        i += 1;
        continue;
      }
      break;
    }
    if (!items.length) break;
    // Lazy continuation text belongs to the current item.
    items[items.length - 1].push(line.replace(/^\s{0,3}/, ''));
    i += 1;
  }
  var tag = ordered ? 'ol' : 'ul';
  var html = '<' + tag + ' class="md-list">' + items.map(function (itemLines) {
    return '<li>' + renderBlocks(itemLines, baseUrl, depth) + '</li>';
  }).join('') + '</' + tag + '>';
  return { html: html, next: i };
}

function renderBlocks(lines, baseUrl, depth) {
  var quoteDepth = typeof depth === 'number' ? depth : 0;
  var html = '';
  var i = 0;
  while (i < lines.length) {
    var line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    var fence = /^ {0,3}(\x60{3,}|~{3,})\s*([^\s\x60]*)\s*$/.exec(line);
    if (fence) {
      var marker = fence[1].charAt(0);
      var minLength = fence[1].length;
      var language = fence[2];
      var closePrefix = marker === String.fromCharCode(96) ? '\x60' : '~';
      var closeRe = new RegExp('^ {0,3}' + closePrefix + '{' + minLength + ',}[ ]*$');
      var codeLines = [];
      i += 1;
      while (i < lines.length) {
        if (closeRe.test(lines[i])) { i += 1; break; }
        codeLines.push(lines[i]);
        i += 1;
      }
      html += '<pre class="md-pre"><code' + (language ? ' data-lang="' + escapeHtml(language) + '"' : '') + '>' + escapeHtml(codeLines.join('\n')) + '</code></pre>';
      continue;
    }

    var heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      var level = heading[1].length;
      html += '<h' + level + ' class="md-heading">' + renderInline(heading[2], baseUrl) + '</h' + level + '>';
      i += 1;
      continue;
    }

    if (/^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      html += '<hr class="md-hr">';
      i += 1;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      var quoteLines = [];
      while (i < lines.length) {
        var quote = /^ {0,3}> ?(.*)$/.exec(lines[i]);
        if (quote) { quoteLines.push(quote[1]); i += 1; continue; }
        if (!lines[i].trim() && i + 1 < lines.length && /^ {0,3}>/.test(lines[i + 1])) {
          quoteLines.push('');
          i += 1;
          continue;
        }
        break;
      }
      if (quoteDepth >= MAX_BLOCKQUOTE_DEPTH) {
        // Deeply nested quotes degrade to safe plain text instead of recursing without bound.
        var plainQuote = quoteLines.join('\n').replace(/^ {0,3}> ?/gm, '');
        html += '<blockquote class="md-quote"><p class="md-p">' + escapeHtml(plainQuote) + '</p></blockquote>';
      } else {
        html += '<blockquote class="md-quote">' + renderBlocks(quoteLines, baseUrl, quoteDepth + 1) + '</blockquote>';
      }
      continue;
    }

    if (matchListItem(line)) {
      var list = parseListItems(lines, i, baseUrl, quoteDepth);
      html += list.html;
      i = list.next;
      continue;
    }

    var table = matchTable(lines, i);
    if (table) {
      var tableRows = [];
      var rowIndex = i + 2;
      while (rowIndex < lines.length && lines[rowIndex].trim() && !isBlockStart(lines[rowIndex])) {
        var tableRow = splitTableRow(lines[rowIndex]);
        if (!tableRow.separated) break;
        tableRows.push(tableRow.cells);
        rowIndex += 1;
      }
      html += renderTable(table.header, table.alignments, tableRows, baseUrl);
      i = rowIndex;
      continue;
    }

    var paragraph = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      // A table can start right after paragraph text; leave it for the block loop above.
      if (matchTable(lines, i)) break;
      var hardBreak = / {2,}$/.test(lines[i]);
      paragraph.push(renderInline(lines[i].trim(), baseUrl) + (hardBreak ? '<br>' : ''));
      i += 1;
    }
    if (paragraph.length) html += '<p class="md-p">' + paragraph.join(' ') + '</p>';
    else i += 1;
  }
  return html;
}

export function renderMarkdown(source, baseUrl) {
  if (typeof source !== 'string' || !source.trim()) return '';
  var normalized = source.replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  return renderBlocks(normalized.split('\n'), typeof baseUrl === 'string' ? baseUrl : '', 0);
}

export { escapeHtml };

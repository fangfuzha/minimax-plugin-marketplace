import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { state } from '../fixtures/marketplace-server.mjs';

async function copyJsTree(srcDir, destDir) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const src = join(srcDir, entry.name);
    if (entry.isDirectory()) await copyJsTree(src, join(destDir, entry.name));
    else if (entry.name.endsWith('.js')) {
      let text = await readFile(src, 'utf8');
      text = text.replace(/(from\s+['"])(\.\.?\/[^'"]+)\.js(['"])/g, '$1$2.mjs$3');
      await writeFile(join(destDir, entry.name.slice(0, -3) + '.mjs'), text, 'utf8');
    }
  }
}

async function withMarkdown(fn) {
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-markdown-'));
  try {
    await copyJsTree(join(state.packageRoot, 'miniapp', 'client', 'js'), join(tempRoot, 'js'));
    const mod = await import(pathToFileURL(join(tempRoot, 'js', 'markdown.mjs')).href);
    return await fn(mod);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

test('client markdown: blocks, inline formatting and relative URL resolution', async () => {
  await withMarkdown(({ renderMarkdown }) => {
    const tick = String.fromCharCode(96);
    const source = [
      '# Title',
      '',
      'Paragraph with **bold**, *italic*, ~~gone~~ and ' + tick + 'code <x>' + tick + '.',
      '',
      '- one',
      '  - nested',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '~~~js',
      'const a = 1 < 2;',
      '~~~',
      '',
      '> quote',
      '',
      '---',
      '',
      '[rel](./docs/guide.md) and [abs](https://example.test/path?q=1)',
      '',
      '![shot](./img/a.png)',
      '',
      '<https://example.test/auto>',
      '',
      '[bad](javascript:alert(1))',
    ].join('\n');
    const html = renderMarkdown(source, 'https://example.test/base/README.md');
    assert.ok(html.includes('<h1 class="md-heading">Title</h1>'), 'heading rendered');
    assert.ok(html.includes('<strong>bold</strong>') && html.includes('<em>italic</em>') && html.includes('<del>gone</del>'), 'inline emphasis rendered');
    assert.ok(html.includes('<code class="md-code">code &lt;x&gt;</code>'), 'inline code escaped');
    assert.ok(html.includes('<li><p class="md-p">one</p><ul class="md-list">'), 'nested unordered list rendered inside its parent item');
    assert.ok(html.includes('<ol class="md-list">') && html.includes('<li><p class="md-p">first</p></li>'), 'ordered list rendered');
    assert.ok(html.includes('<pre class="md-pre"><code data-lang="js">const a = 1 &lt; 2;</code></pre>'), 'fenced code block escaped with language');
    assert.ok(html.includes('<blockquote class="md-quote"><p class="md-p">quote</p></blockquote>'), 'blockquote rendered');
    assert.ok(html.includes('<hr class="md-hr">'), 'horizontal rule rendered');
    assert.ok(html.includes('data-url="https://example.test/base/docs/guide.md"'), 'relative link resolved against the README URL');
    assert.ok(html.includes('data-url="https://example.test/path?q=1"'), 'absolute safe link kept');
    assert.ok(html.includes('<img class="md-img" src="https://example.test/base/img/a.png" alt="shot"'), 'relative image resolved and escaped');
    assert.ok(html.includes('data-url="https://example.test/auto"'), 'safe autolink rendered as an external link');
    assert.ok(html.includes('>bad</button>') === false && html.includes('bad'), 'unsafe link falls back to its label text');
    assert.equal(html.includes('data-url="javascript:'), false, 'javascript link never becomes an action');
  });
});

test('client markdown: escapes raw HTML and rejects unsafe URLs', async () => {
  await withMarkdown(({ renderMarkdown }) => {
    const source = [
      '<script>alert(1)</script>',
      '',
      '<img src=x onerror=alert(1)>',
      '',
      '[x](javascript:alert(1))',
      '',
      '![x](javascript:alert(1))',
      '',
      '<javascript:alert(1)>',
      '',
      '[x](data:text/html;base64,abc)',
      '',
      '[x](https://user:pass@example.test/)',
      '',
      '[x](https://example.test/" onmouseover="alert(1))',
      '',
      '![<img src=y onerror=1>](https://example.test/i.png)',
      '',
      '[ok](https://example.test/ok)',
    ].join('\n');
    const html = renderMarkdown(source, 'https://example.test/base/README.md');
    assert.ok(!html.includes('<script'), 'script tag escaped');
    assert.ok(!html.includes('<img src=x') && !html.includes('<img src=y'), 'raw img tags escaped');
    assert.equal(html.includes('<img'), true, 'only the safe markdown image is emitted');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'raw HTML shown as text');
    assert.equal(html.includes('data-url="javascript:'), false);
    assert.equal(html.includes('data-url="data:'), false);
    assert.equal(html.includes('data-url="vbscript:'), false);
    assert.equal(html.includes(' onmouseover="alert(1)"'), false, 'attribute breakout prevented');
    const urls = [];
    const re = /data-url="([^"]*)"/g;
    let match;
    while ((match = re.exec(html))) urls.push(match[1]);
    assert.ok(urls.length >= 1, 'safe link still rendered');
    assert.ok(urls.every((u) => u.indexOf('https://example.test/') === 0), 'every action URL is a safe https URL: ' + JSON.stringify(urls));
    assert.ok(urls.every((u) => !/@/.test(u)), 'credentialed URL rejected');
  });
});

test('client markdown: GFM tables render safely with alignment and column normalization', async () => {
  await withMarkdown(({ renderMarkdown }) => {
    const tick = String.fromCharCode(96);
    const base = 'https://example.test/base/README.md';
    const source = [
      '# Table demo',
      '',
      'Intro paragraph | not a table',
      '',
      '| Name | Value | Note |',
      '| :--- | :---: | ---: |',
      '| **bold** | ' + tick + 'a|b' + tick + ' | [rel](./x.md) |',
      '| escaped \\| pipe | two |',
      '| ' + tick + 'a\\|b' + tick + ' | two | three |',
      '| short |',
      '| a | b | c | extra |',
      '',
      'After table paragraph.',
      '',
      '## Direct',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      'after paragraph',
      '',
      'no | table here',
      '---',
      '',
      '| H |',
      '| --- |',
      '',
      '| Safe |',
      '| --- |',
      '| <script>alert(1)</script> |',
      '| [x](javascript:alert(1)) |',
      '| ![x](data:text/html;base64,abc) |',
    ].join('\r\n');
    const html = renderMarkdown(source, base);
    assert.equal(typeof html, 'string');
    assert.equal(html.includes('undefined'), false);
    assert.ok(html.includes('<div class="md-table-wrap"><table class="md-table"><thead><tr><th class="md-th md-align-left">Name</th><th class="md-th md-align-center">Value</th><th class="md-th md-align-right">Note</th></tr></thead>'), 'header row rendered with alignment classes');
    assert.ok(html.includes('<td class="md-td md-align-left"><strong>bold</strong></td><td class="md-td md-align-center"><code class="md-code">a|b</code></td><td class="md-td md-align-right"><button type="button" class="text-link md-link" data-action="open-detail-url" data-url="https://example.test/base/x.md"'), 'inline formatting, code-span pipe and relative link in cells');
    assert.ok(html.includes('<td class="md-td md-align-left">escaped | pipe</td>'), 'escaped pipe stays literal');
    assert.ok(html.includes('<td class="md-td md-align-left"><code class="md-code">a|b</code></td><td class="md-td md-align-center">two</td><td class="md-td md-align-right">three</td>'), 'escaped pipe inside a code span stays one cell and renders as a literal pipe');
    assert.equal(html.includes('a\\|b'), false, 'escaped pipe inside a code span loses its backslash');
    assert.ok(html.includes('<td class="md-td md-align-right"></td>'), 'short rows are padded with empty cells');
    assert.equal(html.includes('>extra<'), false, 'extra cells are dropped');
    assert.ok(html.includes('<p class="md-p">After table paragraph.</p>'), 'paragraph after the table is not swallowed');
    assert.ok(html.includes('<h2 class="md-heading">Direct</h2><div class="md-table-wrap">'), 'table directly after a heading');
    assert.ok(html.includes('<p class="md-p">after paragraph</p>'), 'paragraph directly after a table');
    assert.ok(html.includes('<p class="md-p">no | table here</p>') && html.includes('<hr class="md-hr">'), 'a pipe line without a valid delimiter row stays a paragraph');
    assert.ok(html.includes('<th class="md-th md-align-left">H</th></tr></thead><tbody></tbody></table></div>'), 'empty tbody is still valid');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !html.includes('<script'), 'raw HTML in cells is escaped');
    assert.equal(html.includes('data-url="javascript:'), false, 'javascript link in a cell is rejected');
    assert.equal(html.includes('<img'), false, 'data: image in a cell is rejected');
    const urls = [];
    const re = /data-url="([^"]*)"/g;
    let match;
    while ((match = re.exec(html))) urls.push(match[1]);
    assert.ok(urls.length >= 1 && urls.every((u) => u.indexOf('https://example.test/') === 0), 'every table link is a safe https URL: ' + JSON.stringify(urls));
    assert.equal(renderMarkdown('h1 | h2\n| --- |', base).includes('md-table'), false, 'delimiter/header column mismatch is not a table');
    assert.equal(renderMarkdown('a \\| b\n--- | ---', base).includes('md-table'), false, 'escaped pipe header is not a table');
    assert.doesNotThrow(() => renderMarkdown('| a | b |\n| --- | --- |\n| ' + tick + 'x | y |', base), 'unclosed code span does not crash');
  });
});

test('client markdown: deeply nested blockquotes degrade safely', async () => {
  await withMarkdown(({ renderMarkdown }) => {
    const source = '> '.repeat(20000) + 'deep';
    let html = '';
    assert.doesNotThrow(() => { html = renderMarkdown(source, 'https://example.test/README.md'); });
    assert.ok(html.includes('md-quote'), 'nested quote is still rendered');
    assert.ok(html.includes('deep'), 'innermost text survives');
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

import { state } from '../fixtures/marketplace-server.mjs';

async function readClientFiles(root) {
  const files = new Map();
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files.set(relative(root, full).split(sep).join('/'), await readFile(full, 'utf8'));
    }
  }
  await walk(root);
  return files;
}

function extractDictionary(source) {
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  assert.ok(start >= 0 && end > start, 'dictionary object literal located');
  return vm.runInNewContext('(' + source.slice(start, end + 1) + ')');
}

test('client UI ships modular bilingual assets, settings language control and no external resources', async () => {
  const { packageRoot } = state;
  const clientDir = join(packageRoot, 'miniapp', 'client');
  const files = await readClientFiles(clientDir);
  const get = (name) => {
    assert.ok(files.has(name), 'client file present: ' + name);
    return files.get(name);
  };
  const html = get('index.html');
  const stateJs = get('js/state.js');
  const zhSource = get('js/i18n/zh.js');
  const enSource = get('js/i18n/en.js');
  const tokensCss = get('css/tokens.css');
  const layoutCss = get('css/layout.css');
  const componentsCss = get('css/components.css');
  const baseCss = get('css/base.css');

  // Split structure: HTML skeleton only, CSS and ES modules loaded from /marketplace/...
  assert.ok(html.includes('<script type="module" src="/marketplace/js/main.js"></script>'), 'module entry script present');
  assert.ok(!/<style[\s>]/i.test(html), 'index.html must not contain inline styles');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'index.html must not contain inline scripts');
  const linked = [];
  const linkRe = /(?:href|src)="(\/marketplace\/[^"]+)"/g;
  let linkMatch;
  while ((linkMatch = linkRe.exec(html))) linked.push(linkMatch[1]);
  for (const css of ['tokens', 'base', 'layout', 'components', 'views']) {
    assert.ok(linked.includes('/marketplace/css/' + css + '.css'), 'stylesheet linked: ' + css);
  }
  assert.ok(linked.indexOf('/marketplace/css/tokens.css') < linked.indexOf('/marketplace/css/views.css'), 'stylesheets linked in cascade order');
  const missingAssets = linked.filter((url) => !files.has(url.slice('/marketplace/'.length)));
  assert.deepEqual(missingAssets, [], 'all /marketplace/ static assets referenced by index.html exist');

  // HTML skeleton markers
  assert.ok(!html.includes('id="lang-select"'), 'toolbar language dropdown removed from index.html');
  assert.ok(!html.includes('lang-control'), 'toolbar language control container removed from index.html');
  assert.ok(!html.includes('data-i18n-aria-label="lang.label"'), 'toolbar language label removed from index.html');
  assert.ok(html.includes('class="app-shell"'), 'macOS app shell with sidebar present');
  const toolbarSlice = html.slice(html.indexOf('<header class="toolbar"'), html.indexOf('</header>'));
  const marketPanelSlice = html.slice(html.indexOf('id="panel-market"'), html.indexOf('id="panel-installed"'));
  const installedPanelSlice = html.slice(html.indexOf('id="panel-installed"'), html.indexOf('id="panel-sources"'));
  const sourcesPanelSlice = html.slice(html.indexOf('id="panel-sources"'), html.indexOf('id="panel-logs"'));
  assert.ok(/<header class="toolbar" id="toolbar">/.test(toolbarSlice) && toolbarSlice.includes('id="view-title"'), 'toolbar keeps only the heading');
  assert.ok(!html.includes('toolbar-subtitle') && !layoutCss.includes('.toolbar-subtitle'), 'toolbar subtitle markup and styles removed');
  assert.ok(!zhSource.includes('"app.subtitle"') && !enSource.includes('"app.subtitle"'), 'removed toolbar subtitle i18n key absent from zh/en dictionaries');
  assert.ok(!toolbarSlice.includes('refresh-btn') && !toolbarSlice.includes('refresh-label') && !toolbarSlice.includes('toolbar-controls') && !toolbarSlice.includes('refresh-current'), 'toolbar no longer contains refresh controls or buttons');
  assert.ok(!toolbarSlice.includes('market-search') && !toolbarSlice.includes('market-category') && !toolbarSlice.includes('market-source') && !toolbarSlice.includes('toolbar-market'), 'market search and filters moved out of the header toolbar');
  assert.ok(marketPanelSlice.includes('id="market-controls"') && marketPanelSlice.includes('id="market-search"') && marketPanelSlice.includes('id="market-category"') && marketPanelSlice.includes('id="market-source"'), 'market search and filters sit at the top of the market panel');
  assert.ok(installedPanelSlice.includes('id="installed-refresh-btn"') && installedPanelSlice.includes('id="installed-refresh-label"') && installedPanelSlice.includes('data-action="refresh-current"') && installedPanelSlice.includes('refresh.installed'), 'installed page rescan button lives in its panel head');
  assert.ok(sourcesPanelSlice.includes('id="sources-refresh-btn"') && sourcesPanelSlice.includes('id="sources-refresh-label"') && sourcesPanelSlice.includes('data-action="refresh-current"') && sourcesPanelSlice.includes('refresh.sources'), 'sources page reload button lives in its panel head');
  assert.ok(sourcesPanelSlice.includes('panel-title') && sourcesPanelSlice.includes('data-i18n="panel.sources"'), 'sources panel shows its title next to the reload button');
  assert.ok(!html.includes('id="refresh-btn"') && !html.includes('id="refresh-label"') && !html.includes('id="toolbar-controls"') && !html.includes('toolbar-btn'), 'legacy toolbar refresh identifiers removed');
  assert.ok(!html.includes('id="statusbar"') && !html.includes('statusbar-text') && !html.includes('dismiss-status'), 'persistent statusbar and dismiss button removed');
  assert.ok(/id="toast-layer"[^>]*role="status"[^>]*aria-live="polite"/.test(html) && /id="toast"[^>]*\bhidden\b/.test(html) && html.includes('id="toast-text"'), 'top-right toast layer present and initially hidden');
  assert.ok(html.includes('id="confirm-dialog"') && html.includes('role="alertdialog"'), 'confirmation alert dialog present');
  assert.ok(html.includes('id="market-search"') && html.includes('id="market-category"') && html.includes('id="market-source"') && html.includes('id="market-permission"') && html.includes('id="market-permission-menu"'), 'market search and filters present');
  assert.ok(html.includes('data-i18n-aria-label="market.filterPermission"') && html.includes('data-i18n="market.allPermissions"'), 'market permission picker is localised and accessible');
  // v1.19: logs/settings are sidebar nav tabs rendered as main content pages (no modal layers, no sidebar footer).
  const navOrder = ['tab-market', 'tab-installed', 'tab-sources', 'tab-logs', 'tab-settings'].map((id) => html.indexOf('id="' + id + '"'));
  assert.ok(navOrder.every((idx, i) => idx > -1 && (i === 0 || idx > navOrder[i - 1])), 'sidebar nav order is market/installed/sources/logs/settings');
  assert.ok(/id="tab-logs"[^>]*role="tab"[^>]*aria-controls="panel-logs"[^>]*data-tab="logs"/.test(html), 'sidebar logs tab present');
  assert.ok(/id="tab-settings"[^>]*role="tab"[^>]*aria-controls="panel-settings"[^>]*data-tab="settings"/.test(html), 'sidebar settings tab present');
  assert.ok(/class="nav-item nav-item-settings" id="tab-settings"[^>]*role="tab"/.test(html), 'settings tab carries bottom-aligned nav class inside tablist');
  assert.ok(!html.includes('sidebar-foot') && !html.includes('foot-note') && !html.includes('footerNote'), 'sidebar footer note removed');
  assert.ok(!html.includes('settings-dialog') && !html.includes('logs-dialog') && !html.includes('settings-layer') && !html.includes('logs-layer'), 'settings/logs modal layers removed');
  assert.ok(html.includes('id="panel-logs"') && /id="panel-logs"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-logs"/.test(html), 'logs page panel present');
  assert.ok(html.includes('id="panel-settings"') && /id="panel-settings"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-settings"/.test(html), 'settings page panel present');

  // Sidebar brand block removed (v1.22.1): navigation starts directly at the top of the sidebar; package icons stay in the manifest.
  assert.ok(!html.includes('sidebar-brand') && !html.includes('brand-mark') && !html.includes('brand-text') && !html.includes('brand-title') && !html.includes('brand-sub'), 'sidebar brand mark and text block removed from index.html');
  const sidebarSlice = html.slice(html.indexOf('<aside class="sidebar"'), html.indexOf('</aside>'));
  assert.ok(sidebarSlice.includes('<nav class="sidebar-nav" id="tablist"'), 'sidebar navigation lives inside the sidebar');
  const sidebarLeading = sidebarSlice.slice(sidebarSlice.indexOf('>') + 1, sidebarSlice.indexOf('<nav class="sidebar-nav"')).trim();
  assert.equal(sidebarLeading, '', 'sidebar starts directly with the navigation list');
  assert.ok(!sidebarSlice.includes('Plugin Marketplace') && !sidebarSlice.includes('本地插件市场'), 'sidebar no longer renders a brand title or subtitle text node');
  assert.ok(!layoutCss.includes('.sidebar-brand') && !layoutCss.includes('.brand-mark') && !layoutCss.includes('.brand-text') && !layoutCss.includes('.brand-title') && !layoutCss.includes('.brand-sub'), 'sidebar brand styles removed from layout.css');
  assert.ok(!zhSource.includes('"app.heading"') && !zhSource.includes('"app.brandSub"') && !enSource.includes('"app.heading"') && !enSource.includes('"app.brandSub"'), 'removed sidebar brand i18n keys absent from zh/en dictionaries');
  const manifestRaw = await readFile(join(packageRoot, '.minimax-plugin', 'plugin.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.author, 'fangfuzha', 'manifest author updated');
  const pkgVersion = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')).version;
  assert.equal(manifest.version, pkgVersion, 'manifest and package versions stay in sync');
  assert.equal(manifest.icon, 'icon.png', 'manifest declares light icon');
  assert.equal(manifest.darkIcon, 'icon-dark.png', 'manifest declares dark icon');
  assert.ok(manifestRaw.includes('"darkIcon": "icon-dark.png"'), 'manifest serializes darkIcon declaration');
  for (const name of ['icon.png', 'icon-dark.png']) {
    const iconPng = await readFile(join(packageRoot, name));
    assert.equal(iconPng.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name + ' has PNG signature');
    assert.equal(iconPng.readUInt32BE(16), 256, name + ' width is 256');
    assert.equal(iconPng.readUInt32BE(20), 256, name + ' height is 256');
    assert.equal(iconPng[24], 8, name + ' bit depth is 8');
    assert.equal(iconPng[25], 6, name + ' color type is RGBA');
  }

  // Toolbar layout (v1.22): heading-only header, hidden on the settings page; refresh buttons live inside panels.
  const toolbarRule = /^\.toolbar\s*\{([^}]*)\}/m.exec(layoutCss);
  assert.ok(toolbarRule && toolbarRule[1].includes('flex-direction: column'), 'toolbar keeps a vertical heading block');
  assert.ok(/\.toolbar-heading\s*\{[^}]*flex:\s*0 0 auto[^}]*width:\s*100%/.test(layoutCss), 'toolbar heading takes its own full row');
  assert.ok(layoutCss.includes('.toolbar[hidden] { display: none !important; }'), 'toolbar hides reliably on the settings page');
  assert.ok(!layoutCss.includes('.toolbar-controls') && !layoutCss.includes('.toolbar-btn'), 'legacy toolbar controls and button styles removed');
  assert.ok(!layoutCss.includes('.toolbar-market') && !componentsCss.includes('.toolbar-market'), 'legacy toolbar market group styles removed');
  assert.ok(!layoutCss.includes('.lang-control'), 'unused toolbar language control styles removed');
  assert.ok(componentsCss.includes('.panel-head .panel-refresh-btn { margin-left: auto; flex: 0 0 auto; }'), 'panel head refresh buttons align right within content panels');
  assert.ok(/\.sidebar-nav\s*\{[^}]*flex:\s*1 1 auto[^}]*\}/.test(layoutCss), 'sidebar nav fills remaining sidebar height');
  assert.ok(/\.nav-item-settings\s*\{[^}]*margin-top:\s*auto/.test(layoutCss), 'settings entry pinned to the bottom-left of the sidebar');
  const sidebarRule = /^\.sidebar\s*\{([^}]*)\}/m.exec(layoutCss);
  assert.ok(sidebarRule, 'desktop sidebar rule present');
  assert.ok(sidebarRule[1].includes('flex: 0 0 auto'), 'desktop sidebar sizes to its navigation content instead of a fixed flex-basis');
  assert.ok(sidebarRule[1].includes('width: max-content'), 'desktop sidebar width follows the longest navigation label');
  assert.ok(!sidebarRule[1].includes('216px'), 'fixed sidebar width removed');
  assert.ok(/^\.nav-item\s*\{[^}]*width:\s*100%[^}]*white-space:\s*nowrap/m.test(layoutCss), 'navigation items fill the content-sized sidebar and never wrap');

  assert.ok(componentsCss.includes('.market-controls .search-field { flex: 1 1 220px; min-width: 180px; }'), 'market search field grows without crushing sibling controls');
  assert.ok(componentsCss.includes('.market-controls .picker { flex: 0 0 auto; width: auto; }'), 'market pickers keep natural width on wide layouts');
  assert.ok(/\.market-controls\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/.test(componentsCss), 'market controls wrap inside the content panel');
  const narrowBlock = /@media \(max-width: 760px\)\s*\{([\s\S]*?)\n\}/.exec(layoutCss);
  assert.ok(narrowBlock, 'narrow breakpoint present');
  const narrowCss = narrowBlock ? narrowBlock[1] : '';
  assert.ok(narrowCss.includes('.nav-item-settings { margin-top: 0; }'), 'compact top navigation resets settings bottom alignment');
  assert.ok(narrowCss.includes('.market-controls .search-field { flex: 1 1 100%; min-width: 0; }'), 'narrow content gives search its own full row');
  assert.ok(narrowCss.includes('.market-controls .picker { flex: 1 1 calc(50% - 8px); min-width: 0; }'), 'narrow content splits pickers into equal halves');
  assert.ok(narrowCss.includes('.market-controls .picker-trigger { width: 100%; min-width: 0; max-width: none; }'), 'narrow content picker triggers fill their halves');
  assert.ok(!/\.toolbar-controls\s*\{[^}]*flex:\s*1 1 100%/.test(layoutCss), 'conflicting narrow toolbar-controls rule removed');
  assert.ok(!/\.market-controls\s*\{[^}]*flex:\s*1 1 100%/.test(layoutCss), 'conflicting narrow market-controls flex rule removed');
  assert.ok(!layoutCss.includes('flex: 1 1 130px'), 'conflicting narrow select rule removed');

  // Preferences & theme tokens
  assert.ok(stateJs.includes("KEY_LANG = 'minimax-plugin-marketplace.lang.v1'"), 'manual language preference key present');
  assert.ok(stateJs.includes("KEY_ACCENT = 'minimax-plugin-marketplace.accent.v1'"), 'accent preference key present');
  assert.ok(stateJs.includes("KEY_APPEARANCE = 'minimax-plugin-marketplace.appearance.v1'"), 'appearance preference key present');
  assert.ok(stateJs.includes("KEY_BACKGROUND = 'minimax-plugin-marketplace.background.v1'"), 'custom background preference key present');
  assert.ok(stateJs.includes("KEY_FOREGROUND = 'minimax-plugin-marketplace.foreground.v1'"), 'foreground mode preference key present');
  assert.ok(stateJs.includes("KEY_FOREGROUND_COLOR = 'minimax-plugin-marketplace.foreground-color.v1'"), 'custom foreground preference key present');
  assert.ok(stateJs.includes("foregroundMode: 'auto'") && stateJs.includes("foregroundCustom: ''"), 'foreground state defaults to auto');
  assert.ok(stateJs.includes("KEY_VIEW = 'minimax-plugin-marketplace.view.v1'"), 'view preference key present');
  assert.ok(stateJs.includes("KEY_CACHE = 'minimax-plugin-marketplace.cache.v1'"), 'cache key present');
  assert.ok(tokensCss.includes(":root[data-accent='purple']") && tokensCss.includes(":root[data-theme='dark'][data-accent='purple']"), 'accent theme overrides present');
  assert.ok(!tokensCss.includes("data-accent='graphite'"), 'graphite accent overrides removed');
  assert.ok(!tokensCss.includes("data-accent='system'"), 'system accent uses base tokens without preset overrides');
  assert.ok(tokensCss.includes('--mcode-accent: #007aff') && tokensCss.includes('--mcode-accent: #0a84ff'), 'default system accent follows light/dark tokens');
  assert.ok(stateJs.includes("ACCENT_ORDER = ['system', 'purple', 'pink', 'orange', 'green']"), 'accent presets start with dynamic system option');
  assert.ok(stateJs.includes("system: { labelKey: 'settings.accent.system' }") && !stateJs.includes('graphite') && !stateJs.includes('settings.accent.blue'), 'blue/graphite presets removed from accent model');
  assert.ok(stateJs.includes("accentMode: 'system'"), 'system accent is the default state value');
  assert.ok(componentsCss.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'), 'accent grid uses three columns');
  assert.ok(!componentsCss.includes('grid-column: 1 / -1'), 'custom accent option no longer spans a full row');
  const systemSwatchCss = /\.accent-swatch-system\s*\{[^}]*\}/.exec(componentsCss);
  assert.ok(systemSwatchCss && systemSwatchCss[0].includes('var(--') && systemSwatchCss[0].includes('gradient('), 'system accent swatch is dynamic via CSS vars/gradient');
  assert.ok(!componentsCss.includes('.accent-swatch-graphite') && !componentsCss.includes('.accent-swatch-blue'), 'blue/graphite swatch styles removed');
  assert.ok(tokensCss.includes('@media (prefers-color-scheme: dark)'), 'dark color scheme tokens present');
  const themeJs = get('js/theme.js');
  const settingsJs = get('js/views/settings.js');
  const pickerJs = get('js/color-picker.js');
  const sliderJs = get('js/slider.js');
  const mainJs = get('js/main.js');
  const scrollbarJs = get('js/scrollbar.js');
  const modelsJs = get('js/models.js');
  const domJs = get('js/dom.js');
  const drawerJs = get('js/views/drawer.js');
  const marketViewJs = get('js/views/market.js');
  const installedViewJs = get('js/views/installed.js');
  const viewsCss = get('css/views.css');
  assert.ok(modelsJs.includes("darkIconUrl: typeof raw.darkIconUrl === 'string'"), 'catalog entries keep the dark icon URL');
  assert.ok(modelsJs.includes('var previewUrls = Array.isArray(rawPlugin.previewUrls)') && modelsJs.includes("readmeUrl: typeof rawPlugin.readmeUrl === 'string'") && modelsJs.includes("bugReportUrl: typeof rawPlugin.bugReportUrl === 'string'") && modelsJs.includes("maintainerUrl: typeof rawPlugin.maintainerUrl === 'string'") && modelsJs.includes("distributorUrl: typeof rawPlugin.distributorUrl === 'string'") && modelsJs.includes('homepage: firstText(srcInfo.homepage'), 'detail model passes preview, readme, maintainer, distributor and source homepage through');
  assert.ok(domJs.includes('function iconHtml(url, label, darkUrl)') && domJs.includes("icon-img-' + variant") && domJs.includes("iconImgHtml(light, 'light'") && domJs.includes("iconImgHtml(dark, 'dark'"), 'icon renderer supports light and dark variants');
  assert.ok(viewsCss.includes('.icon-box img.icon-img-dark { display: none; }') && viewsCss.includes(":root[data-theme='dark'] .icon-box img.icon-img-dark") && /@media \(prefers-color-scheme: dark\)[\s\S]*icon-img-dark/.test(viewsCss), 'dark icon visibility follows the theme and the system preference');
  assert.ok(marketViewJs.includes('iconHtml(entry.iconUrl, label, entry.darkIconUrl)'), 'market cards render the dark icon when available');
  const installedModelSlice = modelsJs.slice(modelsJs.indexOf('function normalizeInstalled'), modelsJs.indexOf('function normalizeInbox'));
  assert.ok(installedModelSlice.includes("iconUrl: typeof raw.iconUrl === 'string'") && installedModelSlice.includes("darkIconUrl: typeof raw.darkIconUrl === 'string'"), 'installed model passes icon URLs through');
  assert.ok(installedViewJs.includes("iconHtml(item.iconUrl || '', label, item.darkIconUrl || '')"), 'installed rows render manifest icons with the dark variant');
  const pickerModuleJs = get('js/picker.js');
  assert.ok(pickerModuleJs.includes('role="listbox"') && pickerModuleJs.includes('aria-expanded') && pickerModuleJs.includes('aria-selected') && pickerModuleJs.includes('data-action="pick-option"') && pickerModuleJs.includes('data-action="toggle-picker"') && pickerModuleJs.includes('data-picker-root') && pickerModuleJs.includes('function handlePickerKey') && pickerModuleJs.includes('function closePicker') && pickerModuleJs.includes('function positionPickerMenu'), 'picker module renders an accessible custom listbox, handles keys and keeps its menu in the viewport');
  assert.ok(!html.includes('<select') && marketPanelSlice.includes('class="picker"') && marketPanelSlice.includes('picker-trigger') && marketPanelSlice.includes('picker-menu') && marketPanelSlice.includes('market-category-menu') && marketPanelSlice.includes('market-source-menu'), 'market filters use the custom picker markup');
  assert.ok(!marketViewJs.includes('<option') && marketViewJs.includes('syncPicker(') && marketViewJs.includes('applyCategoryFilter') && marketViewJs.includes('applySourceFilter'), 'market view syncs the picker instead of native options');
  assert.ok(mainJs.includes("'toggle-picker'") && mainJs.includes("'pick-option'") && mainJs.includes('handlePickerKey') && !mainJs.includes("$('market-category').addEventListener('change'") && !mainJs.includes('data-setting-select'), 'main dispatches picker actions and drops native select handlers');
  assert.ok(/\.picker-menu\s*\{[^}]*border-radius:\s*9px/.test(componentsCss) && /\.picker-option\s*\{[^}]*border-radius:\s*6px/.test(componentsCss) && componentsCss.includes('.picker-menu[hidden]'), 'picker menu and options use rounded styles');
  assert.ok(drawerJs.includes("iconHtml(detail ? detail.iconUrl : '', title, detail ? detail.darkIconUrl : '')"), 'drawer header renders the dark icon when available');
  assert.ok(drawerJs.includes("var DRAWER_TABS = ['install', 'readme', 'package']") && drawerJs.includes('data-action="set-drawer-tab"') && drawerJs.includes('role="tablist"') && drawerJs.includes('drawer-pane-'), 'drawer has install/readme/package tab navigation and panes');
  assert.ok(drawerJs.includes("tab: 'install'") && drawerJs.includes('function normalizeDrawerTab') && drawerJs.includes("if (tab === 'readme' && !hasReadme) return 'install';") && drawerJs.includes("if (DRAWER_TABS.indexOf(tab) === -1) return 'install';"), 'drawer defaults to the install tab and normalizes legacy tab values');
  assert.ok(drawerJs.includes('class="drawer-overview"') && drawerJs.includes("t('detail.tabOverview')") && !drawerJs.includes("paneHtml('overview'") && !drawerJs.includes("paneHtml('versions'"), 'overview renders above the navigation instead of as a pane');
  assert.ok(drawerJs.includes("paneHtml('install'") && drawerJs.includes('versionSectionHtml(d, detail, versions, entry, installedVersion)') && drawerJs.includes('data-action="install-inbox"') && drawerJs.includes('data-action="install-direct"'), 'install pane merges the version section with the install actions');
  assert.ok(drawerJs.includes('function setDrawerTab') && drawerJs.includes('function versionPickerHtml') && drawerJs.includes('pickerHtml({') && drawerJs.includes("id: 'version-select'") && drawerJs.includes("menuId: 'version-menu'") && drawerJs.includes('data-action="pick-option"') && drawerJs.includes('data-picker-id="version-select"') && drawerJs.includes("focusKey: 'version-select'") && drawerJs.includes('versionPills('), 'drawer version picker reuses the shared picker with latest/installed marks');
  assert.ok(!drawerJs.includes('toggle-version-menu') && !drawerJs.includes('select-version') && !drawerJs.includes('versionMenuOpen') && !drawerJs.includes('<select id="version-select"'), 'drawer no longer renders a native or standalone version menu');
  assert.ok(drawerJs.includes('function openDetailUrl') && drawerJs.includes("apiFetch('/api/open-url'") && drawerJs.includes("setStatus('status.openLinkFailed'"), 'drawer opens metadata links through the validated API');
  assert.ok(drawerJs.includes('function inboxVersionInfo') && drawerJs.includes('detail.inboxAlready') && drawerJs.includes('detail.inboxRedownload') && drawerJs.includes('data-action="open-inbox"') && drawerJs.includes("apiFetch('/api/storage/open'") && drawerJs.includes('detail.downloading'), 'drawer recognises downloaded preview versions, opens the preview directory and uses download copy while busy');
  assert.ok(mainJs.includes("action === 'open-inbox'") && mainJs.includes("getAttribute('data-entry')"), 'main dispatches the open-inbox action with its entry');
  assert.ok(mainJs.includes("action === 'set-drawer-tab'") && mainJs.includes("action === 'pick-option'") && mainJs.includes('selectVersion(') && mainJs.includes("action === 'open-detail-url'"), 'main dispatches drawer navigation, shared picker selection and link actions');
  assert.ok(!mainJs.includes('toggle-version-menu') && !mainJs.includes("'select-version'") && !mainJs.includes('data-version-picker') && !mainJs.includes('changeVersion(event.target.value)'), 'legacy version menu dispatch and native select handler removed');
  assert.ok(zhSource.includes('"detail.tabOverview"') && enSource.includes('"detail.tabOverview"') && zhSource.includes('"status.openLinkFailed"') && enSource.includes('"status.openLinkFailed"'), 'drawer navigation and link status keys exist in both dictionaries');
  // Install pane: one button spec, a responsive equal-width action grid and a green direct install.
  const openInboxBtnJs = drawerJs.slice(drawerJs.indexOf('function openInboxButtonHtml'), drawerJs.indexOf('function installResultHtml'));
  assert.ok(openInboxBtnJs.includes('class="btn btn-secondary"') && !openInboxBtnJs.includes('btn-sm'), 'open preview directory uses the standard .btn size');
  assert.ok(drawerJs.includes('class="btn btn-success-outline" data-action="install-direct"') && !drawerJs.includes('btn-danger-outline'), 'direct install uses the green outline button');
  assert.ok(drawerJs.includes('class="install-actions"') && drawerJs.includes('class="result-actions"'), 'install pane and result box expose their action containers');
  assert.ok(/\.btn-success-outline\s*\{[^}]*color:\s*var\(--mcode-success-text\)/.test(componentsCss) && /\.btn-success-outline:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--mcode-success-soft\)/.test(componentsCss), 'green outline button uses the success tokens');
  assert.ok(/\.install-direct \.install-title\s*\{[^}]*color:\s*var\(--mcode-success-text\)/.test(viewsCss), 'direct install title is green');
  assert.ok(/\.install-option\s*\{[^}]*flex-direction:\s*column[^}]*align-items:\s*stretch/.test(viewsCss) && !viewsCss.includes('.install-option > .install-actions'), 'install options stack content above their controls with no legacy horizontal override');
  assert.ok(/\.install-actions\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(140px,\s*1fr\)\)/.test(viewsCss) && /\.install-actions \.btn\s*\{[^}]*width:\s*100%/.test(viewsCss), 'install actions share an equal-width responsive grid');
  assert.ok(/\.install-actions \.btn,\s*\.result-actions \.btn,\s*\.direct-row \.btn\s*\{[^}]*min-height:\s*32px[^}]*border-radius:\s*8px/.test(viewsCss), 'install pane buttons share one size spec');
  const markdownJs = get('js/markdown.js');
  assert.ok(markdownJs.includes('export function renderMarkdown') && markdownJs.includes('function escapeHtml') && markdownJs.includes('SAFE_PROTOCOLS') && markdownJs.includes("'http:'") && markdownJs.includes("'https:'"), 'markdown renderer is exported and limited to http(s)');
  assert.ok(drawerJs.includes('function readmePaneHtml') && drawerJs.includes('async function loadReadme') && drawerJs.includes('data-action="retry-readme"') && drawerJs.includes('renderMarkdown(') && drawerJs.includes("readme: 'detail.tabReadme'"), 'drawer renders a README pane backed by the markdown renderer');
  assert.ok(drawerJs.includes("DRAWER_TABS.filter(function (id) { return id !== 'readme' || hasReadme; })") && drawerJs.includes('if (detail.readmeUrl) loadReadme(d);'), 'README tab is conditional on readmeUrl and prefetched with the detail');
  assert.ok(mainJs.includes("action === 'retry-readme'") && mainJs.includes("querySelectorAll('.drawer-nav [data-drawer-tab]')"), 'main dispatches README retry and follows the rendered drawer tab order');
  assert.ok(zhSource.includes('"detail.tabReadme"') && enSource.includes('"detail.tabReadme"') && zhSource.includes('"detail.viewReadme"') && enSource.includes('"detail.viewReadme"'), 'README tab labels exist in both dictionaries');
  assert.ok(viewsCss.includes('.markdown-body') && viewsCss.includes('.md-pre') && viewsCss.includes('.md-img') && viewsCss.includes('.md-table-wrap') && viewsCss.includes('.md-th') && viewsCss.includes('.md-align-center'), 'README markdown typography styles present');
  // v1.28.1：根因在导航栏而非内容区。overflow-x: auto 会使 overflow-y 计算为 auto，
  // 旧的下划线 ::after bottom: -1px 超出按钮底部（drawer-nav padding-bottom 为 0），
  // 导致 nav.drawer-nav 出现多余纵向滚动条。
  assert.ok(/\.drawer-nav\s*\{[^}]*overflow-x:\s*auto[^}]*overflow-y:\s*hidden[^}]*scrollbar-width:\s*none[^}]*-ms-overflow-style:\s*none[^}]*\}/.test(viewsCss) && viewsCss.includes('.drawer-nav::-webkit-scrollbar { display: none; width: 0; height: 0; }'), 'drawer nav scrolls horizontally only and hides its own scrollbar');
  assert.ok(/\.drawer-nav-item\[aria-selected='true'\]::after\s*\{[^}]*bottom:\s*0;/.test(viewsCss) && !/\.drawer-nav[\s\S]{0,400}?bottom:\s*-1px/.test(viewsCss), 'selected tab underline stays inside the button without vertical overflow');
  assert.ok(/\.drawer-body\s*\{[^}]*overflow-y:\s*auto;/.test(viewsCss) && !/\.drawer-body\s*\{[^}]*scrollbar-width:\s*none/.test(viewsCss) && !viewsCss.includes('.drawer-body::-webkit-scrollbar'), 'drawer body keeps overflow-y: auto without its own scrollbar rules (native scrollbars hidden globally)');
  assert.ok(/\.drawer-content\s*\{[^}]*overflow-y:\s*auto/.test(viewsCss) && /\.drawer-overview\s*\{/.test(viewsCss) && /\.drawer-nav\s*\{[^}]*position:\s*sticky/.test(viewsCss), 'drawer content scrolls the overview and panes with a sticky tab bar');
  assert.ok(/\.drawer-layer\s*\{[^}]*align-items:\s*center[^}]*justify-content:\s*center/.test(viewsCss) && !/\.drawer-layer\s*\{[^}]*justify-content:\s*flex-end/.test(viewsCss), 'detail modal centers in the viewport instead of sliding in from the right');
  assert.ok(/\.drawer\s*\{[^}]*height:\s*min\(820px,\s*calc\(100vh - 48px\)\);[^}]*height:\s*min\(820px,\s*calc\(100dvh - 48px\)\);/.test(viewsCss) && !/\.drawer\s*\{[^}]*max-height:/.test(viewsCss) && /\.drawer\s*\{[^}]*border-radius:\s*14px/.test(viewsCss) && viewsCss.includes('@keyframes marketplace-modal-in') && !viewsCss.includes('marketplace-drawer-in'), 'detail modal is a rounded, fixed-height card with the modal entrance animation');
  assert.ok(viewsCss.includes('.drawer-layer { padding: 12px; }') && /@media \(max-width: 760px\)[\s\S]*?\.drawer\s*\{[^}]*height:\s*calc\(100vh - 24px\);[^}]*height:\s*calc\(100dvh - 24px\);/.test(viewsCss) && /@media \(max-width: 480px\)[\s\S]*?\.drawer\s*\{[^}]*height:\s*calc\(100vh - 16px\);[^}]*height:\s*calc\(100dvh - 16px\);/.test(viewsCss) && viewsCss.includes('.drawer-layer { padding: 8px; }') && viewsCss.includes('@media (prefers-reduced-motion: reduce)') && !layoutCss.includes('.drawer-layer { padding: 12px; }') && !layoutCss.includes('.drawer { width: 100%; border-left: none; }'), 'responsive detail modal rules live in views.css so they win the cascade');
  assert.ok(/\.picker-menu\s*\{[^}]*max-height:\s*280px[^}]*overflow-y:\s*auto;/.test(componentsCss) && componentsCss.includes(".picker-menu[data-align='end']") && componentsCss.includes(".picker-menu[data-flip='up']") && /\.version-picker \.picker-menu\s*\{[^}]*position:\s*static/.test(viewsCss) && !/\.version-menu\s*\{/.test(viewsCss) && !viewsCss.includes('.version-menu::-webkit-scrollbar'), 'version menu reuses the shared picker scroll styles and stays in flow');
  assert.ok(/\.content\s*\{[^}]*overflow-y:\s*auto;/.test(layoutCss), 'main content keeps vertical scrolling');
  assert.ok(!layoutCss.includes('scrollbar-width: thin') && !layoutCss.includes('.content::-webkit-scrollbar'), 'main content no longer styles its own scrollbar');
  assert.ok(!viewsCss.includes('scrollbar-width: thin') && !viewsCss.includes('scrollbar-color'), 'markdown overflow areas no longer style their own scrollbar');
  assert.ok(baseCss.includes('scrollbar-width: none') && baseCss.includes('-ms-overflow-style: none') && baseCss.includes('*::-webkit-scrollbar'), 'base stylesheet globally hides native scrollbars');
  for (const marker of ['computeScrollThumb', 'initCustomScrollbars', 'pointermove', "'wheel'", "'scroll'", 'HIDE_DELAY_MS', 'getBoundingClientRect', 'overflowY', 'overflowX', 'custom-scrollbar-thumb', 'isConnected']) {
    assert.ok(scrollbarJs.includes(marker), 'scrollbar module handles: ' + marker);
  }
  assert.ok(mainJs.includes("from './scrollbar.js'") && mainJs.includes('initCustomScrollbars()'), 'main.js wires the custom scrollbar initializer');
  assert.ok(componentsCss.includes('.custom-scrollbar-layer') && componentsCss.includes('z-index: 55'), 'scrollbar layer floats above modals and pickers');
  assert.ok(componentsCss.includes('.custom-scrollbar-thumb {') && componentsCss.includes('.custom-scrollbar-thumb.is-visible { opacity: 1; }'), 'thumb fades in when visible');
  assert.ok(/\.custom-scrollbar-thumb-vertical\s*\{[^}]*width:\s*4px/.test(componentsCss) && /\.custom-scrollbar-thumb-horizontal\s*\{[^}]*height:\s*4px/.test(componentsCss), 'thumbs are four pixels thick per axis');
  assert.ok(/\.custom-scrollbar-thumb\s*\{[^}]*opacity:\s*0[^}]*transition:\s*opacity/.test(componentsCss) && /\.custom-scrollbar-thumb\s*\{[^}]*pointer-events:\s*none/.test(componentsCss), 'thumbs start hidden, animate opacity and ignore pointer events');
  const networkSectionJs = get('js/views/settings/network-section.js');
  const syncSectionJs = get('js/views/settings/sync-section.js');
  const settingsBitsJs = get('js/views/settings/bits.js');
  const storageSectionJs = get('js/views/settings/storage-section.js');
  const aboutSectionJs = get('js/views/settings/about-section.js');
  const settingsActionsJs = get('js/views/settings/actions.js');
  const dialogsJs = get('js/dialogs.js');
  const shellJs = get('js/shell.js');
  const logsViewJs = get('js/views/logs.js');
  assert.ok(themeJs.includes('KEY_APPEARANCE') && themeJs.includes('applyAppearance') && themeJs.includes('setAppearance') && themeJs.includes('normalizeAppearance'), 'appearance mode handled in theme module');
  assert.ok(themeJs.includes('KEY_FOREGROUND') && themeJs.includes('KEY_FOREGROUND_COLOR') && themeJs.includes('normalizeForeground') && themeJs.includes('loadForeground') && themeJs.includes('loadForegroundColor') && themeJs.includes('deriveForegroundVars') && themeJs.includes('applyForeground') && themeJs.includes('setForeground') && themeJs.includes('setForegroundCustom') && themeJs.includes('getEffectiveForegroundHex') && themeJs.includes('getDefaultForegroundHex'), 'foreground text color handled in theme module');
  assert.ok(themeJs.includes('FOREGROUND_DARK_VARS') && themeJs.includes('FOREGROUND_LIGHT_VARS') && themeJs.includes('#1d1d1f') && themeJs.includes('#f5f5f7'), 'foreground text palettes defined in theme module');
  assert.ok(settingsJs.includes("action: 'set-foreground'") && settingsJs.includes('data-group="foreground"') && settingsJs.includes('settings.foregroundTitle') && settingsJs.includes('FOREGROUND_MODES') && settingsJs.includes('activateForegroundOption') && settingsJs.includes('segmentedOptionHtml('), 'foreground radiogroup rendered in settings');
  assert.ok(settingsJs.includes("groupName === 'foreground'") && settingsJs.includes("activateForegroundOption(target.getAttribute('data-foreground-mode')"), 'foreground radiogroup keyboard handling wired in settings');
  assert.ok(mainJs.includes("action === 'set-foreground'") && mainJs.includes('loadForeground') && mainJs.includes('loadForegroundColor') && mainJs.includes('activateForegroundOption'), 'foreground actions and init loading wired in main.js');
  assert.ok(pickerJs.includes('colorPicker.titleForeground') && pickerJs.includes("kind === 'foreground'") && pickerJs.includes('settings-foreground-custom'), 'color picker supports foreground kind with title and focus fallback');
  assert.ok(settingsJs.includes("t('settings.accentTitle')") && settingsJs.includes('data-group="accent"') && settingsJs.includes('data-accent-custom-option'), 'theme color accent grid remains in settings');
  assert.ok(themeJs.includes("=== 'custom'") && stateJs.includes("value: 'custom'") && stateJs.includes("labelKey: 'settings.appearance.custom'"), 'appearance mode supports four values including custom');
  assert.ok(settingsJs.includes("action: 'set-appearance'") && settingsJs.includes('data-group="appearance"') && settingsJs.includes('segmentedOptionHtml('), 'appearance radiogroup rendered in settings');
  assert.ok(settingsJs.includes('data-group="lang"') && settingsJs.includes("action: 'set-lang'") && settingsJs.includes("dataAttr: 'data-lang-mode'") && settingsJs.includes('LANG_MODES') && settingsJs.includes("t('settings.langTitle')") && settingsJs.includes('setLangMode'), 'settings language segmented control remains the manual language entry');
  assert.ok(mainJs.includes("action === 'set-lang'") && mainJs.includes('setLangMode('), 'settings language actions still dispatched in main.js');
  const i18nJs = get('js/i18n/index.js');
  assert.ok(i18nJs.includes('function setLangMode') && i18nJs.includes('saveLangMode') && i18nJs.includes('applyLanguage') && !i18nJs.includes('lang-select'), 'language mode persistence logic intact and toolbar dropdown sync removed');
  assert.ok(themeJs.includes('KEY_BACKGROUND') && themeJs.includes('loadBackground') && themeJs.includes('applyBackground') && themeJs.includes('setBackgroundCustom') && themeJs.includes('clearCustomBackground') && themeJs.includes('deriveBackgroundVars') && themeJs.includes('deriveAccentVars') && themeJs.includes('getEffectiveAccentHex') && themeJs.includes('getEffectiveBackgroundHex') && themeJs.includes('watchSystemTheme'), 'custom accent and background handled in theme module');
  assert.ok(!themeJs.includes('resetBackground'), 'legacy resetBackground control logic removed from theme module');
  assert.ok(settingsJs.includes('data-accent-custom-option') && settingsJs.includes('settings.accent.custom') && settingsJs.includes('activateAccentOption') && settingsJs.includes('activateAppearanceOption'), 'custom accent radio option activates picker and copy present');
  assert.ok(settingsJs.includes("from '../color-picker.js'") && settingsJs.includes('openColorPicker'), 'settings opens the custom color picker sheet');
  assert.ok(!settingsJs.includes('type="color"') && !settingsJs.includes('accent-custom-input') && !settingsJs.includes('background-custom-input') && !settingsJs.includes('reset-background') && !settingsJs.includes('accent-custom-value') && !settingsJs.includes('background-custom-value'), 'native color inputs and legacy color rows removed from settings');
  assert.ok(html.includes('id="color-picker-layer"') && html.includes('id="color-picker-dialog"') && html.includes('aria-modal="true"') && html.includes('aria-labelledby="color-picker-title"'), 'custom color picker dialog layer present');
  assert.ok(sliderJs.includes('role="slider"') && sliderJs.includes('aria-valuenow') && sliderJs.includes('aria-valuetext') && sliderJs.includes('slider-thumb') && sliderJs.includes('pointerdown') && sliderJs.includes('setPointerCapture') && sliderJs.includes('pointermove') && sliderJs.includes('pointerup') && sliderJs.includes('ArrowRight') && sliderJs.includes('Home') && sliderJs.includes('End'), 'slider module renders a custom role=slider track with pointer capture and keyboard steps');
  assert.ok(!sliderJs.includes('type="range"'), 'slider module never renders a native range input');
  assert.ok(pickerJs.includes('role="slider"') && pickerJs.includes('sliderHtml(') && pickerJs.includes('wireSlider(') && pickerJs.includes('updateSlider(') && pickerJs.includes('colorPicker.hueValue') && pickerJs.includes('pointerdown') && pickerJs.includes('setPointerCapture') && pickerJs.includes('pointermove') && pickerJs.includes('pointerup'), 'custom color picker keeps 2D pointer drag and reuses the custom slider for hue');
  assert.ok(!pickerJs.includes('type="range"'), 'color picker no longer renders a native range input');
  assert.ok(pickerJs.includes('colorPicker.invalidHex') && pickerJs.includes('aria-invalid') && pickerJs.includes('confirmColorPicker') && pickerJs.includes('cancelColorPicker') && pickerJs.includes('handleColorPickerKey'), 'custom color picker validates hex, confirms/cancels and manages keyboard');
  assert.ok(mainJs.indexOf('isColorPickerOpen()') > -1 && mainJs.indexOf('isColorPickerOpen()') < mainJs.indexOf('if (confirmKind())'), 'global keydown handles color picker before confirm');
  assert.ok(mainJs.indexOf('if (confirmKind())') < mainJs.indexOf('if (state.tab === \'settings\' && handleSettingsRadioKey(event))') && mainJs.indexOf('if (state.tab === \'settings\' && handleSettingsRadioKey(event))') < mainJs.indexOf('if (!state.drawer) return;'), 'global keydown handles confirm before drawer and settings radio keys');
  assert.ok(!mainJs.includes('ui.settingsOpen') && !mainJs.includes('ui.logsOpen') && !mainJs.includes('settings-dialog') && !mainJs.includes('logs-dialog'), 'settings/logs modal traps removed from main.js');
  assert.ok(componentsCss.includes('.color-picker-dialog') && componentsCss.includes('.picker-sv') && componentsCss.includes('.picker-hue') && componentsCss.includes('.picker-sv-thumb') && componentsCss.includes('.slider') && componentsCss.includes('.slider-thumb'), 'custom color picker and slider styles present');
  assert.ok(!componentsCss.includes('::-webkit-slider-thumb') && !componentsCss.includes('::-moz-range-thumb'), 'native range thumb styles removed');
  assert.ok(!/\.color-input|\.color-reset-btn|\.color-value|\.color-row/.test(componentsCss), 'legacy native color input styles removed');
  assert.ok(!settingsJs.includes('settings-hint') && !settingsJs.includes('aria-describedby'), 'settings panel renders no explanatory hint paragraphs');
  assert.ok(!componentsCss.includes('.settings-hint'), 'unused settings hint style removed');
  for (const [name, text] of files) {
    if (name.endsWith('.js') || name.endsWith('.css') || name.endsWith('.html')) {
      assert.ok(!/accentHint|appearanceHint|langHint|settings-hint/.test(text), 'removed settings hint references absent: ' + name);
      assert.ok(!/type=["']color["']/.test(text) && !/input\[type=['"]?color/.test(text), 'native color input removed: ' + name);
      assert.ok(!/accent-custom-input|background-custom-input|reset-background|settings\.accent\.customLabel|settings\.backgroundCustom|settings\.backgroundReset/.test(text), 'removed custom color controls/keys absent: ' + name);
      assert.ok(!/graphite|settings\.accent\.blue/i.test(text), 'removed graphite/blue accent references absent: ' + name);
      assert.ok(!/lang-select|lang-control/.test(text), 'toolbar language control references absent: ' + name);
      assert.ok(!/githubProxyUrl(?!s)/.test(text), 'legacy single proxy field absent from client: ' + name);
      assert.ok(!/statusbar|dismiss-status|toolbar-market|status\.dismiss/.test(text), 'legacy statusbar/toolbar-market references absent: ' + name);
    }
  }

  // v1.14 settings data sections: GitHub network, sync/self-update, storage, about.
  assert.ok(stateJs.includes('AUTO_SYNC_INTERVALS = [0, 15, 30, 60, 360, 1440]'), 'auto sync interval presets present');
  assert.ok(stateJs.includes("STORAGE_TARGET_KEYS = ['data', 'downloads', 'cache', 'logs', 'inbox', 'tmp', 'trash', 'plugins']"), 'storage target keys present');
  assert.ok(stateJs.includes("CLEARABLE_STORAGE_TARGETS = ['cache', 'downloads', 'trash', 'tmp', 'inbox', 'logs']"), 'clearable storage targets include the preview directory and logs');
  assert.ok(stateJs.includes('pendingClearTarget') && stateJs.includes('settingsData') && stateJs.includes('settingsStorage') && stateJs.includes('settingsAbout'), 'settings section state present');
  assert.ok(settingsJs.includes('networkSectionHtml') && settingsJs.includes('syncSectionHtml') && settingsJs.includes('storageSectionHtml') && settingsJs.includes('aboutSectionHtml') && settingsJs.includes('loadSettingsBundle'), 'settings panel includes new sections and loads bundle');
  assert.ok(networkSectionJs.includes('data-settings-section="network"') && networkSectionJs.includes("t('settings.networkTitle')"), 'network section marker and title present');
  assert.ok(networkSectionJs.includes('<textarea') && networkSectionJs.includes('data-setting-input="githubProxyUrls"') && networkSectionJs.includes('settings-textarea') && networkSectionJs.includes('SCHEME_PREFIX') && networkSectionJs.includes('settings.network.proxyPlaceholder'), 'GitHub proxy textarea uses dynamic scheme placeholder');
  assert.ok(settingsActionsJs.includes('parseProxyList') && settingsActionsJs.includes('commitGithubProxyUrls') && settingsActionsJs.includes("'githubProxyUrls'") && settingsActionsJs.includes('githubProxyUrls: next'), 'proxy actions parse multi-line drafts and submit the array field');
  assert.ok(mainJs.includes("input.tagName.toLowerCase() === 'textarea'") && mainJs.includes('event.ctrlKey') && mainJs.includes('event.metaKey'), 'plain Enter inserts newlines in textarea fields while Ctrl/Cmd+Enter commits');
  assert.ok(!settingsActionsJs.includes('commitGithubProxy('), 'legacy single proxy action removed');
  assert.ok(networkSectionJs.includes('data-setting-input="githubToken"') && networkSectionJs.includes('type="password"') && networkSectionJs.includes('value=""'), 'GitHub token input is password and never prefilled');
  assert.ok(networkSectionJs.includes('data-action="clear-github-token"') && networkSectionJs.includes('githubTokenConfigured') && networkSectionJs.includes('settings.network.tokenConfigured') && networkSectionJs.includes('settings.network.tokenKeepPlaceholder'), 'token configured state and clear action present');
  assert.ok(syncSectionJs.includes('data-settings-section="sync"') && syncSectionJs.includes("t('settings.syncTitle')"), 'sync section marker and title present');
  assert.ok(/Number\.isInteger\(s\.autoSyncIntervalMinutes\)\s*\?\s*s\.autoSyncIntervalMinutes\s*:\s*15/.test(syncSectionJs), 'sync interval falls back to the 15 minute default');
  assert.ok(syncSectionJs.includes('data-setting-picker="syncInterval"') && syncSectionJs.includes("pickerHtml({ id: 'settings-sync-interval'") && syncSectionJs.includes("ariaLabelledBy: 'settings-sync-interval-label'") && syncSectionJs.includes("focusKey: 'settings-interval'") && !syncSectionJs.includes('<select') && syncSectionJs.includes('data-action="sync-now"') && syncSectionJs.includes('settings.sync.intervalOff'), 'auto sync interval picker and manual sync controls present');
  assert.ok(settingsBitsJs.includes('role="switch"') && syncSectionJs.includes("switchHtml('autoUpdateInstalled'") && syncSectionJs.includes("switchHtml('selfUpdateEnabled'"), 'accessible switches present for auto update and self update');
  assert.ok(syncSectionJs.includes('data-action="open-self-update-url"') && !syncSectionJs.includes('data-setting-input="selfUpdateUrl"') && syncSectionJs.includes('data-action="self-update-check"') && syncSectionJs.includes('data-action="self-update-apply"'), 'self-update URL is a fixed open link with check and apply controls');
  assert.ok(storageSectionJs.includes('data-settings-section="storage"') && storageSectionJs.includes("t('settings.storageTitle')"), 'storage section marker and title present');
  assert.ok(storageSectionJs.includes('data-action="storage-open"') && storageSectionJs.includes('data-action="storage-clear"') && storageSectionJs.includes('CLEARABLE_STORAGE_TARGETS') && storageSectionJs.includes("switchHtml('autoCleanDownloads'"), 'storage rows open/clear and auto-clean toggle present');
  assert.ok(storageSectionJs.includes('storage-row-path') && storageSectionJs.includes('esc(path)') && storageSectionJs.includes('title="'), 'storage paths expose full path title and truncation class');
  assert.ok(/\.storage-row-actions\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(2,\s*84px\)/.test(componentsCss), 'storage row actions use a fixed two-column grid so open buttons align across single and double button rows');
  assert.ok(componentsCss.includes('.storage-row-actions .btn { width: 100%; padding-left: 0; padding-right: 0; }'), 'storage action buttons fill their grid column');
  assert.ok(componentsCss.includes('.settings-textarea') && /\.settings-textarea\s*\{[^}]*resize:\s*vertical/.test(componentsCss) && componentsCss.includes(".settings-textarea[aria-invalid='true']"), 'multi-line proxy textarea styles match form inputs');
  assert.ok(aboutSectionJs.includes('data-settings-section="about"') && aboutSectionJs.includes("t('settings.aboutTitle')") && aboutSectionJs.includes('data-action="open-repo"') && aboutSectionJs.includes('repoUrl'), 'about section renders repo URL and open-repo action');
  assert.ok(dialogsJs.includes("'storage-clear'") && dialogsJs.includes('settings.storage.clearDialogTitle') && dialogsJs.includes('hooks.clearStorageTarget'), 'storage clear uses existing alert confirmation dialog');
  for (const apiPath of ['/api/settings', '/api/sync', '/api/self-update/check', '/api/self-update/apply', '/api/storage', '/api/storage/open', '/api/storage/clear', '/api/open-repo']) {
    assert.ok(settingsActionsJs.includes("'" + apiPath + "'"), 'settings actions call ' + apiPath);
  }
  assert.ok(settingsActionsJs.includes('githubTokenClear: true') && !/console\./.test(settingsActionsJs), 'token clear supported and token never logged');
  assert.ok(mainJs.includes("action === 'sync-now'") && mainJs.includes("action === 'toggle-setting'") && mainJs.includes("action === 'storage-clear'") && mainJs.includes("action === 'open-repo'") && mainJs.includes("action === 'open-self-update-url'") && mainJs.includes('data-setting-input'), 'new settings actions wired in main.js');
  assert.ok(!settingsJs.includes('settings-hint') && !networkSectionJs.includes('settings-hint') && !syncSectionJs.includes('settings-hint') && !storageSectionJs.includes('settings-hint') && !aboutSectionJs.includes('settings-hint'), 'no explanatory hint paragraphs added to settings sections');

  // v1.15 logs page: sidebar tab, actions, confirmation and styling (v1.19 page instead of modal).
  assert.ok(narrowCss.includes('.nav-item { width: auto; flex: 0 0 auto; padding: 0 10px; }') && narrowCss.includes('overflow-x: auto; scrollbar-width: none;'), 'compact sidebar nav keeps all five tabs reachable with horizontal scroll');
  assert.ok(/\.sidebar\s*\{[^}]*flex:\s*0 0 auto;\s*width:\s*100%/.test(narrowCss), 'compact top navigation overrides the content width with full width');
  assert.ok(!layoutCss.includes('.sidebar-foot') && !layoutCss.includes('.foot-note') && !layoutCss.includes('.sidebar-settings') && !layoutCss.includes('.sidebar-logs'), 'sidebar footer and old modal entry styles removed');
  assert.ok(componentsCss.includes('.panel-logs') && componentsCss.includes('.logs-body') && componentsCss.includes('.logs-list') && componentsCss.includes('.log-level-error') && componentsCss.includes('.log-pill-warn'), 'logs page styles present');
  assert.ok(componentsCss.includes('.logs-search-input') && componentsCss.includes('.logs-category-picker') && componentsCss.includes('.logs-more') && componentsCss.includes('.logs-showing'), 'logs toolbar, picker and pagination styles present');
  assert.ok(/@media \(max-width: 760px\)[\s\S]*?\.logs-search-input \{ flex: 1 1 100%/.test(componentsCss), 'narrow logs layout gives the search field its own row');
  assert.ok(!componentsCss.includes('max-width: 840px') && /\.panel-settings, \.panel-logs \{[^}]*max-width: none;/.test(componentsCss) && /\.settings-group \{[^}]*min-width: 0;/.test(componentsCss), 'settings and logs pages fill the available content width');
  assert.ok(/@media \(min-width: 1024px\)[\s\S]*\.settings-nav \{ align-self: flex-start;/.test(componentsCss) && /@media \(min-width: 1024px\)[\s\S]*\.settings-pane\[data-settings-pane='appearance'\] \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/.test(componentsCss), 'wide settings layout keeps the nav compact and shows the appearance pane in two columns');
  assert.ok(/@media \(min-width: 1024px\)[\s\S]*\.logs-search-input \{ max-width: 420px; \}/.test(componentsCss), 'wide logs layout caps the search field');
  assert.ok(!/@media \(min-width: 1024px\)[\s\S]*\.log-entry \{[^}]*grid-template-areas/.test(componentsCss), 'wide logs layout no longer forces a fixed six-column grid');
  assert.ok(/\.log-flow \{[^}]*display: flex;[^}]*flex-wrap: wrap;/.test(componentsCss), 'log flow wraps the whole meta block onto its own line when it does not fit');
  assert.ok(/\.log-meta \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/.test(componentsCss) && !componentsCss.includes('.log-meta-item'), 'meta ellipsizes as one block instead of per-item shrinkable wrappers');
  assert.ok(/\.log-copy-btn \{[^}]*flex: 0 0 auto;/.test(componentsCss), 'copy button stays fixed at the right edge');
  assert.ok(/\.installed-list \{[^}]*display: grid;[^}]*grid-template-columns: repeat\(auto-fill, minmax\(250px, 1fr\)\)/.test(viewsCss), 'installed page uses a responsive card grid');
  assert.ok(viewsCss.includes('.installed-card') && !viewsCss.includes('.installed-row'), 'installed cards use their own card class');
  assert.ok(!componentsCss.includes('.logs-layer') && !componentsCss.includes('.logs-dialog') && !componentsCss.includes('.settings-layer') && !componentsCss.includes('.settings-dialog'), 'settings/logs modal styles removed');
  assert.ok(logsViewJs.includes("'/api/logs?limit='") && logsViewJs.includes("'/api/logs/clear'") && logsViewJs.includes('method: \'POST\''), 'logs view calls logs API');
  assert.ok(logsViewJs.includes('refreshButtonHtml(') && logsViewJs.includes('data-action="logs-clear"') && logsViewJs.includes('data-action="logs-filter"') && logsViewJs.includes('placeholderErrorHtml('), 'logs view renders filter, refresh, clear and retry controls');
  assert.ok(logsViewJs.includes('role="status"') && logsViewJs.includes('role="alert"') && logsViewJs.includes('esc(entry.message)') && logsViewJs.includes('esc(meta)'), 'logs view reports status/errors and escapes server text');
  assert.ok(logsViewJs.includes('pickerHtml(') && logsViewJs.includes('logs-category') && logsViewJs.includes('logs-search') && logsViewJs.includes('logs-load-more'), 'logs view renders the category picker, search box and load-more control');
  assert.ok(logsViewJs.includes('storeTotal') && logsViewJs.includes('offset') && logsViewJs.includes('buildLogsPath') && logsViewJs.includes('handleLogsSearchInput') && logsViewJs.includes('q: ui.logsQuery'), 'logs view builds filtered and paged queries');
  assert.ok(mainJs.includes("action === 'logs-load-more'") && mainJs.includes('applyLogsCategory') && mainJs.includes('handleLogsSearchInput') && mainJs.includes("$('panel-logs')") && mainJs.includes('logsComposing'), 'main.js wires search, category, load-more and IME handling');
  assert.ok(logsViewJs.includes('logs.filterLabel') && logsViewJs.includes('logs.clearConfirmTitle') === false && dialogsJs.includes('logs.clearConfirmTitle') && dialogsJs.includes('logs.clearConfirmDesc'), 'logs confirm copy lives in reusable alert dialog');
  assert.ok(dialogsJs.includes("'logs-clear'") && dialogsJs.includes('hooks.clearLogs') && dialogsJs.includes('ui.pendingLogsClear'), 'logs clear reuses alert confirmation and hook');
  assert.ok(mainJs.includes("action === 'logs-filter'") && mainJs.includes("action === 'logs-clear'") && mainJs.includes('hooks.clearLogs = clearLogs'), 'logs actions wired in main.js');
  assert.ok(logsViewJs.includes('data-action="logs-copy"') && logsViewJs.includes('formatLogCopyText') && logsViewJs.includes("execCommand('copy')") && logsViewJs.includes('logs.copyEntry'), 'logs view renders per-entry copy buttons with clipboard and execCommand fallback');
  assert.ok(mainJs.includes("action === 'logs-copy'") && mainJs.includes("copyLogEntry(target.getAttribute('data-log-index'), target)"), 'main.js dispatches the log copy action');
  assert.ok(!mainJs.includes('open-logs') && !mainJs.includes('close-logs') && !mainJs.includes('open-settings') && !mainJs.includes('close-settings'), 'legacy modal actions removed from main.js');
  assert.ok(shellJs.includes('enterLogs') && shellJs.includes('enterSettings') && shellJs.includes('renderLogs') && stateJs.includes('logs: {}') && stateJs.includes('settings: {}') && stateJs.includes('pendingLogsClear: false'), 'logs/settings page tabs, state and rerender integration present');
  assert.ok(logsViewJs.includes('function enterLogs') && !logsViewJs.includes('logs-layer') && !logsViewJs.includes('logs-dialog') && !logsViewJs.includes('closeLogs'), 'logs view renders into content page instead of modal');
  assert.ok(settingsJs.includes('function enterSettings') && !settingsJs.includes('settings-dialog') && !settingsJs.includes('closeSettings'), 'settings view renders into content page instead of modal');
  // v1.22: settings top navigation switches panes; main toolbar hidden on settings page.
  assert.ok(settingsJs.includes('class="settings-nav"') && settingsJs.includes('id="settings-nav"') && settingsJs.includes('role="tablist"') && settingsJs.includes('settings.navLabel'), 'settings page renders its own top navigation tablist');
  assert.ok(settingsJs.includes('data-action="set-settings-section"') && settingsJs.includes('data-settings-tab="') && settingsJs.includes('data-settings-pane="') && settingsJs.includes('function setSettingsSection') && settingsJs.includes('SETTINGS_SECTIONS'), 'settings nav renders section tabs and panes driven by state');
  assert.ok(settingsJs.includes("id: 'appearance'") && settingsJs.includes("id: 'network'") && settingsJs.includes("id: 'sync'") && settingsJs.includes("id: 'storage'") && settingsJs.includes("id: 'about'"), 'settings nav covers appearance/network/sync/storage/about');
  assert.ok(mainJs.includes("action === 'set-settings-section'") && mainJs.includes('setSettingsSection(target.getAttribute') && mainJs.includes('setSettingsSection(order[idx])'), 'settings section click and arrow-key navigation wired in main.js');
  assert.ok(stateJs.includes("settingsSection: 'appearance'") && stateJs.includes('focusSettings: null'), 'settings active section lives in ui state with appearance default');
  assert.ok(componentsCss.includes('.settings-nav {') && componentsCss.includes('.settings-nav-item') && componentsCss.includes(".settings-nav-item[aria-selected='true']") && componentsCss.includes('.settings-pane[hidden] { display: none !important; }'), 'settings top navigation and hidden panes styled');

  // v1.27: marketplace self-update red dot on the sidebar settings entry and the sync tab, with guided entry.
  const updateIndicatorJs = get('js/update-indicator.js');
  assert.ok(html.includes('id="settings-update-dot"') && html.includes('class="nav-update-dot"') && /id="settings-update-dot"[^>]*hidden/.test(html) && html.includes('id="settings-update-note"') && /id="settings-update-note"[^>]*hidden/.test(html), 'sidebar settings tab carries a hidden update dot and accessible note');
  assert.ok(settingsJs.includes('settings-sync-update-dot') && settingsJs.includes('ui.marketUpdate.updateAvailable'), 'settings sync tab renders the update dot from state');
  assert.ok(updateIndicatorJs.includes('function renderUpdateIndicators') && updateIndicatorJs.includes("t('update.available'") && updateIndicatorJs.includes("t('update.availableTitle'") && updateIndicatorJs.includes('settings-update-note'), 'update indicator module renders dot, note and title');
  assert.ok(settingsActionsJs.includes('refreshMarketUpdateStatus') && settingsActionsJs.includes('applyMarketUpdate') && settingsActionsJs.includes('clearMarketUpdate') && settingsActionsJs.includes("'/api/self-update/check'"), 'settings actions run the silent self-update check and sync the dot');
  assert.ok(settingsActionsJs.includes('autoUpdate') && settingsActionsJs.includes('ui.selfUpdateResult = check.autoUpdate') && settingsActionsJs.includes("key === 'selfUpdateEnabled' && next === true") && settingsActionsJs.includes('runSelfUpdateCheck()'), 'settings actions keep auto-update reports and re-check right after enabling auto update');
  assert.ok(mainJs.includes('refreshMarketUpdateStatus') && mainJs.includes('minIntervalMs') && mainJs.includes('UPDATE_CHECK_INTERVAL_MS') && mainJs.includes('window.setInterval') && mainJs.includes("document.visibilityState === 'hidden'"), 'main starts, throttles and periodically repeats the silent self-update check while visible');
  assert.ok(shellJs.includes('ui.marketUpdate.updateAvailable') && shellJs.includes('ui.settingsSection = \'sync\''), 'entering settings from another page guides to the sync section when an update is available');
  assert.ok(layoutCss.includes('.nav-update-dot') && /\.nav-update-dot\s*\{[^}]*background:\s*var\(--mcode-danger\)/.test(layoutCss) && layoutCss.includes('.nav-update-dot[hidden] { display: none !important; }') && layoutCss.includes('.nav-item .nav-update-dot { margin-left: auto; }') && layoutCss.includes('.settings-nav-item .nav-update-dot { margin-left: 2px; }'), 'red dot styled with the danger token, right-aligned in the sidebar and inline in settings nav');
  assert.ok(zhSource.includes('"update.available":') && zhSource.includes('"update.availableTitle":') && enSource.includes('"update.available":') && enSource.includes('"update.availableTitle":'), 'update indicator copy present in both dictionaries');

  // Dictionaries
  assert.ok(zhSource.includes('"app.title":'), 'app title key present');
  assert.ok(zhSource.includes('"detail.directConfirmLabel":'), 'install flow copy key present');
  assert.ok(zhSource.includes('"errors.invalid-manifest":'), 'server error code mapping present');
  assert.ok(zhSource.includes('"tabs.settings":') && zhSource.includes('"tabs.logs":'), 'settings/logs tab title keys present');
  assert.ok(enSource.includes('"app.title":'), 'en app title key present');
  const I18N = { zh: extractDictionary(zhSource), en: extractDictionary(enSource) };
  assert.equal(I18N.zh['market.allPermissions'], '全部权限', 'zh permission filter default label');
  assert.equal(I18N.en['market.allPermissions'], 'All permissions', 'en permission filter default label');
  assert.equal(I18N.zh['market.permissionCountBadge'], '{count} 项权限', 'zh permission count badge');
  assert.equal(I18N.en['market.permissionCountBadgePlural'], '{count} permissions', 'en plural permission count badge');
  assert.equal(I18N.zh['inspect.warn.permissions-mismatch'], '索引声明的权限与实际包不一致', 'zh index permission mismatch warning');
  assert.ok(I18N.en['inspect.warn.permissions-mismatch'], 'en index permission mismatch warning');
  const zhKeys = Object.keys(I18N.zh).sort();
  const enKeys = Object.keys(I18N.en).sort();
  assert.deepEqual(zhKeys, enKeys, 'zh and en dictionary key sets must match');
  const zhKeySet = new Set(zhKeys);

  // v1.18 refresh: market tab hides the refresh button; sources reload posts refresh-all first.
  for (const key of ['status.reloadedSources', 'status.reloadedSourcesWithErrors', 'status.reloadSourcesFailed']) {
    assert.ok(zhKeySet.has(key) && Object.prototype.hasOwnProperty.call(I18N.en, key), 'refresh status key present in zh/en: ' + key);
  }
  for (const removedKey of ['refresh.market', 'status.refreshedCatalog', 'status.refreshedSources']) {
    assert.equal(zhKeySet.has(removedKey), false, 'removed refresh key absent from zh: ' + removedKey);
    assert.equal(Object.prototype.hasOwnProperty.call(I18N.en, removedKey), false, 'removed refresh key absent from en: ' + removedKey);
  }
  assert.ok(stateJs.includes('market: {}') && !stateJs.includes('refresh.market'), 'market tab no longer declares a refresh label');

  // Uninstall confirmation offers an opt-in switch for deleting the plugin runtime data.
  const confirmDialogsJs = get('js/dialogs.js');
  assert.ok(stateJs.includes('uninstallDeleteData'), 'uninstall delete-data flag lives in shared state');
  assert.ok(confirmDialogsJs.includes('uninstallDeleteDataDesc') && confirmDialogsJs.includes('toggle-uninstall-delete-data') && confirmDialogsJs.includes('aria-checked'), 'uninstall dialog renders the delete-data switch');
  assert.ok(confirmDialogsJs.includes("t('installed.uninstallDeleteDataDesc', { name: name })"), 'delete-data description names the plugin ID, matching the host data directories');
  assert.ok(mainJs.includes('toggle-uninstall-delete-data'), 'main dispatches the delete-data toggle');
  assert.ok(componentsCss.includes('.dialog-option'), 'delete-data option block is styled');
  for (const key of ['installed.uninstallDeleteData', 'installed.uninstallDeleteDataDesc', 'installed.confirmUninstallDeleteData', 'status.uninstallDoneData', 'status.uninstallDoneDataFailed']) {
    assert.ok(zhKeySet.has(key) && Object.prototype.hasOwnProperty.call(I18N.en, key), 'uninstall data key present in zh/en: ' + key);
  }
  assert.ok(!html.includes('刷新目录'), 'legacy market-only refresh label removed from index.html');
  assert.ok(layoutCss.includes('.panel-refresh-btn .refresh-label { display: none; }') && layoutCss.includes('.panel-refresh-btn { padding: 0 9px; }'), 'narrow screens keep panel refresh buttons compact');
  assert.ok(shellJs.includes("installed-refresh-btn") && shellJs.includes("sources-refresh-btn") && shellJs.includes("common.refreshing") && shellJs.includes('ui.refreshing'), 'shell updates both panel refresh buttons and their refreshing state');
  assert.ok(!shellJs.includes('toolbar-controls') && !shellJs.includes("'refresh-btn'") && !shellJs.includes("'refresh-label'") && !shellJs.includes('controls.hidden'), 'legacy toolbar refresh wiring removed from shell');
  assert.ok(shellJs.includes('function updateViewTitle') && shellJs.includes("toolbar.hidden = state.tab === 'settings'"), 'settings page hides the main header toolbar');
  assert.ok(shellJs.includes("apiFetch('/api/sources/refresh'") && shellJs.includes("method: 'POST'"), 'sources reload posts /api/sources/refresh');
  assert.ok(shellJs.includes('status.reloadedSources') && shellJs.includes('status.reloadedSourcesWithErrors') && shellJs.includes('status.reloadSourcesFailed'), 'sources reload reports summary and failure statuses');
  assert.ok(!shellJs.includes('refresh.market') && !shellJs.includes('status.refreshedCatalog') && !shellJs.includes('status.refreshedSources'), 'legacy market/sources refresh paths removed from shell');
  assert.ok(get('js/views/sources.js').includes('loadInstalled()'), 'single source refresh also reloads installed data');
  const sourcesViewJs = get('js/views/sources.js');
  assert.ok(sourcesViewJs.includes('id="sources-nav"') && sourcesViewJs.includes('data-action="set-sources-section"') && sourcesViewJs.includes('data-sources-tab') && sourcesViewJs.includes('role="tabpanel"'), 'sources view renders the section nav and tabpanels');
  assert.ok(sourcesViewJs.includes('setSourcesSection') && sourcesViewJs.includes('sourcesSection'), 'sources view keeps the active section in state');
  assert.ok(mainJs.includes("action === 'set-sources-section'") && mainJs.includes('[data-sources-tab]'), 'main.js dispatches source section clicks and arrow keys');
  assert.ok(viewsCss.includes('.source-group[hidden]') && viewsCss.includes('.sources-nav-count'), 'source section panes and counts are styled');
  assert.ok(sourcesViewJs.includes('source-conflicts') && sourcesViewJs.includes('conflictCardNote') && sourcesViewJs.includes('conflictCardAutoDisabled'), 'sources view renders the conflict warning panel and card notes');
  assert.ok(sourcesViewJs.includes('s.parentEnabled === false') && sourcesViewJs.includes('source-toggle'), 'child repository cards render their own toggle unless the parent subscription is disabled');
  assert.ok(sourcesViewJs.includes('normalizeConflict') && sourcesViewJs.includes('sourceConflicts'), 'sources view normalizes and stores source conflicts');
  assert.ok(viewsCss.includes('.source-conflicts') && viewsCss.includes('.source-conflict-note') && viewsCss.includes('.source-conflict-pill'), 'source conflict panel, note and badge styled');

  // v1.21 toast: top-right auto-dismissing message replaces the persistent statusbar.
  const feedbackJs = get('js/feedback.js');
  assert.ok(feedbackJs.includes('TOAST_HOLD_MS') && feedbackJs.includes('TOAST_EXIT_MS') && feedbackJs.includes('toast-leaving') && feedbackJs.includes('toast-text'), 'feedback module drives the auto-dismissing toast');
  assert.ok(!feedbackJs.includes('statusbar') && !mainJs.includes('dismiss-status') && !shellJs.includes('toolbar-market'), 'legacy statusbar and toolbar market wiring removed');
  assert.ok(componentsCss.includes('.toast-layer') && componentsCss.includes('.toast.toast-leaving') && componentsCss.includes('marketplace-toast-in') && componentsCss.includes('marketplace-toast-out') && !componentsCss.includes('.statusbar'), 'toast styles replace statusbar styles');
  assert.ok(/\.toast-layer\s*\{[^}]*position:\s*fixed[^}]*top:[^}]*right:[^}]*pointer-events:\s*none/.test(componentsCss), 'toast layer floats at the top right without blocking clicks');
  assert.ok(!shellJs.includes('toolbar-controls') && !shellJs.includes('controls.hidden'), 'toolbar controls row no longer exists after moving refresh buttons into panels');

  // Referenced i18n keys across all JS modules and HTML data-i18n attributes
  const allJs = [...files.entries()].filter(([name]) => name.endsWith('.js')).map(([, text]) => text).join('\n');
  const referenced = new Set();
  const tCallRe = /\bt\(\s*'([^']+)'/g;
  let match;
  while ((match = tCallRe.exec(allJs))) referenced.add(match[1]);
  const attrRe = /data-i18n(?:-placeholder|-aria-label)?="([^"]+)"/g;
  while ((match = attrRe.exec(html))) referenced.add(match[1]);
  const missingRefs = [...referenced].filter((key) => !zhKeySet.has(key));
  assert.deepEqual(missingRefs, [], 'all referenced i18n keys exist in dictionaries');

  for (const key of enKeys) {
    if (key === 'lang.zh') continue;
    assert.equal(/[\u4e00-\u9fff]/.test(I18N.en[key]), false, 'en dictionary must not contain CJK: ' + key);
  }
  for (const code of [
    'invalid-repo-url',
    'repo-archive-invalid',
    'repo-subdir-invalid',
    'repo-list-too-large',
    'repo-list-too-many',
    'repo-list-empty',
    'source-parse-failed',
    'source-unavailable',
    'source-disabled',
    'source-not-found',
    'readme-not-found',
    'readme-fetch-failed',
  ]) {
    assert.ok(I18N.zh['errors.' + code], 'zh error mapping present: ' + code);
    assert.ok(I18N.en['errors.' + code], 'en error mapping present: ' + code);
  }
  for (const key of ['lang.auto', 'lang.zh', 'lang.en']) {
    assert.ok(zhKeySet.has(key), 'language option key present in zh: ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(I18N.en, key), 'language option key present in en: ' + key);
  }
  assert.equal(zhKeySet.has('status.dismiss'), false, 'removed toast dismiss key absent from zh');
  assert.equal(Object.prototype.hasOwnProperty.call(I18N.en, 'status.dismiss'), false, 'removed toast dismiss key absent from en');
  assert.equal(zhKeySet.has('lang.label'), false, 'removed toolbar language label key absent from zh');
  assert.equal(Object.prototype.hasOwnProperty.call(I18N.en, 'lang.label'), false, 'removed toolbar language label key absent from en');
  for (const key of ['sources.navLabel', 'sources.kindIndex', 'sources.kindList', 'sources.childrenTitle', 'sources.childEntries', 'sources.childError', 'sources.fromSubscription', 'sources.conflictsTitle', 'sources.conflictPair', 'sources.conflictMetrics', 'sources.conflictWarning', 'sources.conflictFullWarning', 'sources.conflictFullAutoDisabled', 'sources.conflictBadge', 'sources.conflictCardNote', 'sources.conflictCardAutoDisabled', 'status.sourceAddedConflictDisabled']) {
    assert.ok(zhKeySet.has(key), 'new source UI key present: ' + key);
  }
  for (const key of ['sources.detailTitleSync', 'sources.detailTitleConflict', 'sources.detailClose', 'sources.detailOpen', 'sources.detailUpstream', 'sources.detailSynced', 'sources.detailLastSynced', 'sources.detailFailed', 'sources.detailDisabled', 'sources.detailConflictAutoDisabled', 'sources.detailConflictOtherDisabled', 'sources.detailConflictPartial', 'sources.detailCurrentSource', 'sources.detailConflictSource', 'sources.detailNameOverlap', 'sources.detailVersionOverlap', 'sources.detailApps', 'sources.detailLoadingApps', 'sources.detailAppsFailed', 'sources.detailEmptyApps']) {
    assert.ok(zhKeySet.has(key), 'source detail key present in zh: ' + key);
    assert.ok(Object.prototype.hasOwnProperty.call(I18N.en, key), 'source detail key present in en: ' + key);
  }
  assert.ok(html.includes('id="source-detail-layer"') && /id="source-detail-dialog"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="source-detail-title"/.test(html), 'source detail modal layer is present and labelled');
  assert.ok(sourcesViewJs.includes('data-action="open-source-detail"') && sourcesViewJs.includes('data-focus-key="source-open-') && sourcesViewJs.includes('data-action="close-source-detail"') && sourcesViewJs.includes("action: 'retry-source-detail'"), 'source cards expose open/close/retry actions');
  assert.ok(sourcesViewJs.includes('group === \'repositories\'') && sourcesViewJs.includes('githubRepoSlug') && sourcesViewJs.includes('source-detail-title'), 'only repository cards are interactive and the modal derives GitHub slugs');
  assert.ok(mainJs.includes("action === 'open-source-detail'") && mainJs.includes('handleSourceDetailKey(event)'), 'main.js dispatches the modal and gives Esc handling priority before the drawer');
  assert.ok(viewsCss.includes('.source-detail-dialog') && viewsCss.includes('.source-detail-metrics') && viewsCss.includes('.source-detail-banner-success') && viewsCss.includes('.source-detail-banner-danger') && viewsCss.includes('.source-detail-hint-warning') && viewsCss.includes('@media (max-width: 480px)'), 'source detail modal, banners, metrics and narrow layout are styled');
  for (const key of [
    'tabs.logs',
    'tabs.settings',
    'settings.foregroundTitle',
    'settings.foreground.auto',
    'settings.foreground.dark',
    'settings.foreground.light',
    'settings.foreground.custom',
    'settings.accentTitle',
    'settings.accent.system',
    'settings.accent.purple',
    'settings.accent.pink',
    'settings.accent.orange',
    'settings.accent.green',
    'settings.accent.custom',
    'settings.appearanceTitle',
    'settings.appearance.auto',
    'settings.appearance.dark',
    'settings.appearance.light',
    'settings.appearance.custom',
    'settings.langTitle',
    'colorPicker.titleAccent',
    'colorPicker.titleBackground',
    'colorPicker.titleForeground',
    'colorPicker.close',
    'colorPicker.hue',
    'colorPicker.hueValue',
    'colorPicker.saturationBrightness',
    'colorPicker.svValue',
    'colorPicker.hex',
    'colorPicker.hexLabel',
    'colorPicker.preview',
    'colorPicker.invalidHex',
    'colorPicker.confirm',
  ]) {
    assert.ok(zhKeySet.has(key), 'settings UI key present: ' + key);
  }
  assert.equal(I18N.zh['settings.accentTitle'], '主题色', 'zh theme color section title');
  assert.equal(I18N.en['settings.accentTitle'], 'Theme color', 'en theme color section title');
  assert.equal(I18N.zh['settings.foregroundTitle'], '前景色', 'zh foreground text section title');
  assert.equal(I18N.en['settings.foregroundTitle'], 'Foreground color', 'en foreground text section title');
  assert.equal(I18N.zh['settings.foreground.auto'], '跟随宿主', 'zh foreground auto follows host');
  assert.equal(I18N.en['settings.foreground.auto'], 'Follow host', 'en foreground auto follows host');
  assert.equal(I18N.zh['settings.foreground.dark'], '深色', 'zh foreground dark label');
  assert.equal(I18N.en['settings.foreground.dark'], 'Dark', 'en foreground dark label');
  assert.equal(I18N.zh['settings.foreground.light'], '浅色', 'zh foreground light label');
  assert.equal(I18N.en['settings.foreground.light'], 'Light', 'en foreground light label');
  assert.equal(I18N.zh['settings.foreground.custom'], '自定义', 'zh foreground custom label');
  assert.equal(I18N.en['settings.foreground.custom'], 'Custom', 'en foreground custom label');
  assert.equal(I18N.zh['settings.appearanceTitle'], '背景色', 'zh background section title');
  assert.equal(I18N.en['settings.appearanceTitle'], 'Background', 'en background section title');
  assert.equal(I18N.zh['settings.accent.system'], '跟随宿主', 'zh system accent label follows host');
  assert.equal(I18N.en['settings.accent.system'], 'Follow host', 'en system accent label follows host');
  assert.equal(I18N.zh['colorPicker.titleAccent'], '自定义主题色', 'zh theme color picker title');
  assert.equal(I18N.en['colorPicker.titleAccent'], 'Custom Theme Color', 'en theme color picker title');
  assert.equal(I18N.zh['colorPicker.titleForeground'], '自定义前景色', 'zh foreground picker title');
  assert.equal(I18N.en['colorPicker.titleForeground'], 'Custom Foreground Color', 'en foreground picker title');
  assert.equal(I18N.zh['settings.appearance.auto'], '跟随宿主', 'zh background auto follows host');
  assert.equal(I18N.en['settings.appearance.auto'], 'Follow host', 'en background auto follows host');
  for (const removed of [
    'settings.accent.blue',
    'settings.accent.graphite',
    'settings.accentHint',
    'settings.appearanceHint',
    'settings.langHint',
    'settings.accent.customLabel',
    'settings.backgroundCustom',
    'settings.backgroundReset',
    'settings.open',
    'settings.title',
    'settings.close',
    'logs.open',
    'logs.title',
    'logs.close',
    'app.footerNote',
    'app.heading',
    'app.brandSub',
  ]) {
    assert.equal(zhKeySet.has(removed), false, 'removed settings key absent from zh: ' + removed);
    assert.equal(Object.prototype.hasOwnProperty.call(I18N.en, removed), false, 'removed settings key absent from en: ' + removed);
  }
  for (const key of ['settings.accent.custom', 'settings.appearance.custom', 'settings.foreground.custom', 'colorPicker.titleAccent', 'colorPicker.titleBackground', 'colorPicker.titleForeground', 'colorPicker.confirm']) {
    assert.ok(zhKeySet.has(key) && Object.prototype.hasOwnProperty.call(I18N.en, key), 'new custom color key present in zh/en: ' + key);
  }
  for (const key of [
    'logs.refresh',
    'logs.clearing',
    'logs.clear',
    'logs.count',
    'logs.filterLabel',
    'logs.filter.all',
    'logs.filter.info',
    'logs.filter.warn',
    'logs.filter.error',
    'logs.loading',
    'logs.empty',
    'logs.emptyFiltered',
    'logs.loadFailed',
    'logs.clearConfirmTitle',
    'logs.clearConfirmDesc',
    'logs.confirmClear',
    'logs.cleared',
    'logs.clearFailed',
    'logs.refreshed',
    'logs.categoryFilterLabel',
    'logs.allCategories',
    'logs.searchLabel',
    'logs.searchPlaceholder',
    'logs.loadMore',
    'logs.loadingMore',
    'logs.showing',
    'logs.copyEntry',
    'logs.copied',
    'logs.copyFailed',
  ]) {
    assert.ok(zhKeySet.has(key) && Object.prototype.hasOwnProperty.call(I18N.en, key), 'logs key present in zh/en: ' + key);
  }
  assert.equal(I18N.zh['tabs.logs'], '日志', 'zh logs tab label');
  assert.equal(I18N.en['tabs.logs'], 'Logs', 'en logs tab label');
  assert.equal(I18N.zh['tabs.settings'], '设置', 'zh settings tab label');
  assert.equal(I18N.en['tabs.settings'], 'Settings', 'en settings tab label');
  for (const key of ['settings.navLabel', 'settings.tabAppearance', 'settings.tabNetwork', 'settings.tabSync', 'settings.tabStorage', 'settings.tabAbout']) {
    assert.ok(zhKeySet.has(key) && Object.prototype.hasOwnProperty.call(I18N.en, key), 'settings nav key present in zh/en: ' + key);
  }
  assert.equal(I18N.zh['settings.tabAppearance'], '外观', 'zh settings appearance tab label');
  assert.equal(I18N.en['settings.tabAppearance'], 'Appearance', 'en settings appearance tab label');
  assert.equal(I18N.zh['settings.tabNetwork'], '网络', 'zh settings network tab label');
  assert.equal(I18N.en['settings.tabNetwork'], 'Network', 'en settings network tab label');
  assert.equal(I18N.zh['settings.tabSync'], '同步与更新', 'zh settings sync tab label');
  assert.equal(I18N.en['settings.tabSync'], 'Sync & updates', 'en settings sync tab label');
  assert.equal(I18N.zh['settings.tabStorage'], '数据与缓存', 'zh settings storage tab label');
  assert.equal(I18N.en['settings.tabStorage'], 'Storage & cache', 'en settings storage tab label');
  assert.equal(I18N.zh['settings.storage.target.inbox'], '预览目录', 'zh preview directory label');
  assert.equal(I18N.en['settings.storage.target.inbox'], 'Preview directory', 'en preview directory label');
  assert.equal(I18N.zh['settings.storage.target.logs'], '日志', 'zh logs label');
  assert.equal(I18N.en['settings.storage.target.logs'], 'Logs', 'en logs label');
  assert.equal(I18N.zh['settings.tabAbout'], '关于', 'zh settings about tab label');
  assert.equal(I18N.en['settings.tabAbout'], 'About', 'en settings about tab label');
  assert.equal(I18N.zh['logs.confirmClear'], '确认清空', 'zh logs clear confirm label');
  assert.equal(I18N.zh['logs.searchPlaceholder'], '搜索日志…', 'zh logs search placeholder');
  assert.equal(I18N.en['logs.searchPlaceholder'], 'Search logs…', 'en logs search placeholder');
  assert.equal(I18N.zh['logs.showing'], '已显示 {shown} / 共 {total} 条', 'zh logs showing summary');
  assert.equal(I18N.en['logs.showing'], 'Showing {shown} of {total}', 'en logs showing summary');
  assert.equal(I18N.zh['logs.copyEntry'], '复制此条日志', 'zh log copy label');
  assert.equal(I18N.en['logs.copyEntry'], 'Copy this log entry', 'en log copy label');
  assert.equal(I18N.zh['logs.copied'], '已复制', 'zh log copied label');
  assert.equal(I18N.en['logs.copyFailed'], 'Copy failed', 'en log copy failure label');
  assert.ok(I18N.zh['errors.invalid-log-query'] && I18N.en['errors.invalid-log-query'], 'invalid-log-query mapped in zh/en');
  for (const key of [
    'settings.networkTitle',
    'settings.syncTitle',
    'settings.storageTitle',
    'settings.aboutTitle',
    'settings.loading',
    'settings.saved',
    'settings.network.proxyLabel',
    'settings.network.proxyPlaceholder',
    'settings.network.tokenLabel',
    'settings.network.tokenPlaceholder',
    'settings.network.tokenKeepPlaceholder',
    'settings.network.tokenConfigured',
    'settings.network.tokenNotConfigured',
    'settings.network.clearToken',
    'settings.network.tokenSaved',
    'settings.network.tokenCleared',
    'settings.sync.intervalLabel',
    'settings.sync.intervalOff',
    'settings.sync.interval15',
    'settings.sync.interval30',
    'settings.sync.interval60',
    'settings.sync.interval360',
    'settings.sync.interval1440',
    'settings.sync.lastLabel',
    'settings.sync.never',
    'settings.sync.running',
    'settings.sync.syncNow',
    'settings.sync.autoUpdateLabel',
    'settings.sync.selfUpdateEnabledLabel',
    'settings.sync.selfUpdateUrlLabel',
    'settings.sync.selfUpdateUrlOpen',
    'settings.sync.selfUpdateUrlOpening',
    'settings.sync.selfUpdateUrlOpened',
    'settings.sync.selfUpdateUrlOpenFailed',
    'settings.sync.checkUpdate',
    'settings.sync.applyUpdate',
    'settings.storage.autoCleanLabel',
    'settings.storage.target.data',
    'settings.storage.target.downloads',
    'settings.storage.target.cache',
    'settings.storage.target.logs',
    'settings.storage.target.inbox',
    'settings.storage.target.tmp',
    'settings.storage.target.trash',
    'settings.storage.target.plugins',
    'settings.storage.open',
    'settings.storage.clear',
    'settings.storage.confirmClear',
    'settings.storage.clearDialogTitle',
    'settings.storage.clearDialogDesc',
    'settings.about.description',
    'settings.about.repoLabel',
    'settings.about.openRepo',
  ]) {
    assert.ok(zhKeySet.has(key) && Object.prototype.hasOwnProperty.call(I18N.en, key), 'v1.14 settings key present in zh/en: ' + key);
  }
  for (const key of ['detail.inboxTitle', 'detail.inboxDesc', 'detail.installInbox', 'detail.inboxRedownload', 'detail.inboxAlready', 'detail.openInbox', 'detail.downloading', 'detail.resultInbox', 'status.installInboxDone', 'status.openInboxFailed']) {
    assert.ok(zhKeySet.has(key) && Object.prototype.hasOwnProperty.call(I18N.en, key), 'preview directory copy present in zh/en: ' + key);
  }
  assert.ok(!zhSource.includes('收件箱'), 'inbox wording removed from zh copy');
  for (const code of [
    'invalid-github-proxy',
    'invalid-github-token',
    'invalid-settings',
    'invalid-sync-interval',
    'invalid-self-update-url',
    'sync-busy',
    'sync-disposed',
    'invalid-storage-target',
    'storage-target-not-clearable',
    'installed-scan-failed',
    'self-manifest-missing',
    'self-plugin-not-found',
    'self-update-failed',
    'refresh-failed',
  ]) {
    assert.ok(I18N.zh['errors.' + code], 'zh settings error mapping present: ' + code);
    assert.ok(I18N.en['errors.' + code], 'en settings error mapping present: ' + code);
  }
  const backendCodes = new Set();
  async function collectBackendCodes(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await collectBackendCodes(full);
      else if (entry.name.endsWith('.mjs')) {
        const source = await readFile(full, 'utf8');
        const codeRe = /MarketplaceError\(\s*'([a-z0-9-]+)'/g;
        let codeMatch;
        while ((codeMatch = codeRe.exec(source))) backendCodes.add(codeMatch[1]);
      }
    }
  }
  await collectBackendCodes(join(packageRoot, 'miniapp', 'node'));
  for (const code of backendCodes) {
    assert.ok(I18N.zh['errors.' + code], 'zh error mapping covers backend code: ' + code);
    assert.ok(I18N.en['errors.' + code], 'en error mapping covers backend code: ' + code);
  }

  // Theme module behavior with DOM/localStorage stubs (custom accent + custom background).
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-theme-test-'));
  const storage = new Map();
  const styleProps = new Map();
  const rootElement = {
    dataset: {},
    style: {
      setProperty(name, value) { styleProps.set(name, String(value)); },
      removeProperty(name) { styleProps.delete(name); return ''; },
      getPropertyValue(name) { return styleProps.get(name) || ''; }
    },
    removeAttribute(name) { if (name === 'data-theme') delete this.dataset.theme; }
  };
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    await mkdir(join(tempRoot, 'i18n'), { recursive: true });
    async function copyModule(rel, outRel, replacements) {
      let text = await readFile(join(clientDir, rel), 'utf8');
      for (const [from, to] of replacements) text = text.split(from).join(to);
      await writeFile(join(tempRoot, outRel), text, 'utf8');
    }
    await copyModule('js/state.js', 'state.mjs', []);
    await copyModule('js/i18n/zh.js', 'i18n/zh.mjs', []);
    await copyModule('js/i18n/en.js', 'i18n/en.mjs', []);
    await copyModule('js/i18n/index.js', 'i18n/index.mjs', [["'../state.js'", "'../state.mjs'"], ["'./zh.js'", "'./zh.mjs'"], ["'./en.js'", "'./en.mjs'"]]);
    await copyModule('js/theme.js', 'theme.mjs', [["'./state.js'", "'./state.mjs'"], ["'./i18n/index.js'", "'./i18n/index.mjs'"]]);
    globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
    globalThis.document = { documentElement: rootElement };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); },
        removeItem(key) { storage.delete(key); }
      }
    });
    const theme = await import(pathToFileURL(join(tempRoot, 'theme.mjs')).href);
    const stateModule = await import(pathToFileURL(join(tempRoot, 'state.mjs')).href);
    assert.equal(theme.getDefaultBackgroundHex(), '#f5f5f7');
    // Invalid accent falls back to system; legacy blue/graphite normalize to system; 3-digit custom hex normalizes to lowercase #rrggbb.
    storage.set(stateModule.KEY_ACCENT, 'not-a-color');
    assert.equal(theme.loadAccent(), 'system');
    storage.set(stateModule.KEY_ACCENT, 'blue');
    assert.equal(theme.loadAccent(), 'system');
    assert.equal(storage.get(stateModule.KEY_ACCENT), 'system', 'legacy blue normalized to system');
    storage.set(stateModule.KEY_ACCENT, 'graphite');
    assert.equal(theme.loadAccent(), 'system');
    storage.set(stateModule.KEY_ACCENT, '#ABC');
    assert.equal(theme.loadAccent(), '#aabbcc');
    // System accent sets data-accent=system, clears inline vars and resolves to light/dark system accent hex.
    stateModule.env.accentMode = 'system';
    theme.applyAccent();
    assert.equal(rootElement.dataset.accent, 'system');
    assert.equal(styleProps.has('--mcode-accent'), false);
    assert.equal(theme.getEffectiveAccentHex(), '#007aff');
    rootElement.dataset.theme = 'dark';
    assert.equal(theme.getEffectiveAccentHex(), '#0a84ff');
    delete rootElement.dataset.theme;
    // Preset clears inline custom accent vars.
    stateModule.env.accentMode = 'purple';
    theme.applyAccent();
    assert.equal(rootElement.dataset.accent, 'purple');
    assert.equal(styleProps.has('--mcode-accent'), false);
    // Custom accent applies inline vars and persists normalized hex.
    theme.setAccent('#FFD400', { render: false });
    assert.equal(rootElement.dataset.accent, 'custom');
    for (const name of ['--mcode-accent', '--mcode-accent-rgb', '--mcode-accent-hover', '--mcode-accent-text', '--mcode-primary-action-text']) {
      assert.ok(styleProps.has(name), 'custom accent inline var set: ' + name);
    }
    assert.equal(storage.get(stateModule.KEY_ACCENT), '#ffd400');
    // Switching back to system removes inline custom accent vars and persists system.
    theme.setAccent('system', { render: false });
    assert.equal(rootElement.dataset.accent, 'system');
    assert.equal(styleProps.has('--mcode-accent'), false);
    assert.equal(storage.get(stateModule.KEY_ACCENT), 'system');
    // Legacy blue input to setAccent also normalizes to system.
    theme.setAccent('blue', { render: false });
    assert.equal(stateModule.env.accentMode, 'system');
    // Appearance accepts four modes (auto/light/dark/custom); invalid falls back to auto.
    assert.equal(theme.normalizeAppearance('custom'), 'custom');
    assert.equal(theme.normalizeAppearance('bogus'), 'auto');
    storage.set(stateModule.KEY_APPEARANCE, 'custom');
    assert.equal(theme.loadAppearance(), 'custom');
    storage.set(stateModule.KEY_APPEARANCE, 'oops');
    assert.equal(theme.loadAppearance(), 'auto');
    // Background: invalid falls back to none; valid custom background switches mode to custom and applies tone/vars.
    storage.set(stateModule.KEY_BACKGROUND, 'oops');
    assert.equal(theme.loadBackground(), '');
    stateModule.env.backgroundCustom = theme.loadBackground();
    stateModule.env.appearanceMode = 'auto';
    theme.applyAppearance();
    assert.equal(rootElement.dataset.bgCustom, undefined);
    storage.set(stateModule.KEY_BACKGROUND, '#F0E6D2');
    assert.equal(theme.loadBackground(), '#f0e6d2');
    theme.setBackgroundCustom('#f0e6d2', { render: false });
    assert.equal(stateModule.env.appearanceMode, 'custom');
    assert.equal(stateModule.env.backgroundCustom, '#f0e6d2');
    assert.equal(storage.get(stateModule.KEY_APPEARANCE), 'custom');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f0e6d2');
    assert.equal(rootElement.dataset.bgCustom, '1');
    assert.equal(rootElement.dataset.bgTone, 'light');
    assert.equal(rootElement.dataset.theme, 'light');
    for (const name of ['--mcode-bg', '--mcode-surface', '--mcode-text', 'color-scheme']) {
      assert.ok(styleProps.has(name), 'custom background inline var set: ' + name);
    }
    // Switching to non-custom modes clears custom background overrides but keeps background.v1 for reuse.
    theme.setAppearance('dark');
    assert.equal(stateModule.env.appearanceMode, 'dark');
    assert.equal(storage.get(stateModule.KEY_APPEARANCE), 'dark');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f0e6d2');
    assert.equal(rootElement.dataset.theme, 'dark');
    assert.equal(rootElement.dataset.bgCustom, undefined);
    assert.equal(rootElement.dataset.bgTone, undefined);
    assert.equal(styleProps.has('--mcode-bg'), false);
    assert.equal(styleProps.has('color-scheme'), false);
    // Returning to custom reapplies the saved custom background; custom accent stays independent.
    theme.setAccent('orange', { render: false });
    theme.setAppearance('custom');
    assert.equal(stateModule.env.appearanceMode, 'custom');
    assert.equal(rootElement.dataset.accent, 'orange');
    assert.equal(rootElement.dataset.bgCustom, '1');
    assert.equal(rootElement.dataset.bgTone, 'light');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-surface'));
    // Custom accent + custom background coexist and survive appearance switches.
    theme.setAccent('#123456', { render: false });
    theme.setBackgroundCustom('#101820', { render: false });
    assert.equal(rootElement.dataset.accent, 'custom');
    assert.equal(rootElement.dataset.theme, 'dark');
    assert.equal(rootElement.dataset.bgCustom, '1');
    assert.equal(rootElement.dataset.bgTone, 'dark');
    assert.ok(styleProps.has('--mcode-accent') && styleProps.has('--mcode-bg'));
    theme.setAppearance('auto');
    assert.equal(rootElement.dataset.accent, 'custom');
    assert.equal(rootElement.dataset.bgCustom, undefined);
    assert.equal(styleProps.has('--mcode-accent'), true);
    assert.equal(styleProps.has('--mcode-bg'), false);
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#101820');
    // Effective color helpers used to seed the custom color picker.
    assert.equal(theme.getEffectiveAccentHex(), '#123456');
    theme.setAccent('purple', { render: false });
    assert.equal(theme.getEffectiveAccentHex(), '#af52de');
    theme.setAccent('system', { render: false });
    assert.equal(theme.getEffectiveAccentHex(), '#007aff');
    rootElement.dataset.theme = 'dark';
    assert.equal(theme.getEffectiveAccentHex(), '#0a84ff');
    delete rootElement.dataset.theme;
    theme.setAccent('#FFD400', { render: false });
    assert.equal(theme.getEffectiveAccentHex(), '#ffd400');
    assert.equal(theme.getEffectiveBackgroundHex(), '#f5f5f7');
    theme.setAppearance('dark');
    assert.equal(theme.getEffectiveBackgroundHex(), '#1e1e1e');
    theme.setAppearance('light');
    assert.equal(theme.getEffectiveBackgroundHex(), '#f5f5f7');
    theme.setAppearance('dark');
    assert.equal(theme.getDefaultBackgroundHex(), '#1e1e1e');
    theme.setAppearance('custom');
    assert.equal(theme.getEffectiveBackgroundHex(), '#101820');

    // Foreground color mode: independent text palette (auto/dark/light/custom) layered over background/accent.
    theme.setAppearance('auto');
    theme.setForeground('auto');
    stateModule.env.foregroundMode = 'auto';
    stateModule.env.foregroundCustom = '';
    theme.applyAppearance();
    assert.equal(styleProps.has('--mcode-text'), false, 'auto foreground clears inline text overrides without custom background');
    assert.equal(styleProps.has('--mcode-text-muted'), false);
    assert.equal(styleProps.has('--mcode-text-subtle'), false);
    assert.equal(theme.normalizeForeground('custom'), 'custom');
    assert.equal(theme.normalizeForeground('light'), 'light');
    assert.equal(theme.normalizeForeground('bogus'), 'auto');
    storage.set(stateModule.KEY_FOREGROUND, 'bogus');
    assert.equal(theme.loadForeground(), 'auto');
    storage.set(stateModule.KEY_FOREGROUND, 'dark');
    assert.equal(theme.loadForeground(), 'dark');
    storage.set(stateModule.KEY_FOREGROUND_COLOR, 'nope');
    assert.equal(theme.loadForegroundColor(), '');
    storage.set(stateModule.KEY_FOREGROUND_COLOR, '#ABC');
    assert.equal(theme.loadForegroundColor(), '#aabbcc');
    storage.delete(stateModule.KEY_FOREGROUND);
    storage.delete(stateModule.KEY_FOREGROUND_COLOR);
    theme.setForeground('dark');
    assert.equal(stateModule.env.foregroundMode, 'dark');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'dark');
    assert.equal(styleProps.get('--mcode-text'), '#1d1d1f');
    assert.equal(styleProps.get('--mcode-text-muted'), '#6e6e73');
    assert.equal(styleProps.get('--mcode-text-subtle'), '#86868b');
    assert.equal(theme.getEffectiveForegroundHex(), '#1d1d1f');
    theme.setForeground('light');
    assert.equal(stateModule.env.foregroundMode, 'light');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'light');
    assert.equal(styleProps.get('--mcode-text'), '#f5f5f7');
    assert.equal(styleProps.get('--mcode-text-muted'), '#a1a1a6');
    assert.equal(styleProps.get('--mcode-text-subtle'), '#8e8e93');
    assert.equal(theme.getEffectiveForegroundHex(), '#f5f5f7');
    theme.setForeground('bogus');
    assert.equal(stateModule.env.foregroundMode, 'light', 'invalid foreground mode does not change state');
    theme.setForegroundCustom('#ABC', { render: false });
    assert.equal(stateModule.env.foregroundMode, 'custom');
    assert.equal(stateModule.env.foregroundCustom, '#aabbcc');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'custom');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND_COLOR), '#aabbcc');
    assert.equal(styleProps.get('--mcode-text'), '#aabbcc');
    assert.equal(styleProps.get('--mcode-text-muted'), 'rgba(170, 187, 204, 0.72)');
    assert.equal(styleProps.get('--mcode-text-subtle'), 'rgba(170, 187, 204, 0.56)');
    assert.equal(theme.getEffectiveForegroundHex(), '#aabbcc');
    theme.setForegroundCustom('not-a-color');
    assert.equal(stateModule.env.foregroundCustom, '#aabbcc', 'invalid custom foreground hex is ignored');
    theme.setForeground('auto');
    assert.equal(stateModule.env.foregroundMode, 'auto');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'auto');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND_COLOR), '#aabbcc', 'saved custom foreground kept for reuse');
    assert.equal(styleProps.has('--mcode-text'), false);
    assert.equal(styleProps.has('--mcode-text-muted'), false);
    assert.equal(styleProps.has('--mcode-text-subtle'), false);
    assert.equal(theme.getEffectiveForegroundHex(), '#1d1d1f');
    assert.equal(theme.getDefaultForegroundHex(), '#1d1d1f');
    rootElement.dataset.theme = 'dark';
    assert.equal(theme.getEffectiveForegroundHex(), '#f5f5f7');
    assert.equal(theme.getDefaultForegroundHex(), '#f5f5f7');
    delete rootElement.dataset.theme;
    stateModule.env.foregroundMode = 'custom';
    stateModule.env.foregroundCustom = 'bad';
    theme.applyForeground();
    assert.equal(styleProps.has('--mcode-text'), false, 'custom foreground without valid hex falls back to auto');
    stateModule.env.foregroundMode = 'auto';
    stateModule.env.foregroundCustom = '';
    theme.applyForeground();
    // Foreground, background and accent custom colors coexist and survive each other's switches.
    theme.setAccent('#123456', { render: false });
    theme.setBackgroundCustom('#101820', { render: false });
    const bgText = theme.deriveBackgroundVars('#101820').vars['--mcode-text'];
    assert.equal(styleProps.get('--mcode-text'), bgText, 'auto foreground keeps background-derived text color');
    theme.setForegroundCustom('#fafad2', { render: false });
    assert.equal(styleProps.get('--mcode-text'), '#fafad2');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-surface') && styleProps.has('--mcode-accent'), 'custom foreground coexists with custom background and accent');
    assert.equal(rootElement.dataset.accent, 'custom');
    assert.equal(rootElement.dataset.bgCustom, '1');
    theme.setAppearance('light');
    assert.equal(styleProps.has('--mcode-bg'), false);
    assert.equal(styleProps.get('--mcode-text'), '#fafad2', 'foreground override survives switching background away from custom');
    assert.ok(styleProps.has('--mcode-accent'), 'accent survives background switch');
    theme.setAppearance('custom');
    assert.equal(styleProps.get('--mcode-text'), '#fafad2', 'foreground override survives returning to custom background');
    assert.ok(styleProps.has('--mcode-bg'));
    theme.setForeground('dark');
    assert.equal(styleProps.get('--mcode-text'), '#1d1d1f');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-accent'), 'background and accent survive foreground switch');
    theme.setForeground('auto');
    assert.equal(styleProps.get('--mcode-text'), bgText, 'auto foreground restores background-derived text color');
    assert.equal(theme.getEffectiveForegroundHex(), bgText);
    assert.equal(theme.getDefaultForegroundHex(), bgText);
    theme.setForegroundCustom('#fafad2', { render: false });
    theme.setAppearance('auto');
    assert.equal(styleProps.get('--mcode-text'), '#fafad2', 'foreground override survives clearing custom background');
    assert.equal(styleProps.has('--mcode-bg'), false);
    theme.setForeground('auto');
    assert.equal(styleProps.has('--mcode-text'), false, 'auto foreground clears override once background is not custom');
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevLocalStorageDescriptor) Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDescriptor);
    else delete globalThis.localStorage;
    await rm(tempRoot, { recursive: true, force: true });
  }

  // Every client file: valid syntax, no external http(s) resources.
  for (const [name, text] of files) {
    if (name.endsWith('.js')) {
      const checked = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: text, encoding: 'utf8' });
      assert.equal(checked.status, 0, 'client module parses as ESM: ' + name + (checked.stderr ? '\n' + checked.stderr : ''));
    }
    assert.ok(!/https?:\/\//.test(text), name + ' must not reference external http(s) resources');
  }
});

test('client settings custom color picker interactions with DOM/localStorage stubs', async () => {
  const { packageRoot } = state;
  const clientJsDir = join(packageRoot, 'miniapp', 'client', 'js');
  const tempRoot = await mkdtemp(join(tmpdir(), 'mcode-picker-test-'));
  const storage = new Map();
  const styleProps = new Map();
  const rootElement = {
    dataset: {},
    style: {
      setProperty(name, value) { styleProps.set(name, String(value)); },
      removeProperty(name) { styleProps.delete(name); return ''; },
      getPropertyValue(name) { return styleProps.get(name) || ''; }
    },
    removeAttribute(name) { if (name === 'data-theme') delete this.dataset.theme; }
  };
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    async function copyJsTree(srcDir, destDir) {
      await mkdir(destDir, { recursive: true });
      const entries = await readdir(srcDir, { withFileTypes: true });
      for (const entry of entries) {
        const src = join(srcDir, entry.name);
        if (entry.isDirectory()) {
          await copyJsTree(src, join(destDir, entry.name));
        } else if (entry.name.endsWith('.js')) {
          let text = await readFile(src, 'utf8');
          text = text.replace(/(from\s+['"])(\.\.?\/[^'"]+)\.js(['"])/g, '$1$2.mjs$3');
          await writeFile(join(destDir, entry.name.slice(0, -3) + '.mjs'), text, 'utf8');
        }
      }
    }
    await copyJsTree(clientJsDir, join(tempRoot, 'js'));
    const scrollbar = await import(pathToFileURL(join(tempRoot, 'js', 'scrollbar.mjs')).href);
    assert.deepEqual(scrollbar.computeScrollThumb({ viewport: 200, content: 1000, position: 400, trackLength: 300 }), { length: 60, offset: 120 }, 'thumb length scales with viewport/content and offset with scroll ratio');
    assert.equal(scrollbar.computeScrollThumb({ viewport: 200, content: 200, position: 0, trackLength: 300 }), null, 'no thumb when content fits the viewport');
    assert.deepEqual(scrollbar.computeScrollThumb({ viewport: 10, content: 10000, position: 4995, trackLength: 300 }), { length: 20, offset: 140 }, 'thumb keeps a 20px minimum length');
    assert.equal(scrollbar.computeScrollThumb({ viewport: 100, content: 1100, position: 99999, trackLength: 200 }).offset, 180, 'overscroll clamps the thumb to the track end');
    assert.equal(scrollbar.computeScrollThumb({ viewport: -1, content: 1000, position: 0, trackLength: 300 }), null, 'invalid viewport yields no thumb');
    assert.equal(scrollbar.computeScrollThumb({ viewport: 100, content: 1000, position: -50, trackLength: 200 }).offset, 0, 'negative position clamps to the track start');

    function makeEl(id) {
      const listeners = new Map();
      const cache = new Map();
      const attrs = new Map();
      let html = '';
      let keyCache = null;
      let keyCacheHtml = null;
      function focusKeyMap(el) {
        if (!keyCache || keyCacheHtml !== el._html) {
          keyCache = new Map();
          keyCacheHtml = el._html;
          const re = /data-focus-key="([^"]+)"/g;
          let m;
          while ((m = re.exec(el._html))) {
            const stub = makeEl('');
            stub.setAttribute('data-focus-key', m[1]);
            keyCache.set(m[1], stub);
          }
        }
        return keyCache;
      }
      const el = {
        id: id || '', tagName: 'DIV',
        hidden: false, inert: false, disabled: false, value: '', textContent: '', focused: false,
        style: { background: '', left: '', top: '' },
        get _html() { return html; },
        get innerHTML() { return html; },
        set innerHTML(v) { html = String(v); cache.clear(); keyCache = null; keyCacheHtml = null; },
        _keyCacheOverlay: null,
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        removeAttribute(k) { attrs.delete(k); },
        hasAttribute(k) { return attrs.has(k); },
        addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
        dispatch(type, ev) { (listeners.get(type) || []).forEach((fn) => fn(ev)); },
        querySelector(sel) {
          const keyMatch = /^\[data-focus-key="([^"]+)"\]$/.exec(sel);
          if (keyMatch) {
            const map = focusKeyMap(this);
            if (!map.has(keyMatch[1])) map.set(keyMatch[1], makeEl(''));
            return map.get(keyMatch[1]);
          }
          if (!cache.has(sel)) cache.set(sel, makeEl(''));
          return cache.get(sel);
        },
        querySelectorAll(sel) {
          if (sel === '[data-focus-key]') return [...focusKeyMap(this).values()];
          if (sel.indexOf('button') === 0) {
            if (!cache.has('__focusables')) cache.set('__focusables', [makeEl('f1'), makeEl('f2')]);
            return cache.get('__focusables');
          }
          return [];
        },
        focus() { this.focused = true; documentStub.activeElement = this; },
        contains(node) { return node === this; },
        getClientRects() { return [{ width: 10, height: 10 }]; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 100 }; },
        setPointerCapture() {},
        releasePointerCapture() {},
        closest() { return null; }
      };
      return el;
    }
    function makeRadio(attrs) {
      const el = makeEl('');
      for (const key of Object.keys(attrs)) el.setAttribute(key, attrs[key]);
      const swatch = makeEl('');
      el.querySelector = (sel) => (sel === '.accent-swatch-custom' ? swatch : makeEl(''));
      return el;
    }
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };
    const accentRadios = [
      makeRadio({ 'data-accent-value': 'system', 'data-focus-key': 'accent-system' }),
      makeRadio({ 'data-accent-custom-option': '', 'data-accent-value': '#007aff', 'data-focus-key': 'accent-custom' })
    ];
    const foregroundRadios = ['auto', 'dark', 'light', 'custom'].map((mode) => makeRadio({ 'data-foreground-mode': mode, 'data-focus-key': 'settings-foreground-' + mode }));
    const appearanceRadios = ['auto', 'dark', 'light', 'custom'].map((mode) => makeRadio({ 'data-appearance-mode': mode, 'data-focus-key': 'settings-appearance-' + mode }));
    const documentStub = {
      documentElement: rootElement,
      activeElement: null,
      getElementById(id) { return getEl(id); },
      querySelectorAll(sel) {
        if (sel.indexOf('data-group="accent"') !== -1) return accentRadios;
        if (sel.indexOf('data-group="foreground"') !== -1) return foregroundRadios;
        if (sel.indexOf('data-group="appearance"') !== -1) return appearanceRadios;
        return [];
      },
      contains() { return true; },
      addEventListener() {}
    };
    globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
    globalThis.document = documentStub;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem(key) { return storage.has(key) ? storage.get(key) : null; },
        setItem(key, value) { storage.set(key, String(value)); },
        removeItem(key) { storage.delete(key); }
      }
    });
    const stateModule = await import(pathToFileURL(join(tempRoot, 'js', 'state.mjs')).href);
    const theme = await import(pathToFileURL(join(tempRoot, 'js', 'theme.mjs')).href);
    const settings = await import(pathToFileURL(join(tempRoot, 'js', 'views', 'settings.mjs')).href);
    const picker = await import(pathToFileURL(join(tempRoot, 'js', 'color-picker.mjs')).href);
    stateModule.hooks.renderSettings = settings.renderSettings;
    stateModule.env.langMode = 'zh';
    stateModule.env.currentLang = 'zh';
    theme.applyAppearance();

    const settingsPanel = getEl('panel-settings');
    const app = getEl('app');
    const pickerLayer = getEl('color-picker-layer');
    const pickerDialog = getEl('color-picker-dialog');
    const trigger = makeEl('trigger');
    documentStub.activeElement = trigger;
    stateModule.state.tab = 'settings';
    settings.enterSettings();
    assert.equal(stateModule.ui.settingsSection, 'appearance', 'settings defaults to the appearance section');
    assert.ok(settingsPanel.innerHTML.includes('class="settings-nav"') && settingsPanel.innerHTML.includes('data-settings-tab="appearance"') && settingsPanel.innerHTML.includes('data-settings-tab="network"') && settingsPanel.innerHTML.includes('data-settings-tab="sync"') && settingsPanel.innerHTML.includes('data-settings-tab="storage"') && settingsPanel.innerHTML.includes('data-settings-tab="about"'), 'settings top navigation renders all five sections');
    assert.ok(/id="settings-tab-appearance"[^>]*aria-selected="true"/.test(settingsPanel.innerHTML), 'appearance tab is active by default');
    assert.ok(/data-settings-pane="appearance">/.test(settingsPanel.innerHTML) && /data-settings-pane="network" hidden>/.test(settingsPanel.innerHTML), 'only appearance pane is visible by default');
    assert.ok(settingsPanel.innerHTML.includes('data-accent-custom-option'), 'custom accent radio rendered');
    for (const value of ['system', 'purple', 'pink', 'orange', 'green']) {
      assert.ok(settingsPanel.innerHTML.includes('data-accent-value="' + value + '"'), 'accent option rendered: ' + value);
    }
    assert.equal((settingsPanel.innerHTML.match(/data-action="set-accent"/g) || []).length, 6, 'accent grid renders six options for 3x2 layout');
    assert.ok(settingsPanel.innerHTML.includes('accent-swatch-system'), 'system accent swatch rendered');
    assert.ok(settingsPanel.innerHTML.includes('前景色'), 'foreground color section title rendered');
    assert.ok(settingsPanel.innerHTML.includes('背景色'), 'background section title rendered');
    assert.ok(settingsPanel.innerHTML.includes('主题色'), 'theme color section title rendered');
    assert.ok(settingsPanel.innerHTML.includes('data-group="foreground"') && settingsPanel.innerHTML.includes('segmented-foreground'), 'four-option foreground segmented control rendered');
    assert.equal((settingsPanel.innerHTML.match(/data-action="set-foreground"/g) || []).length, 4, 'foreground segmented control renders four options');
    for (const mode of ['auto', 'dark', 'light', 'custom']) {
      assert.ok(settingsPanel.innerHTML.includes('data-foreground-mode="' + mode + '"'), 'foreground option rendered: ' + mode);
    }
    assert.ok(settingsPanel.innerHTML.indexOf('settings-foreground-title') < settingsPanel.innerHTML.indexOf('settings-appearance-title') && settingsPanel.innerHTML.indexOf('settings-appearance-title') < settingsPanel.innerHTML.indexOf('settings-accent-title') && settingsPanel.innerHTML.indexOf('settings-accent-title') < settingsPanel.innerHTML.indexOf('settings-lang-title'), 'appearance groups ordered foreground, background, theme color, language');
    assert.ok(settingsPanel.innerHTML.includes('跟随宿主'), 'background auto option follows host label rendered');
    assert.ok(!/graphite|系统蓝|石墨灰/.test(settingsPanel.innerHTML), 'removed accent options not rendered');
    for (const mode of ['auto', 'dark', 'light', 'custom']) {
      assert.ok(settingsPanel.innerHTML.includes('data-appearance-mode="' + mode + '"'), 'appearance option rendered: ' + mode);
    }
    assert.ok(settingsPanel.innerHTML.includes('data-group="appearance"') && settingsPanel.innerHTML.includes('segmented-appearance'), 'four-option appearance segmented control rendered');
    assert.ok(!settingsPanel.innerHTML.includes('type="color"'), 'settings dialog renders no native color input');
    assert.ok(!settingsPanel.innerHTML.includes('reset-background'), 'settings dialog renders no background reset button');

    // Clicking Custom accent selects custom immediately (blue hex) and opens the picker.
    const customAccentTarget = makeEl('');
    customAccentTarget.setAttribute('data-accent-custom-option', '');
    settings.activateAccentOption(customAccentTarget, { openPicker: true });
    assert.equal(stateModule.env.accentMode, '#007aff', 'custom accent selected immediately');
    assert.equal(storage.get(stateModule.KEY_ACCENT), '#007aff', 'initial custom accent persisted');
    assert.equal(picker.isColorPickerOpen(), true, 'accent click opens color picker');
    assert.equal(pickerLayer.hidden, false, 'picker layer visible');
    assert.equal(app.inert, true, 'app inert while picker open');
    assert.equal(settingsPanel.getAttribute('aria-hidden'), null, 'settings page stays in the accessibility tree');
    assert.ok(pickerDialog.innerHTML.includes('color-picker-title') && pickerDialog.innerHTML.includes('picker-sv') && pickerDialog.innerHTML.includes('picker-hue') && pickerDialog.innerHTML.includes('picker-hex'), 'picker renders title, 2D area, custom hue slider and hex input');
    assert.equal((pickerDialog.innerHTML.match(/role="slider"/g) || []).length, 2, 'picker exposes the 2D area and the hue slider as custom sliders');
    assert.ok(pickerDialog.innerHTML.includes('id="picker-hue"') && pickerDialog.innerHTML.includes('class="slider picker-hue"') && !pickerDialog.innerHTML.includes('type="range"') && pickerDialog.innerHTML.includes('role="dialog"') === false, 'hue control is the custom slider component, not a native range');
    assert.equal(pickerDialog.querySelector('#picker-sv').focused, true, 'picker initial focus lands on color area');
    assert.equal(pickerDialog.querySelector('#picker-hex').hidden, false, 'picker hex input visible');

    // Cancel closes the picker without changing the saved color; focus returns to the custom option.
    picker.cancelColorPicker();
    assert.equal(picker.isColorPickerOpen(), false, 'cancel closes picker');
    assert.equal(pickerLayer.hidden, true, 'picker layer hidden after cancel');
    assert.equal(app.inert, false, 'app interactive again');
    assert.equal(storage.get(stateModule.KEY_ACCENT), '#007aff', 'cancel keeps initial accent color');
    assert.equal(stateModule.env.accentMode, '#007aff', 'cancel keeps custom accent selected');
    assert.equal(settingsPanel.querySelector('[data-focus-key="accent-custom"]').focused, true, 'focus restored to custom accent option');

    // Reopen: drag on 2D area, reject invalid hex, apply valid hex with confirm.
    settings.activateAccentOption(customAccentTarget, { openPicker: true });
    const sv = pickerDialog.querySelector('#picker-sv');
    sv.dispatch('pointerdown', { clientX: 200, clientY: 0, pointerId: 1, preventDefault() {} });
    sv.dispatch('pointermove', { clientX: 100, clientY: 50, pointerId: 1, preventDefault() {} });
    sv.dispatch('pointerup', { pointerId: 1 });
    const hexInput = pickerDialog.querySelector('#picker-hex');
    const confirmBtn = pickerDialog.querySelector('[data-action="confirm-color-picker"]');
    const hexError = pickerDialog.querySelector('#picker-hex-error');
    hexInput.value = '#ZZZZZZ';
    hexInput.dispatch('input', {});
    assert.equal(hexInput.getAttribute('aria-invalid'), 'true', 'invalid hex marked invalid');
    assert.equal(confirmBtn.disabled, true, 'invalid hex disables confirm');
    assert.equal(hexError.hidden, false, 'invalid hex shows error message');
    picker.confirmColorPicker();
    assert.equal(picker.isColorPickerOpen(), true, 'invalid hex does not confirm/close');
    assert.equal(storage.get(stateModule.KEY_ACCENT), '#007aff', 'invalid hex is not applied');
    hexInput.value = '#12AB34';
    hexInput.dispatch('input', {});
    assert.equal(hexInput.getAttribute('aria-invalid'), 'false', 'valid hex clears invalid state');
    assert.equal(confirmBtn.disabled, false, 'valid hex enables confirm');
    assert.equal(hexError.hidden, true, 'valid hex hides error message');
    picker.confirmColorPicker();
    assert.equal(picker.isColorPickerOpen(), false, 'confirm closes picker');
    assert.equal(storage.get(stateModule.KEY_ACCENT), '#12ab34', 'confirm persists normalized accent hex');
    assert.equal(stateModule.env.accentMode, '#12ab34', 'confirm applies custom accent');
    assert.equal(rootElement.dataset.accent, 'custom', 'custom accent data attribute set');
    assert.equal(styleProps.has('--mcode-accent'), true, 'custom accent inline vars applied');
    assert.equal(settingsPanel.querySelector('[data-focus-key="accent-custom"]').focused, true, 'focus restored after confirm rerender');

    // Background custom option: selects custom with current effective background and opens the same picker.
    settings.activateAppearanceOption('custom', { openPicker: true });
    assert.equal(stateModule.env.appearanceMode, 'custom', 'background custom mode selected immediately');
    assert.equal(storage.get(stateModule.KEY_APPEARANCE), 'custom', 'appearance.v1 stores custom');
    assert.equal(stateModule.env.backgroundCustom, '#f5f5f7', 'custom background seeded from current effective background');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f5f5f7', 'background.v1 seeded');
    assert.equal(picker.isColorPickerOpen(), true, 'background custom click opens color picker');
    assert.ok(pickerDialog.innerHTML.includes('自定义背景色'), 'background picker uses background title');
    picker.cancelColorPicker();
    assert.equal(picker.isColorPickerOpen(), false, 'background cancel closes picker');
    assert.equal(stateModule.env.appearanceMode, 'custom', 'background cancel keeps custom selected');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f5f5f7', 'background cancel keeps initial color');
    assert.equal(settingsPanel.querySelector('[data-focus-key="settings-appearance-custom"]').focused, true, 'focus restored to custom background option');

    // Confirm background color: the custom hue slider updates the preview, hex confirm saves and applies with accent coexisting.
    settings.activateAppearanceOption('custom', { openPicker: true });
    const hueSlider = pickerDialog.querySelector('#picker-hue');
    hueSlider.dispatch('pointerdown', { clientX: 150, pointerId: 3, button: 0, preventDefault() {} });
    assert.equal(hueSlider.getAttribute('aria-valuenow'), '270', 'hue slider pointerdown maps the position to a hue');
    hueSlider.dispatch('pointermove', { clientX: 50, pointerId: 3, preventDefault() {} });
    assert.equal(hueSlider.getAttribute('aria-valuenow'), '90', 'hue slider pointermove follows the dragged pointer');
    hueSlider.dispatch('pointerup', { pointerId: 3 });
    hueSlider.dispatch('keydown', { key: 'End', shiftKey: false, preventDefault() {} });
    assert.equal(hueSlider.getAttribute('aria-valuenow'), '360', 'End jumps the hue slider to its maximum');
    hueSlider.dispatch('keydown', { key: 'Home', shiftKey: false, preventDefault() {} });
    assert.equal(hueSlider.getAttribute('aria-valuenow'), '0', 'Home jumps the hue slider to its minimum');
    hueSlider.dispatch('keydown', { key: 'ArrowRight', shiftKey: false, preventDefault() {} });
    assert.equal(hueSlider.getAttribute('aria-valuenow'), '1', 'ArrowRight steps the hue slider by one');
    hueSlider.dispatch('keydown', { key: 'PageUp', shiftKey: false, preventDefault() {} });
    assert.equal(hueSlider.getAttribute('aria-valuenow'), '11', 'PageUp steps the hue slider by a page');
    hueSlider.dispatch('keydown', { key: 'ArrowLeft', shiftKey: true, preventDefault() {} });
    assert.equal(hueSlider.getAttribute('aria-valuenow'), '1', 'Shift+ArrowLeft steps the hue slider by ten');
    assert.ok(hueSlider.getAttribute('aria-valuetext').includes('°'), 'hue slider exposes a localized value text');
    const hexInput2 = pickerDialog.querySelector('#picker-hex');
    hexInput2.value = '#F0E6D2';
    hexInput2.dispatch('input', {});
    picker.confirmColorPicker();
    assert.equal(picker.isColorPickerOpen(), false, 'background confirm closes picker');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f0e6d2', 'background confirm persists normalized hex');
    assert.equal(stateModule.env.backgroundCustom, '#f0e6d2', 'background confirm applies custom background');
    assert.equal(rootElement.dataset.bgCustom, '1', 'custom background marker set');
    assert.equal(rootElement.dataset.bgTone, 'light', 'custom background tone derived');
    assert.equal(rootElement.dataset.theme, 'light', 'custom background drives base theme tone');
    assert.equal(rootElement.dataset.accent, 'custom', 'custom accent coexists with custom background');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-accent'), 'accent and background inline vars coexist');

    // Other appearance options switch modes, clear custom background overrides and keep background.v1 for reuse.
    settings.activateAppearanceOption('dark', { openPicker: true });
    assert.equal(stateModule.env.appearanceMode, 'dark', 'dark mode selected');
    assert.equal(storage.get(stateModule.KEY_APPEARANCE), 'dark', 'appearance.v1 stores dark');
    assert.equal(rootElement.dataset.theme, 'dark', 'dark mode applies data-theme');
    assert.equal(rootElement.dataset.bgCustom, undefined, 'custom background override cleared in dark mode');
    assert.equal(styleProps.has('--mcode-bg'), false, 'custom background vars cleared in dark mode');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f0e6d2', 'background.v1 preserved when switching away');
    assert.equal(picker.isColorPickerOpen(), false, 'non-custom appearance does not open picker');
    settings.activateAppearanceOption('light', { openPicker: true });
    assert.equal(stateModule.env.appearanceMode, 'light', 'light mode selected');
    assert.equal(rootElement.dataset.theme, 'light', 'light mode applies data-theme');
    settings.activateAppearanceOption('auto', { openPicker: true });
    assert.equal(stateModule.env.appearanceMode, 'auto', 'auto mode selected');
    assert.equal(storage.get(stateModule.KEY_APPEARANCE), 'auto', 'appearance.v1 stores auto');
    assert.equal(rootElement.dataset.theme, undefined, 'auto mode removes forced data-theme without host snapshot');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f0e6d2', 'background.v1 preserved in auto mode');

    // Selecting custom again reuses the saved background color; Escape closes only the picker.
    settings.activateAppearanceOption('custom', { openPicker: true });
    assert.equal(stateModule.env.backgroundCustom, '#f0e6d2', 'custom mode reuses saved background color');
    assert.equal(picker.isColorPickerOpen(), true, 'custom mode reopens picker');
    assert.equal(pickerDialog.querySelector('#picker-hex').value, '#F0E6D2', 'picker seeds saved background hex');
    const escEvent = { key: 'Escape', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(picker.handleColorPickerKey(escEvent), true, 'picker handles Escape key');
    assert.equal(escEvent.defaultPrevented, true, 'picker Escape prevents default');
    assert.equal(picker.isColorPickerOpen(), false, 'Escape closes picker first');
    assert.equal(stateModule.state.tab, 'settings', 'settings page stays active after picker Escape');
    assert.equal(storage.get(stateModule.KEY_BACKGROUND), '#f0e6d2', 'Escape keeps saved background color');

    // Foreground color segmented control: dark/light palettes apply independently from background and accent.
    settings.activateForegroundOption('dark', { openPicker: true });
    assert.equal(stateModule.env.foregroundMode, 'dark', 'foreground dark mode selected');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'dark', 'foreground.v1 stores dark');
    assert.equal(styleProps.get('--mcode-text'), '#1d1d1f', 'dark foreground palette applied');
    assert.equal(styleProps.get('--mcode-text-muted'), '#6e6e73');
    assert.equal(styleProps.get('--mcode-text-subtle'), '#86868b');
    assert.equal(picker.isColorPickerOpen(), false, 'non-custom foreground does not open picker');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-accent'), 'foreground switch keeps background and accent vars');
    assert.equal(rootElement.dataset.bgCustom, '1', 'custom background remains active');
    assert.equal(rootElement.dataset.accent, 'custom', 'custom accent remains active');
    assert.equal(settingsPanel.querySelector('[data-focus-key="settings-foreground-dark"]').focused, true, 'focus lands on activated foreground option');
    settings.activateForegroundOption('light', { openPicker: true });
    assert.equal(stateModule.env.foregroundMode, 'light', 'foreground light mode selected');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'light', 'foreground.v1 stores light');
    assert.equal(styleProps.get('--mcode-text'), '#f5f5f7', 'light foreground palette applied');
    assert.equal(styleProps.get('--mcode-text-muted'), '#a1a1a6');
    assert.equal(styleProps.get('--mcode-text-subtle'), '#8e8e93');
    assert.equal(picker.isColorPickerOpen(), false, 'non-custom light foreground does not open picker');

    // Custom foreground opens the shared picker seeded with the effective text color, cancel keeps it, confirm saves.
    settings.activateForegroundOption('custom', { openPicker: true });
    assert.equal(stateModule.env.foregroundMode, 'custom', 'foreground custom mode selected immediately');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'custom', 'foreground.v1 stores custom');
    assert.equal(stateModule.env.foregroundCustom, '#f5f5f7', 'custom foreground seeded from current effective foreground color');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND_COLOR), '#f5f5f7', 'foreground-color.v1 seeded');
    assert.equal(picker.isColorPickerOpen(), true, 'foreground custom click opens color picker');
    assert.ok(pickerDialog.innerHTML.includes('自定义前景色'), 'foreground picker uses foreground title');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-accent'), 'custom foreground picker keeps background and accent vars');
    picker.cancelColorPicker();
    assert.equal(picker.isColorPickerOpen(), false, 'foreground cancel closes picker');
    assert.equal(stateModule.env.foregroundMode, 'custom', 'foreground cancel keeps custom selected');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND_COLOR), '#f5f5f7', 'foreground cancel keeps initial color');
    assert.equal(settingsPanel.querySelector('[data-focus-key="settings-foreground-custom"]').focused, true, 'focus restored to custom foreground option');
    settings.activateForegroundOption('custom', { openPicker: true });
    assert.equal(pickerDialog.querySelector('#picker-hex').value, '#F5F5F7', 'reopened foreground picker seeds saved foreground color');
    const hexInput3 = pickerDialog.querySelector('#picker-hex');
    hexInput3.value = '#12AB34';
    hexInput3.dispatch('input', {});
    picker.confirmColorPicker();
    assert.equal(picker.isColorPickerOpen(), false, 'foreground confirm closes picker');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND_COLOR), '#12ab34', 'foreground confirm persists normalized hex');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'custom', 'foreground confirm keeps custom mode');
    assert.equal(stateModule.env.foregroundCustom, '#12ab34', 'foreground confirm applies custom color');
    assert.equal(styleProps.get('--mcode-text'), '#12ab34', 'custom foreground text color applied');
    assert.equal(styleProps.get('--mcode-text-muted'), 'rgba(18, 171, 52, 0.72)');
    assert.equal(styleProps.get('--mcode-text-subtle'), 'rgba(18, 171, 52, 0.56)');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-accent'), 'custom foreground coexists with custom background and accent');
    assert.equal(settingsPanel.querySelector('[data-focus-key="settings-foreground-custom"]').focused, true, 'focus restored after foreground confirm rerender');

    // Switching foreground back to auto keeps saved foreground-color.v1 and restores background-derived text color.
    settings.activateForegroundOption('auto', { openPicker: true });
    assert.equal(stateModule.env.foregroundMode, 'auto', 'foreground auto selected');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'auto', 'foreground.v1 stores auto');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND_COLOR), '#12ab34', 'foreground-color.v1 preserved for reuse');
    assert.equal(styleProps.get('--mcode-text'), theme.deriveBackgroundVars('#f0e6d2').vars['--mcode-text'], 'auto foreground restores background-derived text color');
    assert.ok(styleProps.has('--mcode-bg') && styleProps.has('--mcode-accent'), 'auto foreground keeps background and accent vars');
    settings.activateForegroundOption('custom', { openPicker: true });
    assert.equal(stateModule.env.foregroundCustom, '#12ab34', 'custom foreground reuses saved color');
    assert.equal(pickerDialog.querySelector('#picker-hex').value, '#12AB34', 'picker seeds saved foreground hex');
    picker.cancelColorPicker();
    assert.equal(storage.get(stateModule.KEY_FOREGROUND_COLOR), '#12ab34', 'cancel after reuse keeps saved foreground color');

    // Keyboard navigation within the foreground radiogroup selects the next option.
    const kGroup = { getAttribute(name) { return name === 'data-group' ? 'foreground' : null; }, querySelectorAll() { return kRadios; } };
    const kRadios = ['auto', 'dark', 'light', 'custom'].map((mode) => ({ mode, getAttribute(name) { if (name === 'role') return 'radio'; if (name === 'data-foreground-mode') return mode; return null; }, closest() { return kGroup; }, focus() {} }));
    documentStub.activeElement = kRadios[1];
    const keyEvent = { key: 'ArrowRight', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    assert.equal(settings.handleSettingsRadioKey(keyEvent), true, 'foreground radiogroup handles arrow keys');
    assert.equal(keyEvent.defaultPrevented, true);
    assert.equal(stateModule.env.foregroundMode, 'light', 'ArrowRight selects the next foreground option');
    assert.equal(storage.get(stateModule.KEY_FOREGROUND), 'light', 'keyboard foreground selection persists mode');
    assert.equal(styleProps.get('--mcode-text'), '#f5f5f7', 'keyboard foreground selection applies palette');
    settings.activateForegroundOption('custom', { openPicker: false });
    assert.equal(stateModule.env.foregroundCustom, '#12ab34', 'custom foreground restored after keyboard navigation test');
    assert.equal(styleProps.get('--mcode-text'), '#12ab34');

    // Selecting System accent returns to base system tokens and clears inline custom accent vars while background stays custom.
    const systemAccentTarget = makeEl('');
    systemAccentTarget.setAttribute('data-accent-value', 'system');
    settings.activateAccentOption(systemAccentTarget, { openPicker: false });
    assert.equal(stateModule.env.accentMode, 'system', 'system accent selected');
    assert.equal(storage.get(stateModule.KEY_ACCENT), 'system', 'system accent persisted');
    assert.equal(rootElement.dataset.accent, 'system', 'system accent data attribute set');
    assert.equal(styleProps.has('--mcode-accent'), false, 'system accent clears inline custom accent vars');
    assert.equal(rootElement.dataset.bgCustom, '1', 'custom background remains active with system accent');

    // v1.22 settings top navigation: switching sections updates state, panes, aria-selected and focus.
    settings.setSettingsSection('network');
    assert.equal(stateModule.ui.settingsSection, 'network', 'settings section state updates');
    assert.ok(/data-settings-pane="network">/.test(settingsPanel.innerHTML), 'selected network pane visible');
    assert.ok(/data-settings-pane="appearance" hidden>/.test(settingsPanel.innerHTML), 'appearance pane hidden after switching');
    assert.ok(/id="settings-tab-network"[^>]*aria-selected="true"/.test(settingsPanel.innerHTML), 'network tab marked selected');
    assert.ok(/id="settings-tab-appearance"[^>]*aria-selected="false"/.test(settingsPanel.innerHTML), 'appearance tab deselected');
    assert.equal(settingsPanel.querySelector('[data-focus-key="settings-section-network"]').focused, true, 'focus lands on activated settings tab');

    // Language switch rerender keeps the active settings section.
    stateModule.env.currentLang = 'en';
    settings.renderSettings();
    assert.equal(stateModule.ui.settingsSection, 'network', 'language rerender keeps active settings section');
    assert.ok(/data-settings-pane="network">/.test(settingsPanel.innerHTML) && /data-settings-pane="appearance" hidden>/.test(settingsPanel.innerHTML), 'active pane survives language rerender');
    assert.ok(settingsPanel.innerHTML.includes('Sync &amp; updates') && settingsPanel.innerHTML.includes('Appearance'), 'settings nav labels localised in en');
    stateModule.env.currentLang = 'zh';

    // Re-entering settings preserves the current section.
    settings.enterSettings();
    assert.equal(stateModule.ui.settingsSection, 'network', 'enterSettings preserves the current settings section');
    assert.ok(/data-settings-pane="network">/.test(settingsPanel.innerHTML), 'preserved section pane remains visible on re-entry');
    settings.setSettingsSection('appearance');
    assert.equal(stateModule.ui.settingsSection, 'appearance', 'switching back to appearance works');
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
    if (prevLocalStorageDescriptor) Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDescriptor);
    else delete globalThis.localStorage;
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('client regression: accessible names, tablist orientation, source grid selector and text token contrast', async () => {
  const { packageRoot } = state;
  const files = await readClientFiles(join(packageRoot, 'miniapp', 'client'));
  const get = (name) => {
    assert.ok(files.has(name), 'client file present: ' + name);
    return files.get(name);
  };
  const html = get('index.html');
  const layoutCss = get('css/layout.css');
  const viewsCss = get('css/views.css');
  const tokensCss = get('css/tokens.css');
  const shellJs = get('js/shell.js');
  const mainJs = get('js/main.js');

  // v1.13 a11y: the label text is hidden at 480px, so the refresh buttons need their own accessible name.
  assert.ok(/<button id="installed-refresh-btn"[^>]*aria-label="[^"]+"[^>]*data-i18n-aria-label="refresh\.installed"/.test(html), 'installed refresh button declares an accessible name');
  assert.ok(/<button id="sources-refresh-btn"[^>]*aria-label="[^"]+"[^>]*data-i18n-aria-label="refresh\.sources"/.test(html), 'sources refresh button declares an accessible name');
  assert.ok(shellJs.includes("btn.setAttribute('aria-label'") && shellJs.includes("t('common.refreshing')"), 'shell keeps the busy accessible name in sync');

  // v1.15 a11y: vertical desktop tablist must declare its orientation and support up/down roving.
  assert.ok(/id="tablist"[^>]*aria-orientation="vertical"/.test(html), 'tablist starts vertical for the desktop sidebar');
  assert.ok(mainJs.includes('function updateTablistOrientation') && mainJs.includes('matchMedia(\'(max-width: 760px)\')') && mainJs.includes("'ArrowUp'") && mainJs.includes("'ArrowDown'"), 'main.js tracks orientation and supports up/down keys');
  assert.ok(mainJs.includes("window.addEventListener('resize', handleViewportChange)") && mainJs.includes('updateTablistOrientation();') && mainJs.includes('positionPickerMenu(ui.openPicker)'), 'viewport changes re-orient tablists and re-anchor an open picker');
  assert.ok(/contentEl\.addEventListener\('scroll'/.test(mainJs) && mainJs.includes('{ passive: true }'), 'content scrolling repositions an open picker menu passively');

  // v1.16: the narrow single-column rule must target the grid container, not the flex wrapper.
  assert.ok(/\.card-grid, \.source-group-list, \.skeleton-grid \{ grid-template-columns: 1fr; \}/.test(layoutCss), 'narrow rule targets the source grid');
  assert.equal(layoutCss.includes('.card-grid, .source-list'), false, 'narrow rule no longer targets the flex source list');

  // v1.19: confirmed-dead selectors were removed.
  for (const selector of ['.note-warning', '.source-children', '.child-list', '.child-item', '.drawer-meta', '.drawer-section', '.section-head']) {
    assert.equal(viewsCss.includes(selector), false, 'dead selector removed: ' + selector);
  }

  // v1.14 a11y: muted/subtle text tokens stay >= 4.5:1 on every regular surface.
  function channel(v) { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function luminance(hex) { return 0.2126 * channel(parseInt(hex.slice(1, 3), 16)) + 0.7152 * channel(parseInt(hex.slice(3, 5), 16)) + 0.0722 * channel(parseInt(hex.slice(5, 7), 16)); }
  function contrast(a, b) { const x = luminance(a); const y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function block(re) { const m = re.exec(tokensCss); assert.ok(m, 'token block found: ' + re); return m[1]; }
  function token(text, name) { const m = new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})').exec(text); assert.ok(m, 'token present: ' + name); return m[1]; }
  const lightBlock = block(/:root,\r?\n:root\[data-theme='light'\] \{([\s\S]*?)\n\}/);
  const darkBlock = block(/:root\[data-theme='dark'\] \{([\s\S]*?)\n\}/);
  const lightBackgrounds = ['#ffffff', '#f5f5f7', '#ededf0', '#ececf0'];
  const darkBackgrounds = ['#1e1e1e', '#262628', '#2c2c2e', '#3a3a3c', '#3f3f42'];
  for (const name of ['mcode-text-muted', 'mcode-text-subtle']) {
    const value = token(lightBlock, name);
    for (const bg of lightBackgrounds) assert.ok(contrast(value, bg) >= 4.5, name + ' contrast on ' + bg + ': ' + contrast(value, bg).toFixed(2));
    const darkValue = token(darkBlock, name);
    for (const bg of darkBackgrounds) assert.ok(contrast(darkValue, bg) >= 4.5, 'dark ' + name + ' contrast on ' + bg + ': ' + contrast(darkValue, bg).toFixed(2));
  }
});

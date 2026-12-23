import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { api, state } from '../fixtures/marketplace-server.mjs';
import { githubRawRoutes, routeBuffer } from '../fixtures/http.mjs';

const BUILTIN_ID = 'builtin-repo-list';
const BUILTIN_FILE = 'minimax-plugin-repo-list.txt';

function indexDoc(name, plugins) {
  const doc = { schema_version: '1', source_info: { name, author: 'tester' }, plugins: {} };
  for (const [pluginName, versions] of Object.entries(plugins)) {
    const releases = {};
    for (const version of Object.keys(versions)) {
      releases[version] = { download_url: 'https://github.com/acme/alpha-repo' };
    }
    doc.plugins[pluginName] = { display_name: pluginName, desc: pluginName + ' fixture', releases };
  }
  return doc;
}

async function writeFileIndex(name, doc) {
  const filePath = join(state.tempRoot, 'fixture-file', name);
  await writeFile(filePath, JSON.stringify(doc), 'utf8');
  return 'file:///' + filePath.replaceAll('\\', '/');
}

function findConflict(conflicts, idA, idB) {
  return (conflicts ?? []).find((conflict) => {
    const ids = [conflict.sourceA.id, conflict.sourceB.id];
    return ids.includes(idA) && ids.includes(idB);
  });
}

test('source conflicts: overlap metrics, partial warnings and full-duplicate auto disable with manual switch', async () => {
  const created = [];
  const addSource = async (label, plugins) => {
    const url = await writeFileIndex(label + '.json', indexDoc(label, plugins));
    const res = await api('POST', '/api/sources', { url });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    created.push(res.body.source.id);
    return res.body.source;
  };
  try {
    const A = await addSource('conflict-a', { 'shared-plugin': { '1.0.0': true } });
    assert.equal(A.enabled, true);
    assert.equal(A.conflictDisabled, false);

    // 添加内容完全重合（插件名集合与各插件最新版本集合精确相等）的不同 URL 新源：
    // 新源保留在列表末尾但默认自动禁用，顺序靠前的已有源保持启用。
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
    const B = await addSource('conflict-b', { 'shared-plugin': { '1.0.0': true } });
    assert.notEqual(B.id, A.id);
    assert.equal(B.enabled, false, 'fully-duplicate new source is auto disabled');
    assert.equal(B.conflictDisabled, true);

    let sources = await api('GET', '/api/sources');
    const sourceA = sources.body.sources.find((source) => source.id === A.id);
    assert.equal(sourceA.enabled, true, 'earlier source stays enabled');
    const sourceB = sources.body.sources.find((source) => source.id === B.id);
    assert.ok(sourceB, 'fully-duplicate source is kept in the list');
    assert.equal(sourceB.enabled, false);
    assert.equal(sourceB.conflictDisabled, true);
    assert.equal(sources.body.sources[sources.body.sources.length - 1].id, B.id, 'new source stays at the end of the list');
    let conflict = findConflict(sources.body.conflicts, A.id, B.id);
    assert.ok(conflict, JSON.stringify(sources.body.conflicts));
    assert.equal(conflict.fullDuplicate, true);
    assert.equal(conflict.nameOverlap, 100);
    assert.equal(conflict.versionOverlap, 100);
    assert.equal(conflict.autoDisabledSourceId, B.id);
    assert.equal(conflict.active, false);

    let catalog = await api('GET', '/api/catalog');
    let shared = catalog.body.items.filter((item) => item.name === 'shared-plugin');
    assert.equal(shared.length, 1, 'only the enabled source contributes to the catalog');
    assert.equal(shared[0].sourceId, A.id);

    // 同 URL 重复添加仍视为刷新旧源，不新增列表项。
    const listCount = sources.body.sources.length;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
    const sameUrl = await api('POST', '/api/sources', { url: A.url });
    assert.equal(sameUrl.status, 200, JSON.stringify(sameUrl.body));
    assert.equal(sameUrl.body.source.id, A.id);
    assert.notEqual(sameUrl.body.source.lastFetchedAt, A.lastFetchedAt, 'existing source was refreshed');
    sources = await api('GET', '/api/sources');
    assert.equal(sources.body.sources.length, listCount, 'same-url add does not create a new entry');

    // 手动启用优先：启用完全重合的 B 时 A 被自动禁用。
    const enabledB = await api('POST', '/api/sources/' + encodeURIComponent(B.id) + '/enable', { enabled: true });
    assert.equal(enabledB.status, 200, JSON.stringify(enabledB.body));
    assert.equal(enabledB.body.source.id, B.id);
    assert.equal(enabledB.body.source.enabled, true);
    assert.equal(enabledB.body.source.conflictDisabled, false);
    sources = await api('GET', '/api/sources');
    const disabledA = sources.body.sources.find((source) => source.id === A.id);
    assert.equal(disabledA.enabled, false, 'previously kept duplicate is auto disabled after the manual switch');
    assert.equal(disabledA.conflictDisabled, true);
    conflict = findConflict(sources.body.conflicts, A.id, B.id);
    assert.ok(conflict);
    assert.equal(conflict.autoDisabledSourceId, A.id);
    catalog = await api('GET', '/api/catalog');
    shared = catalog.body.items.filter((item) => item.name === 'shared-plugin');
    assert.equal(shared.length, 1);
    assert.equal(shared[0].sourceId, B.id);

    const C = await addSource('conflict-c', { 'shared-plugin': { '1.0.0': true }, 'extra-plugin': { '1.0.0': true } });
    assert.equal(C.enabled, true, 'partial overlap stays enabled');
    sources = await api('GET', '/api/sources');
    conflict = findConflict(sources.body.conflicts, B.id, C.id);
    assert.ok(conflict);
    assert.equal(conflict.nameOverlap, 50);
    assert.equal(conflict.versionOverlap, 50);
    assert.equal(conflict.fullDuplicate, false);
    assert.equal(conflict.active, true);
    assert.equal(conflict.autoDisabledSourceId, null);
    catalog = await api('GET', '/api/catalog');
    shared = catalog.body.items.filter((item) => item.name === 'shared-plugin');
    assert.deepEqual(shared.map((item) => item.sourceId).sort(), [B.id, C.id].sort(), 'partial overlap keeps both catalog entries');
    assert.ok(catalog.body.items.some((item) => item.name === 'extra-plugin' && item.sourceId === C.id));

    const D = await addSource('conflict-d', { 'shared-plugin': { '2.0.0': true } });
    assert.equal(D.enabled, true, 'same plugin name with a different version stays enabled');
    sources = await api('GET', '/api/sources');
    conflict = findConflict(sources.body.conflicts, B.id, D.id);
    assert.ok(conflict);
    assert.equal(conflict.nameOverlap, 100);
    assert.equal(conflict.versionOverlap, 0);
    assert.equal(conflict.fullDuplicate, false);
    assert.equal(conflict.active, true);
    assert.equal(conflict.autoDisabledSourceId, null);
  } finally {
    for (const id of created) {
      await api('DELETE', '/api/sources/' + encodeURIComponent(id));
    }
  }
});

test('repo list child sources: independent enable/disable and full-duplicate conflict auto disable', async () => {
  const listPath = join(state.pluginRoot, BUILTIN_FILE);
  let listSourceId = null;
  let fileSourceId = null;
  try {
    await writeFile(listPath, '', 'utf8');
    const cleared = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));

    await writeFile(listPath, 'https://github.com/acme/alpha-repo\nhttps://github.com/acme/beta-repo\n', 'utf8');
    const refreshed = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    const alphaChild = refreshed.body.source.children.find((child) => child.repoUrl === 'https://github.com/acme/alpha-repo');
    const betaChild = refreshed.body.source.children.find((child) => child.repoUrl === 'https://github.com/acme/beta-repo');
    assert.ok(alphaChild && betaChild, JSON.stringify(refreshed.body.source.children));
    assert.equal(alphaChild.enabled, true);
    assert.equal(betaChild.enabled, true);

    const disabled = await api('POST', '/api/sources/' + encodeURIComponent(alphaChild.id) + '/enable', { enabled: false });
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
    assert.equal(disabled.body.source.id, alphaChild.id);
    assert.equal(disabled.body.source.enabled, false);

    let sources = await api('GET', '/api/sources');
    let builtin = sources.body.sources.find((source) => source.id === BUILTIN_ID);
    assert.equal(builtin.enabled, true, 'disabling a child does not disable the parent subscription');
    assert.equal(builtin.children.find((child) => child.id === alphaChild.id).enabled, false);
    assert.equal(builtin.children.find((child) => child.id === betaChild.id).enabled, true);

    let catalog = await api('GET', '/api/catalog');
    assert.equal(catalog.body.items.some((item) => item.name === 'alpha-plugin'), false);
    assert.ok(catalog.body.items.some((item) => item.name === 'beta-plugin'));

    const inspect = await api('POST', '/api/package/inspect', { sourceId: alphaChild.id, name: 'alpha-plugin', version: '1.0.0' });
    assert.equal(inspect.status, 400, JSON.stringify(inspect.body));
    assert.equal(inspect.body.error.code, 'source-disabled');

    const refreshAgain = await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
    assert.equal(refreshAgain.status, 200, JSON.stringify(refreshAgain.body));
    sources = await api('GET', '/api/sources');
    builtin = sources.body.sources.find((source) => source.id === BUILTIN_ID);
    const alphaAfterRefresh = builtin.children.find((child) => child.repoUrl === 'https://github.com/acme/alpha-repo');
    assert.equal(alphaAfterRefresh.id, alphaChild.id);
    assert.equal(alphaAfterRefresh.enabled, false, 'parent refresh keeps the child enabled state');

    const reenabled = await api('POST', '/api/sources/' + encodeURIComponent(alphaChild.id) + '/enable', { enabled: true });
    assert.equal(reenabled.status, 200, JSON.stringify(reenabled.body));
    assert.equal(reenabled.body.source.enabled, true);
    catalog = await api('GET', '/api/catalog');
    assert.ok(catalog.body.items.some((item) => item.name === 'alpha-plugin'));

    // 子仓库与独立源完全重合：较后出现的子仓库被自动禁用。
    await writeFile(listPath, '', 'utf8');
    await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');

    const fileUrl = await writeFileIndex('conflict-independent.json', indexDoc('独立冲突源', { 'alpha-plugin': { '1.0.0': true } }));
    const independent = await api('POST', '/api/sources', { url: fileUrl });
    assert.equal(independent.status, 200, JSON.stringify(independent.body));
    fileSourceId = independent.body.source.id;
    assert.equal(independent.body.source.enabled, true);

    const listAdded = await api('POST', '/api/sources', { url: state.httpBase + '/lists/minimax-plugin-repo-list.txt' });
    assert.equal(listAdded.status, 200, JSON.stringify(listAdded.body));
    listSourceId = listAdded.body.source.id;
    const conflictChild = listAdded.body.source.children.find((child) => child.repoUrl === 'https://github.com/acme/alpha-repo');
    assert.ok(conflictChild);
    assert.equal(conflictChild.enabled, false, 'later fully-duplicate subscription child is auto disabled');
    assert.equal(conflictChild.conflictDisabled, true);

    sources = await api('GET', '/api/sources');
    const independentAfter = sources.body.sources.find((source) => source.id === fileSourceId);
    assert.equal(independentAfter.enabled, true, 'earlier independent source stays enabled');
    const childConflict = findConflict(sources.body.conflicts, fileSourceId, conflictChild.id);
    assert.ok(childConflict, JSON.stringify(sources.body.conflicts));
    assert.equal(childConflict.fullDuplicate, true);
    assert.equal(childConflict.autoDisabledSourceId, conflictChild.id);
    assert.equal(childConflict.active, false);

    catalog = await api('GET', '/api/catalog');
    let alphaItems = catalog.body.items.filter((item) => item.name === 'alpha-plugin');
    assert.equal(alphaItems.length, 1);
    assert.equal(alphaItems[0].sourceId, fileSourceId);

    const childEnabled = await api('POST', '/api/sources/' + encodeURIComponent(conflictChild.id) + '/enable', { enabled: true });
    assert.equal(childEnabled.status, 200, JSON.stringify(childEnabled.body));
    assert.equal(childEnabled.body.source.id, conflictChild.id);
    assert.equal(childEnabled.body.source.enabled, true);
    sources = await api('GET', '/api/sources');
    const independentSwitched = sources.body.sources.find((source) => source.id === fileSourceId);
    assert.equal(independentSwitched.enabled, false);
    assert.equal(independentSwitched.conflictDisabled, true);
    const switched = findConflict(sources.body.conflicts, fileSourceId, conflictChild.id);
    assert.ok(switched);
    assert.equal(switched.autoDisabledSourceId, fileSourceId);
    catalog = await api('GET', '/api/catalog');
    alphaItems = catalog.body.items.filter((item) => item.name === 'alpha-plugin');
    assert.equal(alphaItems.length, 1);
    assert.equal(alphaItems[0].sourceId, conflictChild.id);
  } finally {
    if (listSourceId) await api('DELETE', '/api/sources/' + encodeURIComponent(listSourceId));
    if (fileSourceId) await api('DELETE', '/api/sources/' + encodeURIComponent(fileSourceId));
    await writeFile(listPath, '', 'utf8');
    await api('POST', '/api/sources/' + BUILTIN_ID + '/enable', { enabled: true });
    await api('POST', '/api/sources/' + BUILTIN_ID + '/refresh');
  }
});

test('subscription list conflicts: aggregate fingerprint, full-duplicate auto disable and manual switch', async () => {
  const created = [];
  const addList = async (pathname, text) => {
    routeBuffer(pathname, Buffer.from(text, 'utf8'), 'text/plain; charset=utf-8');
    const res = await api('POST', '/api/sources', { url: state.httpBase + pathname });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    created.push(res.body.source.id);
    return res.body.source;
  };
  const childIdOf = (source, repoUrl) => source.children.find((child) => child.repoUrl === repoUrl)?.id ?? null;
  try {
    const A = await addList('/lists/conflict-alpha-only.txt', 'https://github.com/acme/alpha-repo\n');
    assert.equal(A.kind, 'list');
    assert.equal(A.enabled, true);
    assert.equal(A.conflictDisabled, false);
    const alphaChildId = childIdOf(A, 'https://github.com/acme/alpha-repo');
    assert.ok(alphaChildId);

    // 不同 URL、相同内容：后添加的订阅源被自动禁用，先添加者保持启用。
    const B = await addList('/lists/conflict-alpha-copy.txt', 'https://github.com/acme/alpha-repo\n');
    assert.notEqual(B.id, A.id);
    assert.equal(B.kind, 'list');
    assert.equal(B.enabled, false, 'later fully-duplicate subscription list is auto disabled');
    assert.equal(B.conflictDisabled, true);
    const betaChildIdOfB = childIdOf(B, 'https://github.com/acme/alpha-repo');

    let sources = await api('GET', '/api/sources');
    assert.equal(sources.body.sources.find((source) => source.id === A.id).enabled, true);
    const sourceB = sources.body.sources.find((source) => source.id === B.id);
    assert.ok(sourceB, 'fully-duplicate subscription is kept in the list');
    assert.equal(sourceB.enabled, false);
    assert.equal(sourceB.conflictDisabled, true);
    assert.equal(sources.body.sources[sources.body.sources.length - 1].id, B.id, 'new subscription stays at the end');

    let conflict = findConflict(sources.body.conflicts, A.id, B.id);
    assert.ok(conflict, JSON.stringify(sources.body.conflicts));
    assert.equal(conflict.sourceA.kind, 'list');
    assert.equal(conflict.sourceB.kind, 'list');
    assert.equal(conflict.sourceA.parentSourceId, null);
    assert.equal(conflict.sourceA.parentBuiltin, false);
    assert.equal(conflict.nameOverlap, 100);
    assert.equal(conflict.versionOverlap, 100);
    assert.equal(conflict.fullDuplicate, true);
    assert.equal(conflict.active, false);
    assert.equal(conflict.autoDisabledSourceId, B.id);

    let catalog = await api('GET', '/api/catalog');
    let alphaItems = catalog.body.items.filter((item) => item.name === 'alpha-plugin');
    assert.deepEqual(
      alphaItems.map((item) => item.sourceId).filter((id) => id === alphaChildId || id === betaChildIdOfB),
      [alphaChildId],
      'only the enabled subscription contributes to the catalog',
    );

    // 部分重合：仅提示，不自动禁用。
    const C = await addList('/lists/conflict-alpha-beta.txt', 'https://github.com/acme/alpha-repo\nhttps://github.com/acme/beta-repo\n');
    assert.equal(C.enabled, true, 'partial overlap stays enabled');
    sources = await api('GET', '/api/sources');
    conflict = findConflict(sources.body.conflicts, A.id, C.id);
    assert.ok(conflict, JSON.stringify(sources.body.conflicts));
    assert.equal(conflict.fullDuplicate, false);
    assert.equal(conflict.active, true);
    assert.equal(conflict.nameOverlap, 50);
    assert.equal(conflict.versionOverlap, 50);
    assert.equal(conflict.autoDisabledSourceId, null);

    // 与 C 相同内容（顺序不同）的 D 被自动禁用。
    const D = await addList('/lists/conflict-alpha-beta-copy.txt', 'https://github.com/acme/beta-repo\nhttps://github.com/acme/alpha-repo\n');
    assert.equal(D.enabled, false);
    assert.equal(D.conflictDisabled, true);
    sources = await api('GET', '/api/sources');
    assert.equal(sources.body.sources.find((source) => source.id === C.id).enabled, true);
    conflict = findConflict(sources.body.conflicts, C.id, D.id);
    assert.ok(conflict, JSON.stringify(sources.body.conflicts));
    assert.equal(conflict.fullDuplicate, true);
    assert.equal(conflict.autoDisabledSourceId, D.id);
    assert.equal(conflict.active, false);

    // 无可用子仓库索引的订阅源不参与冲突。
    const E = await addList('/lists/conflict-missing-only.txt', 'https://github.com/acme/missing-repo\n');
    assert.equal(E.enabled, true);
    sources = await api('GET', '/api/sources');
    assert.equal(findConflict(sources.body.conflicts, A.id, E.id), undefined);

    // 同一订阅源多子仓库含同名插件：合并 releases 后取最高版本参与聚合。
    githubRawRoutes.set('/acme/alpha-repo-v2/HEAD/minimax-plugin-bazaar.json', {
      status: 200,
      body: JSON.stringify({
        schema_version: '1',
        source_info: { name: 'Alpha V2 仓库源', author: 'alpha' },
        plugins: {
          'alpha-plugin': {
            display_name: 'Alpha Plugin',
            desc: 'alpha v2',
            categories: ['Tools'],
            releases: { '2.0.0': { download_url: 'https://github.com/acme/alpha-repo' } },
          },
        },
      }),
    });
    const F = await addList('/lists/conflict-alpha-two-repos.txt', 'https://github.com/acme/alpha-repo\nhttps://github.com/acme/alpha-repo-v2\n');
    assert.equal(F.enabled, true);
    sources = await api('GET', '/api/sources');
    conflict = findConflict(sources.body.conflicts, A.id, F.id);
    assert.ok(conflict, JSON.stringify(sources.body.conflicts));
    assert.equal(conflict.nameOverlap, 100);
    assert.equal(conflict.versionOverlap, 0, 'highest version across child repos is aggregated (2.0.0 vs 1.0.0)');
    assert.equal(conflict.fullDuplicate, false);

    // 手动启用完全重合的 B：B 优先，A 被自动禁用。
    const enabledB = await api('POST', '/api/sources/' + encodeURIComponent(B.id) + '/enable', { enabled: true });
    assert.equal(enabledB.status, 200, JSON.stringify(enabledB.body));
    assert.equal(enabledB.body.source.enabled, true);
    assert.equal(enabledB.body.source.conflictDisabled, false);
    sources = await api('GET', '/api/sources');
    const disabledA = sources.body.sources.find((source) => source.id === A.id);
    assert.equal(disabledA.enabled, false);
    assert.equal(disabledA.conflictDisabled, true);
    conflict = findConflict(sources.body.conflicts, A.id, B.id);
    assert.ok(conflict);
    assert.equal(conflict.autoDisabledSourceId, A.id);
    catalog = await api('GET', '/api/catalog');
    assert.ok(
      catalog.body.items.some((item) => item.name === 'alpha-plugin' && item.sourceId === betaChildIdOfB),
      'catalog switches to the manually enabled subscription child',
    );
  } finally {
    for (const id of created) {
      await api('DELETE', '/api/sources/' + encodeURIComponent(id));
    }
  }
});

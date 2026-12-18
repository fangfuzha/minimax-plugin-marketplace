import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { buildPluginDetailsUrl, childEnvForOpen, openDirectory, openExternal, spawnCommandFor, spawnDirectoryCommandFor } from '../../minimax-plugin-marketplace/miniapp/node/lib/reveal.mjs';
import { api, state } from '../fixtures/marketplace-server.mjs';

test('reveal route and URL building', async () => {
  delete process.env.MCODE_APP_SCHEME;
  state.openedUrls = [];
  state.openerResult = { ok: true };
  const ok = await api('POST', '/api/reveal', { name: 'demo-plugin' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.url, 'minimax-cn://plugin/details?name=demo-plugin');
  assert.deepEqual(state.openedUrls, ['minimax-cn://plugin/details?name=demo-plugin']);

  state.openerResult = { ok: false, reason: 'boom' };
  const failed = await api('POST', '/api/reveal', { name: 'demo-plugin' });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.reason, 'boom');
  state.openerResult = { ok: true };

  const invalid = await api('POST', '/api/reveal', { name: '../evil' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'invalid-name');

  assert.equal(buildPluginDetailsUrl('demo-plugin', { MCODE_APP_SCHEME: 'mini-app' }), 'mini-app://plugin/details?name=demo-plugin');
  assert.equal(buildPluginDetailsUrl('demo-plugin', { MCODE_APP_SCHEME: 'bad scheme' }), 'minimax-cn://plugin/details?name=demo-plugin');
  assert.equal(buildPluginDetailsUrl('demo-plugin', {}), 'minimax-cn://plugin/details?name=demo-plugin');

  const winSpec = spawnCommandFor('minimax-cn://plugin/details?name=a', 'win32');
  assert.equal(winSpec.command, 'rundll32.exe', 'win32 opens URLs without a shell');
  assert.deepEqual(winSpec.args, ['url.dll,FileProtocolHandler', 'minimax-cn://plugin/details?name=a']);
  assert.equal(spawnCommandFor('minimax-cn://plugin/details?name=a', 'darwin').command, 'open');
  assert.equal(spawnCommandFor('minimax-cn://plugin/details?name=a', 'linux').command, 'xdg-open');
  assert.equal(spawnCommandFor('x', 'freebsd'), null);
  assert.deepEqual(spawnDirectoryCommandFor('C:/data/cache', 'win32'), { command: 'explorer.exe', args: ['C:/data/cache'], windowsHide: false });
  assert.deepEqual(spawnDirectoryCommandFor('/tmp/cache', 'darwin'), { command: 'open', args: ['/tmp/cache'], windowsHide: false });
  assert.deepEqual(spawnDirectoryCommandFor('/tmp/cache', 'linux'), { command: 'xdg-open', args: ['/tmp/cache'], windowsHide: false });
  assert.equal(spawnDirectoryCommandFor('/tmp/cache', 'freebsd'), null);

  let captured = null;
  let unrefCalled = false;
  const fakeSpawn = (command, args, options) => {
    captured = { command, args, options };
    const handlers = {};
    return {
      once(event, cb) {
        handlers[event] = cb;
        if (event === 'spawn') setImmediate(() => cb());
        return this;
      },
      unref() {
        unrefCalled = true;
      },
    };
  };
  const spawned = await openExternal('minimax-cn://plugin/details?name=demo-plugin', { platform: 'win32', spawnImpl: fakeSpawn });
  assert.equal(spawned.ok, true);
  assert.equal(captured.command, 'rundll32.exe');
  assert.deepEqual(captured.args, ['url.dll,FileProtocolHandler', 'minimax-cn://plugin/details?name=demo-plugin']);
  assert.equal(unrefCalled, true);
  assert.equal(captured.options.env && Object.keys(captured.options.env).some((key) => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE'), false, 'protocol handler must not inherit ELECTRON_RUN_AS_NODE');
  assert.deepEqual(childEnvForOpen({ ELECTRON_RUN_AS_NODE: '1', electron_run_as_node: '1', PATH: 'C:/Windows' }), { PATH: 'C:/Windows' });

  captured = null;
  unrefCalled = false;
  const openedDir = await openDirectory('C:/data/cache', { platform: 'win32', spawnImpl: fakeSpawn });
  assert.equal(openedDir.ok, true);
  assert.equal(captured.command, 'explorer.exe');
  assert.deepEqual(captured.args, ['C:/data/cache']);
  assert.equal(captured.options.windowsHide, false, 'Explorer window must not be hidden');
  assert.equal(captured.options.env && Object.keys(captured.options.env).some((key) => key.toUpperCase() === 'ELECTRON_RUN_AS_NODE'), false, 'directory opener strips ELECTRON_RUN_AS_NODE');
  assert.equal(unrefCalled, true);

  const serverSource = await readFile(join(state.packageRoot, 'miniapp', 'node', 'server.mjs'), 'utf8');
  const dirOpenerBlock = /const directoryOpener[\s\S]*?;/.exec(serverSource);
  assert.ok(dirOpenerBlock, 'server declares directoryOpener');
  assert.ok(dirOpenerBlock[0].includes('context.openDirectory') && dirOpenerBlock[0].includes('openDirectory'), 'directoryOpener prefers host openDirectory and falls back to local openDirectory');
  assert.equal(dirOpenerBlock[0].includes('openExternal'), false, 'directoryOpener never falls back to host URL openExternal');

  const errorSpawn = () => ({
    once(event, cb) {
      if (event === 'error') setImmediate(() => cb(new Error('spawn failed')));
      return this;
    },
    unref() {},
  });
  const spawnFailed = await openExternal('minimax-cn://x', { platform: 'win32', spawnImpl: errorSpawn });
  assert.deepEqual(spawnFailed, { ok: false, reason: 'spawn failed' });

  // 命令注入回归：URL 中的 shell 元字符必须原样作为单个参数传递，且不经 cmd。
  const hostileUrl = 'minimax-cn://plugin/details?name=x&whoami|echo%20pwned^<b>(c)%PATH%';
  const hostileSpec = spawnCommandFor(hostileUrl, 'win32');
  assert.notEqual(hostileSpec.command.toLowerCase(), 'cmd');
  assert.equal(hostileSpec.command, 'rundll32.exe');
  assert.equal(hostileSpec.args.length, 2);
  assert.equal(hostileSpec.args[1], hostileUrl, 'hostile URL is passed verbatim as one argument');

  const unsupported = await openExternal('minimax-cn://x', { platform: 'freebsd' });
  assert.equal(unsupported.ok, false);
  assert.ok(unsupported.reason.startsWith('unsupported-platform'));
});

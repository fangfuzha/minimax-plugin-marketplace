import { BACKUP_ID_RE, deleteBackup, inspectBackup, listBackups } from '../backups.mjs';
import { MarketplaceError } from '../errors.mjs';
import { decodeSegment, readJsonBody, sendJson } from '../http.mjs';
import { logErrorCode, logEvent } from '../log-service.mjs';
import { rollbackPackage } from '../packages-install.mjs';
import { PLUGIN_NAME_RE } from '../paths.mjs';
import { exact, regex } from '../router.mjs';

export function registerBackupRoutes(router) {
  router.get(exact('/api/backups'), async ({ response, options }) => {
    const backups = await options.coordination.read(() =>
      listBackups({ dataDir: options.dataDir, pluginsDir: options.pluginsDir }),
    );
    sendJson(response, 200, { ok: true, backups });
  });

  router.delete(regex(/^\/api\/backups\/([^/]+)\/([^/]+)$/), async ({ response, options, params }) => {
    const pluginId = decodeSegment(params[1]);
    const backupId = decodeSegment(params[2]);
    if (!PLUGIN_NAME_RE.test(pluginId)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
    if (!BACKUP_ID_RE.test(backupId)) throw new MarketplaceError('invalid-request', '备份标识非法', 400);
    await options.coordination.write(async () => {
      const record = await inspectBackup({
        dataDir: options.dataDir,
        pluginsDir: options.pluginsDir,
        pluginId,
        backupId,
      });
      if (!record || !record.managed) throw new MarketplaceError('backup-not-found', '备份不存在', 404);
      if (record.protected) {
        throw new MarketplaceError('backup-protected', '该备份正在保护一次未完成的操作，暂不可删除', 409);
      }
      await deleteBackup({ dataDir: options.dataDir, pluginId, backupId });
    });
    await logEvent(options.logs, 'info', 'plugin', 'plugin backup deleted', { name: pluginId, backupId });
    sendJson(response, 200, { ok: true });
  });

  router.post(exact('/api/rollback'), async ({ request, response, options }) => {
    let name = null;
    let backupId = null;
    try {
      const body = await readJsonBody(request);
      if (typeof body.name === 'string') name = body.name;
      if (typeof body.backupId === 'string') backupId = body.backupId;
      if (typeof body.name !== 'string' || !body.name) throw new MarketplaceError('invalid-request', '缺少 name', 400);
      if (!PLUGIN_NAME_RE.test(body.name)) throw new MarketplaceError('invalid-name', '插件名非法', 400);
      if (typeof body.backupId !== 'string' || !body.backupId) {
        throw new MarketplaceError('invalid-request', '缺少 backupId', 400);
      }
      const result = await options.coordination.write(async () => {
        const restored = await rollbackPackage({
          dataDir: options.dataDir,
          pluginsDir: options.pluginsDir,
          name: body.name,
          backupId: body.backupId,
          settings: options.settingsStore,
        });
        options.coordination.changed(options.pluginsDir, body.name);
        return restored;
      });
      await logEvent(options.logs, 'info', 'plugin', 'plugin rolled back', {
        name,
        backupId,
        restoredVersion: result.restoredVersion ?? null,
      });
      sendJson(response, 200, result);
    } catch (err) {
      await logEvent(options.logs, 'warn', 'plugin', 'plugin rollback failed', {
        name,
        backupId,
        code: logErrorCode(err),
      });
      throw err;
    }
  });
}

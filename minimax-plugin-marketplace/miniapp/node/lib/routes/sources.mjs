import { decodeSegment, readJsonBody, sendJson } from '../http.mjs';
import { logErrorCode, logEvent, sanitizeUrlForLog } from '../log-service.mjs';
import { exact, regex } from '../router.mjs';

export function registerSourceRoutes(router) {
  router.get(exact('/api/sources'), async ({ response, options }) => {
    const conflicts = typeof options.store.conflictReport === 'function' ? await options.store.conflictReport() : [];
    sendJson(response, 200, { ok: true, sources: options.store.list(), conflicts });
  });

  router.post(exact('/api/sources'), async ({ request, response, options }) => {
    let urlForLog = '';
    try {
      const body = await readJsonBody(request);
      urlForLog = sanitizeUrlForLog(body?.url);
      const source = await options.store.add(body.url);
      options.coordination.invalidateSource();
      await logEvent(options.logs, source?.error ? 'warn' : 'info', 'source', 'source added', {
        sourceId: source?.id ?? null,
        kind: source?.kind ?? null,
        url: sanitizeUrlForLog(source?.url ?? urlForLog),
        enabled: source?.enabled !== false,
        entryCount: typeof source?.entryCount === 'number' ? source.entryCount : 0,
        errorCode: source?.errorCode ?? null,
      });
      sendJson(response, 200, { ok: true, source });
    } catch (err) {
      await logEvent(options.logs, 'warn', 'source', 'source add failed', {
        url: urlForLog,
        code: logErrorCode(err),
      });
      throw err;
    }
  });

  router.post(exact('/api/sources/refresh'), async ({ response, options }) => {
    const rawList = typeof options.store.rawList === 'function' ? options.store.rawList() : options.store.list();
    const targets = rawList.filter((source) => source && source.enabled !== false);
    const errors = [];
    let refreshed = 0;
    for (const source of targets) {
      try {
        const result = await options.store.refresh(source.id);
        const status = result ?? options.store.get?.(source.id) ?? null;
        if (status?.error) {
          errors.push({
            sourceId: source.id,
            name: status.name ?? source.name ?? source.id,
            code: status.errorCode ?? 'refresh-failed',
            message: String(status.error),
          });
        } else {
          refreshed += 1;
        }
      } catch (err) {
        errors.push({
          sourceId: source.id,
          name: source.name ?? source.id,
          code: logErrorCode(err) ?? 'refresh-failed',
          message: err?.message ? String(err.message) : String(err),
        });
      }
    }
    const failed = errors.length;
    options.coordination.invalidateSource();
    await logEvent(options.logs, failed > 0 ? 'warn' : 'info', 'source', 'sources refreshed all', {
      refreshed,
      failed,
    });
    const conflicts = typeof options.store.conflictReport === 'function' ? await options.store.conflictReport() : [];
    sendJson(response, 200, { ok: true, refreshed, failed, errors, sources: options.store.list(), conflicts });
  });

  router.delete(regex(/^\/api\/sources\/([^/]+)$/), async ({ response, options, params }) => {
    const id = decodeSegment(params[1]);
    try {
      const result = await options.store.remove(id);
      options.coordination.invalidateSource();
      await logEvent(options.logs, 'info', 'source', 'source removed', { sourceId: result.id });
      sendJson(response, 200, { ok: true, id: result.id });
    } catch (err) {
      await logEvent(options.logs, 'warn', 'source', 'source remove failed', { sourceId: id, code: logErrorCode(err) });
      throw err;
    }
  });

  router.post(regex(/^\/api\/sources\/([^/]+)\/(refresh|enable)$/), async ({ request, response, options, params }) => {
    const id = decodeSegment(params[1]);
    const action = params[2];
    if (action === 'refresh') {
      try {
        const source = await options.store.refresh(id);
        options.coordination.invalidateSource();
        await logEvent(options.logs, source?.error ? 'warn' : 'info', 'source', 'source refreshed', {
          sourceId: source?.id ?? id,
          kind: source?.kind ?? null,
          enabled: source?.enabled !== false,
          entryCount: typeof source?.entryCount === 'number' ? source.entryCount : 0,
          errorCode: source?.errorCode ?? null,
        });
        sendJson(response, 200, { ok: true, source });
      } catch (err) {
        await logEvent(options.logs, 'warn', 'source', 'source refresh failed', { sourceId: id, code: logErrorCode(err) });
        throw err;
      }
      return;
    }
    try {
      const body = await readJsonBody(request);
      const source = await options.store.setEnabled(id, body.enabled);
      options.coordination.invalidateSource();
      await logEvent(options.logs, 'info', 'source', source?.enabled ? 'source enabled' : 'source disabled', {
        sourceId: source?.id ?? id,
        enabled: source?.enabled === true,
      });
      sendJson(response, 200, { ok: true, source });
    } catch (err) {
      await logEvent(options.logs, 'warn', 'source', 'source toggle failed', { sourceId: id, code: logErrorCode(err) });
      throw err;
    }
  });
}

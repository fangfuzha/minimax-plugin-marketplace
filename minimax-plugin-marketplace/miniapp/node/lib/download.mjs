import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MarketplaceError } from './errors.mjs';
import { buildFetchPlans, safeFetch, shouldFallbackFromProxy } from './net.mjs';
import { ZIP_LIMITS } from './zip.mjs';

const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_DOWNLOAD_BYTES = ZIP_LIMITS.maxArchiveBytes;
export const SHA256_RE = /^[0-9a-f]{64}$/;

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export async function downloadArchive(
  url,
  destPath,
  { expectedSha256 = null, maxBytes = MAX_DOWNLOAD_BYTES, timeoutMs = DOWNLOAD_TIMEOUT_MS, signal = null, settings = null } = {},
) {
  if (typeof url !== 'string') throw new MarketplaceError('unsupported-url-scheme', '下载地址必须是字符串', 400);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new MarketplaceError('unsupported-url-scheme', '下载地址不是合法 URL', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MarketplaceError('unsupported-url-scheme', '仅支持 http/https 下载地址，拒绝 ' + parsed.protocol, 400);
  }
  if (expectedSha256 !== null && !SHA256_RE.test(expectedSha256)) {
    throw new MarketplaceError('sha256-mismatch', '期望的 SHA-256 格式非法', 400);
  }
  await mkdir(dirname(destPath), { recursive: true });

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const tmpPath = destPath + '.part-' + process.pid + '-' + randomUUID();
  let handle = null;

  try {
    const plans = buildFetchPlans(url, {
      headers: { 'user-agent': 'minimax-plugin-marketplace/1.0', accept: 'application/zip, application/octet-stream, */*;q=0.1' },
      settings,
    });
    let response = null;
    for (let index = 0; index < plans.length; index += 1) {
      const plan = plans[index];
      const hasFallback = index < plans.length - 1;
      let attempt;
      try {
        // 手动跟随重定向并逐跳校验，拒绝私网/环回目标（SSRF）。
        attempt = await safeFetch(plan.url, {
          signal: controller.signal,
          headers: plan.headers,
        }, { code: 'download-failed' });
      } catch (err) {
        if (plan.viaProxy && hasFallback && !timedOut && !signal?.aborted) continue;
        if (timedOut) throw new MarketplaceError('download-timeout', '下载超时（' + timeoutMs + 'ms）: ' + url, 502);
        if (signal?.aborted) throw new MarketplaceError('download-cancelled', '下载已取消', 502);
        throw new MarketplaceError('download-failed', '下载请求失败: ' + (err?.message ?? err), 502);
      }
      if (!attempt.ok) {
        await attempt.body?.cancel?.().catch(() => {});
        if (plan.viaProxy && hasFallback && shouldFallbackFromProxy(attempt.status)) continue;
        throw new MarketplaceError('download-failed', '下载失败 HTTP ' + attempt.status + ': ' + url, 502);
      }
      response = attempt;
      break;
    }
    if (!response) throw new MarketplaceError('download-failed', '下载请求失败: ' + url, 502);
    if (response.url) {
      let finalUrl = null;
      try {
        finalUrl = new URL(response.url);
      } catch {
        finalUrl = null;
      }
      if (finalUrl && finalUrl.protocol !== 'http:' && finalUrl.protocol !== 'https:') {
        await response.body?.cancel?.().catch(() => {});
        throw new MarketplaceError('unsupported-url-scheme', '下载重定向到不支持的协议: ' + finalUrl.protocol, 400);
      }
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      throw new MarketplaceError('download-too-large', '下载大小 ' + contentLength + ' 字节超过上限 ' + maxBytes, 400);
    }
    const hash = createHash('sha256');
    let size = 0;
    handle = await open(tmpPath, 'wx');
    if (response.body) {
      try {
        for await (const chunk of response.body) {
          const buf = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
          size += buf.length;
          if (size > maxBytes) throw new MarketplaceError('download-too-large', '下载大小超过上限 ' + maxBytes + ' 字节', 400);
          hash.update(buf);
          await handle.write(buf);
        }
      } catch (err) {
        if (err instanceof MarketplaceError) throw err;
        if (timedOut) throw new MarketplaceError('download-timeout', '下载超时（' + timeoutMs + 'ms）: ' + url, 502);
        if (signal?.aborted) throw new MarketplaceError('download-cancelled', '下载已取消', 502);
        throw new MarketplaceError('download-failed', '读取下载内容失败: ' + (err?.message ?? err), 502);
      }
    }
    await handle.close();
    handle = null;
    const actualSha = hash.digest('hex');
    if (expectedSha256 !== null && actualSha !== expectedSha256) {
      throw new MarketplaceError('sha256-mismatch', 'SHA-256 不匹配：期望 ' + expectedSha256 + '，实际 ' + actualSha, 502, {
        expectedSha256,
        actualSha256: actualSha,
      });
    }
    try {
      await rename(tmpPath, destPath);
    } catch {
      await rm(destPath, { force: true });
      await rename(tmpPath, destPath);
    }
    return { sha256: actualSha, size, path: destPath };
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

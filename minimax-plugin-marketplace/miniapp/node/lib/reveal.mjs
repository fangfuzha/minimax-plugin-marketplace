import { spawn as nodeSpawn } from 'node:child_process';

export function buildPluginDetailsUrl(name, env = process.env) {
  const rawScheme = typeof env.MCODE_APP_SCHEME === 'string' ? env.MCODE_APP_SCHEME.trim() : '';
  const scheme = /^[a-z][a-z0-9+.-]*$/i.test(rawScheme) ? rawScheme : 'minimax-cn';
  return `${scheme}://plugin/details?name=${encodeURIComponent(name)}`;
}

export function spawnCommandFor(url, platform = process.platform) {
  // 不能经 cmd /c start：URL 中的 & | < > ^ % ( ) 会被 cmd 当作命令语法执行（命令注入）。
  // rundll32 + FileProtocolHandler 直接交给 ShellExecute，URL 原样作为单个参数传递，不经任何 shell。
  if (platform === 'win32') return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], windowsHide: true };
  if (platform === 'darwin') return { command: 'open', args: [url], windowsHide: false };
  if (platform === 'linux') return { command: 'xdg-open', args: [url], windowsHide: false };
  return null;
}

export function spawnDirectoryCommandFor(dirPath, platform = process.platform) {
  // explorer.exe is a GUI-subsystem binary, so windowsHide:false shows no console yet lets Explorer open the folder;
  // windowsHide:true can suppress the Explorer window itself.
  if (platform === 'win32') return { command: 'explorer.exe', args: [dirPath], windowsHide: false };
  if (platform === 'darwin') return { command: 'open', args: [dirPath], windowsHide: false };
  if (platform === 'linux') return { command: 'xdg-open', args: [dirPath], windowsHide: false };
  return null;
}

/**
 * Mini App runners are started with ELECTRON_RUN_AS_NODE=1. Spawning the OS protocol handler with
 * that variable still set makes the registered MiniMax Code executable boot as plain Node instead
 * of the desktop app, so the deep link is silently dropped. Strip it from the child environment.
 */
export function childEnvForOpen(env = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') continue;
    clean[key] = value;
  }
  return clean;
}

export function openExternal(url, { platform = process.platform, spawnImpl = nodeSpawn } = {}) {
  return spawnDetached(spawnCommandFor(url, platform), { platform, spawnImpl });
}

export function openDirectory(dirPath, { platform = process.platform, spawnImpl = nodeSpawn } = {}) {
  return spawnDetached(spawnDirectoryCommandFor(dirPath, platform), { platform, spawnImpl });
}

function spawnDetached(spec, { platform = process.platform, spawnImpl = nodeSpawn } = {}) {
  return new Promise((resolve) => {
    if (!spec) {
      resolve({ ok: false, reason: `unsupported-platform: ${platform}` });
      return;
    }
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawnImpl(spec.command, spec.args, { detached: true, stdio: 'ignore', windowsHide: spec.windowsHide, env: childEnvForOpen(process.env) });
    } catch (err) {
      finish({ ok: false, reason: err?.message ?? String(err) });
      return;
    }
    if (!child || typeof child.once !== 'function') {
      finish({ ok: false, reason: 'spawn-failed' });
      return;
    }
    child.once('error', (err) => finish({ ok: false, reason: err?.message ?? String(err) }));
    child.once('spawn', () => {
      try { child.unref?.(); } catch { /* ignore */ }
      finish({ ok: true });
    });
  });
}

import { MarketplaceError } from './errors.mjs';

export function exact(path) {
  return (pathname) => (pathname === path ? [] : null);
}

export function regex(pattern) {
  return (pathname) => {
    const match = pattern.exec(pathname);
    return match ? Array.from(match) : null;
  };
}

export function createRouter() {
  const entries = [];
  const add = (method, matcher, handler) => {
    entries.push({ method, matcher, handler });
  };
  return {
    get(matcher, handler) {
      add('GET', matcher, handler);
    },
    post(matcher, handler) {
      add('POST', matcher, handler);
    },
    delete(matcher, handler) {
      add('DELETE', matcher, handler);
    },
    async dispatch({ request, response, url, options }) {
      for (const entry of entries) {
        if (entry.method !== request.method) continue;
        const params = entry.matcher(url.pathname);
        if (!params) continue;
        return entry.handler({ request, response, url, options, params });
      }
      throw new MarketplaceError('not-found', '接口不存在: ' + request.method + ' ' + url.pathname, 404);
    },
  };
}

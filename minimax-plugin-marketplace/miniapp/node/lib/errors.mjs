export class MarketplaceError extends Error {
  constructor(code, message, status = 400, extra = undefined) {
    super(message);
    this.name = 'MarketplaceError';
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

export function errorPayload(err) {
  if (err instanceof MarketplaceError) {
    return {
      status: err.status,
      body: {
        ok: false,
        error: { code: err.code, message: err.message, ...(err.extra ?? {}) },
      },
    };
  }
  return {
    status: 500,
    body: { ok: false, error: { code: 'internal-error', message: '服务器内部错误' } },
  };
}

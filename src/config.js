const env = process.env;

export const config = {
  port: +(env.PORT || 8080),
  dbPath: env.DB_PATH || './data/app.db',
  publicUrl: (env.PUBLIC_URL || 'http://localhost:8080').replace(/\/$/, ''),
  cookieSecure: env.COOKIE_SECURE !== '0',
  trustProxy: env.TRUST_PROXY === '1',
  searchTimeoutMs: +(env.SEARCH_TIMEOUT_MS || 7000),
  zarinpal: {
    merchant: env.ZARINPAL_MERCHANT || '',
    sandbox: env.ZARINPAL_SANDBOX === '1',
  },
};

const normalizePem = (value = '') => value.replace(/\\n/g, '\n').trim();

export function databaseConfig({ multipleStatements = false, pool = false } = {}) {
  const sslMode = String(process.env.DB_SSL_MODE || '').toLowerCase();
  const ca = normalizePem(process.env.DB_SSL_CA || '');
  const sslEnabled = ['required', 'verify-ca', 'verify-identity'].includes(sslMode);

  return {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'herencia_tradicion',
    charset: 'utf8mb4',
    decimalNumbers: true,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    multipleStatements,
    ...(pool ? {
      waitForConnections: true,
      connectionLimit: Number(process.env.DB_POOL_SIZE || 5),
      queueLimit: 0
    } : {}),
    ...(sslEnabled ? {
      ssl: {
        // Aiven usa ssl-mode=REQUIRED. Si se proporciona el CA, también se
        // valida la identidad del servidor.
        rejectUnauthorized: Boolean(ca),
        ...(ca ? { ca } : {})
      }
    } : {})
  };
}

import mysql from 'mysql2/promise';

export const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'herencia_tradicion',
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_POOL_SIZE || 10),
  queueLimit: 0,
  charset: 'utf8mb4',
  decimalNumbers: true
});

export async function rows(sql, params = [], connection = pool) {
  const [result] = await connection.execute(sql, params);
  return result;
}

export async function row(sql, params = [], connection = pool) {
  const result = await rows(sql, params, connection);
  return result[0] || null;
}

export async function execute(sql, params = [], connection = pool) {
  const [result] = await connection.execute(sql, params);
  return result;
}

export async function transaction(work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function checkDatabase() {
  await row('SELECT 1 AS ok');
  return true;
}

import mysql from 'mysql2/promise';
import { databaseConfig } from './database-config.js';

export const pool = mysql.createPool(databaseConfig({ pool: true }));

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

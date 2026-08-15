import 'dotenv/config';
import mysql from 'mysql2/promise';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { databaseConfig } from './database-config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sqlPath = path.resolve(here, '../../base_de_datos/herencia_y_tradicion_mysql.sql');
const updatePath = path.resolve(here, '../../base_de_datos/actualizacion_15_08_2026.sql');
const databaseName = process.env.DB_NAME || 'herencia_tradicion';

if (!/^[a-zA-Z0-9_]+$/.test(databaseName)) throw new Error('DB_NAME contiene caracteres no permitidos.');

const prepareForDatabase = (sql) => sql
  .replace(/CREATE DATABASE IF NOT EXISTS[\s\S]*?;/i, '')
  .replace(/USE\s+herencia_tradicion\s*;/gi, `USE \`${databaseName}\`;`);

const [schemaSql, updateSql] = await Promise.all([
  fs.readFile(sqlPath, 'utf8'),
  fs.readFile(updatePath, 'utf8')
]);
const sql = `${prepareForDatabase(schemaSql)}\n${prepareForDatabase(updateSql)}`;
const connection = await mysql.createConnection(databaseConfig({ multipleStatements: true }));

try {
  await connection.query(sql);
  console.log(`Base MySQL ${databaseName} inicializada correctamente.`);
} finally {
  await connection.end();
}

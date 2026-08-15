import { pool } from '../config/db.js';

export async function listCategories(req, res, next) {
  try {
    const [rows] = await pool.query(
      `SELECT id, name, slug, description
       FROM categories
       ORDER BY name ASC`
    );

    res.json({ ok: true, data: rows });
  } catch (error) {
    next(error);
  }
}

import { pool } from '../config/db.js';

export async function listReviews(req, res, next) {
  try {
    const [rows] = await pool.query(
      `SELECT id, customer_name, rating, comment, created_at
       FROM reviews
       WHERE is_visible = 1
       ORDER BY created_at DESC
       LIMIT 12`
    );

    res.json({ ok: true, data: rows });
  } catch (error) {
    next(error);
  }
}

import { pool } from '../config/db.js';

function normalizeProduct(row) {
  let images = [];

  if (Array.isArray(row.images)) {
    images = row.images;
  } else if (Buffer.isBuffer(row.images)) {
    images = JSON.parse(row.images.toString('utf8'));
  } else if (typeof row.images === 'string' && row.images.trim()) {
    images = JSON.parse(row.images);
  }

  return {
    ...row,
    price: Number(row.price),
    stock: Number(row.stock),
    images: images
      .filter((image) => image?.id)
      .sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder))
  };
}

export async function listProducts(req, res, next) {
  try {
    const {
      search = '',
      sort = 'title_asc',
      category = '',
      page = '1',
      limit = '8'
    } = req.query;

    const safePage = Math.max(Number.parseInt(page, 10) || 1, 1);
    const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 8, 1), 50);
    const offset = (safePage - 1) * safeLimit;

    const orderMap = {
      price_asc: 'p.price ASC',
      price_desc: 'p.price DESC',
      title_asc: 'p.name ASC',
      title_desc: 'p.name DESC',
      newest: 'p.created_at DESC'
    };
    const orderBy = orderMap[sort] ?? orderMap.title_asc;

    const filters = ['p.is_active = 1'];
    const params = [];

    if (search.trim()) {
      filters.push('(p.name LIKE ? OR p.description LIKE ? OR p.sku LIKE ?)');
      const term = `%${search.trim()}%`;
      params.push(term, term, term);
    }

    if (category.trim()) {
      filters.push('c.slug = ?');
      params.push(category.trim());
    }

    const where = filters.join(' AND ');

    const [countRows] = await pool.query(
      `SELECT COUNT(*) AS total
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE ${where}`,
      params
    );

    const [rows] = await pool.query(
      `SELECT
         p.id,
         p.sku,
         p.name,
         p.slug,
         p.short_description,
         p.description,
         p.price,
         p.stock,
         p.is_featured,
         p.craftsmanship_days,
         c.id AS category_id,
         c.name AS category_name,
         c.slug AS category_slug,
         CASE
           WHEN COUNT(pi.id) = 0 THEN JSON_ARRAY()
           ELSE JSON_ARRAYAGG(
             JSON_OBJECT(
               'id', pi.id,
               'url', pi.image_url,
               'alt', pi.alt_text,
               'sortOrder', pi.sort_order
             )
           )
         END AS images
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_images pi ON pi.product_id = p.id
       WHERE ${where}
       GROUP BY p.id
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
      [...params, safeLimit, offset]
    );

    const total = Number(countRows[0].total);

    res.json({
      ok: true,
      data: rows.map(normalizeProduct),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.max(Math.ceil(total / safeLimit), 1)
      }
    });
  } catch (error) {
    next(error);
  }
}

export async function getProductById(req, res, next) {
  try {
    const productId = Number.parseInt(req.params.id, 10);

    if (!Number.isInteger(productId)) {
      return res.status(400).json({ ok: false, message: 'El id del producto no es válido.' });
    }

    const [rows] = await pool.query(
      `SELECT
         p.id,
         p.sku,
         p.name,
         p.slug,
         p.short_description,
         p.description,
         p.price,
         p.stock,
         p.is_featured,
         p.craftsmanship_days,
         c.id AS category_id,
         c.name AS category_name,
         c.slug AS category_slug,
         CASE
           WHEN COUNT(pi.id) = 0 THEN JSON_ARRAY()
           ELSE JSON_ARRAYAGG(
             JSON_OBJECT(
               'id', pi.id,
               'url', pi.image_url,
               'alt', pi.alt_text,
               'sortOrder', pi.sort_order
             )
           )
         END AS images
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_images pi ON pi.product_id = p.id
       WHERE p.id = ? AND p.is_active = 1
       GROUP BY p.id`,
      [productId]
    );

    if (!rows.length) {
      return res.status(404).json({ ok: false, message: 'Producto no encontrado.' });
    }

    res.json({ ok: true, data: normalizeProduct(rows[0]) });
  } catch (error) {
    next(error);
  }
}

import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import sharp from 'sharp';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { WebhookSignatureValidator, InvalidWebhookSignatureError } from 'mercadopago';
import { checkDatabase, execute, pool, row, rows, transaction } from './db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const uploadsDir = process.env.VERCEL ? path.join('/tmp', 'herencia-y-tradicion-uploads') : path.join(root, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (_req, _file, callback) => callback(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tmp`)
});
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const videoTypes = new Set(['video/mp4', 'video/webm']);
const imageUpload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => callback(null, imageTypes.has(file.mimetype))
});
const mediaUpload = multer({
  storage,
  limits: { fileSize: 80 * 1024 * 1024, files: 20 },
  fileFilter: (_req, file, callback) => callback(null, imageTypes.has(file.mimetype) || videoTypes.has(file.mimetype))
});

const persistUploadedMedia = async (file) => {
  const base = path.parse(file.filename).name;
  if (imageTypes.has(file.mimetype)) {
    const outputName = `${base}.webp`;
    const outputPath = path.join(uploadsDir, outputName);
    await sharp(file.path)
      .rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 84, effort: 5 })
      .toFile(outputPath);
    await fs.promises.unlink(file.path);
    const metadata = await sharp(outputPath).metadata();
    return { url: `/uploads/${outputName}`, type: 'image', mime_type: 'image/webp', width: metadata.width || null, height: metadata.height || null };
  }
  const extension = file.mimetype === 'video/webm' ? '.webm' : '.mp4';
  const outputName = `${base}${extension}`;
  await fs.promises.rename(file.path, path.join(uploadsDir, outputName));
  return { url: `/uploads/${outputName}`, type: 'video', mime_type: file.mimetype };
};

const removeTemporaryUploads = async (files = []) => Promise.all(files.map(file => fs.promises.rm(file.path, { force: true }).catch(() => {})));

const app = express();
const PORT = Number(process.env.PORT || 4000);
const JWT_SECRET = process.env.JWT_SECRET || 'cambia-esta-clave-en-produccion';
const allowedOrigins = (process.env.APP_URL || 'http://localhost:5173')
  .split(',')
  .map(origin => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);

app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' }, contentSecurityPolicy: false }));
app.use(cors({
  origin: process.env.NODE_ENV !== 'production'
    ? true
    : (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin.replace(/\/$/, ''))),
  credentials: true
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(uploadsDir));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 25, standardHeaders: 'draft-8' }));

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const validate = (schema) => (req, res, next) => {
  const output = schema.safeParse(req.body);
  if (!output.success) return res.status(400).json({
    error: 'Revisa los campos enviados.',
    details: output.error.issues.map(issue => ({ field: issue.path.join('.'), message: issue.message }))
  });
  req.body = output.data;
  next();
};
const tokenFor = (user) => jwt.sign({ id: user.id, role: user.role, email: user.email }, JWT_SECRET, { expiresIn: '8h', issuer: 'herencia-y-tradicion' });
const auth = (req, res, next) => {
  const value = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!value) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  try { req.user = jwt.verify(value, JWT_SECRET, { issuer: 'herencia-y-tradicion' }); next(); }
  catch { res.status(401).json({ error: 'Tu sesión venció o no es válida.' }); }
};
const optionalAuth = (req, _res, next) => {
  try {
    const value = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (value) req.user = jwt.verify(value, JWT_SECRET, { issuer: 'herencia-y-tradicion' });
  } catch {}
  next();
};
const permit = (...roles) => [auth, (req, res, next) => roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'No tienes permiso para realizar esta acción.' })];
const jsonValue = (value, fallback = []) => {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
};
const parseProduct = async (product, connection = pool) => ({
  ...product,
  features: jsonValue(product.features),
  tags: jsonValue(product.tags),
  ...await (async () => {
    const media = await rows('SELECT id,url,media_type AS type,sort_order,is_primary FROM product_images WHERE product_id=? ORDER BY is_primary DESC, sort_order, id', [product.id], connection);
    return { media, images: media.filter(item => item.type === 'image').map(item => item.url), videos: media.filter(item => item.type === 'video').map(item => item.url) };
  })(),
  price: Number(product.price),
  sale_price: product.sale_price == null ? null : Number(product.sale_price)
});
const parseProducts = (products, connection = pool) => Promise.all(products.map((product) => parseProduct(product, connection)));
const audit = (req, action, entity, id, details = {}) => execute(
  'INSERT INTO audit_logs(user_id,action,entity,entity_id,ip,details) VALUES(?,?,?,?,?,?)',
  [req.user?.id || null, action, entity, String(id || ''), req.ip, JSON.stringify(details)]
);

app.get('/api/health', asyncRoute(async (_req, res) => {
  await checkDatabase();
  res.json({ status: 'ok', service: 'Herencia y Tradición API', database: 'MySQL' });
}));
app.get('/api/settings', asyncRoute(async (_req, res) => {
  const settings = await rows('SELECT `key`, value FROM site_settings');
  res.json(Object.fromEntries(settings.map((item) => [item.key, item.value])));
}));
app.get('/api/categories', asyncRoute(async (_req, res) => res.json(await rows('SELECT * FROM categories WHERE active=1 ORDER BY name'))));
app.get('/api/products', asyncRoute(async (req, res) => {
  const where = ['p.active=1'];
  const params = [];
  if (req.query.category) { where.push('c.slug=?'); params.push(req.query.category); }
  if (req.query.search) {
    where.push('(p.name LIKE ? OR p.description LIKE ? OR p.sku LIKE ?)');
    const query = `%${String(req.query.search).slice(0, 80)}%`;
    params.push(query, query, query);
  }
  if (req.query.featured === '1') where.push('p.featured=1');
  if (req.query.sale === '1') where.push('p.sale_price IS NOT NULL');
  if (req.query.min) { where.push('COALESCE(p.sale_price,p.price)>=?'); params.push(Number(req.query.min)); }
  if (req.query.max) { where.push('COALESCE(p.sale_price,p.price)<=?'); params.push(Number(req.query.max)); }
  const order = {
    price_asc: 'COALESCE(p.sale_price,p.price) ASC',
    price_desc: 'COALESCE(p.sale_price,p.price) DESC',
    popular: 'p.bestseller DESC,p.created_at DESC',
    newest: 'p.created_at DESC'
  }[req.query.sort] || 'p.featured DESC,p.created_at DESC';
  const products = await rows(`SELECT p.*,c.name category_name,c.slug category_slug,
    (SELECT ROUND(AVG(r.rating),1) FROM reviews r WHERE r.product_id=p.id AND r.approved=1) rating_average,
    (SELECT COUNT(*) FROM reviews r WHERE r.product_id=p.id AND r.approved=1) review_count,
    (SELECT COALESCE(SUM(oi.quantity),0) FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.product_id=p.id AND o.payment_status='approved') sold_count
    FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 100`, params);
  res.json(await parseProducts(products));
}));
app.get('/api/products/:slug', asyncRoute(async (req, res) => {
  const productRow = await row(`SELECT p.*,c.name category_name,c.slug category_slug,
    (SELECT ROUND(AVG(r.rating),1) FROM reviews r WHERE r.product_id=p.id AND r.approved=1) rating_average,
    (SELECT COUNT(*) FROM reviews r WHERE r.product_id=p.id AND r.approved=1) review_count,
    (SELECT COALESCE(SUM(oi.quantity),0) FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.product_id=p.id AND o.payment_status='approved') sold_count
    FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE (p.slug=? OR p.id=?) AND p.active=1`, [req.params.slug, req.params.slug]);
  if (!productRow) return res.status(404).json({ error: 'Producto no encontrado.' });
  const product = await parseProduct(productRow);
  product.reviews = await rows('SELECT r.rating,r.comment,r.photo_url,r.created_at,u.first_name FROM reviews r LEFT JOIN users u ON u.id=r.user_id WHERE r.product_id=? AND r.approved=1 ORDER BY r.created_at DESC', [product.id]);
  const related = await rows('SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.category_id=? AND p.id<>? AND p.active=1 LIMIT 4', [product.category_id, product.id]);
  product.related = await parseProducts(related);
  res.json(product);
}));
app.get('/api/reviews', asyncRoute(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 20);
  const reviews = await rows(`SELECT r.id,r.rating,r.comment,r.photo_url,r.created_at,u.first_name,p.name product_name,p.slug product_slug
    FROM reviews r LEFT JOIN users u ON u.id=r.user_id JOIN products p ON p.id=r.product_id
    WHERE r.approved=1 ORDER BY r.created_at DESC LIMIT ${limit}`);
  res.json(reviews);
}));

const registerSchema = z.object({ first_name: z.string().min(2).max(60), last_name: z.string().max(80).default(''), email: z.email(), phone: z.string().max(20).optional().default(''), password: z.string().min(8).max(72) });
app.post('/api/auth/register', validate(registerSchema), asyncRoute(async (req, res) => {
  if (await row('SELECT id FROM users WHERE email=?', [req.body.email])) return res.status(409).json({ error: 'Ese correo ya está registrado.' });
  const result = await execute('INSERT INTO users(first_name,last_name,email,phone,password_hash,role_id) VALUES(?,?,?,?,?,4)', [req.body.first_name, req.body.last_name, req.body.email, req.body.phone, bcrypt.hashSync(req.body.password, 12)]);
  const user = { id: result.insertId, email: req.body.email, first_name: req.body.first_name, last_name: req.body.last_name, role: 'customer' };
  res.status(201).json({ token: tokenFor(user), user });
}));
app.post('/api/auth/login', validate(z.object({ email: z.email(), password: z.string().min(1) })), asyncRoute(async (req, res) => {
  const found = await row('SELECT u.*,r.name role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.email=?', [req.body.email]);
  if (!found || !found.active || !bcrypt.compareSync(req.body.password, found.password_hash)) return res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
  const user = { id: found.id, email: found.email, first_name: found.first_name, last_name: found.last_name, role: found.role };
  res.json({ token: tokenFor(user), user });
}));
app.get('/api/auth/me', auth, asyncRoute(async (req, res) => res.json(await row('SELECT u.id,u.first_name,u.last_name,u.email,u.phone,r.name role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?', [req.user.id]))));

app.get('/api/wishlist', auth, asyncRoute(async (req, res) => {
  const products = await rows('SELECT p.*,c.name category_name FROM wishlists w JOIN products p ON p.id=w.product_id LEFT JOIN categories c ON c.id=p.category_id WHERE w.user_id=?', [req.user.id]);
  res.json(await parseProducts(products));
}));
app.post('/api/wishlist/:id', auth, asyncRoute(async (req, res) => {
  await execute('INSERT IGNORE INTO wishlists(user_id,product_id) VALUES(?,?)', [req.user.id, req.params.id]);
  res.status(201).json({ ok: true });
}));
app.delete('/api/wishlist/:id', auth, asyncRoute(async (req, res) => {
  await execute('DELETE FROM wishlists WHERE user_id=? AND product_id=?', [req.user.id, req.params.id]);
  res.json({ ok: true });
}));
app.post('/api/reviews/upload', auth, imageUpload.single('image'), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Selecciona una imagen JPG, PNG, HEIC o WebP.' });
  const media = await persistUploadedMedia(req.file);
  res.status(201).json({ url: media.url, ...media });
}));
app.post('/api/products/:id/reviews', auth, validate(z.object({ rating: z.number().int().min(1).max(5), comment: z.string().min(8).max(800), photo_url: z.string().max(500).optional().default('') })), asyncRoute(async (req, res) => {
  await execute('INSERT INTO reviews(user_id,product_id,rating,comment,photo_url) VALUES(?,?,?,?,?)', [req.user.id, req.params.id, req.body.rating, req.body.comment, req.body.photo_url || null]);
  res.status(201).json({ message: 'Tu reseña será visible después de revisarla.' });
}));

app.post('/api/coupons/validate', validate(z.object({ code: z.string().min(2), subtotal: z.number().positive() })), asyncRoute(async (req, res) => {
  const coupon = await row("SELECT * FROM coupons WHERE code=? AND active=1 AND (starts_at IS NULL OR starts_at<=CURRENT_TIMESTAMP) AND (ends_at IS NULL OR ends_at>=CURRENT_TIMESTAMP) AND (usage_limit IS NULL OR used_count<usage_limit)", [req.body.code]);
  if (!coupon) return res.status(404).json({ error: 'Cupón no válido o vencido.' });
  const discount = coupon.type === 'percent' ? req.body.subtotal * coupon.value / 100 : Math.min(req.body.subtotal, coupon.value);
  res.json({ code: coupon.code, discount: Number(discount.toFixed(2)), type: coupon.type, value: coupon.value });
}));
app.get('/api/shipping', asyncRoute(async (_req, res) => res.json(await rows('SELECT * FROM shipping_methods WHERE active=1 ORDER BY cost'))));

const requiredOrderText = (minimum, maximum = 160) => z.preprocess(
  value => String(value ?? '').trim(),
  z.string().min(minimum, 'Este campo es obligatorio.').max(maximum, `Máximo ${maximum} caracteres.`)
);
const optionalOrderText = (maximum = 300) => z.preprocess(
  value => String(value ?? '').trim(),
  z.string().max(maximum, `Máximo ${maximum} caracteres.`)
);
const orderSchema = z.object({
  customer: z.object({
    name: requiredOrderText(3, 160),
    email: z.preprocess(value => String(value ?? '').trim().toLowerCase(), z.email('Escribe un correo válido.')),
    phone: requiredOrderText(8, 30).refine(value => value.replace(/\D/g, '').length >= 8, 'Escribe un teléfono válido.')
  }),
  address: z.object({
    street: requiredOrderText(2),
    exterior_number: requiredOrderText(1, 30),
    interior_number: optionalOrderText(30),
    neighborhood: requiredOrderText(2),
    city: requiredOrderText(2),
    municipality: requiredOrderText(2),
    state: requiredOrderText(2),
    postal_code: z.preprocess(value => String(value ?? '').trim(), z.string().regex(/^\d{5}$/, 'El código postal debe tener 5 dígitos.')),
    references: optionalOrderText(300)
  }),
  items: z.array(z.object({
    product_id: z.coerce.number().int().positive('Producto no válido.'),
    quantity: z.coerce.number().int().positive('Cantidad no válida.').max(20, 'Máximo 20 piezas por producto.')
  })).min(1, 'El carrito está vacío.'),
  coupon_code: optionalOrderText(80)
});
app.post('/api/orders', optionalAuth, validate(orderSchema), asyncRoute(async (req, res) => {
  try {
    const order = await transaction(async (connection) => {
      let subtotal = 0;
      const items = [];
      for (const requested of req.body.items) {
        const product = await row('SELECT * FROM products WHERE id=? AND active=1 FOR UPDATE', [requested.product_id], connection);
        if (!product) throw new Error('Uno de los productos ya no está disponible.');
        if (!product.preorder && product.stock - product.reserved_stock < requested.quantity) throw new Error(`No hay existencias suficientes de ${product.name}.`);
        const price = Number(product.sale_price ?? product.price);
        subtotal += price * requested.quantity;
        items.push({ ...product, quantity: requested.quantity, unit_price: price });
      }
      let discount = 0;
      let coupon = null;
      if (req.body.coupon_code) {
        coupon = await row('SELECT * FROM coupons WHERE code=? AND active=1 FOR UPDATE', [req.body.coupon_code], connection);
        if (coupon) discount = coupon.type === 'percent' ? subtotal * coupon.value / 100 : Math.min(subtotal, coupon.value);
      }
      const shipping = 0;
      const total = Number((subtotal - discount).toFixed(2));
      const number = `HYT-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${crypto.randomInt(1000, 9999)}`;
      const status = 'cotizando_envio';
      const result = await execute('INSERT INTO orders(order_number,user_id,customer_name,customer_email,customer_phone,address_json,subtotal,discount,shipping,total,coupon_code,shipping_method,payment_method,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [number, req.user?.id || null, req.body.customer.name, req.body.customer.email, req.body.customer.phone, JSON.stringify(req.body.address), subtotal, discount, shipping, total, coupon?.code || null, 'Cotización manual', 'pendiente', status], connection);
      const id = result.insertId;
      for (const item of items) {
        await execute('INSERT INTO order_items(order_id,product_id,product_name,sku,quantity,unit_price,subtotal) VALUES(?,?,?,?,?,?,?)', [id, item.id, item.name, item.sku, item.quantity, item.unit_price, item.unit_price * item.quantity], connection);
        await execute('UPDATE products SET reserved_stock=reserved_stock+? WHERE id=?', [item.quantity, item.id], connection);
      }
      if (coupon) await execute('UPDATE coupons SET used_count=used_count+1 WHERE id=?', [coupon.id], connection);
      return { id, order_number: number, subtotal, shipping_pending: true, total, status, payment_method: 'pendiente' };
    });
    res.status(201).json(order);
  } catch (error) {
    res.status(409).json({ error: error.message });
  }
}));
app.get('/api/orders/mine', auth, asyncRoute(async (req, res) => res.json(await rows('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC', [req.user.id]))));
app.get('/api/orders/:number', optionalAuth, asyncRoute(async (req, res) => {
  const order = await row('SELECT * FROM orders WHERE order_number=?', [req.params.number]);
  if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
  if (order.user_id && order.user_id !== req.user?.id && !['superadmin', 'admin', 'operator'].includes(req.user?.role)) return res.status(403).json({ error: 'Sin acceso.' });
  order.items = await rows('SELECT * FROM order_items WHERE order_id=?', [order.id]);
  order.payment = await row('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1', [order.id]);
  order.address = jsonValue(order.address_json, {});
  delete order.address_json;
  res.json(order);
}));
app.post('/api/orders/:number/transfer', validate(z.object({ reference: z.string().min(4).max(120) })), asyncRoute(async (req, res) => {
  const order = await row('SELECT id,total,status,payment_status FROM orders WHERE order_number=?', [req.params.number]);
  if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
  if (!['pago_habilitado', 'pendiente_verificacion'].includes(order.status) || order.payment_status === 'approved') return res.status(409).json({ error: 'El pago todavía no está habilitado o ya fue completado.' });
  let payment = await row('SELECT id FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1', [order.id]);
  if (!payment) {
    const result = await execute("INSERT INTO payments(order_id,method,provider,amount,status,transfer_reference) VALUES(?,'transfer','bank',?,'pending_verification',?)", [order.id, order.total, req.body.reference]);
    payment = { id: result.insertId };
  } else {
    await execute("UPDATE payments SET method='transfer',provider='bank',amount=?,transfer_reference=?,status='pending_verification' WHERE id=?", [order.total, req.body.reference, payment.id]);
  }
  await execute("UPDATE orders SET payment_method='transfer',status='pendiente_verificacion' WHERE id=?", [order.id]);
  res.json({ message: 'Referencia registrada para verificación.' });
}));

async function mpFetch(endpoint, options = {}) {
  if (!process.env.MP_ACCESS_TOKEN) { const error = new Error('Mercado Pago no está configurado. Agrega MP_ACCESS_TOKEN en .env.'); error.status = 503; throw error; }
  const response = await fetch(`https://api.mercadopago.com${endpoint}`, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}`, 'X-Idempotency-Key': options.idempotencyKey || crypto.randomUUID(), ...(options.headers || {}) } });
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.message || 'Mercado Pago rechazó la solicitud.'); error.status = 502; error.details = data; throw error; }
  return data;
}
async function completePaidOrder(orderId) {
  await transaction(async (connection) => {
    const order = await row('SELECT * FROM orders WHERE id=? FOR UPDATE', [orderId], connection);
    if (!order || order.payment_status === 'approved') return;
    const items = await rows('SELECT * FROM order_items WHERE order_id=?', [orderId], connection);
    for (const item of items) await execute('UPDATE products SET stock=GREATEST(0,stock-?),reserved_stock=GREATEST(0,reserved_stock-?) WHERE id=?', [item.quantity, item.quantity, item.product_id], connection);
    await execute("UPDATE orders SET payment_status='approved',status='pago_confirmado' WHERE id=?", [orderId], connection);
  });
}
app.post('/api/payments/mercadopago/preference', validate(z.object({ order_number: z.string() })), asyncRoute(async (req, res) => {
  const order = await row('SELECT * FROM orders WHERE order_number=?', [req.body.order_number]);
  if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
  if (!['pago_habilitado', 'pago_pendiente'].includes(order.status) || order.payment_status === 'approved') return res.status(409).json({ error: 'El vendedor todavía no ha aprobado el pedido y asignado el envío.' });
  const preferenceItems = [{ id: String(order.id), title: `Pedido ${order.order_number} con envío`, quantity: 1, unit_price: Number(order.total), currency_id: 'MXN' }];
  const data = await mpFetch('/checkout/preferences', { method: 'POST', body: JSON.stringify({ items: preferenceItems, payer: { email: order.customer_email, name: order.customer_name }, external_reference: order.order_number, notification_url: `${ORIGIN}/api/payments/webhook`, back_urls: { success: `${ORIGIN}/pedido/${order.order_number}`, pending: `${ORIGIN}/pedido/${order.order_number}`, failure: `${ORIGIN}/pedido/${order.order_number}` }, auto_return: 'approved' }), idempotencyKey: `pref-${order.order_number}` });
  const payment = await row('SELECT id FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1', [order.id]);
  if (payment) await execute("UPDATE payments SET method='mercado_pago',provider='mercadopago',amount=?,provider_reference=?,payment_url=?,raw_response=?,status='pending' WHERE id=?", [order.total, data.id, data.init_point, JSON.stringify(data), payment.id]);
  else await execute("INSERT INTO payments(order_id,method,provider,amount,status,provider_reference,payment_url,raw_response) VALUES(?,'mercado_pago','mercadopago',?,'pending',?,?,?)", [order.id, order.total, data.id, data.init_point, JSON.stringify(data)]);
  await execute("UPDATE orders SET payment_method='mercado_pago',status='pago_pendiente' WHERE id=?", [order.id]);
  res.json({ checkout_url: data.init_point, sandbox_url: data.sandbox_init_point, preference_id: data.id });
}));
app.post('/api/payments/card', validate(z.object({ order_number: z.string(), token: z.string(), payment_method_id: z.string(), installments: z.number().int().positive(), issuer_id: z.union([z.string(), z.number()]).optional(), payer: z.object({ email: z.email(), identification: z.any().optional() }) })), asyncRoute(async (req, res) => {
  const order = await row('SELECT * FROM orders WHERE order_number=?', [req.body.order_number]);
  if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
  if (!['pago_habilitado', 'pago_pendiente'].includes(order.status) || order.payment_status === 'approved') return res.status(409).json({ error: 'El pago todavía no está habilitado.' });
  const body = { transaction_amount: order.total, token: req.body.token, description: `Pedido ${order.order_number}`, installments: req.body.installments, payment_method_id: req.body.payment_method_id, issuer_id: req.body.issuer_id, payer: req.body.payer, external_reference: order.order_number, notification_url: `${ORIGIN}/api/payments/webhook` };
  const data = await mpFetch('/v1/payments', { method: 'POST', body: JSON.stringify(body), idempotencyKey: `card-${order.order_number}` });
  await execute('UPDATE payments SET provider_reference=?,status=?,status_detail=?,raw_response=? WHERE order_id=?', [String(data.id), data.status, data.status_detail, JSON.stringify(data), order.id]);
  if (data.status === 'approved') await completePaidOrder(order.id);
  res.json({ id: data.id, status: data.status, status_detail: data.status_detail });
}));
app.post('/api/payments/webhook', asyncRoute(async (req, res) => {
  const id = req.query['data.id'] || req.body?.data?.id;
  if (process.env.MP_WEBHOOK_SECRET) {
    try { WebhookSignatureValidator.validate({ xSignature: req.headers['x-signature'], xRequestId: req.headers['x-request-id'], dataId: String(id || ''), secret: process.env.MP_WEBHOOK_SECRET }); }
    catch (error) { if (error instanceof InvalidWebhookSignatureError) return res.sendStatus(401); throw error; }
  }
  res.sendStatus(200);
  if (!id || !process.env.MP_ACCESS_TOKEN) return;
  setImmediate(async () => {
    try {
      const data = await mpFetch(`/v1/payments/${id}`, { method: 'GET', idempotencyKey: crypto.randomUUID() });
      const order = await row('SELECT id FROM orders WHERE order_number=?', [data.external_reference]);
      if (!order) return;
      await execute('UPDATE payments SET provider_reference=?,status=?,status_detail=?,raw_response=? WHERE order_id=?', [String(data.id), data.status, data.status_detail, JSON.stringify(data), order.id]);
      if (data.status === 'approved') await completePaidOrder(order.id);
    } catch (error) { console.error('Error procesando webhook de Mercado Pago:', error.message); }
  });
}));

const mediaItemSchema = z.object({ url: z.string().min(1).max(500), type: z.enum(['image', 'video']) });
const productSchema = z.object({ sku: z.string().min(3), name: z.string().min(3), slug: z.string().min(3).regex(/^[a-z0-9-]+$/), description: z.string().min(10), price: z.coerce.number().nonnegative(), sale_price: z.union([z.coerce.number().nonnegative(), z.null()]).optional(), category_id: z.coerce.number().int().positive(), stock: z.coerce.number().int().nonnegative(), material: z.string().optional().default(''), dimensions: z.string().optional().default(''), weight: z.coerce.number().nonnegative().default(0), features: z.array(z.string()).default([]), tags: z.array(z.string()).default([]), featured: z.coerce.boolean().default(false), bestseller: z.coerce.boolean().default(false), is_new: z.coerce.boolean().default(true), active: z.coerce.boolean().default(true), image: z.string().optional(), media: z.array(mediaItemSchema).max(30).optional() });
const replaceProductMedia = async (productId, media, connection = pool) => {
  await execute('DELETE FROM product_images WHERE product_id=?', [productId], connection);
  const firstImage = media.findIndex(item => item.type === 'image');
  for (const [index, item] of media.entries()) {
    const primary = index === (firstImage >= 0 ? firstImage : 0) ? 1 : 0;
    await execute('INSERT INTO product_images(product_id,url,media_type,sort_order,is_primary) VALUES(?,?,?,?,?)', [productId, item.url, item.type, index + 1, primary], connection);
  }
};
app.get('/api/admin/dashboard', ...permit('superadmin', 'admin', 'operator'), asyncRoute(async (_req, res) => {
  const [today, month, ordersCount, pending, lowStock, customers, recent] = await Promise.all([
    row("SELECT COALESCE(SUM(total),0) value FROM orders WHERE payment_status='approved' AND DATE(created_at)=CURDATE()"),
    row("SELECT COALESCE(SUM(total),0) value FROM orders WHERE payment_status='approved' AND DATE_FORMAT(created_at,'%Y-%m')=DATE_FORMAT(CURDATE(),'%Y-%m')"),
    row('SELECT COUNT(*) value FROM orders'),
    row("SELECT COUNT(*) value FROM orders WHERE status IN ('cotizando_envio','pago_habilitado','pago_pendiente','pendiente_verificacion')"),
    row('SELECT COUNT(*) value FROM products WHERE stock<=5 AND active=1'),
    row('SELECT COUNT(*) value FROM users WHERE role_id=4'),
    rows('SELECT order_number,customer_name,total,status,created_at FROM orders ORDER BY created_at DESC LIMIT 8')
  ]);
  res.json({ sales_today: today.value, sales_month: month.value, orders: ordersCount.value, pending_orders: pending.value, low_stock: lowStock.value, customers: customers.value, recent_orders: recent });
}));
app.get('/api/admin/products', ...permit('superadmin', 'admin'), asyncRoute(async (_req, res) => {
  const products = await rows('SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id ORDER BY p.created_at DESC');
  res.json(await parseProducts(products));
}));
app.post('/api/admin/products', ...permit('superadmin', 'admin'), validate(productSchema), asyncRoute(async (req, res) => {
  const body = req.body;
  const result = await execute('INSERT INTO products(sku,name,slug,description,price,sale_price,category_id,stock,material,dimensions,weight,features,tags,featured,bestseller,is_new,active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [body.sku, body.name, body.slug, body.description, body.price, body.sale_price ?? null, body.category_id, body.stock, body.material, body.dimensions, body.weight, JSON.stringify(body.features), JSON.stringify(body.tags), +body.featured, +body.bestseller, +body.is_new, +body.active]);
  const media = body.media || (body.image ? [{ url: body.image, type: 'image' }] : []);
  if (media.length) await replaceProductMedia(result.insertId, media);
  await audit(req, 'create', 'product', result.insertId, body);
  res.status(201).json({ id: result.insertId });
}));
app.put('/api/admin/products/:id', ...permit('superadmin', 'admin'), validate(productSchema), asyncRoute(async (req, res) => {
  const body = req.body;
  await execute('UPDATE products SET sku=?,name=?,slug=?,description=?,price=?,sale_price=?,category_id=?,stock=?,material=?,dimensions=?,weight=?,features=?,tags=?,featured=?,bestseller=?,is_new=?,active=? WHERE id=?', [body.sku, body.name, body.slug, body.description, body.price, body.sale_price ?? null, body.category_id, body.stock, body.material, body.dimensions, body.weight, JSON.stringify(body.features), JSON.stringify(body.tags), +body.featured, +body.bestseller, +body.is_new, +body.active, req.params.id]);
  if (body.media) await replaceProductMedia(req.params.id, body.media);
  else if (body.image) await replaceProductMedia(req.params.id, [{ url: body.image, type: 'image' }]);
  await audit(req, 'update', 'product', req.params.id, body);
  res.json({ ok: true });
}));
app.delete('/api/admin/products/:id', ...permit('superadmin', 'admin'), asyncRoute(async (req, res) => {
  await execute('UPDATE products SET active=0 WHERE id=?', [req.params.id]);
  await audit(req, 'deactivate', 'product', req.params.id);
  res.json({ ok: true });
}));

app.post('/api/admin/uploads', ...permit('superadmin', 'admin'), mediaUpload.array('media', 20), asyncRoute(async (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  if (!files.length) return res.status(400).json({ error: 'Selecciona imágenes o videos MP4/WebM.' });
  try {
    const media = [];
    for (const file of files) media.push(await persistUploadedMedia(file));
    res.status(201).json({ files: media });
  } catch (error) {
    await removeTemporaryUploads(files);
    throw error;
  }
}));
app.get('/api/admin/orders', ...permit('superadmin', 'admin', 'operator'), asyncRoute(async (req, res) => {
  const where = req.query.status ? 'WHERE status=?' : '';
  res.json(await rows(`SELECT * FROM orders ${where} ORDER BY created_at DESC`, req.query.status ? [req.query.status] : []));
}));
app.patch('/api/admin/orders/:id/shipping', ...permit('superadmin', 'admin', 'operator'), validate(z.object({ shipping: z.coerce.number().min(0).max(99999), notes: z.string().max(500).optional().default('') })), asyncRoute(async (req, res) => {
  const order = await row('SELECT id,subtotal,discount,status,payment_status FROM orders WHERE id=?', [req.params.id]);
  if (!order) return res.status(404).json({ error: 'Pedido no encontrado.' });
  if (order.payment_status === 'approved') return res.status(409).json({ error: 'No puedes cambiar el envío de un pedido pagado.' });
  if (!['cotizando_envio', 'pago_habilitado'].includes(order.status)) return res.status(409).json({ error: 'El envío ya no puede modificarse porque el cliente inició el proceso de pago.' });
  const total = Number((Number(order.subtotal) - Number(order.discount) + Number(req.body.shipping)).toFixed(2));
  await execute("UPDATE orders SET shipping=?,total=?,shipping_method='Cotización manual',shipping_quoted_at=NOW(),shipping_quoted_by=?,notes=?,status='pago_habilitado',payment_method='pendiente' WHERE id=?", [req.body.shipping, total, req.user.id, req.body.notes, req.params.id]);
  await audit(req, 'shipping_quote', 'order', req.params.id, { shipping: req.body.shipping, total, notes: req.body.notes });
  res.json({ ok: true, shipping: req.body.shipping, total, status: 'pago_habilitado' });
}));
app.patch('/api/admin/orders/:id/status', ...permit('superadmin', 'admin', 'operator'), validate(z.object({ status: z.enum(['cotizando_envio', 'pago_habilitado', 'pago_pendiente', 'pendiente_verificacion', 'pago_confirmado', 'preparando', 'enviado', 'entregado', 'cancelado', 'pago_rechazado', 'reembolso']), tracking_number: z.string().max(100).optional().default(''), notes: z.string().max(500).optional().default('') })), asyncRoute(async (req, res) => {
  if (req.body.status === 'pago_habilitado') return res.status(400).json({ error: 'Para habilitar el pago debes asignar el precio de envío.' });
  await execute('UPDATE orders SET status=?,tracking_number=?,notes=? WHERE id=?', [req.body.status, req.body.tracking_number, req.body.notes, req.params.id]);
  if (req.body.status === 'pago_confirmado') await completePaidOrder(Number(req.params.id));
  await audit(req, 'status', 'order', req.params.id, req.body);
  res.json({ ok: true });
}));
app.get('/api/admin/customers', ...permit('superadmin', 'admin', 'operator'), asyncRoute(async (_req, res) => res.json(await rows("SELECT u.id,u.first_name,u.last_name,u.email,u.phone,u.active,u.created_at,COUNT(o.id) orders_count,COALESCE(SUM(CASE WHEN o.payment_status='approved' THEN o.total ELSE 0 END),0) total_spent FROM users u LEFT JOIN orders o ON o.user_id=u.id WHERE u.role_id=4 GROUP BY u.id,u.first_name,u.last_name,u.email,u.phone,u.active,u.created_at ORDER BY u.created_at DESC"))));
app.get('/api/admin/reviews', ...permit('superadmin', 'admin'), asyncRoute(async (_req, res) => res.json(await rows('SELECT r.*,p.name product_name,u.first_name FROM reviews r JOIN products p ON p.id=r.product_id LEFT JOIN users u ON u.id=r.user_id ORDER BY r.created_at DESC'))));
app.patch('/api/admin/reviews/:id', ...permit('superadmin', 'admin'), validate(z.object({ approved: z.boolean() })), asyncRoute(async (req, res) => {
  await execute('UPDATE reviews SET approved=? WHERE id=?', [+req.body.approved, req.params.id]);
  res.json({ ok: true });
}));
app.put('/api/admin/settings', ...permit('superadmin'), validate(z.record(z.string(), z.string())), asyncRoute(async (req, res) => {
  await transaction(async (connection) => {
    for (const [key, value] of Object.entries(req.body)) await execute('INSERT INTO site_settings(`key`,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)', [key, value], connection);
  });
  await audit(req, 'update', 'settings', 'all', req.body);
  res.json({ ok: true });
}));

if (process.env.SERVE_FRONTEND === 'true') {
  const client = path.resolve(root, '../frontend/dist');
  app.use(express.static(client));
  app.get('/{*splat}', (req, res) => { if (!req.path.startsWith('/api/')) res.sendFile(path.join(client, 'index.html')); });
}
app.use((error, _req, res, _next) => {
  console.error(error);
  const databaseError = ['ECONNREFUSED', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR'].includes(error.code);
  res.status(error.status || (databaseError ? 503 : 500)).json({ error: databaseError ? 'No fue posible conectar con MySQL. Revisa las variables DB_* del archivo .env.' : error.message || 'Ocurrió un error inesperado.', details: process.env.NODE_ENV === 'development' ? error.details : undefined });
});

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  try {
    await checkDatabase();
    app.listen(PORT, () => console.log(`API lista en http://localhost:${PORT} · MySQL conectado`));
  } catch (error) {
    console.error('No fue posible iniciar el backend porque MySQL no está disponible:', error.message);
    process.exit(1);
  }
}

export default app;

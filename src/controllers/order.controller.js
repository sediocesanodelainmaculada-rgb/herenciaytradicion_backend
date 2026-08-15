import { pool } from '../config/db.js';

function createOrderNumber() {
  const date = new Date();
  const stamp = date.toISOString().slice(0, 10).replaceAll('-', '');
  const random = Math.random().toString(36).slice(2, 7).toUpperCase();
  return `HYT-${stamp}-${random}`;
}

function requireText(value, fieldName) {
  if (typeof value !== 'string' || !value.trim()) {
    const error = new Error(`El campo "${fieldName}" es obligatorio.`);
    error.status = 400;
    throw error;
  }
  return value.trim();
}

function buildPurchaseNote(order, items) {
  const lines = items.map(
    (item) =>
      `• ${item.quantity} x ${item.product_name} (${item.sku}) - $${item.line_total.toFixed(2)} MXN`
  );

  return [
    'HERENCIA Y TRADICIÓN',
    `Nota de compra: ${order.order_number}`,
    '',
    `Cliente: ${order.first_name} ${order.last_name}`,
    `Teléfono: ${order.phone}`,
    `Entrega: ${order.address_line1}${order.address_line2 ? `, ${order.address_line2}` : ''}, ${order.city}, ${order.state}, ${order.postal_code}, ${order.country_region}`,
    '',
    'Productos:',
    ...lines,
    '',
    `Subtotal de productos: $${order.subtotal.toFixed(2)} MXN`,
    'Envío: por confirmar según destino',
    `Total de productos: $${order.total.toFixed(2)} MXN`,
    '',
    'El pedido queda pendiente de confirmación por WhatsApp. Al ser piezas 100% artesanales, el tiempo de elaboración y entrega puede variar.'
  ].join('\n');
}

export async function createOrder(req, res, next) {
  const connection = await pool.getConnection();

  try {
    const {
      customer = {},
      items = [],
      customerNote = ''
    } = req.body ?? {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ ok: false, message: 'El carrito está vacío.' });
    }

    const normalizedCustomer = {
      firstName: requireText(customer.firstName, 'nombre'),
      lastName: requireText(customer.lastName, 'apellidos'),
      countryRegion: requireText(customer.countryRegion, 'país o región'),
      addressLine1: requireText(customer.addressLine1, 'dirección'),
      addressLine2: typeof customer.addressLine2 === 'string' ? customer.addressLine2.trim() : '',
      postalCode: requireText(customer.postalCode, 'código postal'),
      city: requireText(customer.city, 'ciudad'),
      state: requireText(customer.state, 'estado'),
      phone: requireText(customer.phone, 'teléfono')
    };

    const quantitiesById = new Map();
    for (const item of items) {
      const productId = Number.parseInt(item.productId, 10);
      const quantity = Number.parseInt(item.quantity, 10);

      if (!Number.isInteger(productId) || !Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({
          ok: false,
          message: 'Hay productos o cantidades inválidas en el carrito.'
        });
      }

      quantitiesById.set(productId, (quantitiesById.get(productId) ?? 0) + quantity);
    }

    const productIds = [...quantitiesById.keys()];
    const placeholders = productIds.map(() => '?').join(',');

    await connection.beginTransaction();

    const [products] = await connection.query(
      `SELECT id, sku, name, price, stock
       FROM products
       WHERE id IN (${placeholders}) AND is_active = 1
       FOR UPDATE`,
      productIds
    );

    if (products.length !== productIds.length) {
      const error = new Error('Uno o más productos ya no están disponibles.');
      error.status = 409;
      throw error;
    }

    const orderItems = products.map((product) => {
      const quantity = quantitiesById.get(product.id);

      if (quantity > product.stock) {
        const error = new Error(
          `Stock insuficiente para "${product.name}". Disponible: ${product.stock}.`
        );
        error.status = 409;
        throw error;
      }

      const unitPrice = Number(product.price);
      return {
        product_id: product.id,
        product_name: product.name,
        sku: product.sku,
        unit_price: unitPrice,
        quantity,
        line_total: unitPrice * quantity
      };
    });

    const subtotal = orderItems.reduce((sum, item) => sum + item.line_total, 0);
    const shippingCost = 0;
    const total = subtotal + shippingCost;
    const orderNumber = createOrderNumber();

    const [orderResult] = await connection.query(
      `INSERT INTO orders (
        order_number, first_name, last_name, country_region,
        address_line1, address_line2, postal_code, city, state, phone,
        subtotal, shipping_cost, total, status, customer_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_whatsapp', ?)`,
      [
        orderNumber,
        normalizedCustomer.firstName,
        normalizedCustomer.lastName,
        normalizedCustomer.countryRegion,
        normalizedCustomer.addressLine1,
        normalizedCustomer.addressLine2 || null,
        normalizedCustomer.postalCode,
        normalizedCustomer.city,
        normalizedCustomer.state,
        normalizedCustomer.phone,
        subtotal,
        shippingCost,
        total,
        typeof customerNote === 'string' ? customerNote.trim().slice(0, 700) : ''
      ]
    );

    for (const item of orderItems) {
      await connection.query(
        `INSERT INTO order_items (
          order_id, product_id, product_name, sku, unit_price, quantity, line_total
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          orderResult.insertId,
          item.product_id,
          item.product_name,
          item.sku,
          item.unit_price,
          item.quantity,
          item.line_total
        ]
      );

      await connection.query(
        `UPDATE products SET stock = stock - ? WHERE id = ?`,
        [item.quantity, item.product_id]
      );
    }

    await connection.commit();

    const order = {
      order_number: orderNumber,
      first_name: normalizedCustomer.firstName,
      last_name: normalizedCustomer.lastName,
      country_region: normalizedCustomer.countryRegion,
      address_line1: normalizedCustomer.addressLine1,
      address_line2: normalizedCustomer.addressLine2,
      postal_code: normalizedCustomer.postalCode,
      city: normalizedCustomer.city,
      state: normalizedCustomer.state,
      phone: normalizedCustomer.phone,
      subtotal,
      shipping_cost: shippingCost,
      total,
      status: 'pending_whatsapp'
    };

    const purchaseNote = buildPurchaseNote(order, orderItems);

    res.status(201).json({
      ok: true,
      message: 'Pedido generado. Falta confirmar por WhatsApp.',
      data: {
        order,
        items: orderItems,
        purchaseNote,
        sellerWhatsapp: process.env.SELLER_WHATSAPP ?? '5210000000000'
      }
    });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
}

export async function getOrderByNumber(req, res, next) {
  try {
    const orderNumber = req.params.orderNumber?.trim();

    const [orders] = await pool.query(
      `SELECT
         order_number, first_name, last_name, subtotal,
         shipping_cost, total, status, created_at, updated_at
       FROM orders
       WHERE order_number = ?`,
      [orderNumber]
    );

    if (!orders.length) {
      return res.status(404).json({ ok: false, message: 'Pedido no encontrado.' });
    }

    const [items] = await pool.query(
      `SELECT oi.product_name, oi.sku, oi.unit_price, oi.quantity, oi.line_total
       FROM order_items oi
       INNER JOIN orders o ON o.id = oi.order_id
       WHERE o.order_number = ?
       ORDER BY oi.id`,
      [orderNumber]
    );

    res.json({
      ok: true,
      data: {
        ...orders[0],
        subtotal: Number(orders[0].subtotal),
        shipping_cost: Number(orders[0].shipping_cost),
        total: Number(orders[0].total),
        items: items.map((item) => ({
          ...item,
          unit_price: Number(item.unit_price),
          line_total: Number(item.line_total)
        }))
      }
    });
  } catch (error) {
    next(error);
  }
}

import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import { verifyDatabaseConnection } from './src/config/db.js';
import categoryRoutes from './src/routes/category.routes.js';
import productRoutes from './src/routes/product.routes.js';
import reviewRoutes from './src/routes/review.routes.js';
import orderRoutes from './src/routes/order.routes.js';
import { errorHandler, notFoundHandler } from './src/middleware/errorHandler.js';

const app = express();
const port = Number(process.env.PORT ?? 4000);

app.disable('x-powered-by');
app.use(helmet());
app.use(
  cors({
    origin: process.env.FRONTEND_URL?.split(',').map((url) => url.trim()) ?? [
      'http://localhost:5173'
    ]
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'Herencia y Tradición API',
    timestamp: new Date().toISOString()
  });
});

app.use('/api/categories', categoryRoutes);
app.use('/api/products', productRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/orders', orderRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

async function startServer() {
  try {
    await verifyDatabaseConnection();
    app.listen(port, () => {
      console.log(`API disponible en http://localhost:${port}`);
    });
  } catch (error) {
    console.error('No fue posible conectar con MySQL:', error.message);
    process.exit(1);
  }
}

startServer();

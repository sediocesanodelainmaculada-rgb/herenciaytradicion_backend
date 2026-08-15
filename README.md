# Backend

API Node.js + Express para productos, usuarios, inventario, pedidos, pagos y administración.

Desde la carpeta principal, la forma recomendada en Windows es ejecutar
`INSTALAR_WINDOWS.bat`. El instalador limpia `node_modules`, usa el lockfile y
comprueba que `express-rate-limit`, `mysql2`, `multer` y `sharp` estén
disponibles. Las imágenes cargadas en el panel se convierten automáticamente a
WebP; los videos admitidos son MP4 y WebM.

Instalación manual:

```powershell
Copy-Item .env.example .env
npm ci
npm run check:packages
npm run dev
```

Antes de iniciar, importa `../base_de_datos/herencia_y_tradicion_mysql.sql`
desde phpMyAdmin. `npm run db:init` también crea una base nueva, pero elimina y
recrea las tablas. La API se abre en `http://localhost:4000/api/health`.

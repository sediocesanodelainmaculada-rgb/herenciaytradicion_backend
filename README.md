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

## Aiven

La conexión usa las variables `DB_*` y admite MySQL con SSL. Para el servicio
actual copia `.env.aiven.example` como `.env`, pega la contraseña regenerada de
Aiven y deja estos valores:

```dotenv
DB_PORT=24258
DB_USER=avnadmin
DB_NAME=defaultdb
DB_POOL_SIZE=5
DB_SSL_MODE=required
```

Para inicializar una base vacía ejecuta una sola vez `npm run db:init`. El
script utiliza `DB_NAME`, por lo que carga las tablas directamente en
`defaultdb` y no intenta crear otra base. **Este comando elimina y recrea las
tablas existentes.**

## Vercel

El directorio `api/` y `vercel.json` permiten ejecutar Express como una función
de Vercel. Configura como variables de producción:

- `NODE_ENV=production`
- `APP_URL=https://TU-FRONTEND.vercel.app`
- `JWT_SECRET`
- `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`
- `DB_POOL_SIZE=5`
- `DB_SSL_MODE=required`

No guardes `.env` en Git. Después del despliegue verifica
`https://TU-BACKEND.vercel.app/api/health`.

> El disco de las funciones de Vercel es temporal. El catálogo incluido usa
> archivos del frontend sin problema, pero los nuevos archivos cargados desde
> Administración necesitarán almacenamiento persistente antes de publicarse
> (por ejemplo, Vercel Blob). Aiven guarda la base de datos, no las imágenes.

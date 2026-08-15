const requiredPackages = [
  'express',
  'express-rate-limit',
  'mysql2/promise',
  'dotenv',
  'cors',
  'helmet',
  'multer',
  'sharp'
];

const missingPackages = [];

for (const packageName of requiredPackages) {
  try {
    await import(packageName);
  } catch (error) {
    missingPackages.push(`${packageName}: ${error.message}`);
  }
}

if (missingPackages.length > 0) {
  console.error('\nFaltan dependencias del backend:');
  for (const message of missingPackages) console.error(`- ${message}`);
  console.error('\nEjecuta INSTALAR_WINDOWS.bat desde la carpeta principal.\n');
  process.exit(1);
}

console.log('OK: API, seguridad, MySQL y conversión WebP están instalados.');

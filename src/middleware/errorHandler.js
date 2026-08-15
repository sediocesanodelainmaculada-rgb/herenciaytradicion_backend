export function notFoundHandler(req, res) {
  res.status(404).json({
    ok: false,
    message: `Ruta no encontrada: ${req.method} ${req.originalUrl}`
  });
}

export function errorHandler(error, req, res, next) {
  console.error(error);

  const status = error.status ?? 500;
  res.status(status).json({
    ok: false,
    message: status === 500 ? 'Ocurrió un error interno en el servidor.' : error.message,
    ...(process.env.NODE_ENV === 'development' && { detail: error.message })
  });
}

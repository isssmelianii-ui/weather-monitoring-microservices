# API Documentation (Base URL: http://localhost:8000)

- GET /health - Health check gateway
- POST /api/auth/register - Registrasi user
- POST /api/auth/login - Login user/admin (JWT)
- GET /api/weather?city=Padang - Cuaca & prakiraan (publik, fallback cache jika API gagal)
- POST /api/weather/refresh - Manual refresh + publish weather.updated (JWT)
- GET /api/weather/snapshots - Daftar snapshot cuaca (Admin)
- GET /api/weather/health-detail - Status Circuit Breaker & cache (Admin)
- GET / POST / DELETE /api/favorites - Favorit (JWT)
- GET / POST / DELETE /api/subscriptions - Langganan (JWT)
- GET /api/notifications & PATCH /api/notifications/:id/read - Notifikasi in-app (JWT)
- GET /api/admin/stats - Statistik sistem (Admin)

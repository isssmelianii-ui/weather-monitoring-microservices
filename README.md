# WeatherWatch - Weather Monitoring & Subscription System (Microservices)

UAS Microservices Architecture (RPL-MSA01) - Group C. Sistem pemantauan cuaca berbasis microservices dengan akses publik tanpa login, autentikasi JWT (user & admin), favorit, langganan notifikasi in-app via event asynchronous weather.updated, serta fallback data terakhir saat API eksternal gagal.

## Technology Stack
- API Gateway: Node.js + Express (JWT, RBAC user/admin, X-Request-Id)
- Weather Service: Python + Flask + MongoDB (weather_snapshots, Open-Meteo, Retry + Circuit Breaker, fallback cache, RabbitMQ publisher)
- Subscription Service: Node.js + Express + MySQL (users, favorites, subscriptions, notifications, RabbitMQ consumer)
- Message Broker: RabbitMQ (weather.events topic exchange, routing key weather.updated)
- Frontend: React + Vite + Nginx (Landing cuaca, Login/Register, Favorit, Langganan, Notifikasi, Admin Dashboard)
- Orchestration: Docker Compose

## Arsitektur Singkat
- Synchronous (REST): Frontend -> API Gateway (:8000) -> weather-service (:5001) / subscription-service (:5002).
- Asynchronous (Event-Driven): weather-service memublikasikan weather.updated ke RabbitMQ -> subscription-service mengonsumsi dan membuat notifikasi in-app (idempoten per user_id + event_id).
- Database-per-Service: MongoDB untuk snapshot cuaca/cache; MySQL untuk data relasional user, favorit, langganan, dan notifikasi.

## Konfigurasi & Menjalankan
1. Salin .env.example ke .env lalu sesuaikan JWT_SECRET, password MySQL, dan kredensial admin lokal.
2. Jalankan: docker compose up --build -d && docker compose ps
3. Akses: Frontend http://localhost:5173 | Gateway http://localhost:8000/health | RabbitMQ http://localhost:15672

## Simulasi Kegagalan
Set FORCE_WEATHER_API_FAIL=true di .env, jalankan docker compose up -d weather-service, lalu refresh cuaca di UI untuk memverifikasi fallback cache (source: cache, is_stale: true). Kembalikan ke false setelah selesai.

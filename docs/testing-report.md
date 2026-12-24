# Testing & Failure Simulation Report

| Skenario | Langkah | Hasil yang Diharapkan | Status |
| --- | --- | --- | --- |
| Landing & Pencarian | Buka :5173, cari kota tanpa login | Cuaca & prakiraan 5 hari tampil | [ ] |
| Auth & RBAC | Register/login user & login admin | JWT valid; endpoint admin menolak non-admin (403) | [ ] |
| Favorit & Subscribe | Simpan favorit & aktifkan langganan | Data tersimpan di MySQL | [ ] |
| Async Event | Klik Manual Refresh | weather.updated masuk RabbitMQ & muncul di notifikasi | [ ] |
| Simulasi Gagal API | FORCE_WEATHER_API_FAIL=true + restart weather-service | Badge FALLBACK / CACHE TERAKHIR & is_stale: true | [ ] |
| Simulasi Service Down | docker compose stop subscription-service | Gateway mengembalikan 503 terstruktur tanpa crash | [ ]

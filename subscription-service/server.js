const express = require("express");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const amqp = require("amqplib");

const PORT = Number(process.env.SUBSCRIPTION_PORT || 5002);
const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";
const RABBITMQ_URL = process.env.RABBITMQ_URL || "amqp://guest:guest@rabbitmq:5672/";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@weatherwatch.local";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin_password_lokal";

const app = express();
app.use(express.json());

function logJson(level, event, message, reqId = "no-req-id", extra = {}) {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), level, service: "subscription-service", request_id: reqId, event, message, ...extra }));
}

function normalizeCityKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .split(",")[0]
    .replace(/\b(kota|kabupaten|kab\.?|di)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let pool;

async function initDbWithRetry() {
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      pool = mysql.createPool({
        host: process.env.MYSQL_HOST || "mysql",
        port: Number(process.env.MYSQL_PORT || 3306),
        database: process.env.MYSQL_DATABASE || "subscription_db",
        user: process.env.MYSQL_USER || "app_user",
        password: process.env.MYSQL_PASSWORD || "app_password",
        allowPublicKeyRetrieval: true,
        waitForConnections: true,
        connectionLimit: 10,
      });
      await pool.query("SELECT 1");
      await pool.query(`CREATE TABLE IF NOT EXISTS users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL, email VARCHAR(120) UNIQUE NOT NULL, password_hash VARCHAR(255) NOT NULL, role ENUM('user','admin') NOT NULL DEFAULT 'user', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS favorites (id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, city_key VARCHAR(100) NOT NULL, city_name VARCHAR(150) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uniq_user_city (user_id, city_key), FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS subscriptions (id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, city_key VARCHAR(100) NOT NULL, city_name VARCHAR(150) NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uniq_sub_user_city (user_id, city_key), FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS notifications (id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, city_key VARCHAR(100) NOT NULL, title VARCHAR(150) NOT NULL, message TEXT NOT NULL, is_read BOOLEAN NOT NULL DEFAULT FALSE, event_id VARCHAR(100) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uniq_user_event (user_id, event_id), FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)`);
      const [existingAdmin] = await pool.query("SELECT id FROM users WHERE email = ?", [ADMIN_EMAIL]);
      if (existingAdmin.length === 0) {
        const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
        await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'admin')", ["Administrator", ADMIN_EMAIL, hash]);
      }
      logJson("INFO", "db_ready", "MySQL siap", "startup");
      return;
    } catch (err) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error("Gagal terhubung ke MySQL");
}

function getUserFromHeader(req) {
  const userId = req.headers["x-user-id"];
  const role = req.headers["x-user-role"];
  const email = req.headers["x-user-email"];
  if (!userId || !role) return null;
  return { id: Number(userId), role, email };
}
function requireAuth(req, res, next) {
  const u = getUserFromHeader(req);
  if (!u) return res.status(401).json({ error: "Unauthorized" });
  req.user = u;
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") return res.status(403).json({ error: "Forbidden" });
  next();
}

app.get("/health", (req, res) => res.json({ status: "ok", service: "subscription-service" }));

app.post("/auth/register", async (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password || String(password).length < 6) return res.status(400).json({ error: "Data tidak lengkap" });
  const normalizedEmail = String(email).trim().toLowerCase();
  const [dup] = await pool.query("SELECT id FROM users WHERE email = ?", [normalizedEmail]);
  if (dup.length > 0) return res.status(409).json({ error: "Email sudah terdaftar" });
  const hash = await bcrypt.hash(String(password), 10);
  const [result] = await pool.query("INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'user')", [String(name).trim(), normalizedEmail, hash]);
  res.status(201).json({ message: "Registrasi berhasil", user: { id: result.insertId, name: String(name).trim(), email: normalizedEmail, role: "user" } });
});

app.post("/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "Email dan password wajib diisi" });
  const normalizedEmail = String(email).trim().toLowerCase();
  const [rows] = await pool.query("SELECT id, name, email, password_hash, role FROM users WHERE email = ?", [normalizedEmail]);
  if (rows.length === 0) return res.status(401).json({ error: "Email atau password salah" });
  const user = rows[0];
  if (!(await bcrypt.compare(String(password), user.password_hash))) return res.status(401).json({ error: "Email atau password salah" });
  const token = jwt.sign({ sub: user.id, email: user.email, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: "12h" });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.get("/favorites", requireAuth, async (req, res) => {
  const [rows] = await pool.query("SELECT id, city_key, city_name, created_at FROM favorites WHERE user_id = ? ORDER BY created_at DESC", [req.user.id]);
  res.json({ data: rows });
});
app.post("/favorites", requireAuth, async (req, res) => {
  const { city_name } = req.body || {};
  if (!city_name) return res.status(400).json({ error: "city_name wajib diisi" });
  const cleanName = String(city_name).trim();
  const cityKey = normalizeCityKey(cleanName) || cleanName.toLowerCase();
  await pool.query("INSERT INTO favorites (user_id, city_key, city_name) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE city_name = VALUES(city_name)", [req.user.id, cityKey, cleanName]);
  res.status(201).json({ message: "Tersimpan" });
});
app.delete("/favorites/:cityKey", requireAuth, async (req, res) => {
  const rawKey = String(req.params.cityKey).toLowerCase();
  const normKey = normalizeCityKey(rawKey);
  await pool.query("DELETE FROM favorites WHERE user_id = ? AND (city_key = ? OR city_key = ?)", [req.user.id, rawKey, normKey]);
  res.json({ message: "Dihapus" });
});

app.get("/subscriptions", requireAuth, async (req, res) => {
  const [rows] = await pool.query("SELECT id, city_key, city_name, is_active, created_at FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC", [req.user.id]);
  res.json({ data: rows });
});
app.post("/subscriptions", requireAuth, async (req, res) => {
  const { city_name } = req.body || {};
  if (!city_name) return res.status(400).json({ error: "city_name wajib diisi" });
  const cleanName = String(city_name).trim();
  const cityKey = normalizeCityKey(cleanName) || cleanName.toLowerCase();
  await pool.query("INSERT INTO subscriptions (user_id, city_key, city_name, is_active) VALUES (?, ?, ?, TRUE) ON DUPLICATE KEY UPDATE is_active = TRUE, city_name = VALUES(city_name)", [req.user.id, cityKey, cleanName]);
  res.status(201).json({ message: "Langganan aktif" });
});
app.delete("/subscriptions/:cityKey", requireAuth, async (req, res) => {
  const rawKey = String(req.params.cityKey).toLowerCase();
  const normKey = normalizeCityKey(rawKey);
  await pool.query("UPDATE subscriptions SET is_active = FALSE WHERE user_id = ? AND (city_key = ? OR city_key = ?)", [req.user.id, rawKey, normKey]);
  res.json({ message: "Langganan nonaktif" });
});

app.get("/notifications", requireAuth, async (req, res) => {
  const [rows] = await pool.query("SELECT id, city_key, title, message, is_read, event_id, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50", [req.user.id]);
  res.json({ data: rows });
});
app.patch("/notifications/:id/read", requireAuth, async (req, res) => {
  await pool.query("UPDATE notifications SET is_read = TRUE WHERE id = ? AND user_id = ?", [Number(req.params.id), req.user.id]);
  res.json({ message: "Dibaca" });
});

app.get("/admin/stats", requireAuth, requireAdmin, async (req, res) => {
  const [[usersCount]] = await pool.query("SELECT COUNT(*) AS total FROM users");
  const [[favCount]] = await pool.query("SELECT COUNT(*) AS total FROM favorites");
  const [[subCount]] = await pool.query("SELECT COUNT(*) AS total FROM subscriptions WHERE is_active = TRUE");
  const [[notifCount]] = await pool.query("SELECT COUNT(*) AS total FROM notifications");
  res.json({ total_users: usersCount.total, total_favorites: favCount.total, active_subscriptions: subCount.total, total_notifications: notifCount.total });
});

async function startRabbitConsumerWithRetry() {
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      const conn = await amqp.connect(RABBITMQ_URL);
      const ch = await conn.createChannel();
      await ch.assertExchange("weather.events", "topic", { durable: true });
      await ch.assertQueue("subscription.weather.updated", { durable: true });
      await ch.bindQueue("subscription.weather.updated", "weather.events", "weather.updated");
      ch.consume("subscription.weather.updated", async (msg) => {
        if (!msg) return;
        try {
          const event = JSON.parse(msg.content.toString());
          const eventId = event.event_id || `evt-${Date.now()}`;
          const data = event.data || {};
          const rawCityKey = String(data.city_key || "").trim().toLowerCase();
          const normCityKey = normalizeCityKey(rawCityKey || data.city_name || "");
          const cityName = data.city_name || rawCityKey;

          const [subs] = await pool.query(
            `SELECT DISTINCT user_id FROM subscriptions
             WHERE is_active = TRUE
               AND (
                 LOWER(city_key) = ?
                 OR LOWER(city_key) = ?
                 OR LOWER(city_name) LIKE ?
                 OR (? <> '' AND LOWER(city_key) LIKE ?)
               )`,
            [rawCityKey, normCityKey, `%${normCityKey}%`, normCityKey, `%${normCityKey}%`]
          );

          const title = `Update Cuaca: ${cityName}`;
          const message = `Suhu ${data.temperature_c}°C, kelembapan ${data.humidity_pct}%, kondisi ${data.condition}.`;

          for (const row of subs) {
            await pool.query(
              "INSERT IGNORE INTO notifications (user_id, city_key, title, message, event_id) VALUES (?, ?, ?, ?, ?)",
              [row.user_id, normCityKey || rawCityKey, title, message, eventId]
            );
          }

          logJson("INFO", "event_consumed", `Event ${eventId} diproses untuk ${subs.length} subscriber`, eventId, {
            city_key: normCityKey || rawCityKey,
            subscribers: subs.length,
          });
          ch.ack(msg);
        } catch (err) {
          logJson("ERROR", "event_consume_failed", err.message || "Gagal memproses event", "consumer");
          ch.nack(msg, false, false);
        }
      });
      conn.on("close", () => setTimeout(startRabbitConsumerWithRetry, 3000));
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

initDbWithRetry().then(() => {
  app.listen(PORT, "0.0.0.0", () => logJson("INFO", "service_started", `subscription-service berjalan di port ${PORT}`, "startup"));
  startRabbitConsumerWithRetry();
});
const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const PORT = Number(process.env.GATEWAY_PORT || 8000);
const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";
const WEATHER_URL = process.env.WEATHER_SERVICE_URL || "http://weather-service:5001";
const SUBSCRIPTION_URL = process.env.SUBSCRIPTION_SERVICE_URL || "http://subscription-service:5002";

const app = express();
app.use(cors());
app.use(express.json());

app.use((req, res, next) => {
  const reqId = req.headers["x-request-id"] || `req-${crypto.randomBytes(4).toString("hex")}`;
  req.reqId = reqId;
  res.setHeader("X-Request-Id", reqId);
  next();
});

function verifyJwtOptional(req, res, next) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return next();
  try {
    req.user = jwt.verify(auth.slice(7).trim(), JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: "Token JWT tidak valid", request_id: req.reqId });
  }
}
function requireJwt(req, res, next) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return res.status(401).json({ error: "Unauthorized", request_id: req.reqId });
  try {
    req.user = jwt.verify(auth.slice(7).trim(), JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: "Token JWT tidak valid", request_id: req.reqId });
  }
}
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") return res.status(403).json({ error: "Forbidden", request_id: req.reqId });
  next();
}

async function forwardRequest(req, res, targetUrl) {
  const headers = { "Content-Type": "application/json", "X-Request-Id": req.reqId };
  if (req.user) {
    headers["X-User-Id"] = String(req.user.sub);
    headers["X-User-Role"] = String(req.user.role);
    headers["X-User-Email"] = String(req.user.email || "");
  }
  try {
    const opts = { method: req.method, headers };
    if (!["GET", "HEAD"].includes(req.method)) opts.body = JSON.stringify(req.body || {});
    const upstream = await fetch(targetUrl, opts);
    const text = await upstream.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
    res.status(upstream.status).json(parsed);
  } catch (err) {
    res.status(503).json({ error: "Service tujuan tidak tersedia", request_id: req.reqId });
  }
}

app.get("/health", (req, res) => res.json({ status: "ok", service: "api-gateway" }));
app.post("/api/auth/register", (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/auth/register`));
app.post("/api/auth/login", (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/auth/login`));
app.get("/api/weather", verifyJwtOptional, (req, res) => {
  const qs = new URLSearchParams(req.query).toString();
  forwardRequest(req, res, `${WEATHER_URL}/weather${qs ? `?${qs}` : ""}`);
});
app.post("/api/weather/refresh", requireJwt, (req, res) => forwardRequest(req, res, `${WEATHER_URL}/weather/refresh`));
app.get("/api/weather/snapshots", requireJwt, requireAdmin, (req, res) => forwardRequest(req, res, `${WEATHER_URL}/weather/snapshots`));
app.get("/api/weather/health-detail", requireJwt, requireAdmin, (req, res) => forwardRequest(req, res, `${WEATHER_URL}/weather/health-detail`));
app.get("/api/favorites", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/favorites`));
app.post("/api/favorites", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/favorites`));
app.delete("/api/favorites/:cityKey", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/favorites/${encodeURIComponent(req.params.cityKey)}`));
app.get("/api/subscriptions", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/subscriptions`));
app.post("/api/subscriptions", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/subscriptions`));
app.delete("/api/subscriptions/:cityKey", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/subscriptions/${encodeURIComponent(req.params.cityKey)}`));
app.get("/api/notifications", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/notifications`));
app.patch("/api/notifications/:id/read", requireJwt, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/notifications/${encodeURIComponent(req.params.id)}/read`));
app.get("/api/admin/stats", requireJwt, requireAdmin, (req, res) => forwardRequest(req, res, `${SUBSCRIPTION_URL}/admin/stats`));

app.listen(PORT, "0.0.0.0", () => console.log(JSON.stringify({ service: "api-gateway", message: `running on ${PORT}` })));

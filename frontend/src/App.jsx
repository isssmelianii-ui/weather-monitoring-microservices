import { useEffect, useState } from "react";

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || "http://localhost:8000";
const QUICK_CITIES = ["Padang", "Bukittinggi", "Jakarta", "Bandung", "Yogyakarta", "Surabaya"];

function weatherIcon(code) {
  if (code === 0) return "☀️";
  if (code === 1 || code === 2) return "⛅";
  if (code === 3) return "☁️";
  if (code === 45 || code === 48) return "🌫️";
  if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82)) return "🌧️";
  if (code >= 95) return "⛈️";
  return "🌤️";
}

function weatherTheme(code) {
  if (code === 0 || code === 1) return "theme-clear";
  if ((code >= 51 && code <= 82) || code >= 95) return "theme-rain";
  return "theme-cloud";
}

function formatTime(iso) {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleString("id-ID", {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}

export default function App() {
  const [cityInput, setCityInput] = useState("Padang");
  const [weather, setWeather] = useState(null);
  const [warning, setWarning] = useState("");
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState("");

  const [token, setToken] = useState(() => localStorage.getItem("ww_token") || "");
  const [user, setUser] = useState(() => {
    try { return JSON.parse(localStorage.getItem("ww_user") || "null"); } catch { return null; }
  });

  const [authModal, setAuthModal] = useState(null);
  const [authForm, setAuthForm] = useState({ name: "", email: "", password: "" });

  const [favorites, setFavorites] = useState([]);
  const [subscriptions, setSubscriptions] = useState([]);
  const [notifications, setNotifications] = useState([]);

  const [activeTab, setActiveTab] = useState("weather");
  const [adminStats, setAdminStats] = useState(null);
  const [healthDetail, setHealthDetail] = useState(null);
  const [snapshots, setSnapshots] = useState([]);

  function showToast(msg) {
    setToast(msg);
    setTimeout(() => setToast(""), 4200);
  }

  async function fetchWeather(city = "Padang") {
    setLoading(true);
    setWarning("");
    try {
      const res = await fetch(`${GATEWAY_URL}/api/weather?city=${encodeURIComponent(city)}`);
      const json = await res.json();
      if (!res.ok) return showToast(json.error || "Gagal memuat cuaca");
      setWeather(json.data);
      setCityInput(city);
      if (json.warning) setWarning(json.warning);
    } catch {
      showToast("API Gateway tidak terjangkau");
    } finally {
      setLoading(false);
    }
  }

  async function refreshWeather(overrideCity) {
    if (!token) {
      setAuthModal("login");
      return showToast("Silakan login untuk manual refresh & notifikasi");
    }
    const targetCity = overrideCity || weather?.city_name?.split(",")[0] || cityInput || "Padang";
    setLoading(true);
    try {
      const res = await fetch(`${GATEWAY_URL}/api/weather/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ city: targetCity }),
      });
      const json = await res.json();
      if (!res.ok) return showToast(json.error || "Gagal refresh cuaca");
      if (!overrideCity) {
        setWeather(json.data);
        setWarning(json.warning || "");
      }
      showToast(`Diperbarui: ${targetCity} (event weather.updated dikirim)`);
      await loadUserData(token);
      if (user?.role === "admin") await loadAdminData(token);
    } finally {
      setLoading(false);
    }
  }

  async function refreshAllSnapshots() {
    if (!snapshots.length) return showToast("Belum ada kota di snapshot");
    setLoading(true);
    try {
      for (const s of snapshots) {
        const name = s.city_name?.split(",")[0] || s.city_key;
        await fetch(`${GATEWAY_URL}/api/weather/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ city: name }),
        });
      }
      showToast(`Berhasil memicu refresh untuk ${snapshots.length} kota`);
      await loadAdminData(token);
      await loadUserData(token);
    } finally {
      setLoading(false);
    }
  }

  async function loadUserData(jwtToken = token) {
    if (!jwtToken) return;
    const headers = { Authorization: `Bearer ${jwtToken}` };
    const [favRes, subRes, notifRes] = await Promise.all([
      fetch(`${GATEWAY_URL}/api/favorites`, { headers }),
      fetch(`${GATEWAY_URL}/api/subscriptions`, { headers }),
      fetch(`${GATEWAY_URL}/api/notifications`, { headers }),
    ]);
    if (favRes.ok) setFavorites((await favRes.json()).data || []);
    if (subRes.ok) setSubscriptions((await subRes.json()).data || []);
    if (notifRes.ok) setNotifications((await notifRes.json()).data || []);
  }

  async function loadAdminData(jwtToken = token) {
    if (!jwtToken) return;
    const headers = { Authorization: `Bearer ${jwtToken}` };
    const [statsRes, healthRes, snapRes] = await Promise.all([
      fetch(`${GATEWAY_URL}/api/admin/stats`, { headers }),
      fetch(`${GATEWAY_URL}/api/weather/health-detail`, { headers }),
      fetch(`${GATEWAY_URL}/api/weather/snapshots`, { headers }),
    ]);
    if (statsRes.ok) setAdminStats(await statsRes.json());
    if (healthRes.ok) setHealthDetail(await healthRes.json());
    if (snapRes.ok) setSnapshots((await snapRes.json()).data || []);
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const endpoint = authModal === "register" ? "/api/auth/register" : "/api/auth/login";
    const res = await fetch(`${GATEWAY_URL}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(authForm),
    });
    const json = await res.json();
    if (!res.ok) return showToast(json.error || "Autentikasi gagal");
    if (authModal === "register") {
      showToast("Registrasi berhasil, silakan login");
      return setAuthModal("login");
    }
    localStorage.setItem("ww_token", json.token);
    localStorage.setItem("ww_user", JSON.stringify(json.user));
    setToken(json.token);
    setUser(json.user);
    setAuthModal(null);
    showToast(`Selamat datang, ${json.user.name}`);
    await loadUserData(json.token);
    if (json.user.role === "admin") await loadAdminData(json.token);
  }

  function logout() {
    localStorage.removeItem("ww_token");
    localStorage.removeItem("ww_user");
    setToken("");
    setUser(null);
    setFavorites([]);
    setSubscriptions([]);
    setNotifications([]);
    setActiveTab("weather");
    showToast("Anda telah logout");
  }

  async function addFavorite() {
    if (!token) return setAuthModal("login");
    const cityName = weather?.city_name || cityInput;
    await fetch(`${GATEWAY_URL}/api/favorites`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ city_name: cityName }),
    });
    showToast(`Disimpan ke favorit: ${cityName}`);
    loadUserData();
  }

  async function removeFavorite(cityKey) {
    await fetch(`${GATEWAY_URL}/api/favorites/${encodeURIComponent(cityKey)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    showToast("Favorit dihapus");
    loadUserData();
  }

  async function toggleSubscription(cityNameArg, cityKeyArg) {
    if (!token) return setAuthModal("login");
    const key = (cityKeyArg || weather?.city_key || cityInput).toLowerCase();
    const cityName = cityNameArg || weather?.city_name || cityInput;
    const active = subscriptions.some((s) => s.city_key === key && s.is_active);
    if (active) {
      await fetch(`${GATEWAY_URL}/api/subscriptions/${encodeURIComponent(key)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      showToast(`Langganan dihentikan: ${cityName}`);
    } else {
      await fetch(`${GATEWAY_URL}/api/subscriptions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ city_name: cityName }),
      });
      showToast(`Langganan aktif: ${cityName}`);
    }
    loadUserData();
  }

  async function markRead(id) {
    await fetch(`${GATEWAY_URL}/api/notifications/${id}/read`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}` },
    });
    loadUserData();
  }

  useEffect(() => {
    fetchWeather("Padang");
    if (token) {
      loadUserData(token);
      if (user?.role === "admin") loadAdminData(token);
    }
  }, []);

  const currentKey = weather?.city_key || "";
  const isSubscribed = subscriptions.some((s) => s.city_key === currentKey && s.is_active);
  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>🌤️ WeatherWatch</span>
          <span className="brand-sub">Microservices</span>
        </div>
        <div className="nav-actions">
          <button className={`btn ${activeTab === "weather" ? "active" : ""}`} onClick={() => setActiveTab("weather")}>
            Cuaca
          </button>
          {user?.role === "admin" && (
            <button
              className={`btn ${activeTab === "admin" ? "active" : ""}`}
              onClick={() => { setActiveTab("admin"); loadAdminData(); }}
            >
              Admin Dashboard
            </button>
          )}
          {!user ? (
            <>
              <button className="btn" onClick={() => setAuthModal("register")}>Register</button>
              <button className="btn primary" onClick={() => setAuthModal("login")}>Sign in</button>
            </>
          ) : (
            <>
              <span className="muted">{user.name} · <strong>{user.role}</strong></span>
              <button className="btn" onClick={logout}>Logout</button>
            </>
          )}
        </div>
      </header>

      {toast && <div className="toast">{toast}</div>}

      {activeTab === "weather" && (
        <>
          <form
            className="search-row"
            onSubmit={(e) => { e.preventDefault(); fetchWeather(cityInput); }}
          >
            <input
              value={cityInput}
              onChange={(e) => setCityInput(e.target.value)}
              placeholder="Cari kota atau lokasi (contoh: Padang, Jakarta, Bandung)..."
            />
            <button className="btn primary" type="submit" disabled={loading}>
              {loading ? "Memuat..." : "Cari Cuaca"}
            </button>
            <button className="btn warn" type="button" onClick={() => refreshWeather()} disabled={loading}>
              ↻ Manual Refresh
            </button>
          </form>

          <div className="quick-cities">
            <span className="muted">Kota cepat:</span>
            {QUICK_CITIES.map((c) => (
              <button key={c} className="chip-btn" onClick={() => fetchWeather(c)}>
                {c}
              </button>
            ))}
          </div>

          {weather && (
            <section className={`hero-card ${weather.is_stale ? "stale" : weatherTheme(weather.current?.weather_code)}`}>
              <div className="hero-top">
                <div>
                  <span className={`badge ${weather.is_stale ? "warn" : "ok"}`}>
                    {weather.is_stale ? "FALLBACK · DATA TERAKHIR" : "LIVE · OPEN-METEO"}
                  </span>
                  <h1 style={{ margin: "10px 0 4px", fontSize: "2rem" }}>{weather.city_name}</h1>
                  <div className="muted">
                    {weather.current?.condition} · Diperbarui: {formatTime(weather.updated_at)}
                  </div>
                </div>
                <div className="temp-wrap">
                  <div className="weather-emoji">{weatherIcon(weather.current?.weather_code)}</div>
                  <div className="temp-big">{weather.current?.temperature_c}°C</div>
                </div>
              </div>

              {warning && <p style={{ color: "#fde68a", marginTop: 12, marginBottom: 0 }}>⚠️ {warning}</p>}

              <div className="metrics-grid">
                <div className="metric-box">
                  <div className="metric-label">Kelembapan</div>
                  <div className="metric-val">{weather.current?.humidity_pct}%</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Kecepatan Angin</div>
                  <div className="metric-val">{weather.current?.wind_kmh} km/j</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Peluang Hujan</div>
                  <div className="metric-val">{weather.current?.precipitation_prob_pct}%</div>
                </div>
                <div className="metric-box">
                  <div className="metric-label">Sumber Data</div>
                  <div className="metric-val">{weather.source?.toUpperCase()}</div>
                </div>
              </div>

              <div style={{ display: "flex", gap: 10, marginTop: 18, flexWrap: "wrap" }}>
                <button className="btn" onClick={addFavorite}>⭐ Simpan Favorit</button>
                <button className={`btn ${isSubscribed ? "active" : ""}`} onClick={() => toggleSubscription()}>
                  {isSubscribed ? "🔔 Berlangganan Aktif (Klik Stop)" : "🔕 Langganan Notifikasi"}
                </button>
              </div>

              <div className="forecast-title">Prakiraan 5 Hari</div>
              <div className="forecast-grid">
                {(weather.forecast_daily || []).map((d) => (
                  <div key={d.date} className="forecast-item">
                    <div className="muted">{d.date}</div>
                    <div style={{ fontSize: "1.6rem", margin: "6px 0" }}>{weatherIcon(d.weather_code)}</div>
                    <div style={{ fontWeight: 700 }}>{d.temp_min_c}° – {d.temp_max_c}°C</div>
                    <div className="muted" style={{ marginTop: 4 }}>{d.condition}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {user && (
            <div className="grid-2">
              <div className="panel">
                <div className="panel-head">
                  <h3>⭐ Lokasi Favorit ({favorites.length})</h3>
                </div>
                {favorites.map((f) => (
                  <div key={f.city_key} className="fav-row">
                    <button className="btn sm" onClick={() => fetchWeather(f.city_name.split(",")[0])}>
                      {f.city_name}
                    </button>
                    <button className="btn danger" onClick={() => removeFavorite(f.city_key)}>
                      Hapus
                    </button>
                  </div>
                ))}
                {favorites.length === 0 && <span className="muted">Belum ada lokasi favorit.</span>}
                <div className="muted" style={{ marginTop: 14 }}>
                  Langganan aktif:{" "}
                  <strong>
                    {subscriptions.filter((s) => s.is_active).map((s) => s.city_name).join(", ") || "-"}
                  </strong>
                </div>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <h3>🔔 Notifikasi In-App ({unreadCount} baru)</h3>
                  <button className="btn sm" onClick={() => loadUserData()}>↻ Muat ulang</button>
                </div>
                {notifications.map((n) => (
                  <div key={n.id} className={`notif-item ${!n.is_read ? "unread" : ""}`}>
                    <div>
                      <strong>{n.title}</strong>
                      <div className="muted">{n.message}</div>
                      <div className="muted" style={{ fontSize: "0.75rem", marginTop: 2 }}>{formatTime(n.created_at)}</div>
                    </div>
                    {!n.is_read && (
                      <button className="btn sm" onClick={() => markRead(n.id)}>Dibaca</button>
                    )}
                  </div>
                ))}
                {notifications.length === 0 && <span className="muted">Belum ada notifikasi. Klik Manual Refresh pada kota yang di-subscribe.</span>}
              </div>
            </div>
          )}
        </>
      )}

      {activeTab === "admin" && user?.role === "admin" && (
        <section className="panel">
          <div className="panel-head">
            <h3>🛠️ Admin Monitoring Panel</h3>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn sm" onClick={() => loadAdminData()}>↻ Muat Data</button>
              <button className="btn warn sm" onClick={refreshAllSnapshots} disabled={loading}>
                ↻ Refresh Semua Kota
              </button>
            </div>
          </div>

          {adminStats && (
            <div className="stats-grid">
              <div className="stat-card">
                <div className="muted">Total User</div>
                <div className="stat-num">{adminStats.total_users}</div>
              </div>
              <div className="stat-card">
                <div className="muted">Total Favorit</div>
                <div className="stat-num">{adminStats.total_favorites}</div>
              </div>
              <div className="stat-card">
                <div className="muted">Langganan Aktif</div>
                <div className="stat-num">{adminStats.active_subscriptions}</div>
              </div>
              <div className="stat-card">
                <div className="muted">Notifikasi Terkirim</div>
                <div className="stat-num">{adminStats.total_notifications}</div>
              </div>
            </div>
          )}

          {healthDetail && (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
              <span className={`badge ${healthDetail.circuit_breaker?.status === "CLOSED" ? "ok" : "err"}`}>
                Circuit Breaker: {healthDetail.circuit_breaker?.status}
              </span>
              <span className={`badge ${healthDetail.force_fail_mode ? "warn" : "ok"}`}>
                Force Fail Mode: {String(healthDetail.force_fail_mode)}
              </span>
              <span className="badge ok">Cached Cities: {healthDetail.total_cached_cities}</span>
            </div>
          )}

          <table>
            <thead>
              <tr>
                <th>Kota</th>
                <th>Suhu</th>
                <th>Source</th>
                <th>Stale</th>
                <th>Updated At</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((s) => (
                <tr key={s.city_key}>
                  <td>{s.city_name}</td>
                  <td>{s.current?.temperature_c}°C</td>
                  <td><span className={`badge ${s.source === "live" ? "ok" : "warn"}`}>{s.source}</span></td>
                  <td>{String(s.is_stale)}</td>
                  <td>{formatTime(s.updated_at)}</td>
                  <td>
                    <button className="btn sm" onClick={() => refreshWeather(s.city_name?.split(",")[0] || s.city_key)}>
                      Refresh
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {authModal && (
        <div className="modal-backdrop" onClick={() => setAuthModal(null)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleAuthSubmit}>
            <h3 style={{ margin: 0 }}>{authModal === "register" ? "Daftar Akun Baru" : "Login WeatherWatch"}</h3>
            {authModal === "register" && (
              <input
                placeholder="Nama lengkap"
                value={authForm.name}
                onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                required
              />
            )}
            <input
              type="email"
              placeholder="Email"
              value={authForm.email}
              onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
              required
            />
            <input
              type="password"
              placeholder="Password (min 6 karakter)"
              value={authForm.password}
              onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
              required
            />
            <button className="btn primary" type="submit">
              {authModal === "register" ? "Daftar" : "Masuk"}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => setAuthModal(authModal === "register" ? "login" : "register")}
            >
              {authModal === "register" ? "Sudah punya akun? Login" : "Belum punya akun? Daftar"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
import os
import json
import time
import uuid
import logging
from datetime import datetime, timezone

import requests
import pika
from flask import Flask, request, jsonify
from pymongo import MongoClient

PORT = int(os.getenv("WEATHER_PORT", "5001"))
MONGO_URI = os.getenv("MONGO_URI", "mongodb://mongo:27017/weather_db")
RABBITMQ_URL = os.getenv("RABBITMQ_URL", "amqp://guest:guest@rabbitmq:5672/")
DEFAULT_CITY = os.getenv("DEFAULT_CITY", "Padang")
OPEN_METEO_TIMEOUT = float(os.getenv("OPEN_METEO_TIMEOUT_SEC", "3"))
OPEN_METEO_RETRIES = int(os.getenv("OPEN_METEO_MAX_RETRIES", "2"))
FORCE_FAIL = os.getenv("FORCE_WEATHER_API_FAIL", "false").lower() == "true"

CB_FAILURE_THRESHOLD = 3
CB_RECOVERY_SECONDS = 30

logger = logging.getLogger("weather-service")
logger.setLevel(logging.INFO)
logger.addHandler(logging.StreamHandler())

def log_json(level, event, message, request_id=None, **extra):
    payload = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "level": level,
        "service": "weather-service",
        "request_id": request_id or request.headers.get("X-Request-Id", "no-req-id"),
        "event": event,
        "message": message,
        **extra,
    }
    logger.info(json.dumps(payload, ensure_ascii=False))

mongo_client = MongoClient(MONGO_URI)
db = mongo_client.get_default_database()
snapshots_col = db["weather_snapshots"]
snapshots_col.create_index("city_key", unique=True)

cb_state = {
    "status": "CLOSED",
    "failures": 0,
    "opened_at": None,
    "last_error": None,
}

def cb_allow_request():
    if cb_state["status"] == "OPEN":
        elapsed = time.time() - cb_state["opened_at"]
        return elapsed >= CB_RECOVERY_SECONDS
    return True

def cb_record_success():
    cb_state["status"] = "CLOSED"
    cb_state["failures"] = 0
    cb_state["opened_at"] = None
    cb_state["last_error"] = None

def cb_record_failure(err_msg):
    cb_state["failures"] += 1
    cb_state["last_error"] = err_msg
    if cb_state["failures"] >= CB_FAILURE_THRESHOLD:
        cb_state["status"] = "OPEN"
        cb_state["opened_at"] = time.time()

WMO_LABELS = {
    0: "Cerah",
    1: "Cerah berawan",
    2: "Berawan sebagian",
    3: "Mendung",
    45: "Berkabut",
    48: "Berkabut tebal",
    51: "Gerimis ringan",
    53: "Gerimis sedang",
    55: "Gerimis lebat",
    61: "Hujan ringan",
    63: "Hujan sedang",
    65: "Hujan lebat",
    80: "Hujan lokal ringan",
    81: "Hujan lokal sedang",
    82: "Hujan lokal lebat",
    95: "Badai petir",
}

def wmo_to_text(code):
    return WMO_LABELS.get(code, "Berawan")

def http_get_with_retry(url, params, req_id):
    if FORCE_FAIL:
        raise RuntimeError("FORCE_WEATHER_API_FAIL is enabled (simulasi gagal)")
    last_err = None
    for attempt in range(1, OPEN_METEO_RETRIES + 2):
        try:
            resp = requests.get(url, params=params, timeout=OPEN_METEO_TIMEOUT)
            resp.raise_for_status()
            return resp.json()
        except Exception as e:
            last_err = e
            log_json("WARN", "external_api_retry", f"Gagal panggil Open-Meteo (percobaan {attempt})", request_id=req_id, url=url, error=str(e))
            if attempt <= OPEN_METEO_RETRIES:
                time.sleep(0.5 * attempt)
    raise last_err

def fetch_from_open_meteo(city_name, req_id):
    geo_data = http_get_with_retry("https://geocoding-api.open-meteo.com/v1/search", {"name": city_name, "count": 1, "language": "id"}, req_id)
    results = geo_data.get("results") or []
    if not results:
        raise ValueError(f"Lokasi '{city_name}' tidak ditemukan")
    place = results[0]
    lat = place["latitude"]
    lon = place["longitude"]
    display_name = f"{place['name']}, {place.get('country', '')}".strip(", ")

    fc_data = http_get_with_retry(
        "https://api.open-meteo.com/v1/forecast",
        {
            "latitude": lat,
            "longitude": lon,
            "current": "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,precipitation_probability",
            "daily": "weather_code,temperature_2m_max,temperature_2m_min",
            "forecast_days": 5,
            "timezone": "auto",
        },
        req_id,
    )
    cur = fc_data.get("current", {})
    daily = fc_data.get("daily", {})
    forecast_daily = []
    dates = daily.get("time", [])
    for i in range(len(dates)):
        code = daily["weather_code"][i]
        forecast_daily.append({
            "date": dates[i],
            "temp_min_c": daily["temperature_2m_min"][i],
            "temp_max_c": daily["temperature_2m_max"][i],
            "condition": wmo_to_text(code),
            "weather_code": code,
        })
    code_now = cur.get("weather_code", 2)
    return {
        "city_key": city_name.strip().lower(),
        "city_name": display_name,
        "latitude": lat,
        "longitude": lon,
        "current": {
            "temperature_c": cur.get("temperature_2m"),
            "humidity_pct": cur.get("relative_humidity_2m"),
            "wind_kmh": cur.get("wind_speed_10m"),
            "precipitation_prob_pct": cur.get("precipitation_probability", 0),
            "condition": wmo_to_text(code_now),
            "weather_code": code_now,
        },
        "forecast_daily": forecast_daily,
        "source": "live",
        "is_stale": False,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

def publish_weather_updated(snapshot, req_id):
    event = {
        "event_id": f"evt-{uuid.uuid4()}",
        "event_type": "weather.updated",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "request_id": req_id,
        "data": {
            "city_key": snapshot["city_key"],
            "city_name": snapshot["city_name"],
            "temperature_c": snapshot["current"]["temperature_c"],
            "humidity_pct": snapshot["current"]["humidity_pct"],
            "condition": snapshot["current"]["condition"],
            "source": snapshot["source"],
        },
    }
    try:
        conn = pika.BlockingConnection(pika.URLParameters(RABBITMQ_URL))
        ch = conn.channel()
        ch.exchange_declare(exchange="weather.events", exchange_type="topic", durable=True)
        ch.basic_publish(exchange="weather.events", routing_key="weather.updated", body=json.dumps(event), properties=pika.BasicProperties(delivery_mode=2))
        conn.close()
        log_json("INFO", "event_published", "Event weather.updated terkirim", request_id=req_id, event_id=event["event_id"], city=snapshot["city_key"])
    except Exception as e:
        log_json("ERROR", "event_publish_failed", "Gagal publish ke RabbitMQ", request_id=req_id, error=str(e))

def get_weather_with_fallback(city_name, req_id, publish_event=False):
    city_key = city_name.strip().lower()
    if not cb_allow_request():
        cached = snapshots_col.find_one({"city_key": city_key}, {"_id": 0})
        if cached:
            cached["source"] = "cache"
            cached["is_stale"] = True
            return cached, 200, "Circuit breaker terbuka; menampilkan data terakhir"
        return None, 503, "External API sedang gangguan dan belum ada data terakhir"
    try:
        snapshot = fetch_from_open_meteo(city_name, req_id)
        cb_record_success()
        snapshots_col.update_one({"city_key": city_key}, {"$set": snapshot}, upsert=True)
        if publish_event:
            publish_weather_updated(snapshot, req_id)
        return snapshot, 200, None
    except ValueError as not_found:
        return None, 404, str(not_found)
    except Exception as e:
        cb_record_failure(str(e))
        cached = snapshots_col.find_one({"city_key": city_key}, {"_id": 0})
        if cached:
            cached["source"] = "cache"
            cached["is_stale"] = True
            return cached, 200, "External API gagal; menampilkan data terakhir"
        return None, 503, "External API gagal dan data terakhir belum tersedia"

app = Flask(__name__)

@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok", "service": "weather-service"})

@app.route("/weather", methods=["GET"])
def get_weather():
    req_id = request.headers.get("X-Request-Id", f"req-{uuid.uuid4().hex[:8]}")
    city = request.args.get("city", DEFAULT_CITY).strip() or DEFAULT_CITY
    data, status, note = get_weather_with_fallback(city, req_id, publish_event=False)
    if not data:
        return jsonify({"error": note, "request_id": req_id}), status
    resp = {"data": data, "request_id": req_id}
    if note:
        resp["warning"] = note
    return jsonify(resp), 200

@app.route("/weather/refresh", methods=["POST"])
def refresh_weather():
    req_id = request.headers.get("X-Request-Id", f"req-{uuid.uuid4().hex[:8]}")
    body = request.get_json(silent=True) or {}
    city = (body.get("city") or DEFAULT_CITY).strip()
    data, status, note = get_weather_with_fallback(city, req_id, publish_event=True)
    if not data:
        return jsonify({"error": note, "request_id": req_id}), status
    resp = {"message": "Cuaca diperbarui", "data": data, "request_id": req_id}
    if note:
        resp["warning"] = note
    return jsonify(resp), 200

@app.route("/weather/snapshots", methods=["GET"])
def list_snapshots():
    docs = list(snapshots_col.find({}, {"_id": 0}).sort("updated_at", -1))
    return jsonify({"data": docs, "total": len(docs)}), 200

@app.route("/weather/health-detail", methods=["GET"])
def health_detail():
    return jsonify({
        "service": "weather-service",
        "force_fail_mode": FORCE_FAIL,
        "circuit_breaker": cb_state,
        "total_cached_cities": snapshots_col.count_documents({}),
    }), 200

if __name__ == "__main__":
    log_json("INFO", "service_started", f"weather-service berjalan di port {PORT}", request_id="startup")
    app.run(host="0.0.0.0", port=PORT)

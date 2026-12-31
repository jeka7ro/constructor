from fastapi import FastAPI, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from contextlib import asynccontextmanager
from typing import Optional
import os
from datetime import datetime, timedelta
from dotenv import load_dotenv
from pathlib import Path

load_dotenv()

# Import routers
from app.api import (
    auth, admin_auth, admin_users, admin_sites, admin_roles, photo_upload, admin_invoices,
    admin_reports, clockin, timesheets, teams, sites, site_photos,
    admin_teams, admin_vehicles, warehouse, admin_clients, admin_vehicle_categories,
    admin_material_requests, user_material_requests, user_warehouse, user_notifications,
    alerts, admin_complaints, admin_accommodations, admin_expenses, admin_emergencies,
    public_tenant, admin_work_orders, admin_pricing, admin_organizations, admin_transport,
    admin_leaves, calendar_sync, public_work_orders, worker_orders,
    admin_logistics, public_calculator, gps_verification, devis_online, admin_backups,
    webhooks
)
from apscheduler.schedulers.background import BackgroundScheduler
from app.services.backup_service import run_backup
from app.services.robaws_scraper import run_all_scrapers
from app.services.flespi_service import poll_flespi_devices

import threading
import time as _keepalive_time
import requests as _keepalive_requests

_scheduler_stop = threading.Event()

def _keepalive_loop():
    """Ping self every 14 minutes to prevent Render free tier from sleeping."""
    _keepalive_time.sleep(30)  # wait for server to fully start
    while not _scheduler_stop.is_set():
        try:
            app_url = os.getenv("APP_URL", "http://localhost:8000")
            _keepalive_requests.get(
                f"{app_url}/api/health",
                timeout=10
            )
            print("💓 Keep-alive ping sent")
        except Exception:
            pass
        _scheduler_stop.wait(14 * 60)  # ping every 14 minutes

def _daily_clockin_loop():
    """Background thread: auto-clock-in test workers at ~08:05 Romanian time."""
    import time as time_mod
    from app.timezone import now_ro, today_ro
    last_run_date = None
    while not _scheduler_stop.is_set():
        now = now_ro()
        today = today_ro()
        # Run once per day after 08:05 Romanian time
        if now.hour >= 8 and last_run_date != today:
            try:
                from seed_test_workers import auto_clockin_today
                from app.database import SessionLocal
                from app.models import User
                db = SessionLocal()
                users = db.query(User).filter(User.employee_code.like("TEST%"), User.is_active == True).all()
                if users:
                    auto_clockin_today(db, users)
                    print(f"🤖 Auto clock-in done for {len(users)} test workers")
                db.close()
            except Exception as e:
                print(f"⚠️  Auto clock-in error: {e}")
            last_run_date = today
        _scheduler_stop.wait(60)  # check every 60s



def _run_migrations(engine):
    """Auto-add any missing columns to keep DB in sync with models."""
    from sqlalchemy import text
    migrations = [
        "ALTER TABLE construction_sites ADD COLUMN IF NOT EXISTS lunch_break_start VARCHAR(10);",
        "ALTER TABLE construction_sites ADD COLUMN IF NOT EXISTS lunch_break_end VARCHAR(10);",
        "ALTER TABLE construction_sites ADD COLUMN IF NOT EXISTS max_overtime_minutes INTEGER DEFAULT 0;",
        "ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS chassis_number VARCHAR(100);",
        "ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS documents JSONB;",
        "ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS sand_capacity_tons FLOAT;",
        "ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS daily_fixed_cost_eur FLOAT;",
        "ALTER TABLE organizations ADD COLUMN IF NOT EXISTS voice_quote_enabled BOOLEAN DEFAULT TRUE;",
        "ALTER TABLE organizations ADD COLUMN IF NOT EXISTS voice_quote_group_id VARCHAR(120);",
        "ALTER TABLE organizations ADD COLUMN IF NOT EXISTS voice_quote_allowed_phones TEXT;",
        "ALTER TABLE organizations ADD COLUMN IF NOT EXISTS telegram_assistant_enabled BOOLEAN DEFAULT FALSE;",
        "ALTER TABLE organizations ADD COLUMN IF NOT EXISTS telegram_assistant_bot_token TEXT;",
        "ALTER TABLE organizations ADD COLUMN IF NOT EXISTS telegram_assistant_chat_ids TEXT;",
        "ALTER TABLE teams ADD COLUMN IF NOT EXISTS whatsapp_group_id VARCHAR(120);",
        "ALTER TABLE teams ADD COLUMN IF NOT EXISTS default_vehicle_id VARCHAR(36);",
        """CREATE TABLE IF NOT EXISTS equipment_daily_logs (
            id VARCHAR(36) PRIMARY KEY,
            vehicle_id VARCHAR(36) NOT NULL,
            site_id VARCHAR(36),
            operator_id VARCHAR(36),
            date DATE NOT NULL,
            is_used BOOLEAN DEFAULT TRUE,
            refueled BOOLEAN DEFAULT FALSE,
            refuel_liters FLOAT DEFAULT 0,
            notes TEXT,
            created_at TIMESTAMP DEFAULT NOW()
        );""",
        """CREATE TABLE IF NOT EXISTS warehouse_items (
            id VARCHAR(36) PRIMARY KEY,
            organization_id VARCHAR(36) NOT NULL,
            name VARCHAR(255) NOT NULL,
            category VARCHAR(50) NOT NULL,
            unit VARCHAR(20) NOT NULL,
            total_quantity FLOAT DEFAULT 0.0 NOT NULL,
            created_at TIMESTAMP DEFAULT NOW(),
            updated_at TIMESTAMP DEFAULT NOW()
        );""",
        """CREATE TABLE IF NOT EXISTS warehouse_transactions (
            id VARCHAR(36) PRIMARY KEY,
            item_id VARCHAR(36) NOT NULL,
            transaction_type VARCHAR(10) NOT NULL,
            quantity FLOAT NOT NULL,
            date DATE NOT NULL,
            operated_by_id VARCHAR(36),
            assigned_to_user_id VARCHAR(36),
            assigned_to_vehicle_id VARCHAR(36),
            site_id VARCHAR(36),
            notes TEXT,
            attachment_url VARCHAR(255),
            created_at TIMESTAMP DEFAULT NOW()
        );""",
        # Postgres migration to drop foreign key for operated_by_id if it was created
        "ALTER TABLE warehouse_transactions DROP CONSTRAINT IF EXISTS warehouse_transactions_operated_by_id_fkey;",
        "ALTER TABLE warehouse_transactions ADD COLUMN IF NOT EXISTS site_id VARCHAR(36);",
                "ALTER TABLE warehouse_transactions ADD COLUMN IF NOT EXISTS attachment_url VARCHAR(255);",
        """CREATE TABLE IF NOT EXISTS expenses (
            id VARCHAR(36) PRIMARY KEY,
            organization_id VARCHAR(36) NOT NULL,
            site_id VARCHAR(36) NOT NULL,
            user_id VARCHAR(36),
            category VARCHAR(50) NOT NULL,
            amount FLOAT NOT NULL,
            currency VARCHAR(10) DEFAULT 'RON',
            date DATE NOT NULL,
            description TEXT,
            document_url VARCHAR(255),
            created_at TIMESTAMP DEFAULT NOW(),
            updated_at TIMESTAMP DEFAULT NOW()
        );""",
        # Two-step return workflow
        "ALTER TABLE warehouse_items ADD COLUMN IF NOT EXISTS is_lost BOOLEAN DEFAULT FALSE;",
        "ALTER TABLE warehouse_items ADD COLUMN IF NOT EXISTS pending_return BOOLEAN DEFAULT FALSE;",
        "ALTER TABLE warehouse_items ADD COLUMN IF NOT EXISTS pending_return_at TIMESTAMP;",
        "ALTER TABLE warehouse_items ADD COLUMN IF NOT EXISTS pending_return_by_id VARCHAR(36);",
        # Live GPS tracking
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_lat FLOAT;",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_lng FLOAT;",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMP;",
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS last_speed FLOAT;",
    ]
    try:
        with engine.connect() as conn:
            for sql in migrations:
                try:
                    conn.execute(text(sql))
                except Exception:
                    pass
            conn.commit()
        print("✅ DB migrations applied.")
    except Exception as e:
        print(f"⚠️  Migration warning: {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup — auto-create tables (needed for fresh PostgreSQL)
    from app.database import engine, Base, warmup_pool
    from app import models  # noqa: ensure all models are imported
    # Base.metadata.create_all(bind=engine)
    # _run_migrations(engine)
    
    # Try to warm up pool to see if connection is alive, but don't block
    # try:
    #     warmup_pool()
    # except Exception as e:
    #     print("Warmup failed but continuing...", e)
        
    print("🚀 Starting Pontaj Digital API...")

    # Start daily scheduler
    # t = threading.Thread(target=_daily_clockin_loop, daemon=True)
    # t.start()
    print("📅 Daily auto-clock-in scheduler DISABLED explicitly by user")

    # Start keep-alive thread (prevents Render free tier from sleeping)
    ka = threading.Thread(target=_keepalive_loop, daemon=True)
    ka.start()
    print("💓 Keep-alive thread started (pings every 14 min)")

    # Background Scheduler
    scheduler = BackgroundScheduler()
    # Robaws Scraper Background Scheduler DEZACTIVAT EXPLICIT LA CEREREA UTILIZATORULUI
    # scheduler.add_job(run_all_scrapers, 'interval', hours=2)
    print("🤖 Robaws Scraper Scheduler DEZACTIVAT explicit la cererea utilizatorului")
    # Backup automat la fiecare 4 ore (primul rulează după 60 secunde)
    scheduler.add_job(run_backup, 'interval', hours=4, next_run_time=datetime.now() + timedelta(seconds=60))
    
    # Flespi GPS sync la fiecare 1 minut
    scheduler.add_job(poll_flespi_devices, 'interval', minutes=1, next_run_time=datetime.now() + timedelta(seconds=10))

    # Rezumat zilnic planificare de mâine pe WhatsApp (verifică ora configurată în Setări, prod-only, 1 mesaj/zi)
    from app.services.daily_planning_summary import check_and_send_daily_tomorrow_summaries
    scheduler.add_job(check_and_send_daily_tomorrow_summaries, 'interval', minutes=1, next_run_time=datetime.now() + timedelta(seconds=35))

    # Sync automat Email Inbox (IMAP read-only PEEK) — rulează doar pentru organizațiile cu IMAP activat
    from app.services.email_inbox_service import sync_all_enabled_inboxes
    scheduler.add_job(sync_all_enabled_inboxes, 'interval', minutes=3, next_run_time=datetime.now() + timedelta(seconds=45))

    scheduler.start()
    print("💾 Backup Scheduler started (runs every 4 hours, first run in 60s)")
    print("📡 Flespi GPS Scheduler started (runs every 1 minute)")

    yield
    # Shutdown
    scheduler.shutdown()
    _scheduler_stop.set()
    print("👋 Shutting down Pontaj Digital API...")

_IS_PRODUCTION = bool(
    os.getenv("RAILWAY_ENVIRONMENT")
    or os.getenv("RAILWAY_PROJECT_ID")
    or os.getenv("RENDER")
    or os.getenv("DISABLE_DOCS") == "1"
)

app = FastAPI(
    title="Pontaj Digital API",
    description="Enterprise Construction Timesheet System",
    version="1.0.0",
    lifespan=lifespan,
    redirect_slashes=False,
    docs_url=None if _IS_PRODUCTION else "/docs",
    redoc_url=None if _IS_PRODUCTION else "/redoc",
    openapi_url=None if _IS_PRODUCTION else "/openapi.json",
)

# CORS
origins = os.getenv("CORS_ORIGINS", "http://localhost:6001").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# GZip compression: shrinks JSON responses (8-10x) & JS/CSS bundles (4x) to drastically cut Railway egress
app.add_middleware(GZipMiddleware, minimum_size=1000)

from app.context import request_user_agent_ctx
from app.services import watchdog as _watchdog
from app.api.admin_auth import get_current_admin

_PRIVATE_UPLOAD_PREFIXES = (
    "/uploads/documents/",
    "/api/uploads/documents/",
    "/uploads/contracts/",
    "/api/uploads/contracts/",
    "/uploads/id_cards/",
    "/api/uploads/id_cards/",
    "/uploads/user_documents/",
    "/api/uploads/user_documents/",
    "/uploads/invoices/",
    "/api/uploads/invoices/",
    "/uploads/partner_attachments/",
    "/api/uploads/partner_attachments/",
)

@app.middleware("http")
async def capture_user_agent(request: Request, call_next):
    from fastapi.responses import JSONResponse
    req_path_lower = request.url.path.lower()
    if any(req_path_lower.startswith(p) for p in _PRIVATE_UPLOAD_PREFIXES):
        return JSONResponse(status_code=403, content={"detail": "Direct access to private documents is forbidden"})

    user_agent = request.headers.get("user-agent", "")
    token = request_user_agent_ctx.set(user_agent)
    _t0 = _keepalive_time.perf_counter()
    try:
        response = await call_next(request)
        # Standard HTTP security headers (keeps iframe compatibility for public calculator/confirm embeds)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(self), geolocation=(self), microphone=()")
        if request.headers.get("x-forwarded-proto") == "https" or request.url.scheme == "https":
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        # Cache content-hashed Vite bundles aggressively in browsers so they aren't re-downloaded on every visit
        if request.url.path.startswith("/assets/") and response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        try:
            if request.url.path.startswith("/api/"):
                cl = response.headers.get("content-length")
                resp_bytes = int(cl) if (cl and cl.isdigit()) else 0
                _watchdog.record_request(request, response.status_code, resp_bytes, (_keepalive_time.perf_counter() - _t0) * 1000.0)
        except Exception:
            pass
        return response
    except Exception as exc:
        try:
            if request.url.path.startswith("/api/"):
                _watchdog.record_exception(request, exc)
        except Exception:
            pass
        raise
    finally:
        request_user_agent_ctx.reset(token)


@app.get("/api/admin/watchdog/status")
def get_watchdog_status(current_admin=Depends(get_current_admin)):
    """Live in-memory loop / egress / 500 error monitor (zero DB overhead)."""
    return _watchdog.get_watchdog_snapshot()


@app.post("/api/admin/watchdog/test-telegram")
def test_watchdog_telegram(current_admin=Depends(get_current_admin)):
    """Send a one-shot test alert to Telegram to verify bot token + chat_id."""
    ok, detail = _watchdog.send_telegram_alert(
        "Test Watchdog OK ✅",
        "Watchdog-ul Davide Chape este conectat la Telegram și monitorizează buclele, egress-ul și erorile 500."
    )
    return {"ok": ok, "detail": detail}


@app.get("/api")
async def root():
    return {
        "message": "Pontaj Digital API",
        "version": "1.0.0",
        "status": "running"
    }

# Serve uploaded static files (documents, photos)
os.makedirs("uploads", exist_ok=True)
app.mount("/api/uploads", StaticFiles(directory="uploads"), name="uploads")

@app.get("/api/health")
async def health():
    return {
        "status": "healthy",
        "storage": "supabase" if os.getenv("SUPABASE_URL") else "local",
        "supabase_url": bool(os.getenv("SUPABASE_URL")),
        "supabase_key": bool(os.getenv("SUPABASE_SERVICE_KEY")),
    }

# Versiunea aplicatiei — timestamp de startup (se schimba la fiecare deploy)
_APP_START_TIME = datetime.utcnow().strftime("%Y%m%d%H%M%S")

@app.get("/api/version")
async def get_version():
    """Returneaza versiunea curenta (timestamp startup). Frontend polleaza si se reincarca automat la deploy."""
    return {"version": _APP_START_TIME}

# Reverse geocode proxy (avoids CORS issues with Nominatim from browser)
import requests as _requests
import time as _time

# Simple in-memory cache for reverse geocoding
_geocode_cache = {}
_geocode_cache_lock = threading.Lock()

GOOGLE_MAPS_API_KEY = os.getenv("GOOGLE_MAPS_API_KEY", "")

@app.get("/api/reverse-geocode")
def reverse_geocode(lat: float, lon: float, request: Request):
    """Proxy reverse geocoding to Google Maps (avoids browser CORS/referrer issues)"""
    from app.services.rate_limiter import get_client_ip, check_rate_limit
    check_rate_limit("maps_proxy", get_client_ip(request), limit=60, window_seconds=60)
    key = (round(lat, 3), round(lon, 3))
    now = _time.time()
    with _geocode_cache_lock:
        if key in _geocode_cache:
            ts, cached_data = _geocode_cache[key]
            if now - ts < 1800:
                return cached_data
    try:
        resp = _requests.get(
            "https://maps.googleapis.com/maps/api/geocode/json",
            params={"latlng": f"{lat},{lon}", "key": GOOGLE_MAPS_API_KEY, "language": "ro"},
            timeout=5.0
        )
        data = resp.json()
        display = ""
        if data.get("results"):
            display = data["results"][0].get("formatted_address", "")
        result = {"display_name": display}
        with _geocode_cache_lock:
            _geocode_cache[key] = (now, result)
        return result
    except Exception:
        with _geocode_cache_lock:
            if key in _geocode_cache:
                return _geocode_cache[key][1]
        return {"display_name": ""}

# Places Autocomplete proxy (avoids browser API key referrer restrictions)
# Places Autocomplete proxy (avoids browser API key referrer restrictions)
_places_cache = {}
_places_cache_lock = threading.Lock()

_place_details_cache = {}
_place_details_lock = threading.Lock()

_place_reverse_cache = {}
_place_reverse_lock = threading.Lock()

@app.get("/api/places/autocomplete")
def places_autocomplete(input: str, request: Request, types: str = None, lang: str = "ro"):
    """Proxy to Google Places Autocomplete API — no browser referrer restrictions with 24h cache"""
    from app.services.rate_limiter import get_client_ip, check_rate_limit
    check_rate_limit("maps_proxy", get_client_ip(request), limit=60, window_seconds=60)
    key = f"{input.strip().lower()}_{types}_{lang}"
    now = _time.time()
    with _places_cache_lock:
        if key in _places_cache:
            ts, data = _places_cache[key]
            if now - ts < 86400:  # 24 hour cache
                return data
    try:
        params = {
            "input": input,
            "key": GOOGLE_MAPS_API_KEY,
            "language": lang,
        }
        if types:
            params["types"] = types

        resp = _requests.get(
            "https://maps.googleapis.com/maps/api/place/autocomplete/json",
            params=params,
            timeout=5.0
        )
        data = resp.json()
        if data.get("status") in ("OK", "ZERO_RESULTS"):
            with _places_cache_lock:
                _places_cache[key] = (now, data)
        return data
    except Exception as e:
        return {"status": "ERROR", "predictions": [], "error": str(e)}

@app.get("/api/places/details")
def place_details(place_id: str, request: Request, lang: str = "ro"):
    """Proxy to Google Place Details API — gets lat/lng for a place with permanent in-memory cache"""
    from app.services.rate_limiter import get_client_ip, check_rate_limit
    check_rate_limit("maps_proxy", get_client_ip(request), limit=60, window_seconds=60)
    if not place_id:
        return {"status": "ERROR", "error": "Missing place_id"}
    key = f"{place_id.strip()}_{lang}"
    with _place_details_lock:
        if key in _place_details_cache:
            return _place_details_cache[key]
    try:
        resp = _requests.get(
            "https://maps.googleapis.com/maps/api/place/details/json",
            params={
                "place_id": place_id,
                "fields": "formatted_address,geometry",
                "key": GOOGLE_MAPS_API_KEY,
                "language": lang,
            },
            timeout=5.0
        )
        data = resp.json()
        if data.get("status") in ("OK", "ZERO_RESULTS", "NOT_FOUND"):
            with _place_details_lock:
                _place_details_cache[key] = data
        return data
    except Exception as e:
        return {"status": "ERROR", "error": str(e)}

@app.get("/api/places/reverse")
def place_reverse_geocode(lat: float, lng: float, request: Request, lang: str = "ro"):
    """Proxy to Google Geocoding API — gets address from lat/lng with in-memory cache"""
    from app.services.rate_limiter import get_client_ip, check_rate_limit
    check_rate_limit("maps_proxy", get_client_ip(request), limit=60, window_seconds=60)
    key = (round(lat, 3), round(lng, 3), lang)
    with _place_reverse_lock:
        if key in _place_reverse_cache:
            return _place_reverse_cache[key]
    try:
        resp = _requests.get(
            "https://maps.googleapis.com/maps/api/geocode/json",
            params={
                "latlng": f"{lat},{lng}",
                "key": GOOGLE_MAPS_API_KEY,
                "language": lang,
            },
            timeout=5.0
        )
        data = resp.json()
        if data.get("status") in ("OK", "ZERO_RESULTS"):
            with _place_reverse_lock:
                _place_reverse_cache[key] = data
        return data
    except Exception as e:
        return {"status": "ERROR", "error": str(e)}


# Include routers
app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(admin_auth.router, prefix="/api/admin", tags=["admin"])
app.include_router(admin_users.router, prefix="/api", tags=["admin-users"])
app.include_router(admin_sites.router, prefix="/api", tags=["admin-sites"])
app.include_router(admin_roles.router, prefix="/api", tags=["admin-roles"])
app.include_router(photo_upload.router, prefix="/api", tags=["photos"])
app.include_router(admin_reports.router, prefix="/api/admin/reports", tags=["admin-reports"])
app.include_router(clockin.router, prefix="/api", tags=["clockin"])
app.include_router(timesheets.router, prefix="/api", tags=["timesheets"])
app.include_router(teams.router, prefix="/api", tags=["teams"])
app.include_router(sites.router, prefix="/api", tags=["sites"])
app.include_router(site_photos.router, prefix="/api", tags=["site-photos"])
app.include_router(admin_teams.router, prefix="/api", tags=["admin-teams"])
app.include_router(admin_vehicles.router, prefix="/api", tags=["admin-fleet"])
app.include_router(gps_verification.router, prefix="/api", tags=["gps-verification"])
app.include_router(admin_vehicle_categories.router, prefix="/api/admin/fleet-categories", tags=["admin-fleet-categories"])
app.include_router(warehouse.router, prefix="/api", tags=["warehouse"])
app.include_router(admin_clients.router, prefix="/api/admin/clients", tags=["admin-clients"])
app.include_router(admin_complaints.router, prefix="/api", tags=["admin-complaints"])
app.include_router(admin_accommodations.router, prefix="/api", tags=["admin-accommodations"])
app.include_router(admin_expenses.router, prefix="/api", tags=["admin-expenses"])
app.include_router(admin_emergencies.router, prefix="/api", tags=["admin-emergencies"])
app.include_router(admin_material_requests.router, prefix="/api", tags=["admin-material-requests"])
app.include_router(user_material_requests.router, prefix="/api")
app.include_router(user_warehouse.router, prefix="/api")
app.include_router(user_notifications.router, prefix="/api")
app.include_router(alerts.router, prefix="/api", tags=["alerts"])
app.include_router(public_tenant.router)
app.include_router(admin_work_orders.router, prefix="/api/admin", tags=["admin-work-orders"])
app.include_router(admin_pricing.router, prefix="/api/admin", tags=["admin-pricing"])
app.include_router(admin_invoices.router, prefix="/api")
from app.api import admin_peppol
app.include_router(admin_peppol.router, prefix="/api")
app.include_router(admin_organizations.router, prefix="/api")
app.include_router(admin_transport.router, prefix="/api")
app.include_router(admin_leaves.router, prefix="/api")
app.include_router(calendar_sync.router, prefix="/api")
app.include_router(public_work_orders.router, prefix="/api")
app.include_router(worker_orders.router, prefix="/api")
app.include_router(admin_logistics.router, prefix="/api")
from app.api import admin_search, admin_audit, admin_assistant

app.include_router(public_calculator.router)
app.include_router(devis_online.router)
app.include_router(admin_search.router, prefix="/api")
app.include_router(admin_assistant.router, prefix="/api")
app.include_router(admin_audit.router, prefix="/api/admin/audit-logs", tags=["admin-audit"])

# Email logs
from app.api import admin_emails, admin_email_inbox
app.include_router(admin_emails.router, prefix="/api")
app.include_router(admin_email_inbox.router, prefix="/api")
app.include_router(admin_backups.router, prefix="/api/admin", tags=["admin-backups"])
app.include_router(webhooks.router, prefix="/api/webhooks", tags=["webhooks"])

from app.api import partner_work_orders
app.include_router(partner_work_orders.router, prefix="/api/partner", tags=["partner"])

from app.api import partner_auth
app.include_router(partner_auth.router, prefix="/api/partner", tags=["partner-auth"])

# ─── User: Sesizari ───────────────────────────────────────────────────────────
from fastapi import Body
from app.api.auth import get_current_user
from app.models import Complaint as ComplaintModel, User as UserModel
from app.database import get_db as _get_db

@app.post("/api/user/complaints", tags=["user-complaints"], status_code=201)
def user_submit_complaint(
    title: str = Body(...),
    content: str = Body(...),
    db=Depends(_get_db),
    current_user: UserModel = Depends(get_current_user),
):
    c = ComplaintModel(
        organization_id=current_user.organization_id,
        user_id=current_user.id,
        title=title,
        content=content,
        status="open",
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    return {"id": c.id, "title": c.title, "status": c.status, "created_at": str(c.created_at)}


@app.get("/api/user/complaints/unread-count", tags=["user-complaints"])
def user_complaints_unread_count(
    db=Depends(_get_db),
    current_user: UserModel = Depends(get_current_user),
):
    count = db.query(ComplaintModel).filter(
        ComplaintModel.user_id == current_user.id,
        ComplaintModel.admin_response != None,
        ComplaintModel.user_seen_response == False
    ).count()
    return {"count": count}

@app.get("/api/user/complaints", tags=["user-complaints"])

def user_list_complaints(
    db=Depends(_get_db),
    current_user: UserModel = Depends(get_current_user),
):
    complaints = db.query(ComplaintModel).filter(
        ComplaintModel.user_id == current_user.id
    ).order_by(ComplaintModel.created_at.desc()).all()

    modified = False
    for c in complaints:
        if c.admin_response and not c.user_seen_response:
            c.user_seen_response = True
            modified = True
            
    if modified:
        db.commit()

    return [
        {
            "id": c.id,
            "title": c.title,
            "content": c.content,
            "status": c.status,
            "admin_response": c.admin_response,
            "user_seen_response": c.user_seen_response,
            "responded_at": str(c.responded_at) if c.responded_at else None,
            "created_at": str(c.created_at),
        }
        for c in complaints
    ]

# ─── User: Necesar Materiale ──────────────────────────────────────────────────
from app.models import MaterialRequest as MaterialRequestModel

@app.post("/api/user/material-requests", tags=["user-material-requests"], status_code=201)
def user_submit_material_request(
    items_text: str = Body(...),
    notes: Optional[str] = Body(None),
    site_id: Optional[str] = Body(None),
    db=Depends(_get_db),
    current_user: UserModel = Depends(get_current_user),
):
    c = MaterialRequestModel(
        organization_id=current_user.organization_id,
        user_id=current_user.id,
        site_id=site_id or current_user.site_id,
        items_text=items_text,
        notes=notes,
        status="pending",
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    return {"id": c.id, "status": c.status, "created_at": str(c.created_at)}

@app.get("/api/user/material-requests", tags=["user-material-requests"])
def user_list_material_requests(
    db=Depends(_get_db),
    current_user: UserModel = Depends(get_current_user),
):
    requests = db.query(MaterialRequestModel).filter(
        MaterialRequestModel.user_id == current_user.id
    ).order_by(MaterialRequestModel.created_at.desc()).all()
    return [
        {
            "id": c.id,
            "items_text": c.items_text,
            "notes": c.notes,
            "status": c.status,
            "admin_response": c.admin_response,
            "responded_at": str(c.responded_at) if c.responded_at else None,
            "created_at": str(c.created_at),
        }
        for c in requests
    ]

# ─── User: Urgente ────────────────────────────────────────────────────────────
from app.models import Emergency as EmergencyModel

@app.post("/api/user/emergencies", tags=["user-emergencies"], status_code=201)
def user_submit_emergency(
    description: str = Body(...),
    severity: str = Body("high"),
    site_id: Optional[str] = Body(None),
    db=Depends(_get_db),
    current_user: UserModel = Depends(get_current_user),
):
    c = EmergencyModel(
        organization_id=current_user.organization_id,
        user_id=current_user.id,
        site_id=site_id or current_user.site_id,
        description=description,
        severity=severity,
        status="active",
    )
    db.add(c)
    db.commit()
    db.refresh(c)
    return {"id": c.id, "status": c.status, "created_at": str(c.created_at)}

@app.get("/api/user/emergencies", tags=["user-emergencies"])
def user_list_emergencies(
    db=Depends(_get_db),
    current_user: UserModel = Depends(get_current_user),
):
    requests = db.query(EmergencyModel).filter(
        EmergencyModel.user_id == current_user.id
    ).order_by(EmergencyModel.created_at.desc()).all()
    return [
        {
            "id": c.id,
            "description": c.description,
            "severity": c.severity,
            "status": c.status,
            "admin_response": c.admin_response,
            "resolved_at": str(c.resolved_at) if c.resolved_at else None,
            "created_at": str(c.created_at),
        }
        for c in requests
    ]

# Serve uploaded files (ID cards, etc.)
uploads_dir = Path(__file__).parent / "uploads"
uploads_dir.mkdir(exist_ok=True)
logos_dir = uploads_dir / "logos"
logos_dir.mkdir(exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(uploads_dir)), name="uploads")


# Logo upload endpoint
from fastapi import File, UploadFile
from app.api.admin_auth import get_current_admin
from app.models import Admin
import uuid as _uuid
from app.storage import upload_file as storage_upload, get_content_type

@app.post("/api/admin/upload-logo")
async def upload_logo(file: UploadFile = File(...), current_admin: Admin = Depends(get_current_admin)):
    """Upload organization logo (raster images only to prevent same-origin SVG XSS)"""
    allowed = ('.jpg', '.jpeg', '.png', '.webp', '.gif')
    import os
    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in allowed:
        from fastapi import HTTPException
        raise HTTPException(status_code=400, detail=f"Format neacceptat. Acceptăm: {', '.join(allowed)}")
    
    filename = f"org_logo_{_uuid.uuid4().hex[:8]}{ext}"
    content = await file.read()
    logo_url = storage_upload(content, f"logos/{filename}", get_content_type(filename))
    
    return {"logo_url": logo_url, "message": "Logo încărcat cu succes"}

@app.get("/api/public/tenant-config")
@app.get("/public/tenant-config")
async def public_tenant_config(slug: str):
    """Fetch basic tenant info for public open graph injection"""
    from fastapi import HTTPException
    from app.database import SessionLocal
    from app.models import Organization
    
    db = SessionLocal()
    try:
        tenant = db.query(Organization).filter(Organization.slug == slug).first()
        if not tenant:
            raise HTTPException(status_code=404, detail="Not Found")
        return {
            "id": tenant.id,
            "name": tenant.name,
            "slug": tenant.slug,
            "favicon_url": tenant.favicon_url,
            "logo_url": tenant.logo_url,
            "primary_color": tenant.primary_color,
            "secondary_color": tenant.secondary_color,
            "default_language": tenant.default_language
        }
    finally:
        db.close()

# Serve frontend static files with SPA fallback
frontend_dist = Path(__file__).parent.parent / "frontend" / "dist"
if frontend_dist.exists():
    # Mount static assets (JS, CSS, images, etc.)
    assets_dir = frontend_dist / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")
    
    # Serve other static files (sw.js, workbox, icons, manifest, etc.)
    app.mount("/static-files", StaticFiles(directory=str(frontend_dist)), name="static-root")

    # SPA catch-all: serve index.html for all non-API routes
    @app.get("/{full_path:path}")
    async def spa_fallback(full_path: str, request: Request):
        from starlette.responses import FileResponse, HTMLResponse
        from app.database import SessionLocal
        from app.models import Organization
        import re
        
        # Files that must never be cached (SW, index.html)
        no_cache_files = {'sw.js', 'registerSW.js', 'index.html', 'manifest.webmanifest', 'workbox-8c29f6e4.js'}
        
        # Try to serve the file directly first (with strict path containment)
        dist_root = frontend_dist.resolve()
        file_path = (dist_root / full_path).resolve()
        try:
            is_inside = file_path.is_relative_to(dist_root)
        except AttributeError:
            is_inside = str(file_path).startswith(str(dist_root) + os.sep) or file_path == dist_root
        if full_path and is_inside and file_path.exists() and file_path.is_file():
            headers = {}
            if full_path.split('/')[-1] in no_cache_files:
                headers = {"Cache-Control": "no-cache, no-store, must-revalidate", "Pragma": "no-cache"}
            return FileResponse(str(file_path), headers=headers)
            
        # Otherwise serve index.html for SPA routing
        index_path = frontend_dist / "index.html"
        if index_path.exists():
            try:
                import html as _html
                host = request.headers.get("x-forwarded-host", request.headers.get("host", ""))
                subdomain = host.split(".")[0].lower()
                if ":" in subdomain:
                    subdomain = subdomain.split(":")[0]
                
                db = SessionLocal()
                tenant = db.query(Organization).filter(Organization.slug == subdomain).first()
                db.close()
                
                with open(index_path, "r", encoding="utf-8") as f:
                    html_content = f.read()
                    
                if tenant:
                    t_name = _html.escape(tenant.name or "Davide Chape", quote=True)
                    if tenant.slug == "davidechape":
                        t_desc = "Chape fluide, chape traditionnelle & isolation en Belgique"
                    else:
                        t_desc = _html.escape(f"Portail & Gestion en ligne - {tenant.name or 'Davide Chape'}", quote=True)

                    # Replace title and OpenGraph title dynamically
                    html_content = re.sub(r'<title>.*?</title>', lambda _m: f'<title>{t_name}</title>', html_content)
                    html_content = re.sub(r'<meta property="og:title" content=".*?"\s*/?>', lambda _m: f'<meta property="og:title" content="{t_name}" />', html_content)
                    
                    # Replace descriptions dynamically
                    html_content = re.sub(r'<meta name="description" content=".*?"\s*/?>', lambda _m: f'<meta name="description" content="{t_desc}" />', html_content)
                    html_content = re.sub(r'<meta property="og:description" content=".*?"\s*/?>', lambda _m: f'<meta property="og:description" content="{t_desc}" />', html_content)
                    
                    # Replace favicon & og:image dynamically
                    icon_url = tenant.favicon_url or tenant.logo_url
                    if not icon_url and tenant.slug == "davidechape":
                        icon_url = f"https://{host}/davide_logo.png"
                        
                    if icon_url:
                        if not icon_url.startswith('http'):
                            app_url = os.getenv("APP_URL", f"https://{host}")
                            icon_url = f"{app_url.rstrip('/')}/{icon_url.lstrip('/')}"
                        
                        safe_icon_url = _html.escape(icon_url, quote=True)
                        mime_type = "image/svg+xml" if icon_url.endswith(".svg") else "image/png"
                        html_content = re.sub(r'<link rel="icon"[^>]*>', lambda _m: f'<link rel="icon" type="{mime_type}" href="{safe_icon_url}" />', html_content)
                        html_content = re.sub(r'<link rel="apple-touch-icon"[^>]*>', lambda _m: f'<link rel="apple-touch-icon" href="{safe_icon_url}" />', html_content)
                        html_content = re.sub(r'<meta property="og:image" content=".*?"\s*/?>', lambda _m: f'<meta property="og:image" content="{safe_icon_url}" />', html_content)
                        
                return HTMLResponse(content=html_content, headers={"Cache-Control": "no-cache, no-store, must-revalidate"})
            except Exception as e:
                print(f"Error injecting tenant meta tags: {e}")
                return FileResponse(str(index_path), headers={"Cache-Control": "no-cache, no-store, must-revalidate"})
        return {"detail": "Not found"}

import logging
from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from app.db.database import engine
from app.models import models
from app.api.v1.endpoints import (
    auth, employees, time_entries, breaks, reports,
    corrections, warnings, quick_booking, hours_management,
    admin, schedule, vacation, km
)
from app.api.v1.endpoints import push, confirmations, messages, self_booking, fest, export, cockpit, abschluss, material, terminal
from app.services.ol_scope import ol_guard
from app.services import features
from app.middleware.audit import AuditMiddleware
from app.services.scheduler import init_scheduler, shutdown_scheduler
from app.services.telegram_bot import start_bot as start_telegram_bot, stop_bot as stop_telegram_bot

import os as _os
_log_dir = _os.path.join(_os.path.dirname(_os.path.dirname(__file__)), "logs")
_os.makedirs(_log_dir, exist_ok=True)
_file_handler = logging.FileHandler(_os.path.join(_log_dir, "auth.log"))
_file_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
logging.basicConfig(level=logging.INFO)
logging.getLogger("app.api.v1.endpoints.auth").addHandler(_file_handler)

# Telegram-Bot-Token nie im Klartext loggen:
# httpx/httpcore loggen jede Anfrage inkl. URL (.../bot<TOKEN>/...) auf INFO.
for _noisy in ("httpx", "httpcore"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)


class _TokenMaskFilter(logging.Filter):
    """Ersetzt den Bot-Token in Meldung und Traceback durch ***."""
    def __init__(self, secret):
        super().__init__()
        self.secret = secret

    def filter(self, record):
        if not self.secret:
            return True
        try:
            msg = record.getMessage()
            if self.secret in msg:
                record.msg = msg.replace(self.secret, "***")
                record.args = None
            if record.exc_info and not record.exc_text:
                record.exc_text = logging.Formatter().formatException(record.exc_info)
            if record.exc_text and self.secret in record.exc_text:
                record.exc_text = record.exc_text.replace(self.secret, "***")
        except Exception:
            pass
        return True


_token_filter = _TokenMaskFilter(_os.getenv("TELEGRAM_BOT_TOKEN", ""))
for _lg in ("", "uvicorn", "uvicorn.error", "uvicorn.access"):
    for _h in logging.getLogger(_lg).handlers:
        _h.addFilter(_token_filter)
_file_handler.addFilter(_token_filter)
logger = logging.getLogger(__name__)

models.Base.metadata.create_all(bind=engine)

app = FastAPI(
    title="SEDA24 Zeiterfassung API",
    version="3.0.0"
)

# Middleware
# AuditMiddleware stillgelegt (2026-10-29): erzeugte nur grobe Zugriffszeilen ohne
# Benutzer und ohne Inhalt. Nachvollziehbarkeit laeuft jetzt ueber explizite log_audit-
# Aufrufe in den Endpunkten (mit user_id aus Token + old/new) und die Protokoll-Ansicht.
# app.add_middleware(AuditMiddleware)
@app.middleware("http")
async def _test_employee_guard(request, call_next):
    """Markiert Anfragen von Test-Mitarbeitern (employees.is_test, z.B. T9999):
    notify_admin sendet dann keine Telegram-Meldungen an Admin/Rosi."""
    from starlette.concurrency import run_in_threadpool
    from app.services.telegram_bot import TEST_REQUEST, is_test_email
    marker = wer = None
    auth = request.headers.get("authorization", "")
    if auth[:7].lower() == "bearer ":
        try:
            from jose import jwt as _jwt
            email = _jwt.decode(auth[7:], _os.getenv("SECRET_KEY"),
                                algorithms=[_os.getenv("ALGORITHM")]).get("sub")
            if email:
                from app.db.database import APP_BENUTZER
                wer = APP_BENUTZER.set(email)     # fuer das Protokoll im wieder geoeffneten Monat
            if email and await run_in_threadpool(is_test_email, email):
                marker = TEST_REQUEST.set(True)
        except Exception:
            pass
    try:
        return await call_next(request)
    finally:
        if marker is not None:
            TEST_REQUEST.reset(marker)
        if wer is not None:
            from app.db.database import APP_BENUTZER
            APP_BENUTZER.reset(wer)


from app.middleware.server_kennung import server_kennung  # noqa: E402
app.middleware("http")(server_kennung)


# Monatssperre (DB-Trigger migrations/monatssperre.sql, Fehlercode SD423): abgeschlossener Monat -> 423 mit Klartext.
# Viele Endpunkte fangen Exception und werfen 500 mit dem Text weiter - auch die werden zu 423.
from fastapi import HTTPException as _HTTPException  # noqa: E402
from fastapi.exception_handlers import http_exception_handler as _http_handler  # noqa: E402
from fastapi.responses import JSONResponse as _JSONResponse  # noqa: E402
from sqlalchemy.exc import DBAPIError as _DBAPIError  # noqa: E402


def _sperr_text(s):
    s = str(s or "")
    i = s.find("MONATSSPERRE:")
    return s[i + 14:].split("\n")[0].strip() if i >= 0 else None


@app.exception_handler(_DBAPIError)
async def _monatssperre_db(request, exc):
    if getattr(exc.orig, "pgcode", None) == "SD423" or _sperr_text(exc):
        return _JSONResponse(status_code=423, content={"detail": _sperr_text(exc) or "Monat ist abgeschlossen"})
    # Gehen vor Kommen (DB-Trigger migrations/gehen_vor_kommen.sql, SD400) -> 400 mit Klartext
    if getattr(exc.orig, "pgcode", None) == "SD400" or "ZEITPRUEFUNG:" in str(exc):
        s = str(exc)
        return _JSONResponse(status_code=400, content={"detail": s[s.find("ZEITPRUEFUNG:") + 14:].split("\n")[0].strip()
                                                       if "ZEITPRUEFUNG:" in s else "Gehen liegt vor Kommen"})
    logger.error(f"DB-Fehler {request.method} {request.url.path}: {exc}", exc_info=exc)
    return _JSONResponse(status_code=500, content={"detail": "Interner Fehler (Datenbank)"})


@app.exception_handler(_HTTPException)
async def _monatssperre_http(request, exc):
    t = _sperr_text(exc.detail) if exc.status_code >= 400 else None
    if t:
        return _JSONResponse(status_code=423, content={"detail": t})
    d = str(exc.detail or "") if exc.status_code >= 500 else ""
    if "ZEITPRUEFUNG:" in d:   # weitergeworfener DB-Fehler "Gehen vor Kommen" -> 400
        return _JSONResponse(status_code=400, content={"detail": d[d.find("ZEITPRUEFUNG:") + 14:].split("\n")[0].strip()})
    return await _http_handler(request, exc)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Bestehende Routers
app.include_router(auth.router, prefix="/api/v1/auth", tags=["auth"])
app.include_router(employees.router, prefix="/api/v1/employees", tags=["employees"])
app.include_router(time_entries.router, prefix="/api/v1/time-entries", tags=["time-entries"])
app.include_router(breaks.router, prefix="/api/v1/breaks", tags=["breaks"])
app.include_router(reports.router, prefix="/api/v1/reports", tags=["reports"])
app.include_router(corrections.router, prefix="/api/v1/corrections", tags=["corrections"])
app.include_router(warnings.router, prefix="/api/v1/warnings", tags=["warnings"])
app.include_router(quick_booking.router, prefix="/api/v1/quick-booking", tags=["quick-booking"])
app.include_router(hours_management.router, prefix="/api/v1/hours-management", tags=["hours"])
app.include_router(km.router, prefix="/api/v1/km", tags=["km"])
app.include_router(admin.router, prefix="/api/v1/admin", tags=["admin"], dependencies=[Depends(ol_guard)])
app.include_router(cockpit.router, prefix="/api/v1/cockpit", tags=["cockpit"])
if features.an("ABSCHLUSS"):  # Etappe 2 (Schalter COCKPIT_ABSCHLUSS, siehe services/features.py)
    app.include_router(abschluss.router, prefix="/api/v1/cockpit/abschluss", tags=["monatsabschluss"])
if features.an("MATERIAL"):  # Materialmeldung (Schalter COCKPIT_MATERIAL, siehe services/features.py)
    app.include_router(material.router, prefix="/api/v1/material", tags=["material"])
    app.include_router(material.cockpit_router, prefix="/api/v1/cockpit/material", tags=["material"])
if features.an("TERMINAL"):  # Terminal-Tablet je Objekt (Schalter COCKPIT_TERMINAL, siehe services/features.py)
    app.include_router(terminal.router, prefix="/api/v1/terminal", tags=["terminal"])
    app.include_router(terminal.cockpit_router, prefix="/api/v1/cockpit/terminal", tags=["terminal"])
app.include_router(schedule.router, prefix="/api/v1/schedule", tags=["schedule"])
app.include_router(vacation.router, prefix="/api/v1/vacation", tags=["vacation"])

# V3.0 Routers
app.include_router(push.router, prefix="/api/v1/push", tags=["push"])
app.include_router(confirmations.router, prefix="/api/v1/confirmations", tags=["confirmations"])
app.include_router(messages.router, prefix="/api/v1/messages", tags=["messages"])
app.include_router(self_booking.router, prefix="/api/v1/self-booking", tags=["self-booking"])
app.include_router(fest.router, prefix="/api/v1/fest", tags=["fest"])
app.include_router(export.router, prefix="/api/v1/export", tags=["export"])


@app.on_event("startup")
async def startup_event():
    """APScheduler beim App-Start initialisieren."""
    if _os.getenv("DISABLE_SCHEDULER") == "1":
        logger.warning("DISABLE_SCHEDULER=1 - Scheduler und Telegram-Bot nicht gestartet (DEV)")
        return
    try:
        init_scheduler()
        logger.info("V3.0 Scheduler gestartet")
    except Exception as e:
        logger.error(f"Scheduler-Start fehlgeschlagen: {e}")
    try:
        start_telegram_bot()
        logger.info("Telegram-Bot gestartet")
    except Exception as e:
        logger.error(f"Telegram-Bot-Start fehlgeschlagen: {e}")


@app.on_event("shutdown")
async def shutdown_event():
    """APScheduler beim App-Stop sauber beenden."""
    shutdown_scheduler()
    stop_telegram_bot()


@app.get("/")
def read_root():
    return {"message": "SEDA24 Zeiterfassung API V3.0 läuft!"}


@app.get("/health")
def health_check():
    from app.services.scheduler import scheduler
    scheduler_running = scheduler.running if scheduler else False
    return {
        "status": "healthy",
        "version": "3.0.0",
        "scheduler": "running" if scheduler_running else "stopped",
    }

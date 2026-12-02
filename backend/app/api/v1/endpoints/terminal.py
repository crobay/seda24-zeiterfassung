"""Terminal-Modus (services/terminal.py). Schalter COCKPIT_TERMINAL=1 (services/features.py).

/api/v1/terminal/...            Tablet: Kopfzeile X-Terminal-Token (Registrierung: Admin/OL-Login)
/api/v1/cockpit/terminal/...    Cockpit: Terminals ansehen/widerrufen, PINs je MA setzen
"""
import logging
import re
from datetime import datetime

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.encoders import jsonable_encoder
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.v1.endpoints.admin import verify_admin_or_objektleiter
from app.api.v1.endpoints.auth import get_current_user
from app.api.v1.endpoints.time_entries import check_in, check_out_intern as check_out, get_client_ip  # ohne App-Sperre
from app.db.database import get_db
from app.models.models import User
from app.services import terminal as tm
from app.services.bie2_logger import log_bie2

logger = logging.getLogger(__name__)
router = APIRouter()           # Tablet
cockpit_router = APIRouter()   # Cockpit


def _fehler(e):
    if isinstance(e, LookupError):
        raise HTTPException(404, str(e).strip("'\""))
    raise HTTPException(400, str(e))


def _ma(db, g, eid):
    """MA fuer dieses Terminal: aktiv und heute hier im Dienstplan (oder hier eingestempelt)."""
    ma = tm.mitarbeiter(db, g, eid)
    if not ma:
        raise HTTPException(404, "Mitarbeiter nicht gefunden")
    if not tm.hier_erlaubt(db, g, eid):
        raise HTTPException(403, tm.NICHT_EINGEPLANT)
    return ma


def _geraet(request: Request, x_terminal_token: str = Header(None), db: Session = Depends(get_db)):
    g = tm.geraet(db, x_terminal_token, get_client_ip(request))
    if not g:
        raise HTTPException(401, "Terminal nicht (mehr) registriert")
    return g


# ------------------------------------------------------------------ Tablet

@router.get("/objekte")
def objekte(db: Session = Depends(get_db), user=Depends(verify_admin_or_objektleiter)):
    """Objektauswahl bei der Einrichtung (Test-Objekte am Ende, fuer Probe-Terminals)."""
    return {"objekte": tm.objekte(db)}


@router.post("/registrieren")
def registrieren(data: dict, db: Session = Depends(get_db), user=Depends(verify_admin_or_objektleiter)):
    try:
        return tm.registrieren(db, int(data.get("object_id") or 0), data.get("name"), user.id)
    except (ValueError, LookupError) as x:
        db.rollback()
        _fehler(x)


@router.post("/lebenszeichen", status_code=204)
def lebenszeichen(g=Depends(_geraet)):
    """Bildschirmschoner (terminal-ruhe.html) jede Minute: nur 'Terminal lebt' (zuletzt gesehen), keine Daten zurueck.
    Sonst haelt Fully die Stempelseite im Bildschirmschoner an -> Fehlalarm 'ohne Kontakt' (Drazen 02.12.2026 09:57)."""
    return Response(status_code=204)


@router.get("/start")
def start(wartend: int = 0, aeltester: str = None, g=Depends(_geraet), db: Session = Depends(get_db)):
    """Startbildschirm alle 15 Sek; das Tablet meldet dabei, wie viele gespeicherte Stempel noch warten."""
    if wartend or g.get("warte_anzahl"):
        tm.warte_melden(db, g, wartend, aeltester)
    return {**tm.start(db, g), "offline_schluessel": tm.offline_schluessel()}


@router.post("/pin")
def pin(data: dict, g=Depends(_geraet), db: Session = Depends(get_db)):
    """PIN pruefen -> Stempel-Schein (90 Sek) + was der grosse Knopf anbietet (kommen/gehen)."""
    eid = int(data.get("employee_id") or 0)
    ma = _ma(db, g, eid)
    try:
        ok = tm.pin_pruefen(db, g, eid, data.get("pin"))
    except (ValueError, LookupError) as x:
        _fehler(x)
    if not ok:
        raise HTTPException(403, "PIN falsch – bitte noch einmal")
    if tm.ist_start_pin(db, eid):   # erstes Stempeln mit Start-PIN: erst eigene PIN festlegen (zweimal), dann stempeln
        return {"pin_wechsel": True, "wechsel_schein": tm.wechsel_schein(g["id"], eid), "gueltig_sek": tm.START_WECHSEL_SEK,
                "name": tm.kurzname(db, g, eid), "vorname": ma["first_name"]}
    return _pin_antwort(db, g, ma, eid)


@router.post("/pin-neu")
def pin_neu(data: dict, g=Depends(_geraet), db: Session = Depends(get_db)):
    """Nach der Start-PIN: eigene PIN zweimal -> gespeichert, danach wie /pin (Stempel-Schein)."""
    eid = tm.wechsel_schein_pruefen(data.get("wechsel_schein"), g["id"])
    if not eid:
        raise HTTPException(401, "Zeit abgelaufen – bitte Namen und Start-PIN noch einmal")
    ma = _ma(db, g, eid)
    try:
        tm.eigene_setzen(db, eid, data.get("pin"), data.get("pin2"), ma["user_id"], f"Terminal '{g['name']}'")
    except ValueError as x:
        db.rollback()
        raise HTTPException(400, str(x))
    return _pin_antwort(db, g, ma, eid)


def _pin_antwort(db, g, ma, eid):
    st = tm.status(db, eid)
    return {"schein": tm.schein(g["id"], eid), "gueltig_sek": tm.SCHEIN_SEK,
            "name": tm.kurzname(db, g, eid), "vorname": ma["first_name"],
            "aktion": "gehen" if st else "kommen",
            "da_seit": st["check_in"].strftime("%H:%M") if st else None,
            "da_objekt": st["objekt"] if st and st["object_id"] != g["object_id"] else None,
            "auto": tm.ist_auto(db, eid, g["object_id"]), **tm.pin_info(db, g, eid)}


async def _buchen(db, request, g, ma, eid, aktion, stempel_id=None, zeit=None, gespeichert=None):
    """Kommen/Gehen ueber die normale Stempel-Logik, quelle='terminal'. zeit=None: Server-Uhrzeit (online), sonst die
    Zeit des gespeicherten Stempels (offline, Doppelschutz zusaetzlich ueber client_id). HTTPException = nicht gebucht."""
    user = db.query(User).filter(User.id == ma["user_id"]).first()
    if not user:
        raise HTTPException(404, "Mitarbeiter nicht gefunden")
    st = tm.status(db, eid)
    if aktion not in ("kommen", "gehen"):
        raise HTTPException(400, "Kommen oder Gehen?")
    if aktion == "kommen" and st and st["object_id"] == g["object_id"]:
        raise HTTPException(409, f"Du bist hier schon eingestempelt seit {st['check_in']:%H:%M}")
    if aktion == "gehen" and not st:
        raise HTTPException(409, "Du bist nicht eingestempelt")
    if aktion == "gehen" and zeit and st["check_in"] > zeit:   # Gehen vor Kommen (Drazen 01.12.2026 20:53): nie buchen
        raise HTTPException(409, f"Gehen {zeit:%H:%M} liegt vor dem Kommen {st['check_in']:%H:%M}")
    if aktion == "kommen" and tm.ist_auto(db, eid, g["object_id"]):
        raise HTTPException(409, "Du wirst hier automatisch gebucht – Stempeln ist nicht nötig")

    ip = get_client_ip(request)
    name = f"{ma['first_name']} {ma['last_name']}"
    extra = {"client_id": stempel_id, "client_timestamp": zeit.isoformat()} if zeit else {}
    if aktion == "kommen":
        e = await check_in({"object_id": g["object_id"], **extra}, db, user, client_ip=ip)
        e = e if isinstance(e, dict) else {"id": e.id, "check_in": e.check_in}
        entry_id, gebucht = e.get("id"), e.get("check_in")
    else:
        e = jsonable_encoder(check_out(request, extra, user, db))
        entry_id, gebucht = e.get("id"), e.get("check_out")
    if not entry_id:   # Offline-Stempel ueberschneidet sich mit einer Buchung (stempel_doppelt): nicht uebernommen
        raise HTTPException(409, e.get("meldung") or "nicht übernommen")
    gebucht = gebucht if isinstance(gebucht, datetime) else datetime.fromisoformat(str(gebucht))
    jetzt = datetime.now()
    db.execute(text("UPDATE time_entries SET quelle = 'terminal' WHERE id = :i"), {"i": entry_id})
    if stempel_id:
        tm.stempel_merken(db, stempel_id, g, eid, aktion, zeit or gebucht, gespeichert, "gebucht", entry_id)
    from app.services.booking_service import log_audit
    wie = f" – ohne Netz gespeichert, am Server angekommen {jetzt:%d.%m. %H:%M}" if zeit else ""
    log_audit(db, user.id, eid, f"terminal_{aktion}", entity_type="time_entry", entity_id=entry_id,
              details=f"{'Kommen' if aktion == 'kommen' else 'Gehen'} {gebucht:%d.%m. %H:%M} am Terminal '{g['name']}' "
                      f"({g['objekt']}, IP {ip}){wie}")
    db.commit()
    log_bie2("TERMINAL", name, g["objekt"], f"{aktion.upper()} {gebucht:%H:%M:%S} Eintrag={entry_id} Terminal={g['id']}"
                                            f"{' OFFLINE' if zeit else ''}")
    return {"ok": True, "aktion": aktion, "zeit": gebucht.strftime("%H:%M"), "angekommen": jetzt.strftime("%H:%M"),
            "name": tm.kurzname(db, g, eid), "vorname": ma["first_name"], "entry_id": entry_id, "objekt": g["objekt"]}


def _id(s):
    s = str(s or "")
    return s if re.fullmatch(r"[A-Za-z0-9-]{8,36}", s) else None   # = client_id der Buchung (36 Zeichen)


@router.post("/stempeln")
async def stempeln(data: dict, request: Request, g=Depends(_geraet), db: Session = Depends(get_db)):
    """Online: Server-Uhrzeit. Mit id (vom Tablet): kam die Antwort nicht an und das Tablet reicht denselben Stempel
    spaeter nach, wird er nicht doppelt gebucht."""
    sid = _id(data.get("id"))
    alt = tm.stempel_gemerkt(db, sid) if sid else None
    if alt and alt["status"] == "gebucht":
        return {"ok": True, "aktion": alt["aktion"], "zeit": f"{alt['geraet_zeit']:%H:%M}", "angekommen": f"{alt['eingang']:%H:%M}",
                "entry_id": alt["time_entry_id"], "objekt": g["objekt"], "schon": True}
    eid = tm.schein_pruefen(data.get("schein"), g["id"])
    if not eid:
        raise HTTPException(401, "Zeit abgelaufen – bitte Namen und PIN noch einmal")
    return await _buchen(db, request, g, _ma(db, g, eid), eid, data.get("aktion"), stempel_id=sid)


def _db_regel(x):
    """Ablehnung durch eine DB-Regel (Monatssperre SD423, Gehen vor Kommen SD400) -> Klartext, sonst None."""
    from sqlalchemy.exc import DBAPIError
    s = str(x)
    if not isinstance(x, DBAPIError) and "ZEITPRUEFUNG:" not in s and "MONATSSPERRE:" not in s:
        return None
    code = getattr(getattr(x, "orig", None), "pgcode", None)
    for marke in ("ZEITPRUEFUNG:", "MONATSSPERRE:"):
        if marke in s:
            return s[s.find(marke) + len(marke):].split("\n")[0].strip()
    return {"SD400": "Gehen liegt vor Kommen", "SD423": "Monat ist abgeschlossen"}.get(code)


def _melden_abgelehnt(g, name, aktion, zeit, grund):
    from app.services.telegram_bot import notify_admin
    try:
        notify_admin(f"⚠️ Terminal „{g['name']}“ ({g['objekt']}): ohne Netz gespeicherter Stempel NICHT gebucht – {name}, "
                     f"{'Kommen' if aktion == 'kommen' else 'Gehen'} {zeit:%d.%m. %H:%M}: {grund}. Bitte prüfen und ggf. "
                     f"im Cockpit nachtragen.", category="sonstiges")
    except Exception as x:
        logger.error(f"Telegram Terminal-Ablehnung: {x}")


@router.post("/nachreichen")
async def nachreichen(data: dict, request: Request, g=Depends(_geraet), db: Session = Depends(get_db)):
    """Ohne Netz gespeicherte Stempel (Drazen 30.11.2026 20:45). Je Stempel: gebucht (Zeit = Tablet-Zeit) | abgelehnt
    (Grund, Telegram an Admin) | spaeter (Server-Fehler, Tablet versucht es wieder). Jede id wird genau einmal gebucht."""
    aus = []
    liste = [s for s in (data.get("stempel") or []) if isinstance(s, dict)][:100]
    for s in sorted(liste, key=lambda x: str(x.get("zeit"))):
        sid = _id(s.get("id"))
        if not sid:
            continue
        alt = tm.stempel_gemerkt(db, sid)
        if alt:
            aus.append({"id": sid, "status": alt["status"], "zeit": f"{alt['geraet_zeit']:%H:%M}",
                        "angekommen": f"{alt['eingang']:%H:%M}", "grund": alt["grund"]})
            continue
        aktion, eid = s.get("aktion"), int(s.get("employee_id") or 0)
        try:
            zeit = tm.geraet_zeit(s.get("zeit"))
            gespeichert = tm.geraet_zeit(s.get("gespeichert") or s.get("zeit"))
        except (TypeError, ValueError):
            continue
        ma = tm.mitarbeiter(db, g, eid)
        kz = tm.kurzname(db, g, eid) if ma else "?"
        name = f"{kz} ({ma['first_name']} {ma['last_name']})" if ma else f"MA {eid}"   # nur fuer Telegram an Admin
        try:
            jetzt = datetime.now()
            if aktion not in ("kommen", "gehen") or not ma:
                raise HTTPException(404, "Mitarbeiter nicht gefunden")
            if zeit > jetzt + tm.ZUKUNFT_MAX:
                raise HTTPException(400, "Uhrzeit des Tablets liegt in der Zukunft")
            if zeit < jetzt - tm.NACHREICHEN_MAX:
                raise HTTPException(400, "älter als 48 Std.")
            pin = tm.offline_pin(s.get("pin"), sid, eid)
            if not pin:
                raise HTTPException(400, "PIN nicht lesbar")
            try:
                if not tm.pin_pruefen(db, g, eid, pin):
                    raise HTTPException(403, "PIN falsch")
            except (ValueError, LookupError) as x:
                raise HTTPException(403, str(x).strip("'\""))
            if not tm.hier_erlaubt(db, g, eid, zeit.date()):
                raise HTTPException(403, "an dem Tag hier nicht im Dienstplan")
            r = await _buchen(db, request, g, ma, eid, aktion, stempel_id=sid, zeit=zeit, gespeichert=gespeichert)
            aus.append({"id": sid, "status": "gebucht", "zeit": r["zeit"], "angekommen": r["angekommen"], "aktion": aktion})
        except Exception as x:
            db.rollback()
            # Endgueltig abgelehnt: 4xx oder eine DB-Regel (Gehen vor Kommen, Monatssperre) - nicht endlos wiederholen
            # (Drazen 01.12.2026 20:53). Nur echte Server-Fehler -> "spaeter", das Tablet versucht es wieder.
            regel = _db_regel(x) or (_db_regel(x.detail) if isinstance(x, HTTPException) else None)
            if not regel and not (isinstance(x, HTTPException) and x.status_code < 500):
                logger.error(f"Terminal nachreichen {sid}: {getattr(x, 'detail', x)}")
                aus.append({"id": sid, "status": "spaeter"})
                continue
            grund = regel or str(x.detail)
            tm.stempel_merken(db, sid, g, eid, aktion if aktion in ("kommen", "gehen") else "?", zeit, gespeichert,
                              "abgelehnt", grund=grund)
            db.commit()
            _melden_abgelehnt(g, name, aktion, zeit, grund)
            aus.append({"id": sid, "status": "abgelehnt", "zeit": f"{zeit:%H:%M}", "grund": grund, "aktion": aktion})
    return {"ergebnisse": aus}


# ------------------------------------------------------------------ Cockpit

@cockpit_router.get("")
def uebersicht(db: Session = Depends(get_db), user=Depends(verify_admin_or_objektleiter)):
    return {"geraete": tm.geraete(db), "pins": tm.pins(db)}


@cockpit_router.delete("/geraete/{gid}")
def widerrufen(gid: int, db: Session = Depends(get_db), user=Depends(verify_admin_or_objektleiter)):
    try:
        return tm.widerrufen(db, gid, user.id)
    except LookupError as x:
        _fehler(x)


@cockpit_router.put("/pins/{employee_id}")
def pin_setzen(employee_id: int, data: dict = None, db: Session = Depends(get_db), user=Depends(verify_admin_or_objektleiter)):
    """PIN zuruecksetzen = neue Start-PIN (sieht nur der MA in seiner App / per Telegram). Eine PIN vorgeben geht nicht
    mehr (Drazen 30.11.2026: "Ich vergebe keine PIN.")."""
    try:
        return tm.pin_zuruecksetzen(db, employee_id, user.id)
    except (ValueError, LookupError) as x:
        db.rollback()
        _fehler(x)


# ------------------------------------------------------------------ Eigene App (Mehr › Meine Stempeluhr-PIN)

def _eigener_ma(db, user):
    r = db.execute(text("SELECT id FROM employees WHERE user_id = :u"), {"u": user.id}).scalar()
    if not r:
        raise HTTPException(404, "Kein Mitarbeiterkonto")
    return r


@router.get("/mein-pin")
def mein_pin(anlegen: bool = False, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Status der eigenen PIN; Start-PIN nur hier (fuer den MA selbst). anlegen=1: ohne PIN eine Start-PIN anlegen."""
    return tm.mein(db, _eigener_ma(db, user), user.id, anlegen)


@router.put("/mein-pin")
def mein_pin_setzen(data: dict, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    try:
        return tm.eigene_setzen(db, _eigener_ma(db, user), data.get("pin"), data.get("pin2"), user.id, "App")
    except ValueError as x:
        db.rollback()
        raise HTTPException(400, str(x))

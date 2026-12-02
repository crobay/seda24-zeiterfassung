"""Terminal-Modus (Drazen 24.11.2026): festes Tablet je Objekt (erstes Objekt: Lidl Neu Bie2, ab Fr 27.11.).

- Admin/Objektleitung registriert das Geraet einmal fuer ein Objekt -> Geraete-Token (nur Hash in der DB),
  im Cockpit sichtbar und widerrufbar.
- MA tippt seinen Namen, gibt seine persoenliche 4-stellige PIN ein (bcrypt). Die PIN vergibt der MA selbst
  (App › Mehr › Meine Stempeluhr-PIN); bis dahin gilt eine Start-PIN, beim ersten Stempeln damit ist eine eigene Pflicht.
  Im Cockpit nur Status + "PIN zuruecksetzen" (neue Start-PIN), nie die PIN selbst (Drazen 30.11.2026 16:13).
  und bekommt einen kurzen Stempel-Schein (90 Sek), mit dem genau ein Kommen/Gehen gebucht wird.
- Online zaehlt die Server-Uhrzeit. Ohne Netz speichert das Tablet den Stempel (Uhrzeit = Tablet-Uhr, korrigiert um den
  zuletzt gemessenen Versatz zur Server-Uhr, PIN mit dem Server-Schluessel verschluesselt) und reicht ihn nach, sobald
  das Netz wieder da ist (Drazen 30.11.2026 20:45). Jede Stempel-ID wird genau einmal gebucht (terminal_stempel).
  Die Buchung laeuft ueber dieselbe Logik wie die App (time_entries.check_in/check_out) und bekommt quelle='terminal'.
"""
import hashlib
import hmac
import logging
import os
import re
import secrets
from datetime import datetime, timedelta

from jose import JWTError, jwt
from sqlalchemy import text

from app.core.security import get_password_hash, verify_password

SCHEIN_SEK = 90                       # PIN gilt fuer einen Knopfdruck innerhalb von 90 Sek
PIN_MAX_FEHLER_MA = 5                 # danach MA 10 Min gesperrt
PIN_MAX_FEHLER_GERAET = 15            # danach Geraet 10 Min gesperrt (Durchprobieren verschiedener Namen)
SPERRE = timedelta(minutes=10)
OBJ_URLAUB, OBJ_KRANK = 999, 19
# Zu leichte PINs: gleiche Ziffern, auf-/absteigende Folgen (0123 ... 6789, 9876 ... 3210)
TRIVIAL = ({d * 4 for d in "0123456789"} | {"".join(str(i + k) for k in range(4)) for i in range(7)}
           | {"".join(str(i - k) for k in range(4)) for i in range(3, 10)})
START_WECHSEL_SEK = 180                # Zeit, um am Terminal nach der Start-PIN die eigene PIN festzulegen
logger = logging.getLogger(__name__)


def _hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _q(db, sql, **p):
    return [dict(r) for r in db.execute(text(sql), p).mappings()]


# ------------------------------------------------------------------ Geraete

def objekte(db):
    return _q(db, f"""SELECT id, name, coalesce(is_test, false) AS test FROM objects
                       WHERE coalesce(is_active, true) AND id NOT IN ({OBJ_URLAUB}, {OBJ_KRANK})
                       ORDER BY coalesce(is_test, false), name""")


def registrieren(db, object_id, name, user_id):
    o = _q(db, "SELECT id, name FROM objects WHERE id = :o AND coalesce(is_active, true)", o=object_id)
    if not o or object_id in (OBJ_URLAUB, OBJ_KRANK):
        raise LookupError("Objekt nicht gefunden")
    name = (name or "").strip()[:80] or f"Terminal {o[0]['name']}"
    token = secrets.token_urlsafe(32)
    gid = db.execute(text("""INSERT INTO terminal_geraete (object_id, name, token_hash, erstellt_von)
                             VALUES (:o, :n, :h, :u) RETURNING id"""),
                     {"o": object_id, "n": name, "h": _hash(token), "u": user_id}).scalar()
    from app.services.booking_service import log_audit
    log_audit(db, user_id, None, "terminal_registriert", entity_type="terminal_geraet", entity_id=gid,
              details=f"Terminal '{name}' fuer Objekt {o[0]['name']} registriert")
    db.commit()
    return {"id": gid, "token": token, "name": name, "object_id": object_id, "objekt": o[0]["name"]}


def geraet(db, token, ip=None):
    """Geraet zum Token (nicht widerrufen) oder None. Merkt 'zuletzt gesehen'."""
    if not token or len(token) > 100:
        return None
    r = _q(db, """SELECT g.*, o.name AS objekt, coalesce(o.is_test, false) AS test_objekt FROM terminal_geraete g JOIN objects o ON o.id = g.object_id
                   WHERE g.token_hash = :h AND g.widerrufen_am IS NULL""", h=_hash(token))
    if not r:
        return None
    db.execute(text("UPDATE terminal_geraete SET zuletzt_gesehen = now(), zuletzt_ip = :ip WHERE id = :i"),
               {"ip": ip, "i": r[0]["id"]})
    db.commit()
    return r[0]


def geraete(db):
    return _q(db, """SELECT g.id, g.name, g.object_id, o.name AS objekt, g.erstellt_am, g.zuletzt_gesehen, g.zuletzt_ip,
                            g.widerrufen_am, g.gesperrt_bis,
                            coalesce(e.first_name || ' ' || e.last_name, u.email) AS erstellt_von
                       FROM terminal_geraete g JOIN objects o ON o.id = g.object_id
                       LEFT JOIN users u ON u.id = g.erstellt_von LEFT JOIN employees e ON e.user_id = u.id
                      ORDER BY g.widerrufen_am IS NOT NULL, g.erstellt_am DESC""")


def widerrufen(db, gid, user_id):
    r = _q(db, "SELECT name, widerrufen_am FROM terminal_geraete WHERE id = :i", i=gid)
    if not r:
        raise LookupError("Terminal nicht gefunden")
    if r[0]["widerrufen_am"] is None:
        db.execute(text("UPDATE terminal_geraete SET widerrufen_am = now(), widerrufen_von = :u WHERE id = :i"),
                   {"u": user_id, "i": gid})
        from app.services.booking_service import log_audit
        log_audit(db, user_id, None, "terminal_widerrufen", entity_type="terminal_geraet", entity_id=gid,
                  details=f"Terminal '{r[0]['name']}' widerrufen")
        db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ PINs

def pins(db):
    """Aktive MA mit PIN-Status fuer das Cockpit - nie die PIN selbst (Test-MA am Ende, fuer Test-Terminals).
    status: keine | start (Start-PIN aktiv) | eigen (eigene PIN gesetzt); gesperrt nach Fehlversuchen."""
    return _q(db, """SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.personal_nr, coalesce(e.is_test, false) AS test,
                            p.gesetzt_am, (p.employee_id IS NOT NULL) AS hat_pin,
                            CASE WHEN p.employee_id IS NULL THEN 'keine' ELSE p.art END AS status,
                            (p.gesperrt_bis IS NOT NULL AND p.gesperrt_bis > now()) AS gesperrt, p.gesperrt_bis
                       FROM employees e LEFT JOIN terminal_pin p ON p.employee_id = e.id
                      WHERE coalesce(e.is_active, true)
                      ORDER BY coalesce(e.is_test, false), e.last_name, e.first_name""")


def pin_fehler(pin, pin2=None):
    """Klartext, warum die PIN nicht geht, sonst None."""
    pin = str(pin or "").strip()
    if not re.fullmatch(r"\d{4}", pin):
        return "Die PIN muss genau 4 Ziffern haben"
    if pin in TRIVIAL:
        return "Diese PIN ist zu leicht zu erraten (z. B. 1234, 0000 oder gleiche Ziffern) – bitte eine andere wählen"
    if pin2 is not None and str(pin2).strip() != pin:
        return "Die beiden Eingaben sind nicht gleich – bitte noch einmal"
    return None


def _start_pin(nonce):
    """Start-PIN aus Server-Schluessel + Zufallswert (die PIN selbst steht nirgends in der DB)."""
    h = hmac.new((_key() or "").encode(), f"terminal-start-pin:{nonce}".encode(), hashlib.sha256).digest()
    return f"{int.from_bytes(h[:4], 'big') % 10000:04d}"


def _name(db, employee_id):
    e = _q(db, "SELECT first_name || ' ' || last_name AS name, telegram_chat_id FROM employees WHERE id = :e", e=employee_id)
    if not e:
        raise LookupError("Mitarbeiter nicht gefunden")
    return e[0]


def start_pin_anlegen(db, employee_id, user_id, wo, telegram=False):
    """Neue zufaellige Start-PIN (ersetzt jede bisherige PIN). Rueckgabe: die PIN (nur fuer den MA selbst bzw. Telegram)."""
    e = _name(db, employee_id)
    while True:
        nonce = secrets.token_hex(8)
        pin = _start_pin(nonce)
        if pin not in TRIVIAL:
            break
    db.execute(text("""INSERT INTO terminal_pin (employee_id, pin_hash, gesetzt_am, gesetzt_von, fehler, gesperrt_bis, art, start_nonce)
                       VALUES (:e, :h, now(), :u, 0, NULL, 'start', :n)
                       ON CONFLICT (employee_id) DO UPDATE SET pin_hash = :h, gesetzt_am = now(), gesetzt_von = :u,
                                                             fehler = 0, gesperrt_bis = NULL, art = 'start', start_nonce = :n"""),
               {"e": employee_id, "h": get_password_hash(pin), "u": user_id, "n": nonce})
    from app.services.booking_service import log_audit
    log_audit(db, user_id, employee_id, "terminal_pin_start", entity_type="terminal_pin", entity_id=employee_id,
              details=f"Start-PIN fuer {e['name']} angelegt ({wo})")   # PIN selbst nie ins Protokoll
    db.commit()
    if telegram and e["telegram_chat_id"]:
        _telegram_start_pin(e["telegram_chat_id"], pin)
    return pin


def _telegram_start_pin(chat_id, pin):
    """Start-PIN an den MA selbst (nur wenn Telegram verknuepft; DEV hat keinen Bot). Text wird nicht protokolliert."""
    try:
        from app.services.telegram_bot import send_message_sync
        send_message_sync(int(chat_id), f"🔑 Deine Start-PIN für die Stempeluhr: <b>{pin}</b>\n"
                                        "Beim ersten Stempeln am Terminal legst du deine eigene PIN fest. "
                                        "Ändern kannst du sie jederzeit in der SEDA24-App unter Mehr › Meine Stempeluhr-PIN.")
    except Exception as x:   # Telegram darf das Zuruecksetzen nie verhindern
        logger.error(f"Start-PIN per Telegram nicht gesendet: {type(x).__name__}")


def pin_zuruecksetzen(db, employee_id, user_id):
    """Cockpit: neue Start-PIN (der MA sieht sie in seiner App bzw. per Telegram) - die PIN kommt nicht zurueck."""
    start_pin_anlegen(db, employee_id, user_id, "Cockpit: PIN zurückgesetzt", telegram=True)
    return {"ok": True, "status": "start", "telegram": bool(_name(db, employee_id)["telegram_chat_id"])}


def eigene_setzen(db, employee_id, pin, pin2, user_id, wo):
    f = pin_fehler(pin, pin2)
    if f:
        raise ValueError(f)
    p = _q(db, "SELECT art, start_nonce FROM terminal_pin WHERE employee_id = :e", e=employee_id)
    if p and p[0]["art"] == "start" and p[0]["start_nonce"] and _start_pin(p[0]["start_nonce"]) == str(pin).strip():
        raise ValueError("Bitte nicht die Start-PIN nehmen – wähle eine eigene")
    db.execute(text("""INSERT INTO terminal_pin (employee_id, pin_hash, gesetzt_am, gesetzt_von, fehler, gesperrt_bis, art, start_nonce)
                       VALUES (:e, :h, now(), :u, 0, NULL, 'eigen', NULL)
                       ON CONFLICT (employee_id) DO UPDATE SET pin_hash = :h, gesetzt_am = now(), gesetzt_von = :u,
                                                             fehler = 0, gesperrt_bis = NULL, art = 'eigen', start_nonce = NULL"""),
               {"e": employee_id, "h": get_password_hash(str(pin).strip()), "u": user_id})
    from app.services.booking_service import log_audit
    log_audit(db, user_id, employee_id, "terminal_pin_selbst", entity_type="terminal_pin", entity_id=employee_id,
              details=f"Eigene Terminal-PIN festgelegt ({wo})")
    db.commit()
    return {"ok": True, "status": "eigen"}


def relevant(db, employee_id):
    """MA arbeitet an einem Objekt mit Terminal (Zuweisung oder Schicht +-30 Tage) -> Hinweis-Karte in der App."""
    return bool(_q(db, """SELECT 1 FROM terminal_geraete g
                          WHERE g.widerrufen_am IS NULL AND (
                                EXISTS (SELECT 1 FROM employee_object_assignments a WHERE a.employee_id = :e
                                          AND a.object_id = g.object_id AND coalesce(a.is_active, true))
                             OR EXISTS (SELECT 1 FROM schedules s WHERE s.employee_id = :e AND s.object_id = g.object_id
                                          AND s.date BETWEEN current_date - 30 AND current_date + 30)) LIMIT 1""", e=employee_id))


def mein(db, employee_id, user_id, anlegen=False):
    """Eigene App: Status + Start-PIN (nur hier sichtbar). Ohne PIN wird eine Start-PIN angelegt, wenn der MA sie
    aufruft (Mehr › Meine Stempeluhr-PIN) oder an einem Objekt mit Terminal arbeitet."""
    rel = relevant(db, employee_id)
    p = _q(db, "SELECT art, start_nonce, gesetzt_am, gesperrt_bis FROM terminal_pin WHERE employee_id = :e", e=employee_id)
    start = None
    if not p and (anlegen or rel):
        start = start_pin_anlegen(db, employee_id, user_id, "App")
        p = _q(db, "SELECT art, start_nonce, gesetzt_am, gesperrt_bis FROM terminal_pin WHERE employee_id = :e", e=employee_id)
    if not p:
        return {"status": "keine", "relevant": rel, "kuerzel": kurzname(db, None, employee_id)}
    p = p[0]
    if p["art"] == "start" and start is None:
        start = _start_pin(p["start_nonce"]) if p["start_nonce"] else None
        h = _q(db, "SELECT pin_hash FROM terminal_pin WHERE employee_id = :e", e=employee_id)[0]["pin_hash"]
        if not start or not verify_password(start, h):   # z. B. Server-Schluessel gewechselt -> neue Start-PIN
            start = start_pin_anlegen(db, employee_id, user_id, "App, Start-PIN erneuert")
    gesperrt = bool(p["gesperrt_bis"] and p["gesperrt_bis"] > datetime.now())
    return {"status": p["art"], "start_pin": start if p["art"] == "start" else None, "relevant": rel,
            "kuerzel": kurzname(db, None, employee_id),
            "gesetzt_am": p["gesetzt_am"].isoformat() if p["gesetzt_am"] else None,
            "gesperrt_bis": p["gesperrt_bis"].strftime("%H:%M") if gesperrt else None}


def ist_start_pin(db, employee_id):
    r = _q(db, "SELECT art FROM terminal_pin WHERE employee_id = :e", e=employee_id)
    return bool(r) and r[0]["art"] == "start"


def wechsel_schein(gid, employee_id):
    exp = datetime.utcnow() + timedelta(seconds=START_WECHSEL_SEK)
    return jwt.encode({"typ": "pinwechsel", "g": gid, "e": employee_id, "exp": exp}, _key(), algorithm="HS256")


def wechsel_schein_pruefen(s, gid):
    try:
        d = jwt.decode(s or "", _key(), algorithms=["HS256"])
    except JWTError:
        return None
    return d.get("e") if d.get("typ") == "pinwechsel" and d.get("g") == gid else None


def pin_pruefen(db, g, employee_id, pin):
    """True/False; Sperren werden als ValueError mit Klartext gemeldet."""
    jetzt = datetime.now()
    if g["gesperrt_bis"] and g["gesperrt_bis"] > jetzt:
        raise ValueError(f"Zu viele falsche PINs – Terminal bis {g['gesperrt_bis']:%H:%M} gesperrt")
    p = _q(db, "SELECT pin_hash, fehler, gesperrt_bis FROM terminal_pin WHERE employee_id = :e", e=employee_id)
    if not p:
        raise LookupError("Für dich gibt es noch keine PIN – öffne die SEDA24-App › Mehr › Meine Stempeluhr-PIN")
    p = p[0]
    if p["gesperrt_bis"] and p["gesperrt_bis"] > jetzt:
        raise ValueError(f"Zu viele falsche PINs – bitte ab {p['gesperrt_bis']:%H:%M} wieder versuchen oder Objektleitung fragen")
    if verify_password(str(pin or ""), p["pin_hash"]):
        db.execute(text("UPDATE terminal_pin SET fehler = 0, gesperrt_bis = NULL WHERE employee_id = :e"), {"e": employee_id})
        db.execute(text("UPDATE terminal_geraete SET pin_fehler = 0 WHERE id = :i"), {"i": g["id"]})
        db.commit()
        return True
    f_ma, f_g = p["fehler"] + 1, g["pin_fehler"] + 1
    db.execute(text("UPDATE terminal_pin SET fehler = :f, gesperrt_bis = :s WHERE employee_id = :e"),
               {"f": 0 if f_ma >= PIN_MAX_FEHLER_MA else f_ma, "s": jetzt + SPERRE if f_ma >= PIN_MAX_FEHLER_MA else None,
                "e": employee_id})
    db.execute(text("UPDATE terminal_geraete SET pin_fehler = :f, gesperrt_bis = :s WHERE id = :i"),
               {"f": 0 if f_g >= PIN_MAX_FEHLER_GERAET else f_g,
                "s": jetzt + SPERRE if f_g >= PIN_MAX_FEHLER_GERAET else g["gesperrt_bis"], "i": g["id"]})
    db.commit()
    return False


# ------------------------------------------------------------------ Stempel-Schein (nach PIN, 90 Sek)

def _key():
    return os.getenv("SECRET_KEY")


def schein(gid, employee_id):
    exp = datetime.utcnow() + timedelta(seconds=SCHEIN_SEK)
    return jwt.encode({"typ": "terminal", "g": gid, "e": employee_id, "exp": exp}, _key(), algorithm="HS256")


def schein_pruefen(s, gid):
    try:
        d = jwt.decode(s or "", _key(), algorithms=["HS256"])
    except JWTError:
        return None
    if d.get("typ") != "terminal" or d.get("g") != gid:
        return None
    return d.get("e")


# ------------------------------------------------------------------ Startbildschirm

def _kat_sql():
    return """coalesce((SELECT a.tracking_category FROM employee_object_assignments a
                         WHERE a.employee_id = e.id AND a.object_id = :o AND coalesce(a.is_active, true) LIMIT 1),
                        u.category, 'C')"""


def status(db, employee_id):
    """Offene Buchung des MA (neueste) oder None."""
    r = _q(db, """SELECT t.id, t.check_in, t.object_id, o.name AS objekt FROM time_entries t
                   LEFT JOIN objects o ON o.id = t.object_id
                  WHERE t.employee_id = :e AND t.check_out IS NULL ORDER BY t.id DESC LIMIT 1""", e=employee_id)
    return r[0] if r else None


def start(db, g):
    """Kacheln: MA mit Dienst heute an diesem Objekt + MA, die gerade hier eingestempelt sind (Test-MA nur am Test-Objekt).
    Datenschutz (Drazen 01.12.2026 20:07): das Tablet haengt offen im Putzraum -> je Kachel nur Kennung + Kuerzel
    ("H.MN") + da (true/false, seit 21:41), keine Schicht, keine Stempelzeiten. Eigene Daten erst nach PIN (pin_info)."""
    rows = _personen(db, g)
    kurz = kuerzel_alle(db)
    # Eingestempelt-Signal (Drazen 01.12.2026 21:41): nur true/false je Kuerzel = hier gerade eingestempelt, keine Zeit
    da = {i for (i,) in db.execute(text("""SELECT DISTINCT employee_id FROM time_entries WHERE object_id = :o AND check_out IS NULL
                                              AND check_in > now() - interval '16 hours'"""), {"o": g["object_id"]})}
    return {"objekt": g["objekt"], "object_id": g["object_id"], "terminal": g["name"],
            "jetzt": datetime.now().isoformat(timespec="seconds"),
            "kacheln": [{"employee_id": r["id"], "name": kurz.get(r["id"]) or "?", "da": r["id"] in da} for r in rows]}


def _personen(db, g):
    heute = datetime.now().date()
    rows = _q(db, """
        SELECT e.id, e.first_name, e.last_name, e.personal_nr, min(s.start_time) AS beginn
          FROM schedules s JOIN employees e ON e.id = s.employee_id
         WHERE s.date = :d AND s.object_id = :o AND s.status IN ('normal', 'vertretung')
           AND coalesce(e.is_active, true) AND (NOT coalesce(e.is_test, false) OR :t)
         GROUP BY e.id ORDER BY min(s.start_time), e.first_name""", d=heute, o=g["object_id"], t=g["test_objekt"])
    da = _q(db, """
        SELECT DISTINCT e.id, e.first_name, e.last_name, e.personal_nr
          FROM time_entries t JOIN employees e ON e.id = t.employee_id
         WHERE t.object_id = :o AND t.check_out IS NULL AND t.check_in > now() - interval '16 hours'
           AND (NOT coalesce(e.is_test, false) OR :t)""", o=g["object_id"], t=g["test_objekt"])
    gesehen, aus = set(), []
    for r in rows + da:
        if r["id"] not in gesehen:
            gesehen.add(r["id"])
            aus.append(r)
    return aus


def _buchstaben(x):
    return [c for c in (x or "") if c.isalpha()]


def _kuerzel_basis(vorname, nachname, lang=False):
    """Drazens Schema: 1. Buchstabe Vorname + 1. Buchstabe Nachname + letzter Buchstabe Nachname, gross
    (Ruzica Sertic R.SC, Helene Martin H.MN, Lara Hardt-Fabrizius L.HS). lang: bei Kollision 2. Buchstabe Vorname dazu."""
    v, n = _buchstaben(vorname), _buchstaben(nachname)
    if not v or not n:
        return "".join(v[:2] + n[:1]).upper() or "?"
    # Anzeige mit Punkt nach dem Vornamen-Teil: H.MN, L.HS, R.SC (Drazen 01.12.2026 21:41); Kollision HE.MN
    return ("".join(v[:2] if lang else v[:1]) + "." + n[0] + (n[-1] if len(n) > 1 else "")).upper()


def kuerzel_alle(db):
    """Kuerzel aller aktiven MA, eindeutig und stabil (Tablet und App zeigen dasselbe; Drazen 01.12.2026).
    Kollision -> 2. Buchstabe Vorname dazu (HMN -> HEMN); dann noch gleich -> Personalnummer dazu."""
    rows = _q(db, "SELECT id, first_name, last_name, personal_nr FROM employees WHERE coalesce(is_active, true) ORDER BY id")
    return kuerzel_aus(rows)


def kuerzel_aus(rows):
    aus = {r["id"]: _kuerzel_basis(r["first_name"], r["last_name"]) for r in rows}
    for stufe in (1, 2):
        gruppen = {}
        for r in rows:
            gruppen.setdefault(aus[r["id"]], []).append(r)
        for kz, g in gruppen.items():
            if len(g) < 2:
                continue
            for r in g:
                aus[r["id"]] = (_kuerzel_basis(r["first_name"], r["last_name"], lang=True) if stufe == 1
                                else f"{kz} {''.join(c for c in (r['personal_nr'] or str(r['id'])) if c.isdigit()).lstrip('0') or r['id']}")
    return aus


def kurzname(db, g, employee_id):
    """Name am Tablet = Kuerzel."""
    return kuerzel_alle(db).get(employee_id) or "?"


def pin_info(db, g, employee_id):
    """Nur nach richtiger PIN: eigene Schicht heute hier + eigenes Kommen/Gehen heute hier."""
    s = _q(db, """SELECT start_time, end_time FROM schedules WHERE employee_id = :e AND object_id = :o AND date = current_date
                   AND status IN ('normal', 'vertretung') ORDER BY start_time""", e=employee_id, o=g["object_id"])
    z = _q(db, """SELECT check_in, check_out FROM time_entries WHERE employee_id = :e AND object_id = :o
                   AND check_in::date = current_date ORDER BY check_in""", e=employee_id, o=g["object_id"])
    return {"schicht": ", ".join(f"{r['start_time']:%H:%M}–{r['end_time']:%H:%M}" for r in s) or None,
            "heute": [f"{r['check_in']:%H:%M}–{r['check_out']:%H:%M}" if r["check_out"] else f"seit {r['check_in']:%H:%M}"
                      for r in z]}


NICHT_EINGEPLANT = "Du bist heute hier nicht im Dienstplan – bitte Rosi oder Drazen anrufen, sie tragen dich ein"


def hier_erlaubt(db, g, employee_id, tag=None):
    """Nur wer heute laut Dienstplan an diesem Objekt eingeteilt ist oder hier gerade eingestempelt ist (zum Gehen).
    Einspringer: im Dienstplan eintragen, dann erscheint der Name sofort (Drazen 30.11.2026 20:33). Keine Namenssuche."""
    return bool(_q(db, """
        SELECT 1 WHERE EXISTS (SELECT 1 FROM schedules s WHERE s.employee_id = :e AND s.object_id = :o AND s.date = :d
                                  AND s.status IN ('normal', 'vertretung'))
                    OR EXISTS (SELECT 1 FROM time_entries t WHERE t.employee_id = :e AND t.object_id = :o
                                  AND t.check_out IS NULL AND t.check_in > now() - interval '16 hours')""",
                   e=employee_id, o=g["object_id"], d=tag or datetime.now().date()))


def ist_auto(db, employee_id, object_id):
    r = _q(db, f"SELECT {_kat_sql()} AS kat FROM employees e JOIN users u ON u.id = e.user_id WHERE e.id = :e",
           e=employee_id, o=object_id)
    return bool(r) and (r[0]["kat"] or "C").upper() == "A"


def mitarbeiter(db, g, employee_id):
    """Test-MA (is_test) nur an Terminals fuer Test-Objekte."""
    r = _q(db, """SELECT e.id, e.user_id, e.first_name, e.last_name FROM employees e
                   WHERE e.id = :e AND coalesce(e.is_active, true) AND (NOT coalesce(e.is_test, false) OR :t)""",
           e=employee_id, t=g["test_objekt"])
    return r[0] if r else None


# ------------------------------------------------------------------ App-Stempel an Terminal-Objekten (Drazen 02.12.2026 09:18)

APP_FREI_ROLLEN = {"admin", "objektleiter"}   # Admin/Objektleitung duerfen weiter in der App stempeln
# Befristete Tablet-Pflicht trotz Admin/Objektleitung: app_settings 'terminal_pflicht_bis' = {"<employee_id>": "JJJJ-MM-TT"},
# gilt bis einschliesslich zu dem Tag, danach automatisch wieder die Ausnahme (Ruzica D0002 bis 14.12.2026, Drazen 02.12. 09:44)
PFLICHT_KEY = "terminal_pflicht_bis"


def terminal_objekte(db):
    """Objekte mit angemeldetem (nicht widerrufenem) Terminal."""
    return {i for (i,) in db.execute(text("SELECT DISTINCT object_id FROM terminal_geraete WHERE widerrufen_am IS NULL"))}


def _rolle(user):
    r = getattr(user, "role", None)
    return str(getattr(r, "value", r) or "").lower()


def _pflicht_bis(db, user, heute=None):
    """True, wenn fuer den MA dieses Benutzers heute eine befristete Tablet-Pflicht gilt."""
    import json
    from datetime import date
    roh = db.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": PFLICHT_KEY}).scalar()
    if not roh:
        return False
    try:
        bis = json.loads(roh)
    except ValueError:
        return False
    e = db.execute(text("SELECT id FROM employees WHERE user_id = :u"), {"u": getattr(user, "id", None)}).scalar()
    d = bis.get(str(e)) if e else None
    try:
        return bool(d) and (heute or date.today()) <= date.fromisoformat(d)
    except ValueError:
        return False


def app_sperre(db, user, object_id):
    """Text, wenn KOMMEN/GEHEN in der Mitarbeiter-App an diesem Objekt gesperrt ist (Objekt hat ein Tablet), sonst None.
    "Zeit nachtragen" (Antrag, Genehmigung Rosi/Drazen) bleibt erlaubt; das Tablet selbst bucht ueber dieselbe Logik ohne
    diese Pruefung."""
    if not object_id or (_rolle(user) in APP_FREI_ROLLEN and not _pflicht_bis(db, user)):
        return None
    try:
        oid = int(object_id)
    except (TypeError, ValueError):
        return None
    if oid not in terminal_objekte(db):
        return None
    name = db.execute(text("SELECT name FROM objects WHERE id = :o"), {"o": oid}).scalar() or "dieses Objekt"
    return f"Für {name} bitte am Tablet im Putzraum stempeln."


def app_sperre_pruefen(db, user, object_id):
    t = app_sperre(db, user, object_id)
    if t:
        from fastapi import HTTPException
        raise HTTPException(status_code=403, detail=t)


# ------------------------------------------------------------------ Offline-Meldung

OFFLINE_MIN = 10
OFFLINE_IMMER_MIN = 30        # rund um die Uhr, auch ohne Schicht: Diebstahl/Ausfall (Drazen 02.12.2026 09:18)
OFFLINE_KEY = "terminal_offline"


def _offline_gemeldet(db):
    import json
    r = db.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": OFFLINE_KEY}).scalar()
    try:
        return json.loads(r) if r else {}
    except ValueError:
        return {}


def offline_pruefen(db, jetzt=None, melden=None):
    """Alle 2 Min (Scheduler), Telegram an Admin, einmal je Ausfall (Drazen 30.11.2026 20:42/20:45):
    - Terminal seit ueber 10 Min ohne Meldung, waehrend am Objekt laut Dienstplan eine Schicht laeuft (15 Min vor Beginn
      bis 30 Min nach Ende); wieder online -> Entwarnung. Das Tablet meldet sich alle 15 Sek.
    - Rund um die Uhr (auch nachts, ohne Schicht): seit ueber 30 Min kein Kontakt -> Diebstahl-/Ausfallmeldung
      (Tablet haengt dauerhaft an Strom + WLAN). Je Ausfall nur eine Meldung, Entwarnung wenn wieder online.
    - Tablet meldet gespeicherte Stempel, die seit ueber 10 Min nicht am Server angekommen sind.
    Test-Objekte nie. Rueckgabe: gesendete Texte."""
    import json
    jetzt = jetzt or datetime.now()
    if melden is None:
        from app.services.telegram_bot import notify_admin
        melden = lambda t: notify_admin(t, category="sonstiges")
    gemeldet = _offline_gemeldet(db)
    rows = _q(db, """
        SELECT g.id, g.name, o.name AS objekt, g.zuletzt_gesehen, g.warte_anzahl, g.warte_aeltester,
               g.warte_anzahl > 0 AND g.warte_aeltester < CAST(:j AS timestamp) - make_interval(mins => :m) AS warte_alt,
               g.zuletzt_gesehen < CAST(:j AS timestamp) - make_interval(mins => :m) AS offline,
               g.zuletzt_gesehen < CAST(:j AS timestamp) - make_interval(mins => :mi) AS offline_lang,
               (SELECT string_agg(DISTINCT e.first_name, ', ') FROM schedules s JOIN employees e ON e.id = s.employee_id
                 WHERE s.object_id = g.object_id AND s.date = CAST(:j AS date) AND s.status IN ('normal', 'vertretung')
                   AND CAST(:j AS time) BETWEEN s.start_time - interval '15 minutes' AND s.end_time + interval '30 minutes') AS schicht
          FROM terminal_geraete g JOIN objects o ON o.id = g.object_id
         WHERE g.widerrufen_am IS NULL AND g.zuletzt_gesehen IS NOT NULL AND NOT coalesce(o.is_test, false)""",
              j=jetzt, m=OFFLINE_MIN, mi=OFFLINE_IMMER_MIN)
    texte, neu = [], {}
    for r in rows:
        k = str(r["id"])
        seit = r["zuletzt_gesehen"]
        seit_t = f"{seit:%H:%M}" if seit.date() == jetzt.date() else f"{seit:%d.%m. %H:%M}"
        if r["offline"] and (k in gemeldet or r["schicht"] or r["offline_lang"]):
            neu[k] = gemeldet.get(k) or jetzt.isoformat(timespec="seconds")
            if k not in gemeldet and not r["schicht"]:
                texte.append(f"🚨 Terminal „{r['name']}“ ({r['objekt']}) hat seit {seit_t} Uhr keinen Kontakt zum Server "
                             f"(über {OFFLINE_IMMER_MIN} Min.). Das Tablet hängt dauerhaft an Strom und WLAN – bitte prüfen: "
                             f"Strom, WLAN oder Tablet weg (Diebstahl)?")
            elif k not in gemeldet:
                texte.append(f"⚠️ Terminal „{r['name']}“ ({r['objekt']}) ist seit {seit_t} Uhr offline "
                             f"(über {OFFLINE_MIN} Min.), Schicht läuft: {r['schicht']}. Stempel werden auf dem Tablet gespeichert "
                             f"und nachgesendet, sobald es wieder Netz hat – bitte WLAN/Strom am Tablet prüfen.")
        elif not r["offline"] and k in gemeldet:
            texte.append(f"✅ Terminal „{r['name']}“ ({r['objekt']}) ist wieder online.")
        w = f"w{r['id']}"
        if r["warte_alt"] and not r["offline"]:
            neu[w] = gemeldet.get(w) or jetzt.isoformat(timespec="seconds")
            if w not in gemeldet:
                texte.append(f"⚠️ Terminal „{r['name']}“ ({r['objekt']}): {r['warte_anzahl']} Stempel seit "
                             f"{r['warte_aeltester']:%H:%M} Uhr noch nicht am Server angekommen. Bitte Tablet prüfen.")
        elif r["warte_anzahl"] and w in gemeldet:
            neu[w] = gemeldet[w]
    for t in texte:
        melden(t)
    if neu != gemeldet:
        db.execute(text("""INSERT INTO app_settings (key, value, updated_at) VALUES (:k, :v, now())
                           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()"""),
                   {"k": OFFLINE_KEY, "v": json.dumps(neu)})
        db.commit()
    return texte


# ------------------------------------------------------------------ Offline-Stempel (Drazen 30.11.2026 20:45)

BACKEND = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OFFLINE_KEY_FILE = os.path.join(BACKEND, "secrets", "terminal_offline_key.pem")
NACHREICHEN_MAX = timedelta(hours=48)     # aeltere Stempel nicht automatisch buchen (Admin prueft)
ZUKUNFT_MAX = timedelta(minutes=2)
_privat = None


def _offline_privat():
    """RSA-Schluessel fuer die PIN in gespeicherten Stempeln: backend/secrets (0600), beim ersten Gebrauch erzeugt."""
    global _privat
    if _privat:
        return _privat
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    if not os.path.exists(OFFLINE_KEY_FILE):
        k = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        pem = k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        os.makedirs(os.path.dirname(OFFLINE_KEY_FILE), exist_ok=True)
        try:
            fd = os.open(OFFLINE_KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(pem)
        except FileExistsError:
            pass
    with open(OFFLINE_KEY_FILE, "rb") as f:
        _privat = serialization.load_pem_private_key(f.read(), None)
    return _privat


def offline_schluessel():
    """Oeffentlicher Schluessel (SPKI, base64) fuer das Tablet."""
    import base64
    from cryptography.hazmat.primitives import serialization
    return base64.b64encode(_offline_privat().public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()


def offline_pin(pin_enc, stempel_id, employee_id):
    """PIN aus einem gespeicherten Stempel; nur gueltig, wenn sie zu genau diesem Stempel und MA gehoert."""
    import base64
    import json
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding
    try:
        roh = _offline_privat().decrypt(base64.b64decode(pin_enc or ""), padding.OAEP(
            mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
        d = json.loads(roh)
    except Exception:
        return None
    return d.get("pin") if d.get("id") == stempel_id and int(d.get("e") or 0) == employee_id else None


def geraet_zeit(s):
    """ISO-Zeit vom Tablet (UTC mit Z) -> lokale Zeit ohne Zone, wie time_entries."""
    import pytz
    d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    if d.tzinfo is None:
        d = pytz.utc.localize(d)
    return d.astimezone(pytz.timezone("Europe/Berlin")).replace(tzinfo=None)


def stempel_gemerkt(db, stempel_id):
    r = _q(db, "SELECT * FROM terminal_stempel WHERE stempel_id = :s", s=stempel_id)
    return r[0] if r else None


def stempel_merken(db, stempel_id, g, employee_id, aktion, zeit, gespeichert, status, entry_id=None, grund=None):
    db.execute(text("""INSERT INTO terminal_stempel (stempel_id, geraet_id, employee_id, aktion, geraet_zeit, gespeichert,
                                                     status, time_entry_id, grund)
                       VALUES (:s, :g, :e, :a, :z, :gs, :st, :t, :gr) ON CONFLICT (stempel_id) DO NOTHING"""),
               {"s": stempel_id, "g": g["id"], "e": employee_id, "a": aktion, "z": zeit, "gs": gespeichert, "st": status,
                "t": entry_id, "gr": (grund or "")[:500] or None})


def warte_melden(db, g, anzahl, aeltester):
    """Was das Tablet noch nicht senden konnte (bei jedem Abgleich)."""
    try:
        alt = geraet_zeit(aeltester) if anzahl and aeltester else None
    except ValueError:
        alt = None
    db.execute(text("UPDATE terminal_geraete SET warte_anzahl = :n, warte_aeltester = :a WHERE id = :i"),
               {"n": max(0, min(int(anzahl or 0), 9999)), "a": alt, "i": g["id"]})
    db.commit()

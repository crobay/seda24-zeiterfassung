"""Dienstplan aus Vorlage (Stamm-Dienstplan): Soll-Schichten einer Woche, offene Luecken,
Status "Plan naechste Woche" und Freitags-Erinnerung an die Objektleitung.

Vorlage = Tabelle master_schedule_entries (je MA, Objekt, Wochentag eine Zeit, Rhythmus).
Eine Luecke ist ein Vorlage-Eintrag, fuer den an dem Tag niemand am Objekt zu der Zeit eingeplant ist
(z. B. weil die Person Urlaub hat, krank ist oder abgesagt hat). Luecken werden nicht gespeichert,
sondern immer aus Vorlage + Dienstplan berechnet: wird jemand eingeplant, ist die Luecke weg.
Eine einzelne Luecke kann "nur diese Woche" entfernt werden (Tabelle dienstplan_luecke_verworfen, je Datum/Objekt/MA,
Drazen 03.12.2026 17:29): sie zaehlt dann nirgends mehr (Wochenansicht, Plan-Status, Freitags-Erinnerung, Fixum,
Woche aus Vorlage), die Vorlage bleibt unveraendert, Wiederherstellen jederzeit.
"""
import json
import logging
import os
from datetime import date, datetime, timedelta

from sqlalchemy import text

logger = logging.getLogger(__name__)

OBJ_URLAUB, OBJ_KRANK = 999, 19
WT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]
RHYTHMEN = ("weekly", "biweekly_even", "biweekly_odd", "monthly")
FERTIG_KEY = "dienstplan_fertig"     # app_settings: {montag: {"user_id", "von", "am"}}
FIXUM_KEY = "dienstplan_fixum"       # app_settings: {montag: {"kopie_id", "am", "angelegt", "luecken"}}
FIXUM_TAG, FIXUM_UHR = 3, "18:00"    # Donnerstag 18:00: Folgewoche als Entwurf aus der Vorlage
ABGABE_TAG, ABGABE_UHR = 4, "12:00"  # Freitag 12:00 vor der Woche


def montag(d: date) -> date:
    return d - timedelta(days=d.weekday())


def _q(db, sql, **p):
    return db.execute(text(sql), p).mappings().all()


def rhythmus_passt(rhythm, month_week, weekday, d: date) -> bool:
    """Gleiche Regeln wie die Monats-Erzeugung im Stamm-Dienstplan (admin.generate_month_schedule)."""
    if d.weekday() != weekday:
        return False
    rhythm = rhythm or "weekly"
    if rhythm == "biweekly_even":
        return d.isocalendar()[1] % 2 == 0
    if rhythm == "biweekly_odd":
        return d.isocalendar()[1] % 2 == 1
    if rhythm == "monthly":
        wk = month_week or 1
        if wk == -1:
            return (d + timedelta(days=7)).month != d.month
        return (d.day - 1) // 7 + 1 == wk
    return True


def vorlage(db, obj_ids=None):
    """Aktive Vorlage-Eintraege mit Namen (ohne Test-MA)."""
    flt = "TRUE" if obj_ids is None else "m.object_id = ANY(:o)"
    return _q(db, f"""
        SELECT m.id, m.employee_id, m.object_id, m.weekday, m.start_time, m.end_time, m.planned_hours, m.is_driver,
               coalesce(m.rhythm, 'weekly') AS rhythm, m.month_week,
               e.first_name || ' ' || e.last_name AS name, e.personal_nr, e.is_active AS ma_aktiv, o.name AS objekt
          FROM master_schedule_entries m JOIN employees e ON e.id = m.employee_id JOIN objects o ON o.id = m.object_id
         WHERE coalesce(m.is_active, true) AND NOT coalesce(e.is_test, false) AND {flt}
         ORDER BY m.weekday, m.start_time, e.last_name""", o=list(obj_ids or []))


def soll(db, d0: date, d1: date, obj_ids=None):
    """[(vorlage_row, datum)] fuer den Zeitraum. Sonntage D0002 ab 2027 legt die Sonntagsautomatik an.
    Gesetzliche Feiertage (BW) zaehlen nicht: dort wird aus der Vorlage nichts geplant und es entsteht keine Luecke
    (Objekte zu, z. B. 25./26.12.). Wer an einem Feiertag arbeitet, wird von Hand eingeplant."""
    from app.services import sonntag_d0002 as so
    from app.services.holidays_bw import is_feiertag_bw
    out = []
    rows = vorlage(db, obj_ids)
    d = d0
    while d <= d1:
        if is_feiertag_bw(d):
            d += timedelta(days=1)
            continue
        for m in rows:
            if rhythmus_passt(m["rhythm"], m["month_week"], m["weekday"], d) and not so.applies(m["employee_id"], d):
                out.append((m, d))
        d += timedelta(days=1)
    return out


def absagen(db, d0: date, d1: date):
    """{(employee_id, datum): 'Absage'}: abgesagte (stornierte) Schichten und nicht abgelehnte
    Aenderungs-/Absage-Antraege (ausser Tausch) fuer den Tag."""
    rows = _q(db, """
        SELECT employee_id, date AS d FROM schedules WHERE date BETWEEN :a AND :b AND status IN ('storniert', 'abgesagt')
        UNION
        SELECT r.employee_id, coalesce(r.requested_date, s.date) FROM shift_change_requests r
          LEFT JOIN schedules s ON s.id = r.schedule_id
         WHERE r.request_type <> 'swap' AND coalesce(r.status, '') NOT IN ('rejected', 'abgelehnt')
           AND coalesce(r.requested_date, s.date) BETWEEN :a AND :b""", a=d0, b=d1)
    return {(r["employee_id"], r["d"]): "Absage" for r in rows if r["d"]}


def _min(t):
    return t.hour * 60 + t.minute


def _ueberlappt(a0, a1, b0, b1):
    a1 = a1 if a1 > a0 else a1 + 1440
    b1 = b1 if b1 > b0 else b1 + 1440
    return a0 < b1 and b0 < a1


def verworfen_map(db, d0: date, d1: date):
    """{(datum, object_id, employee_id): {id, von, am}} - aktiv entfernte Luecken ("nur diese Woche") im Zeitraum."""
    rows = _q(db, """SELECT v.id, v.datum, v.object_id, v.employee_id, v.verworfen_am,
                            coalesce(e.first_name || ' ' || e.last_name, u.email) AS von
                       FROM dienstplan_luecke_verworfen v LEFT JOIN users u ON u.id = v.verworfen_von
                       LEFT JOIN employees e ON e.user_id = u.id
                      WHERE v.aufgehoben_am IS NULL AND v.datum BETWEEN :a AND :b""", a=d0, b=d1)
    return {(r["datum"], r["object_id"], r["employee_id"]): {"id": r["id"], "von": r["von"],
            "am": r["verworfen_am"].isoformat(timespec="minutes")} for r in rows}


def luecken(db, d0: date, d1: date, obj_ids=None, ab_heute=True, mit_verworfenen=False):
    """Offene Luecken: Vorlage-Eintraege, fuer die niemand am Objekt zu der Zeit eingeplant ist.
    Entfernte Luecken ("nur diese Woche") fehlen; mit_verworfenen=True: dabei, mit "verworfen": {id, von, am}."""
    from app.api.v1.endpoints.cockpit import _abwesend_map
    if ab_heute:
        d0 = max(d0, date.today())
    if d1 < d0:
        return []
    sollliste = soll(db, d0, d1, obj_ids)
    if not sollliste:
        return []
    besetzt = {}
    for r in _q(db, f"""SELECT id, employee_id, object_id, date, start_time, end_time FROM schedules
                        WHERE date BETWEEN :a AND :b AND status IN ('normal', 'vertretung')
                          AND start_time IS NOT NULL AND end_time IS NOT NULL
                          AND object_id NOT IN ({OBJ_URLAUB}, {OBJ_KRANK})""", a=d0, b=d1):
        besetzt.setdefault((r["object_id"], r["date"]), []).append(r)
    abw = _abwesend_map(db, d0, d1)
    ab = absagen(db, d0, d1)
    weg = verworfen_map(db, d0, d1)

    # Eins-zu-eins zuordnen (mehrere Personen gleichzeitig im Objekt): erst die eigene Schicht der Person aus der
    # Vorlage, dann jede andere Schicht am Objekt zu der Zeit als Vertretung. Was uebrig bleibt, ist eine Luecke.
    def passt(m, b):
        return _ueberlappt(_min(m["start_time"]), _min(m["end_time"]), _min(b["start_time"]), _min(b["end_time"]))
    benutzt, offen = set(), []
    for m, d in sollliste:
        eigen = next((b for b in besetzt.get((m["object_id"], d), [])
                      if b["employee_id"] == m["employee_id"] and b["id"] not in benutzt and passt(m, b)), None)
        if eigen:
            benutzt.add(eigen["id"])
        else:
            offen.append((m, d))
    out = []
    for m, d in offen:
        vertretung = next((b for b in besetzt.get((m["object_id"], d), []) if b["id"] not in benutzt and passt(m, b)), None)
        if vertretung:
            benutzt.add(vertretung["id"])
            continue
        key = (m["employee_id"], d)
        grund = abw.get(key) or ab.get(key) or ("nicht aktiv" if not m["ma_aktiv"] else "nicht eingeplant")
        v = weg.get((d, m["object_id"], m["employee_id"]))
        if v and not mit_verworfenen:
            continue
        out.append({"vorlage_id": m["id"], "datum": d.isoformat(), "tag": WT[d.weekday()], "employee_id": m["employee_id"],
                    "name": m["name"], "object_id": m["object_id"], "objekt": m["objekt"],
                    "beginn": m["start_time"].strftime("%H:%M"), "ende": m["end_time"].strftime("%H:%M"),
                    "fahrer": bool(m["is_driver"]), "grund": grund, **({"verworfen": v} if v else {})})
    return out


def luecke_verwerfen(db, user, datum: date, object_id: int, employee_id: int):
    """Eine offene Luecke nur fuer diesen Tag entfernen (Vorlage bleibt). Gibt die gespeicherte Zeile zurueck."""
    from app.services.booking_service import log_audit
    lu = next((l for l in luecken(db, datum, datum, ab_heute=False)
               if l["object_id"] == object_id and l["employee_id"] == employee_id), None)
    if not lu:
        return None
    vid = db.execute(text("""INSERT INTO dienstplan_luecke_verworfen (datum, object_id, employee_id, vorlage_id, verworfen_von)
                             VALUES (:d, :o, :e, :v, :u)
                             ON CONFLICT (datum, object_id, employee_id) WHERE aufgehoben_am IS NULL DO NOTHING RETURNING id"""),
                     {"d": datum, "o": object_id, "e": employee_id, "v": lu["vorlage_id"], "u": user.id}).scalar()
    if not vid:
        return None
    log_audit(db, user.id, employee_id, "luecke_verworfen", entity_type="dienstplan_luecke", entity_id=vid,
              new_value={"datum": datum.isoformat(), "object_id": object_id, "employee_id": employee_id, "vorlage_id": lu["vorlage_id"]},
              details=f"Lücke entfernt (nur diese Woche, Vorlage unverändert): {lu['tag']} {datum.strftime('%d.%m.%Y')} "
                      f"{lu['objekt']} {lu['beginn']}–{lu['ende']}, {lu['name']}")
    db.commit()
    return {**lu, "verworfen": {"id": vid}}


def luecke_wiederherstellen(db, user, vid: int):
    """Entfernte Luecke wieder zaehlen lassen (aufgehoben_am setzen, Zeile bleibt fuer die Nachvollziehbarkeit)."""
    from app.services.booking_service import log_audit
    r = _q(db, """SELECT v.id, v.datum, v.object_id, v.employee_id, o.name AS objekt, e.first_name || ' ' || e.last_name AS name
                    FROM dienstplan_luecke_verworfen v JOIN objects o ON o.id = v.object_id JOIN employees e ON e.id = v.employee_id
                   WHERE v.id = :i AND v.aufgehoben_am IS NULL""", i=vid)
    if not r:
        return None
    r = r[0]
    db.execute(text("UPDATE dienstplan_luecke_verworfen SET aufgehoben_am = now(), aufgehoben_von = :u WHERE id = :i"),
               {"u": user.id, "i": vid})
    log_audit(db, user.id, r["employee_id"], "luecke_wiederhergestellt", entity_type="dienstplan_luecke", entity_id=vid,
              details=f"Lücke wiederhergestellt: {WT[r['datum'].weekday()]} {r['datum'].strftime('%d.%m.%Y')} {r['objekt']}, {r['name']}")
    db.commit()
    return {"id": vid, "datum": r["datum"].isoformat(), "object_id": r["object_id"], "employee_id": r["employee_id"]}


def _fertig_map(db, key=FERTIG_KEY):
    r = db.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": key}).fetchone()
    try:
        return json.loads(r[0]) if r else {}
    except (TypeError, ValueError):
        return {}


def fertig_setzen(db, mo: date, user, fertig: bool):
    """Woche als fertig melden (oder wieder oeffnen). Die letzten 30 Wochen bleiben gespeichert."""
    from app.services.booking_service import log_audit
    m = _fertig_map(db)
    if fertig:
        wer = db.execute(text("""SELECT coalesce(e.first_name || ' ' || e.last_name, u.email) FROM users u
                                 LEFT JOIN employees e ON e.user_id = u.id WHERE u.id = :i"""), {"i": user.id}).scalar()
        m[mo.isoformat()] = {"user_id": user.id, "von": wer, "am": datetime.now().isoformat(timespec="minutes")}
    else:
        m.pop(mo.isoformat(), None)
    m = dict(sorted(m.items())[-30:])
    db.execute(text("""INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (:k, :v, now(), :u)
                       ON CONFLICT (key) DO UPDATE SET value = :v, updated_at = now(), updated_by = :u"""),
               {"k": FERTIG_KEY, "v": json.dumps(m), "u": user.id})
    log_audit(db, user.id, None, "dienstplan_fertig" if fertig else "dienstplan_wieder_offen", entity_type="woche",
              entity_id=int(mo.strftime("%Y%m%d")),
              details=f"Dienstplan Woche {mo.strftime('%d.%m.')}–{(mo + timedelta(days=6)).strftime('%d.%m.%Y')} "
                      + ("als fertig gemeldet" if fertig else "wieder geöffnet"))
    db.commit()
    return wochen_status(db, mo)


def wochen_status(db, mo: date, obj_ids=None):
    """Status einer Planwoche: fertig gemeldet?, offene Luecken, Schichten, Abgabe (Freitag 12:00 davor)."""
    mo = montag(mo)
    so_ = mo + timedelta(days=6)
    f = _fertig_map(db).get(mo.isoformat())
    alle = luecken(db, mo, so_, obj_ids, mit_verworfenen=True)
    lu = [l for l in alle if "verworfen" not in l]
    soll_n = len(soll(db, max(mo, date.today()), so_, obj_ids)) if so_ >= date.today() else 0
    n = db.execute(text(f"""SELECT count(*) FROM schedules s JOIN employees e ON e.id = s.employee_id
                            WHERE s.date BETWEEN :a AND :b AND s.status IN ('normal', 'vertretung') AND NOT coalesce(e.is_test, false)
                              AND s.object_id NOT IN ({OBJ_URLAUB}, {OBJ_KRANK})"""), {"a": mo, "b": so_}).scalar()
    abgabe = mo - timedelta(days=7 - ABGABE_TAG)
    return {"woche": mo.isoformat(), "bis": so_.isoformat(), "fertig": bool(f), "gemeldet_von": f and f.get("von"),
            "gemeldet_am": f and f.get("am"), "luecken": len(lu), "verworfen": len(alle) - len(lu), "schichten": n,
            "vorlage": bool(vorlage(db, obj_ids)), "soll": soll_n, "ungeplant": bool(soll_n) and len(alle) == soll_n,   # noch nichts aus der Vorlage eingeplant
            "abgabe": f"{abgabe.isoformat()}T{ABGABE_UHR}", "fixum": _fertig_map(db, FIXUM_KEY).get(mo.isoformat())}


# ---------------------------------------------------------------- Fixum: Donnerstag 18:00 Entwurf aus der Vorlage

def fixum_zurueckgenommen(db, kopie_id: str):
    """Wird ein Fixum-Entwurf ueber 'Entwurf zuruecknehmen' entfernt, bleibt die Woche als bearbeitet markiert
    (der Job legt sie nicht noch einmal an), zeigt aber keinen Rueckgaengig-Knopf mehr."""
    fx = _fertig_map(db, FIXUM_KEY)
    treffer = [k for k, v in fx.items() if v.get("kopie_id") == kopie_id]
    for k in treffer:
        fx[k] = {**fx[k], "zurueckgenommen": datetime.now().isoformat(timespec="minutes")}
    if treffer:
        db.execute(text("UPDATE app_settings SET value = :v, updated_at = now() WHERE key = :k"), {"k": FIXUM_KEY, "v": json.dumps(fx)})

def fixum_entwurf(db, now=None):
    """Donnerstag 18:00: Folgewoche automatisch als Entwurf aus der Vorlage anlegen.
    Nur Vorlage-Schichten (feste Leute), die noch niemand abdeckt; Urlaub/Krank/Absage bleiben offene Luecke;
    nichts doppelt, nichts Vorhandenes wird ueberschrieben. Einmal je Woche, nicht wenn die Woche schon fertig gemeldet ist.
    Ganzer Vorgang ueber die Kopie-ID rueckgaengig zu machen (wie 'Woche aus Vorlage')."""
    from types import SimpleNamespace
    from app.api.v1.endpoints.cockpit import _pruefe_neue, _anlegen
    now = now or datetime.now()
    mo = montag(now.date()) + timedelta(days=7)
    so_ = mo + timedelta(days=6)
    fx = _fertig_map(db, FIXUM_KEY)
    if mo.isoformat() in fx:
        return {"status": "bereits_erstellt", "woche": mo.isoformat()}
    if _fertig_map(db).get(mo.isoformat()):
        return {"status": "fertig", "woche": mo.isoformat()}
    vl = {m["id"]: m for m in vorlage(db)}
    if not vl:
        return {"status": "keine_vorlage", "woche": mo.isoformat()}
    lu = luecken(db, mo, so_, ab_heute=False)
    neu = [{"vorlage_id": l["vorlage_id"], "employee_id": l["employee_id"], "object_id": l["object_id"],
            "datum": date.fromisoformat(l["datum"]), "start": vl[l["vorlage_id"]]["start_time"],
            "ende": vl[l["vorlage_id"]]["end_time"], "fahrer": l["fahrer"]}
           for l in lu if l["grund"] == "nicht eingeplant"]
    r = {"angelegt": 0, "kopie_id": None}
    if neu:
        plan = _pruefe_neue(db, neu, mo, so_)
        r = _anlegen(db, SimpleNamespace(id=1), plan, "Fixum-Entwurf aus Vorlage")
    rest = len(luecken(db, mo, so_, ab_heute=False))
    fx[mo.isoformat()] = {"kopie_id": r["kopie_id"], "am": now.isoformat(timespec="minutes"), "angelegt": r["angelegt"], "luecken": rest}
    fx = dict(sorted(fx.items())[-30:])
    db.execute(text("""INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (:k, :v, now(), 1)
                       ON CONFLICT (key) DO UPDATE SET value = :v, updated_at = now(), updated_by = 1"""),
               {"k": FIXUM_KEY, "v": json.dumps(fx)})
    from app.services.booking_service import log_audit
    log_audit(db, 1, None, "fixum_entwurf", entity_type="woche", entity_id=int(mo.strftime("%Y%m%d")),
              details=f"Fixum: Woche {mo.strftime('%d.%m.')}–{so_.strftime('%d.%m.%Y')} als Entwurf aus der Vorlage, "
                      f"{r['angelegt']} Schichten angelegt, {rest} offene Lücken" + (f" [Kopie {r['kopie_id']}]" if r["kopie_id"] else ""))
    db.commit()
    return {"status": "erstellt", "woche": mo.isoformat(), "angelegt": r["angelegt"], "luecken": rest, "kopie_id": r["kopie_id"]}


# ---------------------------------------------------------------- Freitags-Erinnerung

def _send(chat_id, text_, knopf=None):
    if os.getenv("DISABLE_TELEGRAM"):          # DEV: nie senden, nur protokollieren
        logger.info(f"Telegram aus (DISABLE_TELEGRAM): {text_[:80]}")
        return False
    from app.services.telegram_bot import send_message_sync
    return send_message_sync(int(chat_id), text_, knopf)


SEND = _send   # austauschbar fuer Tests

MAX_LUECKEN_TEXT = 8


def luecken_text(lu):
    """'Mi Lidl Neu Bie2 13:00, Do ...' (nach Datum/Zeit, hoechstens 8, Rest als '+ N weitere')."""
    lu = sorted(lu, key=lambda l: (l["datum"], l["beginn"], l["objekt"]))
    t = ", ".join(f"{l['tag']} {l['objekt']} {l['beginn']}" for l in lu[:MAX_LUECKEN_TEXT])
    return t + (f", + {len(lu) - MAX_LUECKEN_TEXT} weitere" if len(lu) > MAX_LUECKEN_TEXT else "")


def plan_knopf(url):
    from telegram import InlineKeyboardButton, InlineKeyboardMarkup
    return InlineKeyboardMarkup([[InlineKeyboardButton("Plan öffnen", url=url)]])


def erinnerung_freitag(db, now=None):
    """Freitag 9 Uhr: Meldung 'Plan naechste Woche: X Luecken (Mi Lidl Neu Bie2 13:00, ...)' mit Knopf 'Plan oeffnen'
    (direkt auf die Luecken) an die Objektleitung UND Drazen (Admin-Chat). Nur wenn der Plan noch offen ist oder
    Luecken hat; einmal je Woche (Audit plan_erinnerung). Gibt eine kurze Auswertung zurueck."""
    import html
    from app.services.booking_service import log_audit
    from app.services.telegram_recipients import admin_chat_id
    now = now or datetime.now()
    mo = montag(now.date()) + timedelta(days=7)
    st = wochen_status(db, mo)
    lu = luecken(db, mo, mo + timedelta(days=6), ab_heute=False)
    if st["fertig"] and not lu:
        return {"status": "fertig", "woche": st["woche"]}
    key = int(mo.strftime("%Y%m%d"))
    if db.execute(text("SELECT 1 FROM audit_log WHERE action = 'plan_erinnerung' AND entity_id = :k LIMIT 1"), {"k": key}).fetchone():
        return {"status": "bereits_erinnert", "woche": st["woche"]}
    empf = [r.telegram_chat_id for r in db.execute(text("""SELECT e.telegram_chat_id FROM users u JOIN employees e ON e.user_id = u.id
                              WHERE u.role = 'OBJEKTLEITER' AND coalesce(u.is_active, true) AND e.is_active
                                AND NOT coalesce(e.is_test, false) AND e.telegram_chat_id IS NOT NULL""")).fetchall()]
    if admin_chat_id() and admin_chat_id() not in [str(c) for c in empf]:
        empf.append(admin_chat_id())
    url = (os.getenv("FRONTEND_URL") or "https://app.seda.de").rstrip("/") + f"/cockpit/dienstplan?start={mo.isoformat()}&luecken=1"
    n = len(lu)
    kopf = f"\U0001f4cb <b>Plan nächste Woche</b> ({mo.strftime('%d.%m.')}–{(mo + timedelta(days=6)).strftime('%d.%m.')}): "
    txt = kopf + (f"{n} Lücke{'n' if n != 1 else ''} ({html.escape(luecken_text(lu))})" if n else "keine Lücken")
    txt += f"\n{st['schichten']} Schichten, " + ("fertig gemeldet." if st["fertig"] else f"noch nicht fertig gemeldet – Abgabe heute {ABGABE_UHR} Uhr.")
    gesendet = sum(1 for c in empf if SEND(c, txt, plan_knopf(url)))
    log_audit(db, 1, None, "plan_erinnerung", entity_type="woche", entity_id=key,
              details=f"Plan nächste Woche {mo.strftime('%d.%m.%Y')}: {n} Lücken, an {gesendet} von {len(empf)} Empfänger(n)")
    db.commit()
    return {"status": "erinnert", "woche": st["woche"], "empfaenger": len(empf), "gesendet": gesendet, "luecken": n,
            "text": txt, "url": url}


# ------------------------------------------------------------------ Haekchen "fix" im Dienstplan (Drazen 18./19.11.2026)
# Eine Schicht ist "fix", wenn ein aktiver Vorlage-Eintrag (MA, Objekt, Wochentag, Beginn, Ende) mit passendem Rhythmus
# zu ihrem Datum existiert. Haken setzen legt den Vorlage-Eintrag an (oder aktiviert/aendert ihn), Haken weg
# deaktiviert ihn - ohne eigene Vorlage-Seite. 14-taeglich = gerade/ungerade ISO-Woche wie das Datum der Schicht.

def fix_eintrag(s, eintraege):
    """Vorlage-Eintrag, der die Schicht s (date, employee_id, object_id, start_time, end_time) abdeckt, sonst None."""
    for m in eintraege:
        if (m["employee_id"] == s["employee_id"] and m["object_id"] == s["object_id"]
                and m["start_time"] == s["start_time"] and m["end_time"] == s["end_time"]
                and rhythmus_passt(m["rhythm"], m["month_week"], m["weekday"], s["date"])):
            return m
    return None


def rhythmus_fuer(d: date, alle_2_wochen: bool) -> str:
    if not alle_2_wochen:
        return "weekly"
    return "biweekly_even" if d.isocalendar()[1] % 2 == 0 else "biweekly_odd"


def fix_setzen(db, schedule_id: int, fix: bool, alle_2_wochen: bool, user_id):
    from app.services.booking_service import log_audit
    s = _q(db, """SELECT s.id, s.date, s.employee_id, s.object_id, s.start_time, s.end_time, s.is_driver,
                         e.first_name || ' ' || e.last_name AS name, o.name AS objekt
                    FROM schedules s JOIN employees e ON e.id = s.employee_id JOIN objects o ON o.id = s.object_id
                   WHERE s.id = :i""", i=schedule_id)
    if not s:
        raise KeyError("Schicht nicht gefunden")
    s = s[0]
    if s["object_id"] in (OBJ_URLAUB, OBJ_KRANK):
        raise ValueError("Urlaub/Krank kann nicht fix sein")
    wt = s["date"].weekday()
    was = f"{s['name']}, {WT[wt]} {s['start_time']:%H:%M}-{s['end_time']:%H:%M}, {s['objekt']}"
    if fix:
        rh = rhythmus_fuer(s["date"], alle_2_wochen)
        std = round((datetime.combine(s["date"], s["end_time"]) - datetime.combine(s["date"], s["start_time"])).seconds / 3600, 2)
        # andere Rhythmen fuer MA/Objekt/Tag ablösen (sonst doppelt in der Vorlage)
        db.execute(text("""UPDATE master_schedule_entries SET is_active = false WHERE employee_id = :e AND object_id = :o
                           AND weekday = :w AND rhythm <> :r AND coalesce(is_active, true)"""),
                   {"e": s["employee_id"], "o": s["object_id"], "w": wt, "r": rh})
        vid = db.execute(text("""INSERT INTO master_schedule_entries (employee_id, object_id, weekday, start_time, end_time,
                                     planned_hours, is_driver, is_active, rhythm)
                                 VALUES (:e, :o, :w, :b, :en, :h, :f, true, :r)
                                 ON CONFLICT (employee_id, object_id, weekday, rhythm) DO UPDATE
                                    SET start_time = :b, end_time = :en, planned_hours = :h, is_driver = :f, is_active = true
                                 RETURNING id"""),
                         {"e": s["employee_id"], "o": s["object_id"], "w": wt, "b": s["start_time"], "en": s["end_time"],
                          "h": std, "f": bool(s["is_driver"]), "r": rh}).scalar()
        log_audit(db, user_id, s["employee_id"], "vorlage_fix", entity_type="master_schedule", entity_id=vid,
                  new_value={"schicht": schedule_id, "rhythmus": rh},
                  details=f"Fix (Vorlage) {'alle 2 Wochen' if rh != 'weekly' else 'jede Woche'}: {was}")
    else:
        m = fix_eintrag(s, [dict(x) for x in _q(db, """SELECT id, employee_id, object_id, weekday, start_time, end_time,
                                                         coalesce(rhythm, 'weekly') AS rhythm, month_week
                                                    FROM master_schedule_entries WHERE coalesce(is_active, true)""")])
        vid = m["id"] if m else None
        if m:
            db.execute(text("UPDATE master_schedule_entries SET is_active = false WHERE id = :i"), {"i": vid})
            log_audit(db, user_id, s["employee_id"], "vorlage_nicht_fix", entity_type="master_schedule", entity_id=vid,
                      old_value={"schicht": schedule_id, "rhythmus": m["rhythm"]}, details=f"Nicht mehr fix (aus Vorlage): {was}")
    db.commit()
    return {"schicht_id": schedule_id, "fix": fix, "vorlage_id": vid,
            "rhythmus": rhythmus_fuer(s["date"], alle_2_wochen) if fix else None}

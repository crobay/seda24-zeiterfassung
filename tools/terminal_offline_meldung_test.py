"""NUR DEV: Telegram-Pruefung Terminal (services/terminal.offline_pruefen, Drazen 30.11.2026 20:42/20:45) mit Ersatz fuer
Telegram (nichts wird gesendet). Legt ein Test-Terminal an einem echten Objekt + T9999-Schicht an und loescht alles wieder.
Aufruf aus backend/: venv/bin/python ../tools/terminal_offline_meldung_test.py"""
import os, sys
from datetime import datetime, timedelta
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal
from app.services import terminal as tm

db = SessionLocal()
q = lambda s, **p: db.execute(text(s), p)
fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i else ''}")
    fehler += 0 if c else 1

emp = q("SELECT id FROM employees WHERE personal_nr = 'T9999'").scalar()
obj = q("SELECT id FROM objects WHERE NOT coalesce(is_test, false) AND id NOT IN (19, 999) AND coalesce(is_active, true) ORDER BY id LIMIT 1").scalar()
alt_einst = q("SELECT value FROM app_settings WHERE key = :k", k=tm.OFFLINE_KEY).scalar()
heute = datetime.now().replace(hour=13, minute=0, second=0, microsecond=0)
gid = q("""INSERT INTO terminal_geraete (object_id, name, token_hash, erstellt_von, zuletzt_gesehen)
           VALUES (:o, 'Meldung-Test', md5(random()::text) || md5(random()::text), 1, :z) RETURNING id""", o=obj, z=heute - timedelta(minutes=30)).scalar()
sid = q("""INSERT INTO schedules (employee_id, object_id, date, start_time, end_time, planned_hours, status, notes)
           VALUES (:e, :o, :d, '12:55', '15:55', 3, 'normal', 'Terminal-Meldungstest') RETURNING id""", e=emp, o=obj, d=heute.date()).scalar()
q("DELETE FROM app_settings WHERE key = :k", k=tm.OFFLINE_KEY)
db.commit()
try:
    gesendet = []
    m = gesendet.append
    print("Offline waehrend Schicht")
    ok("12:40 (vor Schicht, offline seit 12:30): keine Meldung", tm.offline_pruefen(db, heute.replace(hour=12, minute=40) - timedelta(minutes=0), m) == [])
    q("UPDATE terminal_geraete SET zuletzt_gesehen = :z WHERE id = :i", z=heute - timedelta(minutes=5), i=gid); db.commit()
    ok("13:00, seit 5 Min still: keine Meldung", tm.offline_pruefen(db, heute, m) == [])
    t = tm.offline_pruefen(db, heute + timedelta(minutes=6), m)
    ok("13:06, seit 11 Min still: Meldung", len(t) == 1 and "offline" in t[0] and "Meldung-Test" in t[0], t)
    ok("13:20: nicht noch einmal", tm.offline_pruefen(db, heute + timedelta(minutes=20), m) == [])
    q("UPDATE terminal_geraete SET zuletzt_gesehen = :z WHERE id = :i", z=heute + timedelta(minutes=25), i=gid); db.commit()
    t = tm.offline_pruefen(db, heute + timedelta(minutes=25), m)
    ok("13:25 wieder da: Entwarnung", len(t) == 1 and "wieder online" in t[0], t)
    q("UPDATE terminal_geraete SET zuletzt_gesehen = :z WHERE id = :i", z=heute.replace(hour=17), i=gid); db.commit()
    ok("17:30 offline seit 17:00, keine Schicht: keine Meldung", tm.offline_pruefen(db, heute.replace(hour=17, minute=30), m) == [])

    print("Ungesendete Stempel")
    q("UPDATE terminal_geraete SET zuletzt_gesehen = :z, warte_anzahl = 2, warte_aeltester = :a WHERE id = :i",
      z=heute.replace(hour=17, minute=29), a=heute.replace(hour=17, minute=25), i=gid); db.commit()
    ok("17:30: 2 Stempel seit 17:25 -> noch keine Meldung", tm.offline_pruefen(db, heute.replace(hour=17, minute=30), m) == [])
    q("UPDATE terminal_geraete SET zuletzt_gesehen = :z WHERE id = :i", z=heute.replace(hour=17, minute=39), i=gid); db.commit()
    t = tm.offline_pruefen(db, heute.replace(hour=17, minute=40), m)
    ok("17:40: Meldung '2 Stempel ... noch nicht am Server'", len(t) == 1 and "2 Stempel seit 17:25" in t[0], t)
    ok("17:42: nicht noch einmal", tm.offline_pruefen(db, heute.replace(hour=17, minute=42), m) == [])
    q("UPDATE terminal_geraete SET warte_anzahl = 0, warte_aeltester = NULL WHERE id = :i", i=gid); db.commit()
    tm.offline_pruefen(db, heute.replace(hour=17, minute=43), m)
    ok("nach dem Senden: Merker weg", f"w{gid}" not in tm._offline_gemeldet(db))
    ok("gesendet ueber Ersatz, kein Telegram", len(gesendet) == 3)
finally:
    db.rollback()
    q("DELETE FROM schedules WHERE id = :i", i=sid)
    q("DELETE FROM terminal_geraete WHERE id = :i", i=gid)
    q("DELETE FROM app_settings WHERE key = :k", k=tm.OFFLINE_KEY)
    if alt_einst:
        q("INSERT INTO app_settings (key, value, updated_at) VALUES (:k, :v, now())", k=tm.OFFLINE_KEY, v=alt_einst)
    db.commit()
    db.close()
print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
sys.exit(1 if fehler else 0)

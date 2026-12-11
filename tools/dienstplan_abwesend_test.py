"""NUR DEV (dev_cockpit), Drazen 11.12.2026 13:30: Dienstplan zeigt Urlaub/Krank/Feiertag bezahlt nicht wie Arbeit.

Testdaten wie LIVE (Urlaub/Krankmeldung behalten Objekt + Uhrzeit der Schicht, nur der Status wechselt):
  KW 53: Ljubica Mo 28./Di 29.12. Steuerberater 09:00-13:53 Status urlaub, Sonja Mo 28.12. Rytec 11-13 normal,
         Matej Sa 02.01. Steuerberater Status urlaub, Andreas Sa 02.01. THW normal (schon da),
         Helena Fr 01.01. "Feiertag bezahlt" (Buchung, keine Schicht)
  KW 50: Azra Do 10.12. Bie2 13-16 Status krank
GET /dienstplan: abwesend = Urlaub/Krank am Status, Arbeit ohne abwesend, Feiertag bezahlt je Tag.
Mit --ui zusaetzlich Browser-Test (scratch-Skript, Pfad als 2. Argument). Raeumt alles wieder auf.
Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/dienstplan_abwesend_test.py [--ui <skript.mjs> <ausgabeordner>]"""
import os, sys, subprocess
from datetime import time
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
from app.models.models import User
from app.api.v1.endpoints import cockpit as ck

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
admin = db.query(User).filter(User.id == 1).first()
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar() for t in ("schedules", "time_entries")}

def schicht(e, o, d, a, b, h, st):
    return q("""INSERT INTO schedules (employee_id, object_id, weekday, date, start_time, end_time, planned_hours, status, is_driver, created_at, updated_at)
                VALUES (:e, :o, extract(isodow FROM CAST(:d AS date))::int - 1, :d, :a, :b, :h, :st, false, now(), now()) RETURNING id""",
             e=e, o=o, d=d, a=a, b=b, h=h, st=st).scalar()

try:
    lj1 = schicht(5, 14, "2026-12-28", "09:00", "13:53", 4.88, "urlaub")
    lj2 = schicht(5, 14, "2026-12-29", "09:00", "13:53", 4.88, "urlaub")
    so = schicht(17, 16, "2026-12-28", "11:00", "13:00", 2, "normal")
    ma = schicht(6, 14, "2027-01-02", "09:00", "15:00", 6, "urlaub")
    az = schicht(29, 20, "2026-12-10", "13:00", "16:00", 3, "krank")
    q("""INSERT INTO time_entries (employee_id, object_id, check_in, check_out, billed_hours, hourly_rate, service_type, is_manual_entry, notes)
         VALUES (33, 19, '2027-01-01 12:55', '2027-01-01 16:25', 3.5, 17, 'Feiertag bezahlt', true, 'TEST')""")
    db.commit()

    print("1) KW 53 (28.12.-03.01.)")
    w = ck.dienstplan(start="2026-12-28", db=db, user=admin)
    alle = {s["id"]: s for d in w["tage"] for s in d["schichten"]}
    ok("Ljubica 28./29.12. = Urlaub (Status), Objekt bleibt Steuerberater",
       alle[lj1]["abwesend"] == "Urlaub" and alle[lj2]["abwesend"] == "Urlaub" and "Steuer" in alle[lj1]["objekt"], alle[lj1])
    ok("Sonja 28.12. Rytec = Arbeit", alle[so]["abwesend"] is None)
    ok("Matej 02.01. = Urlaub", alle[ma]["abwesend"] == "Urlaub")
    ok("Andreas 02.01. THW = Arbeit", alle[1589]["abwesend"] is None)
    ft = w["tage"][4].get("feiertag_bezahlt", [])
    ok("Fr 01.01.: Helena 'Feiertag bezahlt' 3,5 h", len(ft) == 1 and ft[0]["employee_id"] == 33 and ft[0]["stunden"] == 3.5, ft)
    ok("andere Tage ohne Feiertag-Zeile", all(not d.get("feiertag_bezahlt") for i, d in enumerate(w["tage"]) if i != 4))

    print("2) KW 50: Azra Do 10.12. krank")
    w50 = ck.dienstplan(start="2026-12-07", db=db, user=admin)
    s = next(x for d in w50["tage"] for x in d["schichten"] if x["id"] == az)
    ok("Azra 10.12. = Krank (Status), Objekt Bie2", s["abwesend"] == "Krank" and "Bie2" in s["objekt"], s)
    ok("normale Schichten der Woche ohne abwesend",
       all(x["abwesend"] is None for d in w50["tage"] for x in d["schichten"] if x["status"] in ("normal", "vertretung") and x["object_id"] not in (999, 19)))

    if "--ui" in sys.argv:
        i = sys.argv.index("--ui")
        print("3) Browser")
        tk = subprocess.run([sys.executable, "../tools/dev_token.py", "admin@seda24.de"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
        r = subprocess.run(["node", sys.argv[i + 1], sys.argv[i + 2]], capture_output=True, text=True, env={**os.environ, "TK": tk}, timeout=180)
        print(r.stdout.rstrip()); fehler += 0 if r.returncode == 0 and "ALLES OK" in r.stdout else 1
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    q("DELETE FROM time_entries WHERE id > :m", m=MAX["time_entries"])
    q("DELETE FROM schedules WHERE id > :m", m=MAX["schedules"])
    db.commit()
    ok("aufgeraeumt", all(q(f"SELECT count(*) FROM {t} WHERE id > :m", m=v).scalar() == 0 for t, v in MAX.items()))
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

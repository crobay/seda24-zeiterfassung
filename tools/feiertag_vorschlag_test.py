"""NUR DEV (dev_cockpit), Drazen 11.12.2026 12:51: "Feiertag bezahlt" schlaegt die Standardstunden aus der Vorlage vor.

Vorschlag nach Mitarbeiter + Datum (GET /zeiten-satz mit art "Feiertag bezahlt"), aenderbar im Dialog:
  - Helena D0039 Fr 25.12.2026: Vorlage Fr Bie2 -> Kommen/Gehen der Vorlage, Stunden wie Vorlage
  - Azra D0036 Sa 26.12.2026: Geiger 07:30-10:30 + Bie2 10:30-13:00 -> 07:30-13:00 = 5,5 Std. (Summe)
  - ohne Vorlage (Andreas Frosch D0032, Helena Sa): kein Vorschlag (None)
  - 14-taeglich (Matej Sa, biweekly_even): nur in geraden KW
  - andere Arten unveraendert (Zuweisung/Dienstplan je Objekt)
Liest nur. Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/feiertag_vorschlag_test.py"""
import os, sys
from datetime import date
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
from app.models.models import User
from app.api.v1.endpoints import cockpit as ck
from app.services import buchung_art as ba

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

db = SessionLocal()
admin = db.query(User).filter(User.id == 1).first()
q = lambda _sql, **p: db.execute(text(_sql), p)
FT = ba.FEIERTAG_BEZAHLT
satz = lambda e, d, art=FT, o=None: ck.zeiten_satz(e, object_id=o, art=art, schedule_id=None, datum=d, db=db, user=admin)
def vorlage(e, wd):
    return q("""SELECT start_time, end_time, planned_hours FROM master_schedule_entries
                 WHERE employee_id = :e AND weekday = :w AND coalesce(is_active, true) ORDER BY start_time""", e=e, w=wd).fetchall()

try:
    print("1) Helena Fr 25.12.2026")
    v = vorlage(33, 4)
    z = satz(33, "2026-12-25")["zeit"]
    ok("Vorschlag = Vorlage Fr", v and z and z["kommen"] == v[0].start_time.strftime("%H:%M") and z["gehen"] == v[-1].end_time.strftime("%H:%M")
       and z["quelle"] == "feiertag" and abs(z["stunden"] - sum(float(x.planned_hours) for x in v)) < 0.01, (z, v))

    print("2) Azra Sa 26.12.2026 (Geiger + Bie2)")
    z = satz(29, "2026-12-26")["zeit"]
    ok("07:30-13:00 = 5,5 Std., zwei Teile", z and (z["kommen"], z["gehen"], z["stunden"]) == ("07:30", "13:00", 5.5) and len(z["teile"]) == 2, z)

    print("3) ohne Vorlage")
    ok("Andreas Frosch Fr 25.12.: kein Vorschlag", satz(10, "2026-12-25")["zeit"] is None)
    ok("Helena Sa 26.12.: kein Vorschlag", satz(33, "2026-12-26")["zeit"] is None)
    ok("ohne Datum: kein Vorschlag", satz(33, None)["zeit"] is None)

    print("4) 14-taeglich")
    m = q("SELECT rhythm FROM master_schedule_entries WHERE employee_id = 6 AND weekday = 5 AND coalesce(is_active, true)").scalar()
    if m == "biweekly_even":
        ok("Matej Sa 02.01.2027 (KW 53, ungerade): kein Vorschlag", ba.feiertag_standardzeit(db, 6, date(2027, 1, 2)) is None)
        ok("Matej Sa 16.01.2027 (KW 2, gerade): Vorschlag", ba.feiertag_standardzeit(db, 6, date(2027, 1, 16)) is not None)
    else:
        print("  (Matej Sa nicht 14-taeglich auf DEV - uebersprungen)")

    print("5) andere Arten unveraendert")
    z = satz(33, "2026-12-22", art=ba.UNTERHALT, o=20)["zeit"]
    ok("Unterhaltsreinigung Helena Bie2: Vorbelegung wie bisher (nicht 'feiertag')", z and z["quelle"] in ("dienstplan", "zuweisung", "objekt"), z)
    ok("Unterhaltsreinigung ohne Objekt: keine Vorbelegung", satz(33, "2026-12-22", art=ba.UNTERHALT)["zeit"] is None)
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

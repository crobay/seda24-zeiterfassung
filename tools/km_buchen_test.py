"""NUR DEV: KM bei Admin-Buchung, genehmigtem Nachtrag, Push-Bestaetigung, verschobener/geschlossener Buchung wie beim
normalen Stempeln, mit Doppelschutz (Drazen 30.11.2026 17:19). T9999 / Objekt 25 (Strecke aus km_distances).
Am Ende werden alle Testdaten wieder geloescht. Aufruf (aus backend/): venv/bin/python ../tools/km_buchen_test.py"""
import os, subprocess, sys
from datetime import date, datetime
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
assert os.getenv("DATABASE_URL", "").endswith("/dev_cockpit"), "nur DEV"
import requests
from sqlalchemy import text
from app.db.database import SessionLocal

B = "http://127.0.0.1:8003/api/v1"
tok = subprocess.run(["venv/bin/python", "../tools/dev_token.py", "admin@seda24.de"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
H = {"Authorization": f"Bearer {tok}"}
db = SessionLocal()
q = lambda s, **p: db.execute(text(s), p).fetchall()
EMP = q("SELECT id FROM employees WHERE personal_nr = 'T9999'")[0][0]
OBJ = 25
KM = float(q("SELECT distance_km FROM km_distances WHERE employee_id = :e AND object_id = :o", e=EMP, o=OBJ)[0][0])
TAGE = [date(2026, 11, d) for d in (2, 3, 4, 5, 6, 9)]
start = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}")[0][0] for t in ("time_entries", "pending_bookings", "schedules", "push_notifications", "audit_log")}
assert not q("SELECT 1 FROM time_entries WHERE employee_id = :e AND check_in::date = ANY(:d)", e=EMP, d=TAGE), "T9999 hat an den Testtagen Buchungen"
assert not q("SELECT 1 FROM km_daily_entries WHERE employee_id = :e AND date = ANY(:d)", e=EMP, d=TAGE)
fehler = 0


def ok(name, c, info=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {name}{' - ' + str(info) if info else ''}")
    fehler += 0 if c else 1


def km(tag):
    db.expire_all()
    return [tuple(r) for r in q("""SELECT distance_km::float, is_billable, is_longest_trip, time_entry_id FROM km_daily_entries
                                  WHERE employee_id = :e AND date = :d ORDER BY id""", e=EMP, d=tag)]


def pending(tag, typ, related=None):
    pid = db.execute(text("""INSERT INTO pending_bookings (employee_id, object_id, date, start_time, end_time, service_type, is_driver,
                              requested_hours, status, catch_up_type, related_time_entry_id, reason, created_at)
                             VALUES (:e, :o, :d, '08:00', '11:00', 'Unterhaltsreinigung', false, 3, 'offen', :t, :r, :t, now()) RETURNING id"""),
                     {"e": EMP, "o": OBJ, "d": tag, "t": typ, "r": related}).scalar()
    db.commit()
    return pid


try:
    print("Nachtrag 'beides vergessen' (wie Lara 16.11., is_driver=false)")
    pid = pending(TAGE[0], "beides_vergessen")
    r = requests.post(f"{B}/admin/pending-bookings/{pid}/approve", json={}, headers=H)
    ok("genehmigt", r.status_code == 200, r.status_code)
    k = km(TAGE[0])
    ok(f"KM-Zeile {KM:g} km, abgerechnet + weiteste, an der Buchung", len(k) == 1 and k[0][:3] == (KM, True, True) and k[0][3] == r.json().get("time_entry_id"), k)
    ok("Antwort meldet km_booked", r.json().get("km_booked") == KM)

    print("Nachtrag 'Gehen vergessen' (offene Buchung schliessen)")
    te = db.execute(text("""INSERT INTO time_entries (employee_id, object_id, check_in, is_manual_entry, service_type, hourly_rate)
                            VALUES (:e, :o, :ci, false, 'Unterhaltsreinigung', 15.5) RETURNING id"""),
                    {"e": EMP, "o": OBJ, "ci": datetime.combine(TAGE[1], datetime.min.time()).replace(hour=8)}).scalar()
    db.commit()
    pid = pending(TAGE[1], "gehen_vergessen", te)
    r = requests.post(f"{B}/admin/pending-bookings/{pid}/approve", json={}, headers=H)
    ok("genehmigt + genau eine KM-Zeile", r.status_code == 200 and len(km(TAGE[1])) == 1 and km(TAGE[1])[0][1:3] == (True, True), km(TAGE[1]))

    print("Admin-Buchung (klassisch) + Doppelschutz")
    body = {"employee_id": EMP, "object_id": OBJ, "check_in": f"{TAGE[2]}T08:00:00", "check_out": f"{TAGE[2]}T11:00:00", "service_type": "Unterhaltsreinigung"}
    r1 = requests.post(f"{B}/admin/bookings/manual", json=body, headers=H)
    ok("Admin-Buchung legt KM an", r1.status_code == 200 and r1.json().get("km") == KM and len(km(TAGE[2])) == 1, km(TAGE[2]))
    r2 = requests.post(f"{B}/admin/bookings/manual", json={**body, "check_in": f"{TAGE[2]}T14:00:00", "check_out": f"{TAGE[2]}T15:00:00"}, headers=H)
    ok("zweite Buchung gleicher Tag/Objekt: KEINE zweite KM-Zeile", r2.status_code == 200 and len(km(TAGE[2])) == 1, km(TAGE[2]))
    rk = requests.post(f"{B}/admin/km/manual", json={"employee_id": EMP, "object_id": OBJ, "date": str(TAGE[2]), "time_entry_id": r2.json()["id"], "distance_km": KM}, headers=H)
    ok("klassischer KM-Popup danach: weiter nur eine abgerechnete Zeile", rk.status_code == 200 and len(km(TAGE[2])) == 1 and sum(1 for x in km(TAGE[2]) if x[1]) == 1, km(TAGE[2]))
    r3 = requests.post(f"{B}/admin/bookings/manual", json={**body, "check_in": f"{TAGE[5]}T08:00:00", "check_out": f"{TAGE[5]}T09:00:00", "fahrt": False}, headers=H)
    ok("Admin-Buchung mit fahrt=false: keine KM", r3.status_code == 200 and km(TAGE[5]) == [])
    requests.delete(f"{B}/admin/bookings/{r3.json()['id']}", headers=H)

    print("Admin schliesst offene Buchung (Gehen eingetragen)")
    te = db.execute(text("""INSERT INTO time_entries (employee_id, object_id, check_in, is_manual_entry, service_type, hourly_rate)
                            VALUES (:e, :o, :ci, false, 'Unterhaltsreinigung', 15.5) RETURNING id"""),
                    {"e": EMP, "o": OBJ, "ci": datetime(TAGE[3].year, TAGE[3].month, TAGE[3].day, 8)}).scalar()
    db.commit()
    r = requests.put(f"{B}/admin/bookings/{te}", json={"check_out": f"{TAGE[3]}T11:00:00"}, headers=H)
    ok("KM beim Schliessen", r.status_code == 200 and len(km(TAGE[3])) == 1 and km(TAGE[3])[0][1], km(TAGE[3]))

    print("Buchung auf anderen Tag verschieben")
    r = requests.put(f"{B}/admin/bookings/{te}", json={"check_in": f"{TAGE[4]}T08:00:00", "check_out": f"{TAGE[4]}T11:00:00"}, headers=H)
    ok("KM wandert mit, abgerechnet am neuen Tag, alter Tag leer", r.status_code == 200 and km(TAGE[3]) == [] and len(km(TAGE[4])) == 1 and km(TAGE[4])[0][1:3] == (True, True), (km(TAGE[3]), km(TAGE[4])))

    print("Push-Bestaetigung (bisher is_longest_trip=false -> fehlte im KM-PDF)")
    for t in TAGE[2:5]:   # Tag fuer Push freimachen
        pass
    tag = TAGE[5]
    sid = db.execute(text("""INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status, is_driver)
                             VALUES (:e, :o, :d, :w, '08:00', '10:00', 2, 'normal', true) RETURNING id"""),
                     {"e": EMP, "o": OBJ, "d": tag, "w": tag.weekday()}).scalar()
    nid = db.execute(text("""INSERT INTO push_notifications (employee_id, notification_type, title, body, channel, status, schedule_id, sent_at, created_at)
                             VALUES (:e, 'shift_confirmation', 'Test', 'Test', 'push', 'sent', :s, now(), now()) RETURNING id"""),
                     {"e": EMP, "s": sid}).scalar()
    db.commit()
    from app.services.booking_service import BookingService
    res = BookingService(db).process_push_response(nid, "confirmed")
    db.commit()
    ok("Push bestaetigt", res.get("status") in ("ok", "success", "booked") or "entry_id" in res or "time_entry_id" in res, res)
    ok("KM abgerechnet UND weiteste (zaehlt auch im KM-PDF)", len(km(tag)) == 1 and km(tag)[0][1:3] == (True, True), km(tag))

    print("Lohn = KM-PDF")
    db.expire_all()
    lohn = q("SELECT coalesce(sum(amount), 0) FROM km_daily_entries WHERE employee_id = :e AND date = ANY(:d) AND is_billable", e=EMP, d=TAGE)[0][0]
    pdf = q("SELECT coalesce(sum(amount), 0) FROM km_daily_entries WHERE employee_id = :e AND date = ANY(:d) AND is_billable AND is_longest_trip", e=EMP, d=TAGE)[0][0]
    ok("Summe abgerechnet = Summe weiteste", lohn == pdf, f"{lohn} / {pdf}")
finally:
    db.rollback()
    db.execute(text("DELETE FROM km_daily_entries WHERE employee_id = :e AND date = ANY(:d)"), {"e": EMP, "d": TAGE})
    db.execute(text("DELETE FROM break_entries WHERE time_entry_id IN (SELECT id FROM time_entries WHERE employee_id = :e AND id > :i)"), {"e": EMP, "i": start["time_entries"]})
    db.execute(text("DELETE FROM time_entries WHERE employee_id = :e AND id > :i"), {"e": EMP, "i": start["time_entries"]})
    db.execute(text("DELETE FROM pending_bookings WHERE id > :i"), {"i": start["pending_bookings"]})
    db.execute(text("DELETE FROM push_notifications WHERE id > :i"), {"i": start["push_notifications"]})
    db.execute(text("DELETE FROM schedules WHERE id > :i AND employee_id = :e"), {"i": start["schedules"], "e": EMP})
    db.execute(text("DELETE FROM audit_log WHERE id > :i AND employee_id = :e"), {"i": start["audit_log"], "e": EMP})
    db.commit()
    db.close()
    print("FEHLER: %d" % fehler if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

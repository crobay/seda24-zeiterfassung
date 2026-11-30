"""NUR DEV: "Fenster sind immer 20" (Drazen 30.11.2026 21:16) ueber die echten Cockpit-Schnittstellen pruefen:
Nachtrag ohne Satz, Art-Wechsel Unterhalt -> Fenster, Satz bei Fenster aenderbar, Dialog-Vorbelegung. D0002 hat als
Sondersatz 17 € - Fenster muss trotzdem 20 € bekommen. Die Testbuchung wird danach in dev_cockpit geloescht.
Aufruf aus backend/: venv/bin/python ../tools/fenster_satz_test.py"""
import json, os, subprocess, sys, urllib.request
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal

A = "https://dev.seda.de/api/v1"
TK = subprocess.run(["venv/bin/python", "../tools/dev_token.py", "admin@seda24.de"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1
def api(m, p, body=None):
    r = urllib.request.Request(A + p, method=m, data=json.dumps(body).encode() if body is not None else None,
                               headers={"Authorization": f"Bearer {TK}", "Content-Type": "application/json"})
    with urllib.request.urlopen(r) as x:
        return json.load(x)

db = SessionLocal()
q = lambda sql, **p: db.execute(text(sql), p)
start = q("SELECT coalesce(max(id), 0) FROM time_entries").scalar()
print("D0002 Sondersatz:", q("SELECT hourly_rate_basic FROM employees WHERE id = 4").scalar())
try:
    r = api("POST", "/admin/bookings/manual", {"employee_id": 4, "object_id": 14, "check_in": "2026-11-07T12:30:00",
                                               "check_out": "2026-11-07T14:30:00", "service_type": "Fensterreinigung", "fahrt": False})
    tid = q("SELECT max(id) FROM time_entries WHERE employee_id = 4 AND id > :s", s=start).scalar()
    ok("Nachtrag Fenster ohne Satz -> 20 €", tid and float(q("SELECT hourly_rate FROM time_entries WHERE id = :i", i=tid).scalar()) == 20.0)
    r = api("PUT", f"/cockpit/zeiten/{tid}/art", {"art": "Unterhaltsreinigung"})
    ok("Art -> Unterhalt: Stammblatt-Satz", r["service_type"] == "Unterhaltsreinigung", r["hourly_rate"])
    r = api("PUT", f"/cockpit/zeiten/{tid}/art", {"art": "Fensterreinigung"})
    ok("Art zurueck -> Fenster: 20 € (nicht Sondersatz 17)", r["service_type"] == "Fensterreinigung" and r["hourly_rate"] == 20.0, r["hourly_rate"])
    r = api("PUT", f"/cockpit/zeiten/{tid}/art", {"art": "Grundreinigung"})
    ok("Art -> Grund: weiter Sondersatz des MA", r["hourly_rate"] == 17.0, r["hourly_rate"])
    api("PUT", f"/cockpit/zeiten/{tid}/art", {"art": "Fensterreinigung"})
    r = api("PUT", f"/cockpit/zeiten/{tid}/satz", {"stundensatz": "21,50"})
    ok("Satz bei Fenster im Cockpit aenderbar", r["hourly_rate"] == 21.5)
    r = api("GET", "/cockpit/zeiten-satz?employee_id=4&object_id=14&art=Fensterreinigung")
    ok("Dialog 'Buchung nachtragen': Fenster vorbelegt 20 €, Lohnart Sonder", r["satz"] == 20.0 and r["sonder"], f"{r['satz']} / {r['lohnart']}")
finally:
    db.rollback()
    ids = [i for (i,) in q("SELECT id FROM time_entries WHERE employee_id = 4 AND (id > :s OR (object_id = 14 AND check_in = '2026-11-07 12:30:00' AND created_at > now() - interval '1 hour'))", s=start)]
    for i in ids:
        q("DELETE FROM km_daily_entries WHERE time_entry_id = :i", i=i)
        q("DELETE FROM audit_log WHERE entity_type = 'time_entry' AND entity_id = :i", i=i)
        q("DELETE FROM time_entries WHERE id = :i", i=i)
    db.commit()
    db.close()
print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
sys.exit(1 if fehler else 0)

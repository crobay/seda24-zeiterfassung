"""NUR DEV (dev_cockpit, kein Bot-Token), Drazen 11.12.2026 13:02: Schulferien BW als Hinweis beim Urlaub genehmigen.

Drei Antraege wie ein MA sie stellt (POST /vacation/request), Telegram an Admin abgefangen:
  - Lara D0040 03.-12.02.2027: keine Schulferien BW (Fastnacht nur als eigener Hinweis: bewegliche Ferientage je Schule)
  - Jana D0022 02.-13.08.2027: Sommerferien 29.07.-11.09.2027, 10 Tage ueberschneiden
  - Sonja D0034 07.-18.06.2027: keine Schulferien (Pfingstferien enden 29.05.)
Liste /admin/requests und /admin/schulferien liefern dasselbe Feld; Telegram-Genehmigung (Web und /urlaub) hat dieselbe Zeile.
Nur Hinweis: die Genehmigung selbst prueft keine Schulferien. Raeumt alles wieder auf.
Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/schulferien_test.py [--ui <skript.mjs> <ausgabeordner>]"""
import os, sys, asyncio, subprocess
from datetime import date
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
assert not os.getenv("TELEGRAM_BOT_TOKEN"), "DEV ohne Bot-Token erwartet"
from app.models.models import User
from app.api.v1.endpoints import vacation as vac
from app.services import telegram_bot as tb, schulferien_bw as sf

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
admin = db.query(User).filter(User.id == 1).first()
TABS = ("vacation_requests", "audit_log")
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar() for t in TABS}
gesendet = []
tb.notify_admin = lambda msg, **kw: gesendet.append(msg)          # nichts wirklich senden
user_von = lambda e: db.query(User).filter(User.id == q("SELECT user_id FROM employees WHERE id = :e", e=e).scalar()).first()

try:
    print("1) Antraege stellen (wie MA)")
    ids = {}
    for e, a, b in ((34, "2027-02-03", "2027-02-12"), (8, "2027-08-02", "2027-08-13")):
        ids[e] = vac.create_vacation_request({"start_date": a, "end_date": b}, current_user=user_von(e), db=db)["request_id"]
    ok("zwei Telegram-Nachrichten an Admin", len(gesendet) == 2, len(gesendet))
    ok("Lara: Zeile 'Keine Schulferien BW im Zeitraum' + Fastnacht-Hinweis",
       "Keine Schulferien BW im Zeitraum" in gesendet[0] and "Fastnacht 04.02.–12.02.2027" in gesendet[0], gesendet[0])
    ok("Jana: 'Schulferien BW: Sommerferien 29.07.–11.09.2027 (10 Tage überschneiden)'",
       "Schulferien BW: Sommerferien 29.07.–11.09.2027 (10 Tage überschneiden)" in gesendet[1], gesendet[1])

    print("2) Telegram /urlaub (Sonja 07.-18.06.2027)")
    class Q:
        async def edit_message_text(self, *a, **k): self.antwort = a[0]
    tb._vacation_pending[4711] = {"employee_id": 17, "start_date": "2027-06-07", "end_date": "2027-06-18", "working_days": 2}
    asyncio.run(tb._handle_vacation_send(Q(), "vac_send:4711", 4711))
    ok("Telegram-Antrag: Zeile 'Keine Schulferien BW im Zeitraum', kein Fastnacht",
       len(gesendet) == 3 and "Keine Schulferien BW im Zeitraum" in gesendet[2] and "Fastnacht" not in gesendet[2], gesendet[-1])
    ids[17] = q("SELECT max(id) FROM vacation_requests WHERE employee_id = 17").scalar()

    print("3) Liste /admin/requests")
    db.expire_all()
    liste = {r["id"]: r for r in vac.get_all_vacation_requests(status="pending", db=db, admin=admin)}
    la, ja, so = (liste[ids[k]]["schulferien"] for k in (34, 8, 17))
    ok("Lara: keine, Text, Fastnacht-Hinweis", la["keine"] and la["text"] == "Keine Schulferien BW im Zeitraum" and la["fastnacht_text"], la)
    ok("Jana: Sommerferien, 10 Tage", not ja["keine"] and ja["ferien"][0]["name"] == "Sommerferien" and ja["ferien"][0]["tage"] == 10, ja)
    ok("Sonja: keine, ohne Fastnacht", so["keine"] and so["fastnacht_text"] is None, so)
    ohne_k = lambda d: {k: v for k, v in d.items() if k not in ("kinder", "kinder_text")}   # Kinder-Hinweis nur je MA (12.12.2026)
    ok("Endpunkt /admin/schulferien = Listenfeld (ohne Kinder-Hinweis)", ohne_k(vac.schulferien_hinweis("2027-08-02", "2027-08-13", admin=admin)) == ohne_k(ja))
    ok("Pfingstferien 14.-21.05.2027: 4 Tage", "Pfingstferien 18.05.–29.05.2027 (4 Tage überschneiden)" in sf.pruefen(date(2027, 5, 14), date(2027, 5, 21))["text"])
    ok("Weihnachten 2026/27 jahresuebergreifend", "Weihnachtsferien 23.12.2026–09.01.2027" in sf.pruefen(date(2026, 12, 28), date(2027, 1, 8))["text"])
    ok("nach Sommer 2029 nicht hinterlegt", sf.pruefen(date(2030, 1, 7), date(2030, 1, 10))["unbekannt"])

    if "--ui" in sys.argv:
        db.commit()   # Browser braucht die Antraege; finally raeumt auf
        i = sys.argv.index("--ui")
        print("4) Browser")
        tk = subprocess.run([sys.executable, "../tools/dev_token.py", "admin@seda24.de"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
        r = subprocess.run(["node", sys.argv[i + 1], sys.argv[i + 2]], capture_output=True, text=True, env={**os.environ, "TK": tk}, timeout=180)
        print(r.stdout.rstrip(), r.stderr[-800:]); fehler += 0 if r.returncode == 0 and "ALLES OK" in r.stdout else 1

    ok("nur Hinweis: Genehmigen prueft keine Schulferien", "schulferien" not in __import__("inspect").getsource(vac.process_vacation_request))
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    for t in TABS:
        q(f"DELETE FROM {t} WHERE id > :m", m=MAX[t])
    db.commit()
    ok("aufgeraeumt", all(q(f"SELECT count(*) FROM {t} WHERE id > :m", m=v).scalar() == 0 for t, v in MAX.items()))
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

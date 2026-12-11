"""NUR DEV (dev_cockpit, kein Bot-Token), Drazen 11.12.2026 17:56: Rest vorher -> nachher beim Genehmigen.

Nachgestellt wie LIVE: Lara D0040 Konto 2027 = 12/0/12, Antrag 03.-12.02.2027 (offen). Tage N wie beim Genehmigen gezaehlt
(Vorlage: LIVE Mo-Mi = 4, DEV Mo+Di = 2) - die Vorschau muss genau die Tage nehmen, die das Genehmigen abzieht.
  - Liste /admin/requests: rest_jahr 2027, rest_jetzt 12, rest_danach 12-N (aktuelle Kontozahlen)
  - /admin/antrag-vorschau: Tage, Rest, Schulferien; geaenderte Daten werden neu gezaehlt
  - Telegram-Genehmigung: angehaengt "Rest 2027 jetzt: 8 Tage" (frisch aus dem Konto)
  - Cockpit-Genehmigung: Antwort rest_jetzt 8 -> Meldung "Genehmigt – Rest 2027 jetzt 8 Tage"
  - mit --ui: Liste, eigene Bestaetigung (kein Browser-Fenster), Meldung, Uebersicht mit Jahr 2027 + Namenssuche
Stellt Konto, Antraege, Schichten, Buchungen und Audit danach wieder her.
Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/urlaub_rest_test.py [--ui <skript.mjs> <ausgabeordner>]"""
import os, sys, asyncio, subprocess
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
assert not os.getenv("TELEGRAM_BOT_TOKEN"), "DEV ohne Bot-Token erwartet"
from app.models.models import User
from app.api.v1.endpoints import vacation as vac
from app.services import telegram_bot as tb, urlaubstage as ut
from datetime import date

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

LARA = 34
db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
admin = db.query(User).filter(User.id == 1).first()
TABS = ("vacation_requests", "audit_log", "schedules", "time_entries", "telegram_admin_messages")
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar() for t in TABS}
KONTO = q("SELECT id, days_entitled, days_taken, days_remaining FROM vacation_entitlements WHERE employee_id = :e AND year = 2027", e=LARA).fetchone()
assert KONTO, "Lara hat auf DEV kein Konto 2027"
PLAN = q("SELECT id, status FROM schedules WHERE employee_id = :e AND date BETWEEN '2027-02-01' AND '2027-02-14'", e=LARA).fetchall()

def neu():
    """Konto 12/0/12 und Antrag offen (wie LIVE)."""
    q("DELETE FROM time_entries WHERE id > :m", m=MAX["time_entries"])
    q("DELETE FROM schedules WHERE id > :m", m=MAX["schedules"])
    q("UPDATE vacation_entitlements SET days_entitled = 12, days_taken = 0, days_remaining = 12 WHERE id = :i", i=KONTO.id)
    if "rid" in globals():
        q("UPDATE vacation_requests SET status = 'pending', decided_at = NULL, decided_by = NULL, working_days = 4 WHERE id = :i", i=rid)
        db.commit(); return rid
    r = q("""INSERT INTO vacation_requests (employee_id, start_date, end_date, working_days, status, requested_at, type)
             VALUES (:e, '2027-02-03', '2027-02-12', 4, 'pending', now(), 'urlaub') RETURNING id""", e=LARA).scalar()
    db.commit(); return r

try:
    rid = neu()
    N = ut.anzahl(db, LARA, date(2027, 2, 3), date(2027, 2, 12), rid); R = 12 - N
    os.environ["N"], os.environ["R"] = f"{N:g}", f"{R:g}"
    print(f"   Tage wie beim Genehmigen: {N:g} (Antrag hat gespeichert 4)")
    print("1) Liste")
    r = next(x for x in vac.get_all_vacation_requests(status="pending", db=db, admin=admin) if x["id"] == rid)
    ok(f"Rest 2027: 12 -> nach Genehmigung {R:g}", (r["rest_jahr"], r["rest_jetzt"], r["rest_danach"], r["rest_tage"]) == (2027, 12.0, R, N), r)
    ok("genehmigte Antraege ohne Rest-Vorschau",
       all("rest_jetzt" not in x for x in vac.get_all_vacation_requests(status="approved", db=db, admin=admin)))

    print("2) Vorschau (Dialog/Bestaetigung)")
    v = vac.antrag_vorschau(rid, "2027-02-03", "2027-02-12", db=db, admin=admin)
    ok(f"gleiche Daten: {N:g} Tage, 12 -> {R:g}, keine Schulferien", v["tage"] == N and v["rest_danach"] == R and v["schulferien"]["keine"], v)
    v2 = vac.antrag_vorschau(rid, "2027-08-02", "2027-08-06", db=db, admin=admin)
    ok("geaenderte Daten: neu gezaehlt, Rest passend, Sommerferien",
       v2["rest_danach"] == round(12 - v2["tage"], 1) and not v2["schulferien"]["keine"], v2)
    db.rollback()

    print("3) Telegram-Genehmigung")
    labels = []
    async def fertig(query, ref_type, ref_id, label): labels.append(label)
    async def still(*a, **k): pass
    tb._finish_admin_decision, tb.send_message_async = fertig, still
    asyncio.run(tb._handle_vacation_approve(object(), f"vac_ok:{rid}", 1, {"user_id": 1, "name": "Test"}))
    ok(f"angehaengt 'Rest 2027 jetzt: {R:g} Tage' (= Vorschau)", labels and f"Rest 2027 jetzt: {R:g} Tage" in labels[0], labels)
    db.expire_all()
    ok(f"Konto danach 12/{N:g}/{R:g}", tuple(q("SELECT days_entitled, days_taken, days_remaining FROM vacation_entitlements WHERE id = :i",
                                      i=KONTO.id).fetchone()) == (12, N, R))

    print("4) Cockpit-Genehmigung")
    rid = neu()
    a = vac.process_vacation_request(rid, {"status": "approved"}, db=db, admin=admin)
    ok(f"Antwort rest_jahr 2027, rest_jetzt {R:g} (= Vorschau)", (a.get("rest_jahr"), a.get("rest_jetzt")) == (2027, R), a)

    if "--ui" in sys.argv:
        rid = neu()
        i = sys.argv.index("--ui")
        print("5) Browser")
        tk = subprocess.run([sys.executable, "../tools/dev_token.py", "admin@seda24.de"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
        r = subprocess.run(["node", sys.argv[i + 1], sys.argv[i + 2]], capture_output=True, text=True, env={**os.environ, "TK": tk}, timeout=240)
        print(r.stdout.rstrip(), r.stderr[-800:]); fehler += 0 if r.returncode == 0 and "ALLES OK" in r.stdout else 1
        db.expire_all()
        ok(f"Browser hat genehmigt: Konto 12/{N:g}/{R:g}", tuple(q("SELECT days_entitled, days_taken, days_remaining FROM vacation_entitlements WHERE id = :i",
                                                         i=KONTO.id).fetchone()) == (12, N, R))
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    for t in TABS:
        q(f"DELETE FROM {t} WHERE id > :m", m=MAX[t])
    q("UPDATE vacation_entitlements SET days_entitled = :a, days_taken = :b, days_remaining = :c WHERE id = :i",
      a=KONTO.days_entitled, b=KONTO.days_taken, c=KONTO.days_remaining, i=KONTO.id)
    for s in PLAN:
        q("UPDATE schedules SET status = :s WHERE id = :i", s=s.status, i=s.id)
    db.commit()
    ok("aufgeraeumt", all(q(f"SELECT count(*) FROM {t} WHERE id > :m", m=v).scalar() == 0 for t, v in MAX.items())
       and tuple(q("SELECT days_entitled, days_taken, days_remaining FROM vacation_entitlements WHERE id = :i", i=KONTO.id).fetchone())
       == (KONTO.days_entitled, KONTO.days_taken, KONTO.days_remaining))
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

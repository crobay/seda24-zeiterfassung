"""NUR DEV (dev_cockpit, Versand aus), Drazen 11.12.2026 12:39: kein Standardwert 30 Urlaubstage mehr.

Lara D0040 im Jahr 2028 (frei, kein Konto):
  1) Konto fehlt: Vorschau App/Telegram "Konto 2028 noch nicht angelegt" (kein Rest 30), Antrag geht trotzdem,
     Admin-Liste "Konto fehlt", Genehmigen (Cockpit + Telegram-Knopf) -> klare Warnung, kein Konto angelegt, nichts abgezogen,
     Admin-Eintrag -> Warnung, Uebersicht "kein Konto" statt 30
  2) Anspruch 0: Genehmigen -> Rest 0 - Tage (nicht 30 - Tage), Stornieren -> Rest 0 (nicht 30)
  3) Normalfall Anspruch 6: Genehmigen Cockpit -> Rest 6 - n, Stornieren -> 6; Genehmigen Telegram -> Rest 6 - n
  4) Bestehende Konten und Lohnzahlen (Dez 2026, Jan 2027) unveraendert
Telegram-Versand im Test durch Attrappen ersetzt. Raeumt alles wieder auf.
Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/urlaub_konto_test.py"""
import os, sys, asyncio
from datetime import date
from types import SimpleNamespace
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
assert not os.getenv("TELEGRAM_BOT_TOKEN"), "DEV ohne Bot-Token erwartet"
from app.models.models import User
from app.api.v1.endpoints import vacation as V, admin as adm
from app.services import telegram_bot as tb, urlaubstage as ut

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

# Telegram-Attrappen: nichts geht raus, Admin-Nachrichten werden mitgeschrieben
admin_msgs, ma_msgs = [], []
tb.notify_admin = lambda text, **k: admin_msgs.append(text)
tb.send_message_sync = lambda chat_id, text, **k: ma_msgs.append(text)
async def _send_async(chat_id, text, **k): ma_msgs.append(text)
async def _decided(*a, **k): return set()
tb.send_message_async = _send_async
tb.mark_admin_messages_decided_async = _decided

LARA, Y = 34, 2028
db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
lara_user = db.query(User).filter(User.id == q("SELECT user_id FROM employees WHERE id = 34").scalar()).first()
admin = db.query(User).filter(User.id == 1).first()
boss = SimpleNamespace(role=SimpleNamespace(value="admin"))
assert not q("SELECT 1 FROM vacation_entitlements WHERE employee_id = 34 AND year = 2028").first(), "Konto 2028 existiert schon"
assert not q("SELECT 1 FROM vacation_requests WHERE employee_id = 34 AND end_date >= '2028-01-01'").first(), "2028 nicht frei"
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar()
       for t in ("vacation_requests", "vacation_entitlements", "schedules", "time_entries", "audit_log")}
KONTEN = "SELECT md5(string_agg(v::text, '|' ORDER BY id)) FROM vacation_entitlements v WHERE id <= :m"
konten_vor = q(KONTEN, m=MAX["vacation_entitlements"]).scalar()
def lohn():
    return [(r["employee_id"], r["gesamt"], r.get("urlaub_amount"), r.get("urlaub_days")) for y, m in ((2026, 12), (2027, 1))
            for r in adm.get_lohn_uebersicht(y, m, db=db, current_user=boss)]
lohn_vor = lohn()

A, B = "2028-03-06", "2028-03-19"
N = ut.anzahl(db, LARA, date.fromisoformat(A), date.fromisoformat(B))
assert N >= 1, N
konto = lambda: q("SELECT days_entitled, days_taken, days_remaining FROM vacation_entitlements WHERE employee_id = 34 AND year = 2028").fetchone()

def antrag():
    r = V.create_vacation_request({"start_date": A, "end_date": B}, current_user=lara_user, db=db)
    return r

def tg_genehmigen(rid):
    out = []
    class Q:
        message = SimpleNamespace(chat_id=1, message_id=1, text="URLAUBSANTRAG")
        async def edit_message_text(self, t, **k): out.append(t)
    asyncio.run(tb._handle_vacation_approve(Q(), f"vac_ok:{rid}", 1, {"user_id": 1, "name": "Test"}))
    db.expire_all()
    return out

try:
    print(f"1) Konto 2028 fehlt ({N} Urlaubstage {A} - {B})")
    v = V.calc_working_days(A, B, current_user=lara_user, db=db)
    ok("App-Vorschau: Konto fehlt, kein Rest 30", v["konto_fehlt"] and v["remaining"] is None and v["remaining_after"] is None
       and v["hinweis"] == "Konto 2028 noch nicht angelegt", v)
    admin_msgs.clear()
    r = antrag(); rid = r["request_id"]
    ok("Antrag geht trotzdem, konto_fehlt", r["konto_fehlt"] and r["remaining_after"] is None and not r["exceeds_entitlement"], r)
    ok("Telegram an Admin: 'Konto 2028 noch nicht angelegt', kein 'Resturlaub danach'",
       admin_msgs and "Konto 2028 noch nicht angelegt" in admin_msgs[-1] and "danach" not in admin_msgs[-1], admin_msgs[-1:])
    liste = [x for x in V.get_all_vacation_requests(employee_id=LARA, db=db, admin=admin) if x["id"] == rid]
    ok("Admin-Liste: Konto fehlt markiert", liste and liste[0]["konto_fehlt"] and not liste[0]["exceeds_entitlement"], liste)
    ov = next(x for x in V.get_vacation_overview(year=Y, db=db, admin=admin) if x["employee_id"] == LARA)
    ok("Uebersicht 2028: kein Konto statt 30", ov["konto_fehlt"] and ov["days_entitled"] is None and ov["days_remaining"] is None, ov)
    g = V.process_vacation_request(rid, {"status": "approved"}, db=db, admin=admin)
    ok("Genehmigen Cockpit: klare Warnung", g.get("konto_fehlt") and "Konto 2028 noch nicht angelegt" in g.get("warnung", ""), g)
    ok("kein Konto angelegt, nichts abgezogen", konto() is None)
    ok("Audit mit WARNUNG", q("SELECT count(*) FROM audit_log WHERE id > :m AND details LIKE '%WARNUNG Konto 2028%'", m=MAX["audit_log"]).scalar() == 1)
    V.process_vacation_request(rid, {"status": "cancelled"}, db=db, admin=admin)
    ok("Stornieren ohne Konto: kein Fehler, kein Konto", konto() is None)
    # Telegram-Absenden (MA) + Telegram-Knopf (Admin)
    admin_msgs.clear()
    tb._vacation_pending[77] = {"employee_id": LARA, "start_date": A, "end_date": B, "working_days": N}
    class QS:
        async def edit_message_text(self, t, **k): self.t = t
    asyncio.run(tb._handle_vacation_send(QS(), "vac_send:77", 77)); db.expire_all()
    ok("Telegram-Antrag: Admin-Nachricht 'Konto 2028 noch nicht angelegt'", admin_msgs and "Konto 2028 noch nicht angelegt" in admin_msgs[-1], admin_msgs[-1:])
    rid2 = q("SELECT max(id) FROM vacation_requests WHERE employee_id = 34").scalar()
    out = tg_genehmigen(rid2)
    ok("Telegram-Knopf: Warnung in der Nachricht, nichts abgezogen", out and "Konto 2028 noch nicht angelegt" in out[-1] and konto() is None, out[-1:])
    V.process_vacation_request(rid2, {"status": "cancelled"}, db=db, admin=admin)
    r = V.admin_create_request({"employee_id": LARA, "start_date": A, "end_date": B, "type": "urlaub"}, db=db, admin=admin)
    ok("Admin-Eintrag ohne Konto: Warnung", r["konto_fehlt"] and "Konto 2028 noch nicht angelegt" in r["message"], r["message"])
    V.process_vacation_request(r["request_id"], {"status": "cancelled"}, db=db, admin=admin)

    print("2) Anspruch 0")
    V.update_vacation_entitlement({"employee_id": LARA, "year": Y, "days_entitled": 0}, db=db, admin=admin)
    ok("Konto 0/0/0", tuple(konto()) == (0, 0, 0), konto())
    v = V.calc_working_days(A, B, current_user=lara_user, db=db)
    ok("Vorschau: Rest 0, danach -n (nicht 30)", v["remaining"] == 0 and v["remaining_after"] == -N and not v["konto_fehlt"], v)
    rid = antrag()["request_id"]
    ok("Antrag: Telegram 'Resturlaub danach: -n', Uebersteigt", f"Resturlaub danach: {-N:.0f} Tage" in admin_msgs[-1] and "Uebersteigt" in admin_msgs[-1], admin_msgs[-1:])
    g = V.process_vacation_request(rid, {"status": "approved"}, db=db, admin=admin)
    ok("Genehmigen: Rest 0 - n (frueher 30 - n)", tuple(konto()) == (0, N, -N) and "warnung" not in g, konto())
    V.process_vacation_request(rid, {"status": "cancelled"}, db=db, admin=admin)
    ok("Stornieren: Rest 0 (frueher 30)", tuple(konto()) == (0, 0, 0), konto())
    rid = antrag()["request_id"]
    tg_genehmigen(rid)
    ok("Telegram-Knopf bei Anspruch 0: Rest -n (frueher 30 - n)", tuple(konto()) == (0, N, -N), konto())
    V.process_vacation_request(rid, {"status": "cancelled"}, db=db, admin=admin)
    ok("Stornieren danach: 0/0/0", tuple(konto()) == (0, 0, 0), konto())

    print("3) Normalfall Anspruch 6")
    V.update_vacation_entitlement({"employee_id": LARA, "year": Y, "days_entitled": 6}, db=db, admin=admin)
    rid = antrag()["request_id"]
    ok("Antrag: 'Resturlaub danach: 6-n'", f"Resturlaub danach: {6 - N:.0f} Tage" in admin_msgs[-1], admin_msgs[-1:])
    g = V.process_vacation_request(rid, {"status": "approved"}, db=db, admin=admin)
    ok("Genehmigen Cockpit: 6 / n / 6-n, keine Warnung", tuple(konto()) == (6, N, 6 - N) and "warnung" not in g, konto())
    V.process_vacation_request(rid, {"status": "cancelled"}, db=db, admin=admin)
    ok("Stornieren: 6 / 0 / 6", tuple(konto()) == (6, 0, 6), konto())
    rid = antrag()["request_id"]
    out = tg_genehmigen(rid)
    ok("Genehmigen Telegram: 6 / n / 6-n, keine Warnung", tuple(konto()) == (6, N, 6 - N) and "noch nicht angelegt" not in out[-1], (konto(), out[-1:]))
    V.process_vacation_request(rid, {"status": "cancelled"}, db=db, admin=admin)
    ok("Stornieren: 6 / 0 / 6", tuple(konto()) == (6, 0, 6), konto())
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    for t in ("time_entries", "schedules", "vacation_requests", "vacation_entitlements", "audit_log"):
        q(f"DELETE FROM {t} WHERE id > :m", m=MAX[t])
    db.commit()
    print("4) Bestehendes unveraendert")
    ok("aufgeraeumt", all(q(f"SELECT count(*) FROM {t} WHERE id > :m", m=v).scalar() == 0 for t, v in MAX.items()))
    ok("bestehende Urlaubskonten unveraendert", q(KONTEN, m=MAX["vacation_entitlements"]).scalar() == konten_vor)
    ok("Lohnzahlen Dez 2026 / Jan 2027 unveraendert", lohn() == lohn_vor)
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

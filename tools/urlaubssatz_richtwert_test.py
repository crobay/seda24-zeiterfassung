"""NUR DEV (dev_cockpit), Drazen 11.12.2026 18:36: Urlaubssatz ohne Platzhalter 15,50, Richtwert nach § 11 BUrlG.

  - neues Konto (konto_neu / ORM) hat keinen Satz mehr (None statt 15,50)
  - Uebersicht /admin/overview: richtwert = Schnitt je Arbeitstag der letzten 13 Wochen bis heute (live), Tage dazu;
    vergangenes Jahr: kein Live-Wert (gespeicherter Wert bleibt)
  - Einmal-Skript Konten 2027: Satz = Richtwert, ohne Arbeitstage leer; nur vacation_entitlements, Audit je Konto
  - Buchungen (time_entries) unveraendert
  - mit --ui: Spalte "Urlaubssatz €/Tag (Richtwert)", Hinweis "Endgültig am ersten Urlaubstag", kein 15,50 mehr
Stellt die Konten danach wieder her.
Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/urlaubssatz_richtwert_test.py [--ui <skript.mjs> <ausgabeordner>]"""
import os, sys, subprocess
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
from app.models.models import User
from app.api.v1.endpoints import vacation as vac
from app.services import urlaubstage as ut

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
admin = db.query(User).filter(User.id == 1).first()
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar() for t in ("vacation_entitlements", "audit_log")}
SICHER = q("SELECT id, vacation_rate, updated_at FROM vacation_entitlements WHERE year = 2027").fetchall()
TE = lambda: q("SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM time_entries t").scalar()
te_vorher = TE()

try:
    print("1) neues Konto ohne Platzhalter")
    frei = q("""SELECT e.id FROM employees e WHERE e.is_active AND NOT EXISTS
                (SELECT 1 FROM vacation_entitlements v WHERE v.employee_id = e.id AND v.year = 2031) LIMIT 1""").scalar()
    k = ut.konto_neu(db, frei, 2031); db.flush()
    ok("konto_neu: vacation_rate None (nicht 15,50)", k.vacation_rate is None, k.vacation_rate)
    db.rollback()

    print("2) Uebersicht 2027 live")
    ov = {e["employee_id"]: e for e in vac.get_vacation_overview(year=2027, db=db, admin=admin)}
    falsch = [(i, e["richtwert"], vac._calc_vacation_rate(db, i)["vacation_rate"]) for i, e in ov.items()
              if e["richtwert"] != (vac._calc_vacation_rate(db, i)["vacation_rate"] or None)]
    ok("richtwert = 13-Wochen-Schnitt bis heute (alle MA)", not falsch and all(e["richtwert_live"] for e in ov.values()), falsch)
    mit = [e for e in ov.values() if e["richtwert"]]
    ok("mind. ein MA mit Richtwert und Arbeitstagen", mit and all(e["richtwert_tage"] > 0 for e in mit), len(mit))
    ok("kein Richtwert ohne Arbeitstage", all(e["richtwert"] is None for e in ov.values() if not e["richtwert_tage"]))
    alt = vac.get_vacation_overview(year=2025, db=db, admin=admin)
    ok("2025: kein Live-Wert, gespeicherter Satz bleibt", all(not e["richtwert_live"] and e["richtwert"] is None for e in alt))

    print("3) Einmal-Skript Konten 2027")
    r = subprocess.run([sys.executable, "../tools/urlaubssatz_richtwert_2027.py", "--ausfuehren"], capture_output=True, text=True)
    print("   " + r.stdout.strip().replace("\n", "\n   ")[-1500:], r.stderr[-500:])
    db.expire_all()
    rows = q("SELECT employee_id, vacation_rate FROM vacation_entitlements WHERE year = 2027").fetchall()
    erw = {e: (lambda c: c["vacation_rate"] if c["worked_days"] else None)(vac._calc_vacation_rate(db, e)) for e, _ in rows}
    ok("alle Konten 2027 = Richtwert bzw. leer", all((None if v is None else round(v, 2)) == erw[e] for e, v in rows),
       [(e, v, erw[e]) for e, v in rows if (None if v is None else round(v, 2)) != erw[e]])
    ok("kein 15,50 mehr in 2027 (ausser echt gerechnet)", all(v != 15.5 or erw[e] == 15.5 for e, v in rows))
    n_audit = q("SELECT count(*) FROM audit_log WHERE id > :m AND action = 'vacation_rate_richtwert'", m=MAX["audit_log"]).scalar()
    ok("Audit je geaendertem Konto", n_audit > 0, n_audit)
    ok("Buchungen unveraendert", TE() == te_vorher)
    r2 = subprocess.run([sys.executable, "../tools/urlaubssatz_richtwert_2027.py", "--ausfuehren"], capture_output=True, text=True)
    ok("zweiter Lauf aendert nichts", q("SELECT count(*) FROM audit_log WHERE id > :m AND action = 'vacation_rate_richtwert'",
                                         m=MAX["audit_log"]).scalar() == n_audit)

    if "--ui" in sys.argv:
        i = sys.argv.index("--ui")
        print("4) Browser")
        tk = subprocess.run([sys.executable, "../tools/dev_token.py", "admin@seda24.de"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
        r = subprocess.run(["node", sys.argv[i + 1], sys.argv[i + 2]], capture_output=True, text=True, env={**os.environ, "TK": tk}, timeout=180)
        print(r.stdout.rstrip(), r.stderr[-800:]); fehler += 0 if r.returncode == 0 and "ALLES OK" in r.stdout else 1
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    for s in SICHER:
        q("UPDATE vacation_entitlements SET vacation_rate = :r, updated_at = :u WHERE id = :i", r=s.vacation_rate, u=s.updated_at, i=s.id)
    for t, m in MAX.items():
        q(f"DELETE FROM {t} WHERE id > :m", m=m)
    db.commit()
    ok("wiederhergestellt", sorted(map(tuple, q("SELECT id, vacation_rate, updated_at FROM vacation_entitlements WHERE year = 2027").fetchall()))
       == sorted(map(tuple, SICHER)) and TE() == te_vorher)
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

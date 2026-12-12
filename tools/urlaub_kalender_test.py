"""NUR DEV (dev_cockpit, kein Bot-Token), Drazen 12.12.2026 12:07: Urlaubs-Kalender mit Schulferien, Menuepunkt Urlaub,
Kennzeichen schulpflichtige Kinder.

  - /admin/kalender-tage: Schulferien BW (Name) und Feiertage BW je Tag
  - /admin/calendar: genehmigt + beantragt (offen/verschoben), Antraege ueber den Jahreswechsel, Kennzeichen Kinder
  - /admin/offen: Zahl offener Antraege, Jahr = erstes Jahr mit offenen Antraegen (sonst ab 01.12. Folgejahr), Monate
  - Hinweis: Schulferien + ohne Kinder -> "⚠ Schulferien BW – ohne schulpflichtige Kinder", mit -> "🏫 ... hat ...",
    ohne Schulferien kein Kinder-Hinweis; gleiche Zeile in Telegram
  - Vorschau (Bestaetigung/Dialog): wer im selben Zeitraum genehmigt/beantragt hat
  - PUT /mitarbeiter/{id}/kinder: ja/nein mit Audit, Unsinn -> 400
  - mit --ui: Menuepunkt Urlaub mit Zahl, Kalender 2027 (hellblau + "F"/Ferienname, Feiertag "FT", G/B als Wort), Profil
Nachgestellt: Lara D0040 beantragt 02.-06.08.2027 (Sommerferien, keine Kinder), Jana D0022 genehmigt 04.-10.08.2027
(Kinder), Sümi D0038 beantragt 28.12.2026-08.01.2027. Stellt alles danach wieder her.
Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/urlaub_kalender_test.py [--ui <skript.mjs> <ausgabeordner>]"""
import os, sys, asyncio, subprocess
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from datetime import date
from fastapi import HTTPException
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
assert not os.getenv("TELEGRAM_BOT_TOKEN"), "DEV ohne Bot-Token erwartet"
from app.models.models import User
from app.api.v1.endpoints import vacation as vac, cockpit as ck
from app.services import schulferien_bw as sf

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

LARA, JANA, SUEMI = 34, 8, 31
db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
admin = db.query(User).filter(User.id == 1).first()
TABS = ("vacation_requests", "audit_log")
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar() for t in TABS}
KINDER = q("SELECT id, schulpflichtige_kinder FROM employees").fetchall()
STATUS = q("SELECT id, status FROM vacation_requests WHERE status IN ('pending', 'shifted')").fetchall()

def antrag(emp, a, b, status):
    return q("""INSERT INTO vacation_requests (employee_id, start_date, end_date, working_days, status, requested_at, type)
                VALUES (:e, :a, :b, 5, :s, now(), 'urlaub') RETURNING id""", e=emp, a=a, b=b, s=status).scalar()

try:
    print("0) Ausgangslage")
    ok("Kinder vorbelegt: nur Jana D0022 und Azra D0036",
       [r[0] for r in q("SELECT personal_nr FROM employees WHERE schulpflichtige_kinder ORDER BY 1")] == ["D0022", "D0036"])

    print("1) Kalender-Tage 2027")
    kt = vac.kalender_tage(2027, admin=admin)["tage"]
    ok("02.08.2027 Sommerferien", kt.get("2027-08-02", {}).get("ferien") == "Sommerferien", kt.get("2027-08-02"))
    ok("01.01.2027 Weihnachtsferien + Feiertag Neujahr", kt.get("2027-01-01", {}).get("ferien") == "Weihnachtsferien"
       and "Neujahr" in (kt.get("2027-01-01", {}).get("feiertag") or ""), kt.get("2027-01-01"))
    ok("08.02.2027 nichts", "2027-02-08" not in kt)
    ok("Sommerferien 2027 = 29.07.-11.09. (45 Tage)", sum(1 for v in kt.values() if v.get("ferien") == "Sommerferien") == 45)

    print("2) Antraege nachstellen")
    q("UPDATE vacation_requests SET status = 'cancelled' WHERE status IN ('pending', 'shifted')")
    o = vac.offene_antraege(db=db, admin=admin)
    ok("ohne offene Antraege: Dezember -> Folgejahr 2027, Zahl 0", (o["anzahl"], o["jahr"], o["monate"]) ==
       (0, date.today().year + 1 if date.today().month == 12 else date.today().year, []), o)
    lara = antrag(LARA, "2027-08-02", "2027-08-06", "pending")
    jana = antrag(JANA, "2027-08-04", "2027-08-10", "approved")
    suemi = antrag(SUEMI, "2026-12-28", "2027-01-08", "pending")
    db.flush()
    o = vac.offene_antraege(db=db, admin=admin)
    ok("2 offen, Jahr 2026 (Suemi ab 28.12.2026), Monat Dez", (o["anzahl"], o["jahr"], o["monate"]) == (2, 2026, [11]), o)
    q("UPDATE vacation_requests SET start_date = '2027-01-04' WHERE id = :i", i=suemi)
    o = vac.offene_antraege(db=db, admin=admin)
    ok("Suemi ab 04.01.2027: Jahr 2027, Monate Jan + Aug", (o["jahr"], o["monate"]) == (2027, [0, 7]), o)
    q("UPDATE vacation_requests SET start_date = '2026-12-28' WHERE id = :i", i=suemi)

    print("3) Kalender 2027")
    cal = {e["employee_id"]: e for e in vac.get_vacation_calendar(2027, db=db, admin=admin)}
    st = lambda e: {d["status"] for d in cal[e]["days"]}
    ok("Lara beantragt (pending)", "pending" in st(LARA))
    ok("Jana genehmigt + Kennzeichen Kinder", "approved" in st(JANA) and cal[JANA]["kinder"] is True)
    ok("Lara ohne Kinder", cal[LARA]["kinder"] is False)
    ok("Suemi (28.12.2026-08.01.2027) auch im Kalender 2027", any(d["date"].startswith("2027-01") for d in cal[SUEMI]["days"]))
    q("UPDATE vacation_requests SET status = 'shifted' WHERE id = :i", i=lara)
    cal = {e["employee_id"]: e for e in vac.get_vacation_calendar(2027, db=db, admin=admin)}
    ok("verschoben bleibt als beantragt sichtbar", "shifted" in st(LARA))
    q("UPDATE vacation_requests SET status = 'pending' WHERE id = :i", i=lara)

    print("4) Hinweis Schulferien + Kinder")
    li = {r["id"]: r for r in vac.get_all_vacation_requests(status="pending", db=db, admin=admin)}
    ok("Lara: ⚠ Schulferien BW – ohne schulpflichtige Kinder", li[lara]["schulferien"]["kinder_text"] == "⚠ Schulferien BW – ohne schulpflichtige Kinder", li[lara]["schulferien"])
    v = vac.antrag_vorschau(jana, "2027-08-04", "2027-08-10", db=db, admin=admin)
    ok("Jana: 🏫 Schulferien BW – hat schulpflichtige Kinder", v["schulferien"]["kinder_text"] == "\U0001f3eb Schulferien BW – hat schulpflichtige Kinder", v["schulferien"])
    v = vac.antrag_vorschau(lara, "2027-02-08", "2027-02-12", db=db, admin=admin)
    ok("ohne Schulferien: kein Kinder-Hinweis", v["schulferien"]["kinder_text"] is None and v["schulferien"]["keine"])
    z = sf.telegram_zeile(date(2027, 8, 2), date(2027, 8, 6), False)
    ok("Telegram-Zeile mit ⚠ ohne schulpflichtige Kinder", "Sommerferien" in z and "⚠ Schulferien BW – ohne schulpflichtige Kinder" in z, z)
    ok("Telegram-Zeile ohne Ferien ohne Kinder-Zeile", "Kinder" not in sf.telegram_zeile(date(2027, 2, 8), date(2027, 2, 12), False))

    print("5) Wer im selben Zeitraum")
    v = vac.antrag_vorschau(lara, "2027-08-02", "2027-08-06", db=db, admin=admin)
    g = v["gleichzeitig"]
    ok("Lara 02.-06.08.: Jana genehmigt 04.-10.08., Kinder", any(x["personal_nr"] == "D0022" and x["status"] == "genehmigt" and x["kinder"] for x in g), g)
    ok("nicht sich selbst", all(x["personal_nr"] != "D0040" for x in g))
    v = vac.antrag_vorschau(jana, "2027-08-04", "2027-08-10", db=db, admin=admin)
    ok("Jana: Lara beantragt", any(x["personal_nr"] == "D0040" and x["status"] == "beantragt" for x in v["gleichzeitig"]), v["gleichzeitig"])
    db.commit()

    print("6) Profil: schulpflichtige Kinder")
    ok("Akte Lara: kinder nein, Feld da", (lambda s: (s["kinder"], s["kinder_feld"]))(ck.akte(LARA, db=db, user=admin)["stamm"]) == (False, True))
    ck.kinder_setzen(LARA, {"kinder": True}, db=db, user=admin)
    ok("Lara ja gespeichert + Audit", sf.hat_kinder(db, LARA) is True and q(
        "SELECT count(*) FROM audit_log WHERE id > :m AND employee_id = :e AND new_value::text LIKE '%schulpflichtige_kinder%'",
        m=MAX["audit_log"], e=LARA).scalar() == 1)
    li = {r["id"]: r for r in vac.get_all_vacation_requests(status="pending", db=db, admin=admin)}
    ok("Hinweis wechselt auf 'hat schulpflichtige Kinder'", "hat schulpflichtige Kinder" in li[lara]["schulferien"]["kinder_text"])
    ck.kinder_setzen(LARA, {"kinder": False}, db=db, user=admin)
    try:
        ck.kinder_setzen(LARA, {"kinder": "vielleicht"}, db=db, user=admin); ok("Unsinn abgelehnt", False)
    except HTTPException as e:
        ok("Unsinn -> 400", e.status_code == 400)

    if "--ui" in sys.argv:
        i = sys.argv.index("--ui")
        print("7) Browser")
        tk = subprocess.run([sys.executable, "../tools/dev_token.py", "admin@seda24.de"], capture_output=True, text=True).stdout.strip().splitlines()[-1]
        from app.core.security import create_access_token   # Objektleitung (Rosi D0002), Mail nicht ausgeben
        tk_ol = create_access_token(data={"sub": q("SELECT u.email FROM users u JOIN employees e ON e.user_id = u.id WHERE e.personal_nr = 'D0002'").scalar()})
        r = subprocess.run(["node", sys.argv[i + 1], sys.argv[i + 2]], capture_output=True, text=True,
                           env={**os.environ, "TK": tk, "TK_OL": tk_ol, "LARA": str(lara), "JANA": str(jana)}, timeout=300)
        print(r.stdout.rstrip(), r.stderr[-800:]); fehler += 0 if r.returncode == 0 and "ALLES OK" in r.stdout else 1
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    for t in TABS:
        q(f"DELETE FROM {t} WHERE id > :m", m=MAX[t])
    for s in STATUS:
        q("UPDATE vacation_requests SET status = :s WHERE id = :i", s=s.status, i=s.id)
    for k in KINDER:
        q("UPDATE employees SET schulpflichtige_kinder = :k WHERE id = :i", k=k.schulpflichtige_kinder, i=k.id)
    db.commit()
    ok("aufgeraeumt", all(q(f"SELECT count(*) FROM {t} WHERE id > :m", m=v).scalar() == 0 for t, v in MAX.items())
       and sorted(map(tuple, q("SELECT id, status FROM vacation_requests WHERE status IN ('pending', 'shifted')").fetchall())) == sorted(map(tuple, STATUS))
       and sorted(map(tuple, q("SELECT id, schulpflichtige_kinder FROM employees").fetchall())) == sorted(map(tuple, KINDER)))
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

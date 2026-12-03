"""NUR DEV (Drazen 03.12.2026 17:29): "Lücke entfernen (nur diese Woche)". Eine offene Luecke (Vorlage-Schicht ohne
Besetzung) wird je Datum/Objekt/MA entfernt: sie fehlt in Luecken-Zahl, Plan-Status, Freitags-Erinnerung, Fixum und
"Woche aus Vorlage", erscheint in der Wochenansicht als "verworfen" und ist wiederherstellbar; Vorlage und Schichten
bleiben unveraendert, beides steht im Audit-Log. Nutzt die Luecke Mi 09.12.2026 Bie2 Zyumbyul (D0038) und raeumt die
Testzeilen (dienstplan_luecke_verworfen + Audit) am Ende auf. Sendet nichts (Erinnerung nur als Text berechnet).
Aufruf aus backend/: venv/bin/python ../tools/luecke_verwerfen_test.py"""
import json, os, subprocess, sys, urllib.error, urllib.request
from datetime import date
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal
from app.services import plan_vorlage as pv

A = "https://dev.seda.de/api/v1/cockpit"
MO, TAG = date(2026, 12, 7), date(2026, 12, 9)
fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

db = SessionLocal()
q = lambda sql, **p: db.execute(text(sql), p)
def api(m, p, body=None):
    r = urllib.request.Request(A + p, method=m, data=json.dumps(body).encode() if body is not None else None,
                               headers={"Authorization": f"Bearer {TK}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r) as x:
            return x.status, json.load(x)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")

admin = q("SELECT email FROM users WHERE role = 'ADMIN' AND coalesce(is_active, true) ORDER BY id LIMIT 1").scalar()
TK = subprocess.run(["venv/bin/python", "../tools/dev_token.py", admin], capture_output=True, text=True).stdout.strip().splitlines()[-1]
EMP = q("SELECT id FROM employees WHERE personal_nr = 'D0038'").scalar()
OBJ = 20
vorlage_md5 = lambda: q("SELECT md5(string_agg(m::text, '|' ORDER BY id)) FROM master_schedule_entries m").scalar()
sched_md5 = lambda: q("SELECT md5(coalesce(string_agg(s::text, '|' ORDER BY id), '')) FROM schedules s WHERE date BETWEEN :a AND :b",
                      a=MO, b=date(2026, 12, 13)).scalar()
V0, S0 = vorlage_md5(), sched_md5()
MAX_V = q("SELECT coalesce(max(id), 0) FROM dienstplan_luecke_verworfen").scalar()
MAX_A = q("SELECT coalesce(max(id), 0) FROM audit_log").scalar()
ist = lambda l: l["object_id"] == OBJ and l["employee_id"] == EMP and l["datum"] == TAG.isoformat()

def woche():
    s, r = api("GET", f"/dienstplan?start={MO}")
    lu = [l for d in r["tage"] for l in d.get("luecken", [])]
    return r["plan"], next((l for l in lu if ist(l)), None), lu

try:
    print("1) Ausgangslage")
    plan0, l0, _ = woche()
    ok("Luecke Mi 09.12. Bie2 Zyumbyul offen", l0 is not None and "verworfen" not in l0, l0 and f"{l0['beginn']} {l0['grund']}")
    n0 = plan0["luecken"]
    print("2) Lücke entfernen (nur diese Woche)")
    s, r = api("POST", "/dienstplan/luecke/verwerfen", {"datum": TAG.isoformat(), "object_id": OBJ, "employee_id": EMP})
    ok("POST verwerfen 200", s == 200 and r.get("verworfen", {}).get("id"), f"{s} {r}")
    vid = r.get("verworfen", {}).get("id")
    plan1, l1, _ = woche()
    ok("Wochenansicht: Luecke als verworfen (mit wer/wann)", l1 and l1.get("verworfen", {}).get("id") == vid and l1["verworfen"].get("von"), l1 and l1.get("verworfen"))
    ok("Lueckenzahl/Plan-Status eins weniger", plan1["luecken"] == n0 - 1 and plan1["verworfen"] == 1, f"{n0} -> {plan1['luecken']}, verworfen {plan1['verworfen']}")
    lu_frei = pv.luecken(db, MO, date(2026, 12, 13), ab_heute=False)
    ok("luecken() ohne die entfernte (Freitags-Erinnerung, Fixum)", not any(ist(l) for l in lu_frei), len(lu_frei))
    ok("Erinnerungstext zaehlt sie nicht", len(lu_frei) == n0 - 1 or plan1["luecken"] == len([l for l in lu_frei if l["datum"] >= date.today().isoformat()]))
    s, r = api("POST", "/dienstplan/aus-vorlage", {"woche": MO.isoformat(), "vorschau": True})
    ok("'Woche aus Vorlage' plant sie nicht ein (nur Vorschau)", s == 200 and not any(e.get("employee_id") == EMP and e.get("object_id") == OBJ
       and str(e.get("datum", ""))[:10] == TAG.isoformat() for e in r.get("eintraege", [])), s)
    s, r = api("POST", "/dienstplan/luecke/verwerfen", {"datum": TAG.isoformat(), "object_id": OBJ, "employee_id": EMP})
    ok("zweimal entfernen -> 409, keine zweite Zeile", s == 409 and q("SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > :m", m=MAX_V).scalar() == 1, s)
    s, r = api("POST", "/dienstplan/luecke/verwerfen", {"datum": "2026-12-09", "object_id": OBJ, "employee_id": 1})
    ok("keine Luecke -> 409", s == 409, s)
    a = q("SELECT details FROM audit_log WHERE id > :m AND action = 'luecke_verworfen'", m=MAX_A).scalars().all()
    ok("Audit-Log 'luecke_verworfen'", len(a) == 1 and "Vorlage unverändert" in a[0], a)
    ok("Vorlage unveraendert", vorlage_md5() == V0)
    ok("Schichten KW 50 unveraendert", sched_md5() == S0)
    print("3) Wiederherstellen")
    s, r = api("POST", f"/dienstplan/luecke/{vid}/wiederherstellen")
    ok("POST wiederherstellen 200", s == 200, f"{s} {r}")
    plan2, l2, _ = woche()
    ok("Luecke wieder offen", l2 is not None and "verworfen" not in l2)
    ok("Lueckenzahl wie vorher", plan2["luecken"] == n0 and plan2["verworfen"] == 0, plan2["luecken"])
    s, r = api("POST", f"/dienstplan/luecke/{vid}/wiederherstellen")
    ok("zweimal wiederherstellen -> 404", s == 404, s)
    ok("Zeile bleibt (aufgehoben_am gesetzt)", q("SELECT aufgehoben_am IS NOT NULL FROM dienstplan_luecke_verworfen WHERE id = :i", i=vid).scalar())
    ok("Audit-Log 'luecke_wiederhergestellt'", q("SELECT count(*) FROM audit_log WHERE id > :m AND action = 'luecke_wiederhergestellt'", m=MAX_A).scalar() == 1)
    s, r = api("POST", "/dienstplan/luecke/verwerfen", {"datum": TAG.isoformat(), "object_id": OBJ, "employee_id": EMP})
    ok("danach erneut entfernbar", s == 200, s)
    ok("Vorlage + Schichten am Ende unveraendert", vorlage_md5() == V0 and sched_md5() == S0)
finally:
    db.rollback()
    q("DELETE FROM dienstplan_luecke_verworfen WHERE id > :m", m=MAX_V)
    q("DELETE FROM audit_log WHERE id > :m AND action IN ('luecke_verworfen', 'luecke_wiederhergestellt')", m=MAX_A)
    db.commit()
    ok("aufgeraeumt", q("SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > :m", m=MAX_V).scalar() == 0)
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

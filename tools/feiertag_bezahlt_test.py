"""NUR DEV (dev_cockpit, Versand aus), Drazen 09.12.2026: Feiertag bezahlt, nicht gearbeitet - eigene Lohnart (Standard 15).

Azra D0036 im Maerz 2027 (freie Testtage), Karfreitag 26.03.2027:
  - "Buchung nachtragen" mit Art "Feiertag bezahlt": nur an Feiertagen BW (sonst 400), nicht doppelt (409), auch im Voraus,
    Objekt "Krank" (19, keine Arbeit im Objekt), kein KM, Stunden = Kommen-Gehen, Satz = Stundenlohn,
  - Lohnuebersicht feiertag_lohn_hours/-amount getrennt, nicht normal/feiertag_hours; Lexware eigene Lohnart 15, kein Zuschlag;
    Monatsabschluss: Stunden inkl. Feiertag bezahlt, kein "Lohn != gebucht"; Pruefliste zaehlt es nicht als Krankheitstag,
  - Zeitnachweis: Zeile "Feiertag bezahlt" mit Stunden/Betrag, Gesamt = Arbeit + Urlaub + Krank + Feiertag bezahlt,
  - Cockpit-Zeiten: Objekt "Feiertag bezahlt", Betrag Std. x Stundenlohn,
  - nie automatisch: Vorlage plant am Feiertag nichts (z. B. Lara/Kurd), ohne Buchung kein Feiertagslohn,
  - Loeschen geht wie jede Buchung.
Raeumt alles wieder auf. Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/feiertag_bezahlt_test.py"""
import os, sys
from datetime import date
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from fastapi import HTTPException
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
assert not os.getenv("TELEGRAM_BOT_TOKEN"), "DEV ohne Bot-Token erwartet"
from types import SimpleNamespace
from app.models.models import User, Employee
from app.api.v1.endpoints import admin as adm
from app.api.v1.endpoints import cockpit as ck
from app.services import monatsabschluss as ma, plan_vorlage as pv
from app.core.pdf_generator import PDFGenerator

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

AZRA, LARA, KURD = 29, 34, 31
Y, M = 2027, 3
db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
boss = SimpleNamespace(role=SimpleNamespace(value="admin"))
admin = db.query(User).filter(User.id == 1).first()
assert not q("SELECT count(*) FROM time_entries WHERE employee_id = 29 AND check_in BETWEEN '2027-03-01' AND '2027-04-01'").scalar(), "Maerz 2027 nicht frei"
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar() for t in ("schedules", "time_entries", "km_daily_entries", "audit_log")}
satz = float(q("SELECT hourly_rate FROM employees WHERE id = 29").scalar())

def fehler_code(data):
    try:
        ck.zeit_anlegen(data, db=db, user=admin)
    except HTTPException as e:
        db.rollback()
        return e.status_code, e.detail
    return None, None

try:
    q("""INSERT INTO time_entries (employee_id, object_id, check_in, check_out, billed_hours, hourly_rate, is_manual_entry, notes)
         VALUES (29, 20, '2027-03-02 13:01', '2027-03-02 16:02', 3.0, :r, true, 'TEST Arbeit')""", r=satz)
    db.commit()

    print("1) Buchen (Karfreitag 26.03.2027, Geiger + BIE2 07:30-13:00 = 5,5 h)")
    FT = {"employee_id": AZRA, "datum": "2027-03-26", "kommen": "07:30", "gehen": "13:00", "art": "Feiertag bezahlt"}
    c, d = fehler_code({**FT, "datum": "2027-03-25"})
    ok("kein Feiertag (25.03.) -> 400", c == 400 and "kein gesetzlicher Feiertag" in d, d)
    r = ck.zeit_anlegen(dict(FT), db=db, user=admin)
    te = q("SELECT * FROM time_entries WHERE id = :i", i=r["id"]).fetchone()
    ok("im Voraus gebucht, Objekt 19, Art 'Feiertag bezahlt', 5,5 h, Stundenlohn",
       te.object_id == 19 and te.service_type == "Feiertag bezahlt" and float(te.billed_hours) == 5.5 and float(te.hourly_rate) == satz
       and te.check_in.date() == date(2027, 3, 26), (te.object_id, te.service_type, te.billed_hours, te.hourly_rate))
    ok("Notiz mit Feiertagsname", "Karfreitag" in (te.notes or ""), te.notes)
    ok("kein KM", q("SELECT count(*) FROM km_daily_entries WHERE id > :m", m=MAX["km_daily_entries"]).scalar() == 0)
    ok("Audit 'feiertag_bezahlt'", q("SELECT count(*) FROM audit_log WHERE id > :m AND action = 'feiertag_bezahlt'", m=MAX["audit_log"]).scalar() == 1)
    c, d = fehler_code(dict(FT))
    ok("doppelt -> 409", c == 409, d)

    print("2) Lohnuebersicht / Lexware / Monatsabschluss Maerz 2027")
    row = next(x for x in adm.get_lohn_uebersicht(Y, M, db=db, current_user=boss) if x["employee_id"] == AZRA)
    ok("feiertag_lohn_hours 5,5 getrennt; normal 3,0; feiertag_hours (gearbeitet) 0; krank 0",
       row["feiertag_lohn_hours"] == 5.5 and row["normal_hours"] == 3.0 and row["feiertag_hours"] == 0 and row["krank_hours"] == 0, row)
    ok("feiertag_lohn_amount = 5,5 x Stundenlohn, im Gesamt", row["feiertag_lohn_amount"] == round(5.5 * satz, 2)
       and abs(row["gesamt"] - round(8.5 * satz + row["urlaub_amount"] + row["sonder_amount"] + row["carryover"], 2)) < 0.01, row["gesamt"])
    lex = [z for z in ma.lexware_zeilen(db, Y, M) if z[0] == "D0036"]
    ok("Lexware: LA 1 = 3,0; LA 15 = 5,5 'Feiertag bezahlt'; kein Feiertagszuschlag (16)",
       (1, 3.0) in [(z[2], z[3]) for z in lex] and any(z[2] == 15 and z[3] == 5.5 and z[5] == "Feiertag bezahlt" for z in lex)
       and not any(z[2] == 16 for z in lex), lex)
    ok("Lohnart 15 vorbelegt, keine fehlende Lohnart", ma.lohnarten(db)["feiertag_lohn"] == 15
       and "Feiertag bezahlt" not in ma.fehlende_lohnarten(db, Y, M))
    mx = next(x for x in ma.ma_liste(db, Y, M) if x["employee_id"] == AZRA)
    ok("Monatsabschluss: Stunden 8,5 (inkl. 5,5 Feiertag bezahlt)", mx["stunden"] == 8.5 and mx["feiertag_lohn"] == 5.5, mx)
    ok("kein 'Lohn != gebucht'", "≠ gebucht" not in " | ".join(h["text"] for h in mx["hinweise"]), mx["hinweise"])
    pk = next(p for p in ma.pruefliste(db, Y, M)["punkte"] if p["key"] == "krank")
    ok("Pruefliste: kein Krankheitstag durch Feiertag bezahlt", pk and "0 Krankheitstag" in pk["detail"], pk and pk["detail"])

    print("3) Zeitnachweis")
    g = PDFGenerator(db)
    en = g._get_time_entries(AZRA, Y, M)
    stz = g._calculate_stats(en, None)
    ok("Arbeit 3,0 h, Feiertag bezahlt 5,5 h getrennt, 0 Krankheitstage",
       stz["total_hours"] == 3.0 and stz["feiertag_lohn_hours"] == 5.5 and stz["kranktage"] == 0
       and stz["feiertag_lohn_amount"] == round(5.5 * satz, 2), stz)
    ok("Gesamt brutto = Arbeit + Urlaub + Krank + Feiertag bezahlt",
       abs(stz["gesamt_brutto"] - (stz["work_amount"] + stz["urlaub_amount"] + stz["krank_amount"] + stz["feiertag_lohn_amount"])) < 0.01)
    html = g._generate_zeitnachweis_html(db.get(Employee, AZRA), en, stz, Y, M)
    ok("HTML: Zeile 'Feiertag bezahlt' und Kopf 'Feiertag bezahlt 5,50 h'", "badge-urlaub\">Feiertag bezahlt" in html and "Feiertag bezahlt 5,50 h" in html)

    print("4) Cockpit-Zeiten / Objekt")
    liste = lambda mit: [x for x in ck.zeiten(von="2027-03-01", bis="2027-03-31", pruef=None, monat=None, mit_abwesend=mit,
                                              db=db, user=admin)["eintraege"] if x.get("employee_id") == AZRA]
    ok("Zeiten (Arbeit): keine Feiertag-Zeile", not [x for x in liste(False) if x.get("service_type") == "Feiertag bezahlt"])
    zf = [x for x in liste(True) if x.get("service_type") == "Feiertag bezahlt"]
    ok("Zeiten mit Abwesenheit: Objekt 'Feiertag bezahlt', Betrag 5,5 x Satz",
       len(zf) == 1 and zf[0]["objekt"] == "Feiertag bezahlt" and abs(zf[0]["betrag"] - round(5.5 * satz, 2)) < 0.01, zf)

    print("5) Nie automatisch")
    ok("Vorlage plant am Karfreitag nichts (auch nicht Lara/Kurd)", not pv.soll(db, date(2027, 3, 26), date(2027, 3, 26)))
    for e in (LARA, KURD):
        r2 = next((x for x in adm.get_lohn_uebersicht(Y, M, db=db, current_user=boss) if x["employee_id"] == e), None)
        ok(f"MA {e}: kein Feiertagslohn ohne Buchung", r2 is None or r2["feiertag_lohn_hours"] == 0)

    print("6) Loeschen")
    ck.zeit_loeschen(r["id"], db=db, user=admin)
    ok("Buchung weg", not q("SELECT 1 FROM time_entries WHERE id = :i", i=r["id"]).fetchone())
    row = next(x for x in adm.get_lohn_uebersicht(Y, M, db=db, current_user=boss) if x["employee_id"] == AZRA)
    ok("Lohn danach ohne Feiertag bezahlt", row["feiertag_lohn_hours"] == 0 and row["normal_hours"] == 3.0)
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    q("DELETE FROM km_daily_entries WHERE id > :m", m=MAX["km_daily_entries"])
    q("DELETE FROM time_entries WHERE id > :m", m=MAX["time_entries"])
    q("DELETE FROM schedules WHERE id > :m", m=MAX["schedules"])
    q("DELETE FROM audit_log WHERE id > :m", m=MAX["audit_log"])
    db.commit()
    ok("aufgeraeumt", all(q(f"SELECT count(*) FROM {t} WHERE id > :m", m=v).scalar() == 0 for t, v in MAX.items()))
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

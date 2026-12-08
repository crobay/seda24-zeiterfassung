"""NUR DEV (dev_cockpit, Versand aus), Drazen 08.12.2026 12:22: Lohnfortzahlung Krank als Lohnart 7.

Krankmeldung (AU) fuer Azra D0036 im Maerz 2027 (freie Testtage):
  - bezahlt werden NUR die geplanten Schichten im AU-Zeitraum (Planstunden), keine "typischen" Tage dazu,
    auch eine Schicht, die vorher per "Krank melden" (mit Vertretung Rosi) auf krank gesetzt wurde,
  - Buchung am Objekt "Krank" (19), Art "Krank", kein KM, Schicht verknuepft,
  - Lohnuebersicht: krank_hours/krank_amount getrennt, nicht in normal_hours; Lexware-Zeile Lohnart 7;
    Monatsabschluss: Stunden inkl. Krank, kein "Lohn != gebucht", keine "geplant, nicht gebucht"; Pruefliste nennt Lohnfortzahlung,
  - Zeitnachweis: Krank-Zeile mit Stunden/Betrag, Lohnfortzahlung getrennt, Gesamt = Arbeit + Urlaub + Krank,
  - Cockpit-Zeiten: Buchungsart krank mit Betrag; Objekt Bie2 zeigt keine Krank-Stunden,
  - Stornieren: Krank-Buchungen weg, Schicht zurueck auf normal, vorher schon kranke Schicht bleibt krank.
Raeumt alles wieder auf. Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/krank_lohnart7_test.py"""
import os, sys
from datetime import date, datetime, time
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
assert not os.getenv("TELEGRAM_BOT_TOKEN"), "DEV ohne Bot-Token erwartet"
from types import SimpleNamespace
from app.models.models import User, SickNote, Employee
from app.api.v1.endpoints import admin as adm
from app.api.v1.endpoints import cockpit as ck
from app.services import monatsabschluss as ma
from app.core.pdf_generator import PDFGenerator

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

AZRA, ROSI, BIE2, GEIGER, KRANK = 29, 4, 20, 15, 19
Y, M = 2027, 3
db = SessionLocal()
q = lambda _sql, **p: db.execute(text(_sql), p)
boss = SimpleNamespace(role=SimpleNamespace(value="admin"))
admin = db.query(User).filter(User.id == 1).first()
assert not q("SELECT count(*) FROM schedules WHERE employee_id IN (4, 29) AND date BETWEEN '2027-03-01' AND '2027-03-31'").scalar(), "Maerz 2027 nicht frei"
MAX = {t: q(f"SELECT coalesce(max(id), 0) FROM {t}").scalar() for t in ("schedules", "time_entries", "sick_notes", "km_daily_entries")}
satz = float(q("SELECT hourly_rate FROM employees WHERE id = 29").scalar())

def schicht(e, o, d, b, en, h):
    return q("""INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status, is_driver)
                VALUES (:e, :o, :d, :w, :b, :en, :h, 'normal', true) RETURNING id""",
             e=e, o=o, d=d, w=d.weekday(), b=b, en=en, h=h).scalar()

try:
    # AU Mo 08.03. - Fr 12.03.2027; geplant: Mi 10.03. Geiger 3 h, Do 11.03. Bie2 13-16 (vorher per "Krank melden" + Rosi);
    # Sa 13.03. ausserhalb der AU; Azra hat Schichten an Di/Mi/Fr-Wochentagen in der Vergangenheit (alte Logik haette Tage dazugerechnet)
    s_mi = schicht(AZRA, GEIGER, date(2027, 3, 10), "07:30", "10:30", 3.0)
    s_do = schicht(AZRA, BIE2, date(2027, 3, 11), "13:00", "16:00", 3.0)
    s_sa = schicht(AZRA, GEIGER, date(2027, 3, 13), "07:30", "10:30", 3.0)
    s_alt = schicht(AZRA, BIE2, date(2027, 3, 2), "13:00", "16:00", 3.0)     # Di vor der AU, normal gearbeitet
    q("""INSERT INTO time_entries (employee_id, object_id, check_in, check_out, billed_hours, hourly_rate, is_manual_entry, notes, schedule_id)
         VALUES (29, 20, '2027-03-02 13:01', '2027-03-02 16:02', 3.0, :r, true, 'TEST Arbeit', :s)""", r=satz, s=s_alt)
    db.commit()
    adm.mark_employee_sick(AZRA, {"date": "2027-03-11", "replacement_employee_id": ROSI}, db=db, admin=admin)
    vert = q("SELECT id, status, replacement_for FROM schedules WHERE employee_id = 4 AND date = '2027-03-11' AND object_id = 20").fetchone()
    ok("Krank melden Do: Azra krank, Rosi Vertretung", vert and vert.status == "vertretung" and vert.replacement_for == AZRA
       and q("SELECT status FROM schedules WHERE id = :i", i=s_do).scalar() == "krank")

    print("1) Krankmeldung 08.03.-12.03.: nur geplante Schichten bezahlen")
    r = adm.create_sick_note({"employee_id": AZRA, "start_date": "2027-03-08", "end_date": "2027-03-12", "notes": "TEST"}, db=db, admin=admin)
    nid = r["id"]
    kr = q("SELECT * FROM time_entries WHERE id > :m AND employee_id = 29 AND service_type = 'Krank' ORDER BY check_in", m=MAX["time_entries"]).fetchall()
    ok("genau 2 Krank-Buchungen (Mi + Do), keine typischen Tage dazu", [t.check_in.date().day for t in kr] == [10, 11], [t.check_in for t in kr])
    ok("Objekt 'Krank' (19), Art Krank, Planstunden 3,0, Stundenlohn, Schicht verknuepft",
       all(t.object_id == KRANK and float(t.billed_hours) == 3.0 and float(t.hourly_rate) == satz for t in kr)
       and {t.schedule_id for t in kr} == {s_mi, s_do})
    ok("Kommen/Gehen = Planzeit", [(t.check_in.time(), t.check_out.time()) for t in kr] == [(time(7, 30), time(10, 30)), (time(13), time(16))])
    ok("kein KM", q("SELECT count(*) FROM km_daily_entries WHERE id > :m", m=MAX["km_daily_entries"]).scalar() == 0)
    st = dict(q("SELECT id, status FROM schedules WHERE id IN (:a, :b, :c)", a=s_mi, b=s_do, c=s_sa).fetchall())
    ok("Schichten Mi/Do krank, Sa (ausserhalb AU) normal", st == {s_mi: "krank", s_do: "krank", s_sa: "normal"}, st)
    adm._process_sick_days(db, db.get(SickNote, nid), 1)
    db.commit()
    ok("zweiter Lauf bucht nicht doppelt", q("SELECT count(*) FROM time_entries WHERE id > :m AND service_type = 'Krank'", m=MAX["time_entries"]).scalar() == 2)

    print("2) Lohnuebersicht / Lexware / Monatsabschluss Maerz 2027")
    row = next(x for x in adm.get_lohn_uebersicht(Y, M, db=db, current_user=boss) if x["employee_id"] == AZRA)
    ok("krank_hours 6,0 getrennt, normal_hours nur Arbeit 3,0", row["krank_hours"] == 6.0 and row["normal_hours"] == 3.0, row)
    ok("krank_amount = 6 x Stundenlohn, im Gesamt enthalten", row["krank_amount"] == round(6 * satz, 2)
       and abs(row["gesamt"] - round(9 * satz + row["urlaub_amount"] + row["sonder_amount"] + row["carryover"], 2)) < 0.01, row["gesamt"])
    lex = [z for z in ma.lexware_zeilen(db, Y, M) if z[0] == "D0036"]
    ok("Lexware: Lohnart 1 = 3,0 Std, Lohnart 7 = 6,0 Std 'Lohnfortzahlung Krank'",
       (1, 3.0) in [(z[2], z[3]) for z in lex] and any(z[2] == 7 and z[3] == 6.0 and z[5] == "Lohnfortzahlung Krank" for z in lex), lex)
    ok("Lohnart 7 ohne Eintrag in den Einstellungen vorbelegt, keine fehlende Lohnart", ma.lohnarten(db)["krank"] == 7
       and "Lohnfortzahlung Krank" not in ma.fehlende_lohnarten(db, Y, M))
    zeilen = [z for z in ma.lexware_zeilen(db, Y, M)]
    txt = "\r\n".join(f"{Y};{M};{p};{nr};{ma._num(w)};" for p, _n, nr, w, s, _b in zeilen if p == "D0036")
    ok("Lexware-Datei-Zeile '2027;3;D0036;7;6,00;'", "2027;3;D0036;7;6,00;" in txt, txt)
    mx = next(x for x in ma.ma_liste(db, Y, M) if x["employee_id"] == AZRA)
    ok("Monatsabschluss: Stunden 9,0 (inkl. Krank 6,0), krank 6,0", mx["stunden"] == 9.0 and mx["krank"] == 6.0, mx)
    tx = " | ".join(h["text"] for h in mx["hinweise"])
    ok("kein 'Lohn != gebucht', keine 'geplant, nicht gebucht' fuer Mi/Do", "≠ gebucht" not in tx and "10.03." not in tx and "11.03." not in tx, tx)
    pk = next(p for p in ma.pruefliste(db, Y, M)["punkte"] if p["key"] == "krank")
    ok("Pruefliste nennt Lohnfortzahlung", pk and "6,00 Std. Lohnfortzahlung" in pk["detail"], pk and pk["detail"])

    print("3) Zeitnachweis")
    g = PDFGenerator(db)
    en = g._get_time_entries(AZRA, Y, M)
    stz = g._calculate_stats(en, None)
    ok("Zeitnachweis: Arbeit 3,0 h, Lohnfortzahlung 6,0 h getrennt, 2 Krankheitstage",
       stz["total_hours"] == 3.0 and stz["krank_hours"] == 6.0 and stz["kranktage"] == 2 and stz["krank_amount"] == round(6 * satz, 2), stz)
    ok("Gesamt brutto = Arbeit + Urlaub + Krank", abs(stz["gesamt_brutto"] - (stz["work_amount"] + stz["urlaub_amount"] + stz["krank_amount"])) < 0.01)
    html = g._generate_zeitnachweis_html(db.get(Employee, AZRA), en, stz, Y, M)
    ok("Zeitnachweis-HTML: Zeilen 'Krank – Lohnfortzahlung' und Kopf 'Lohnfortzahlung 6,00 h'",
       html.count("Krank – Lohnfortzahlung") == 2 and "Lohnfortzahlung 6,00 h" in html)

    print("4) Cockpit: Zeiten / Objekt")
    liste = lambda mit: [x for x in ck.zeiten(von="2027-03-01", bis="2027-03-31", pruef=None, monat=None, mit_abwesend=mit,
                                              db=db, user=admin)["eintraege"] if x.get("employee_id") == AZRA]
    ok("Zeiten (Arbeit): keine Krank-Zeilen", not [x for x in liste(False) if x["buchungsart"] == "krank"])
    zk = [x for x in liste(True) if x.get("buchungsart") == "krank"]
    ok("Zeiten: 2 Zeilen Buchungsart krank, Betrag je 3 x Satz, Objekt 'Krank'",
       len(zk) == 2 and all(abs(x["betrag"] - round(3 * satz, 2)) < 0.01 and x["objekt"] == "Krank" for x in zk), [(x["objekt"], x["betrag"]) for x in zk])
    bie2 = q("""SELECT coalesce(sum(billed_hours), 0) FROM time_entries WHERE object_id = 20 AND employee_id = 29
                AND check_in::date BETWEEN '2027-03-01' AND '2027-03-31'""").scalar()
    ok("Bie2 im Maerz nur die Arbeit vom 02.03. (3,0 h), keine Krank-Stunden am Objekt", float(bie2) == 3.0, bie2)

    print("5) Stornieren")
    note = db.get(SickNote, nid)
    adm._revert_sick_note(db, note); db.commit()
    ok("Krank-Buchungen entfernt", q("SELECT count(*) FROM time_entries WHERE id > :m AND service_type = 'Krank'", m=MAX["time_entries"]).scalar() == 0)
    st = dict(q("SELECT id, status FROM schedules WHERE id IN (:a, :b)", a=s_mi, b=s_do).fetchall())
    ok("Mi zurueck auf normal, Do (vorher schon krank, Rosi vertritt) bleibt krank", st == {s_mi: "normal", s_do: "krank"}, st)
    row = next(x for x in adm.get_lohn_uebersicht(Y, M, db=db, current_user=boss) if x["employee_id"] == AZRA)
    ok("Lohn danach ohne Krank", row["krank_hours"] == 0 and row["normal_hours"] == 3.0)
except Exception:
    import traceback; traceback.print_exc(); fehler += 1
finally:
    db.rollback()
    q("DELETE FROM km_daily_entries WHERE id > :m", m=MAX["km_daily_entries"])
    q("DELETE FROM time_entries WHERE id > :m", m=MAX["time_entries"])
    q("DELETE FROM sick_notes WHERE id > :m", m=MAX["sick_notes"])
    q("DELETE FROM schedules WHERE id > :m", m=MAX["schedules"])
    q("DELETE FROM audit_log WHERE action IN ('mark_sick', 'sick_note_created') AND details LIKE '%2027-03%'")
    db.commit()
    ok("aufgeraeumt", all(q(f"SELECT count(*) FROM {t} WHERE id > :m", m=v).scalar() == 0 for t, v in MAX.items()))
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

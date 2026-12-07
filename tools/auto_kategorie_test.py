"""NUR DEV-Datenbank (dev_cockpit), Drazen 07.12.2026 08:38/08:40: automatische Buchung je Objekt-Zuordnung.
Prueft beide Wege (Cron-Skript scripts/auto_booking_category_a.py und App-Scheduler auto_book_category_a):
  - Zuordnung A bucht auch bei Grundeinstellung B (Azra D0036 Geiger, Zuordnung 5), Zuordnung C nie (Azra Bie2),
  - Grundeinstellung A bucht weiter alle Nicht-C-Objekte (Ruzica D0002 Bie2 = A, Geiger = B), B-MA nichts (Helene),
  - vor der Umstellung (Zuordnung 5 = B) wird Azra Geiger NICHT gebucht,
  - Kommen/Gehen = Planzeit +-1..2 Min (nie glatt), gebuchte Stunden = volle Planstunden, KM wie bisher,
  - keine "Warst du da?"-Abfrage fuer die A-Zuordnung (Push/Telegram im Test abgeklemmt, es wird nichts gesendet).
Legt heute kurze Testschichten an und raeumt alles wieder auf (Schichten, Buchungen, KM, Zuordnung 5 zurueck).
Aufruf: DATABASE_URL=<dev_cockpit> PYTHONPATH=<checkout>/backend python tools/auto_kategorie_test.py <checkout>/backend"""
import importlib.util, os, sys
from collections import Counter
from datetime import date, datetime, time, timedelta

BACKEND = sys.argv[1]
sys.path.insert(0, BACKEND)
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
from app.services import auto_kategorie as ak
from app.services import scheduler as sch
from app.services import push_service

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

db = SessionLocal()
q = lambda s, **p: db.execute(text(s), p)
AZRA, ROSI, HEL = 29, 4, 33
GEIGER, BIE2, LEIBLE = 15, 20, 11
heute = date.today()
jetzt = datetime.now()
assert jetzt.hour >= 4, "Test braucht beendete Nachtschichten (ab 04:00 starten)"
TEST = [  # (employee, object, beginn, ende, planstunden, erwartet gebucht nach Umstellung)
    (AZRA, GEIGER, "01:00", "02:00", 1.0, True),
    (AZRA, BIE2, "02:00", "03:00", 1.0, False),
    (ROSI, BIE2, "01:00", "02:30", 1.5, True),
    (ROSI, GEIGER, "02:30", "03:15", 0.75, True),
    (HEL, LEIBLE, "01:00", "02:00", 1.0, False),
]
vorher = {(e, o): q("SELECT count(*) FROM time_entries WHERE employee_id=:e AND object_id=:o AND check_in::date=:d", e=e, o=o, d=heute).scalar()
          for e, o, *_ in TEST}
assert not any(vorher.values()), f"heute schon Buchungen in dev_cockpit: {vorher}"
kat5 = q("SELECT tracking_category FROM employee_object_assignments WHERE id = 5").scalar()
MAX_S = q("SELECT coalesce(max(id),0) FROM schedules").scalar()
MAX_T = q("SELECT coalesce(max(id),0) FROM time_entries").scalar()
MAX_P = q("SELECT coalesce(max(id),0) FROM push_notifications").scalar()

def buchungen():
    return {(r.employee_id, r.object_id): r for r in q(
        """SELECT t.*, (SELECT count(*) FROM km_daily_entries k WHERE k.time_entry_id = t.id) AS km FROM time_entries t
           WHERE t.id > :m AND t.check_in::date = :d""", m=MAX_T, d=heute)}

def aufraeumen_buchungen():
    q("DELETE FROM km_daily_entries WHERE time_entry_id > :m", m=MAX_T)
    q("DELETE FROM km_daily_entries WHERE employee_id IN (4, 29, 33) AND date = :d AND time_entry_id IS NULL", d=heute)
    q("DELETE FROM time_entries WHERE id > :m", m=MAX_T)
    db.commit()

spec = importlib.util.spec_from_file_location("cron_auto", os.path.join(BACKEND, "scripts/auto_booking_category_a.py"))
cron = importlib.util.module_from_spec(spec); spec.loader.exec_module(cron)
WEGE = [("Cron-Skript", lambda: cron.auto_book_category_a()), ("App-Scheduler", lambda: sch.auto_book_category_a())]

try:
    print("1) Regel")
    tab = {("A", None): True, ("A", "A"): True, ("A", "B"): True, ("A", "C"): False,
           ("B", "A"): True, ("B", "B"): False, ("B", "C"): False, ("C", "A"): True, ("C", None): False, ("B", None): False}
    ok("ist_automatisch: A ausser Zuordnung C; Zuordnung A immer", all(ak.ist_automatisch(m, z) == e for (m, z), e in tab.items()))
    mins = Counter(x for _ in range(4000) for x in ak.minuten())
    ok("Zufall nur -2/-1/+1/+2 Min (nie glatt), alle vorkommend", set(mins) == {-2, -1, 1, 2}, dict(mins))

    for e, o, b, en, ph, _ in TEST:
        q("""INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status)
             VALUES (:e, :o, :d, :w, :b, :en, :ph, 'normal')""", e=e, o=o, d=heute, w=heute.isoweekday(), b=b, en=en, ph=ph)
    db.commit()

    print("2) Vorher (Zuordnung 5 = B): nur Ruzica wie bisher")
    q("UPDATE employee_object_assignments SET tracking_category = 'B' WHERE id = 5"); db.commit()
    for name, lauf in WEGE:
        lauf(); db.expire_all()
        g = set(buchungen())
        ok(f"{name}: gebucht = Ruzica Bie2 + Geiger, Azra/Helene nicht", g == {(ROSI, BIE2), (ROSI, GEIGER)}, sorted(g))
        aufraeumen_buchungen()

    print("3) Nachher (Zuordnung 5 = A)")
    q("UPDATE employee_object_assignments SET tracking_category = 'A' WHERE id = 5"); db.commit()
    for name, lauf in WEGE:
        lauf(); lauf(); db.expire_all()   # zweimal: keine Doppelbuchung
        g = buchungen()
        soll = {(e, o) for e, o, *_, x in TEST if x}
        ok(f"{name}: gebucht = Azra Geiger + Ruzica Bie2/Geiger", set(g) == soll, sorted(g))
        ok(f"{name}: Azra Bie2 (C, Tablet) nicht gebucht", (AZRA, BIE2) not in g)
        ok(f"{name}: Helene (B) nicht gebucht", (HEL, LEIBLE) not in g)
        ok(f"{name}: je Schicht genau eine Buchung (zweiter Lauf bucht nicht doppelt)",
           q("SELECT count(*) FROM time_entries WHERE id > :m", m=MAX_T).scalar() == len(soll))
        for e, o, b, en, ph, x in TEST:
            if not x or (e, o) not in g:
                continue
            t = g[(e, o)]
            dk = (t.check_in - datetime.combine(heute, time.fromisoformat(b))).total_seconds() / 60
            dg = (t.check_out - datetime.combine(heute, time.fromisoformat(en))).total_seconds() / 60
            ok(f"{name}: {e}/{o} Kommen {t.check_in:%H:%M}, Gehen {t.check_out:%H:%M} = Plan +-1..2 Min, nie glatt",
               1 <= abs(round(dk)) <= 2 and 1 <= abs(round(dg)) <= 2 and t.check_in.minute != int(b[3:]) and t.check_out.minute != int(en[3:]),
               f"{dk:+.1f}/{dg:+.1f}")
            ok(f"{name}: {e}/{o} gebuchte Stunden = Planstunden {ph}", abs(float(t.billed_hours) - ph) < 1e-6, t.billed_hours)
        if name == "Cron-Skript":
            ok("Cron-Skript: Azra Geiger mit KM-Eintrag (wie bisher bei km_distances)", g[(AZRA, GEIGER)].km == 1)
        aufraeumen_buchungen()

    print("4) Keine 'Warst du da?'-Abfrage fuer A-Zuordnung (Push/Telegram abgeklemmt)")
    gesendet = []
    push_service.send_shift_confirmation = lambda _db, eid, sid: gesendet.append((eid, sid)) or None
    q("DELETE FROM schedules WHERE id > :m", m=MAX_S)
    ende = (jetzt - timedelta(minutes=10)).replace(second=0, microsecond=0)
    for e, o in ((AZRA, GEIGER), (HEL, LEIBLE)):
        q("""INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status)
             VALUES (:e, :o, :d, :w, :b, :en, 0.5, 'normal')""", e=e, o=o, d=heute, w=heute.isoweekday(),
          b=(ende - timedelta(minutes=30)).time(), en=ende.time())
    db.commit()
    sch.check_shift_endings()
    wer = {eid for eid, _ in gesendet}
    ok("Azra Geiger (A): keine Abfrage", AZRA not in wer, gesendet)
    ok("Helene Leible (B): Abfrage wie bisher", HEL in wer, gesendet)
    ok("nichts in push_notifications geschrieben", q("SELECT count(*) FROM push_notifications WHERE id > :m", m=MAX_P).scalar() == 0)
finally:
    db.rollback()
    aufraeumen_buchungen()
    q("DELETE FROM schedules WHERE id > :m", m=MAX_S)
    q("UPDATE employee_object_assignments SET tracking_category = :k WHERE id = 5", k=kat5)
    db.commit()
    ok("aufgeraeumt (Schichten, Buchungen, KM, Zuordnung 5 wieder wie vorher)",
       q("SELECT (SELECT count(*) FROM schedules WHERE id > :ms) + (SELECT count(*) FROM time_entries WHERE id > :mt)", ms=MAX_S, mt=MAX_T).scalar() == 0
       and q("SELECT tracking_category FROM employee_object_assignments WHERE id = 5").scalar() == kat5)
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

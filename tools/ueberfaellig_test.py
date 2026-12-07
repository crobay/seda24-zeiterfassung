"""NUR DEV (dev_cockpit, Versand aus), Drazen 07.12.2026 09:46: "Ueberfaellig"-Pruefung nimmt die Schicht am selben Tag
fuer DASSELBE Objekt wie der offene Eintrag (mehrere: die, in deren Zeit das Kommen faellt; keine: Kommen + 8 h).

Teil 1 - die 11 LIVE-Meldungen seit Oktober nachgestellt (Schichten/Uhrzeiten wie damals, auf freien Testtagen im Maerz 2027,
  weil Okt/Nov per Monatssperre geschlossen sind; in einer Transaktion, Rollback):
  - Azra 21.11. / 05.12. (Geiger bis 10:30 statt Bie2 bis 13:00): duerfen NICHT mehr kommen,
  - Helene 19.10. / 21.10. / 23.10. / 12.11. (Kommen NACH Schichtende am selben Objekt = Fehlstempel): kommen weiter,
  - 5 echte (Gehen vergessen): kommen weiter.
Teil 2 - echter Lauf von check_overdue_entries() mit heutigen Testschichten (Telegram abgeklemmt, raeumt auf).
Aufruf (aus backend/, DEV-.env): venv/bin/python ../tools/ueberfaellig_test.py"""
import os, sys
from datetime import date, datetime, time, timedelta
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal, engine
assert engine.url.database == "dev_cockpit", "nur gegen dev_cockpit"
assert not os.getenv("TELEGRAM_BOT_TOKEN"), "DEV ohne Bot-Token erwartet"
from app.services import scheduler as sch

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

HEL, ROSI, LARA, AZRA = 33, 4, 34, 29
BIE2, GEIGER = 20, 15
D = lambda s: datetime.strptime(s, "%Y-%m-%d %H:%M")
# (Name, MA, Objekt des Eintrags, Kommen, offen bis (Meldung bzw. echtes Gehen), Schichten [(Objekt, Beginn, Ende)], Meldung erwartet)
FAELLE = [
    ("15.10. Helene (Gehen vergessen)", HEL, BIE2, "2026-10-15 12:59", "2026-10-15 17:40", [(BIE2, "13:00", "16:30")], True),
    ("19.10. Helene (Kommen 21:58 nach Schicht)", HEL, BIE2, "2026-10-19 21:58", "2026-10-19 22:09", [(BIE2, "12:55", "16:25")], True),
    ("21.10. Helene (Kommen 16:35 nach Schicht)", HEL, BIE2, "2026-10-21 16:35", "2026-10-21 17:26", [(BIE2, "12:55", "16:25")], True),
    ("22.10. Ruzica (Gehen vergessen)", ROSI, BIE2, "2026-10-22 12:42", "2026-10-22 17:41", [(BIE2, "12:55", "16:30")], True),
    ("23.10. Helene (Kommen 18:30 nach Schicht)", HEL, BIE2, "2026-10-23 18:30", "2026-10-23 18:37", [(BIE2, "12:55", "16:25")], True),
    ("05.11. Helene (Gehen vergessen)", HEL, BIE2, "2026-11-05 12:55", "2026-11-05 17:30", [(BIE2, "12:55", "16:25")], True),
    ("10.11. Helene (Gehen vergessen)", HEL, BIE2, "2026-11-10 12:55", "2026-11-10 17:28", [(BIE2, "12:55", "16:25")], True),
    ("12.11. Helene (Kommen 16:47 nach Schicht)", HEL, BIE2, "2026-11-12 16:47", "2026-11-12 17:26", [(BIE2, "12:55", "16:25")], True),
    ("17.11. Lara (Gehen vergessen)", LARA, BIE2, "2026-11-17 12:30", "2026-11-17 17:07", [(BIE2, "12:30", "15:55")], True),
    ("21.11. Azra (Bie2, Gehen 13:20)", AZRA, BIE2, "2026-11-21 10:47", "2026-11-21 13:20", [(GEIGER, "07:30", "10:30"), (BIE2, "10:30", "13:00")], False),
    ("05.12. Azra (Bie2, Gehen 12:58)", AZRA, BIE2, "2026-12-05 10:30", "2026-12-05 12:58", [(GEIGER, "07:30", "10:30"), (BIE2, "10:30", "13:00")], False),
]

db = SessionLocal()
q = lambda s, **p: db.execute(text(s), p)

def alt_ende(eid, kommen):
    """bisherige Regel: irgendeine Schicht des Tages (erste gefundene)"""
    r = q("SELECT end_time, start_time FROM schedules WHERE employee_id=:e AND date=:d AND end_time IS NOT NULL ORDER BY id LIMIT 1",
          e=eid, d=kommen.date()).first()
    return datetime.combine(kommen.date(), r.end_time) if r else kommen + timedelta(hours=8)

try:
    print("1) Die 11 Meldungen seit Oktober (Transaktion, Rollback)")
    alt_n = neu_n = 0
    for i, (name, eid, obj, kommen, offen_bis, schichten, erwartet) in enumerate(FAELLE):
        # gleiche Uhrzeiten auf freien Testtag (Okt/Nov sind per Monatssperre geschlossen)
        tag = date(2027, 3, 1) + timedelta(days=i)
        k, bis = (datetime.combine(tag, D(x).time()) for x in (kommen, offen_bis))
        q("DELETE FROM schedules WHERE employee_id=:e AND date=:d", e=eid, d=k.date())
        for o, b, en in schichten:
            q("""INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status)
                 VALUES (:e, :o, :d, :w, :b, :en, 1, 'normal')""", e=eid, o=o, d=k.date(), w=k.isoweekday(), b=b, en=en)
        db.flush()
        neu = sch.get_scheduled_end_for_entry(eid, k, db, obj)
        alt = alt_ende(eid, k)
        m_alt = (bis - alt) >= timedelta(minutes=60)
        m_neu = (bis - neu) >= timedelta(minutes=60)
        alt_n += m_alt; neu_n += m_neu
        ok(f"{name}: Meldung {'ja' if erwartet else 'nein'}", m_neu == erwartet,
           f"Schichtende bisher {alt:%H:%M} (Meldung {'ja' if m_alt else 'nein'}), neu {neu:%H:%M}")
    ok("bisher 11 Meldungen, neu 9 (nur die 2 Azra-Faelle fallen weg)", alt_n == 11 and neu_n == 9, f"{alt_n} -> {neu_n}")
    db.rollback()

    print("2) Sonderfaelle")
    t = datetime.combine(date(2026, 12, 9), time(12, 0))
    ok("Eintrag ohne Objekt -> Kommen + 8 h", sch.get_scheduled_end_for_entry(HEL, t, db, None) == t + timedelta(hours=8))
    q("DELETE FROM schedules WHERE employee_id=:e AND date=:d", e=HEL, d=t.date())
    ok("keine Schicht fuer dieses Objekt -> Kommen + 8 h", sch.get_scheduled_end_for_entry(HEL, t, db, GEIGER) == t + timedelta(hours=8))
    for b, en in (("06:00", "08:00"), ("12:55", "16:25"), ("18:00", "20:00")):
        q("""INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status)
             VALUES (:e, 20, :d, 3, :b, :en, 1, 'normal')""", e=HEL, d=t.date(), b=b, en=en)
    db.flush()
    f = lambda hm: sch.get_scheduled_end_for_entry(HEL, datetime.combine(t.date(), time.fromisoformat(hm)), db, BIE2).strftime("%H:%M")
    ok("mehrere Schichten: Kommen 13:10 -> Schicht 12:55-16:25", f("13:10") == "16:25", f("13:10"))
    ok("mehrere Schichten: Kommen 12:49 (vor Beginn) -> naechste Schicht 16:25", f("12:49") == "16:25", f("12:49"))
    ok("mehrere Schichten: Kommen 18:30 -> Schicht 18:00-20:00", f("18:30") == "20:00", f("18:30"))
    ok("nach allen Schichten: Kommen 21:00 -> letzte Schicht 20:00", f("21:00") == "20:00", f("21:00"))
    db.rollback()

    print("3) Echter Lauf check_overdue_entries() (heute, Telegram abgeklemmt)")
    import app.services.telegram_bot as tb
    gesendet = []
    tb.notify_admin = lambda text_, *a, **k: gesendet.append(text_)
    tb.send_message_sync = lambda *a, **k: gesendet.append("MA")
    sch.finalize_due_vacation_rates = lambda *a, **k: None   # Haken im Job: im Test nicht ausfuehren
    sch.run_due_catchup_jobs = lambda *a, **k: None
    jetzt = datetime.now().replace(second=0, microsecond=0)
    heute = jetzt.date()
    MAX_S = q("SELECT coalesce(max(id),0) FROM schedules").scalar()
    MAX_T = q("SELECT coalesce(max(id),0) FROM time_entries").scalar()
    MAX_P = q("SELECT coalesce(max(id),0) FROM push_notifications").scalar()
    ok("Testtag frei (keine offenen Eintraege Azra/Helene)", q("SELECT count(*) FROM time_entries WHERE employee_id IN (29,33) AND check_out IS NULL").scalar() == 0)
    hm = lambda d: d.strftime("%H:%M")
    # Azra: Geiger endete vor 90 Min, Bie2 laeuft noch 60 Min, offen in Bie2 -> keine Meldung
    # Helene: Bie2 endete vor 70 Min, noch offen -> Meldung
    for e, o, b, en in ((AZRA, GEIGER, jetzt - timedelta(minutes=150), jetzt - timedelta(minutes=90)),
                        (AZRA, BIE2, jetzt - timedelta(minutes=90), jetzt + timedelta(minutes=60)),
                        (HEL, BIE2, jetzt - timedelta(minutes=200), jetzt - timedelta(minutes=70))):
        q("""INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status)
             VALUES (:e, :o, :d, :w, :b, :en, 1, 'normal')""", e=e, o=o, d=heute, w=heute.isoweekday(), b=hm(b), en=hm(en))
    for e, k in ((AZRA, jetzt - timedelta(minutes=85)), (HEL, jetzt - timedelta(minutes=200))):
        q("""INSERT INTO time_entries (employee_id, object_id, check_in, is_manual_entry, overdue_notified, notes)
             VALUES (:e, 20, :k, false, false, 'TEST ueberfaellig')""", e=e, k=k)
    db.commit()
    if jetzt.hour >= 4:   # Testschichten muessen am selben Tag liegen
        sch.check_overdue_entries()
        p = {r.employee_id: r for r in q("SELECT employee_id, notification_type, body FROM push_notifications WHERE id > :m AND notification_type='overdue_admin'", m=MAX_P)}
        ok("Azra (offen in Bie2, Bie2 laeuft noch): keine Meldung", AZRA not in p, list(p))
        ok("Helene (Bie2 seit 70 Min vorbei, offen): Meldung", HEL in p and hm(jetzt - timedelta(minutes=70)) in p[HEL].body, p.get(HEL) and p[HEL].body)
        ok("nichts wirklich gesendet (Telegram abgeklemmt, kein Bot-Token)", all(isinstance(x, str) for x in gesendet))
except Exception as x:
    import traceback; traceback.print_exc()
    ok("Ablauf", False, x)
finally:
    db.rollback()
    if "MAX_T" in globals():
        q("DELETE FROM push_notifications WHERE id > :m", m=MAX_P)
        q("DELETE FROM time_entries WHERE id > :m AND notes = 'TEST ueberfaellig'", m=MAX_T)
        q("DELETE FROM schedules WHERE id > :m", m=MAX_S)
        db.commit()
        ok("aufgeraeumt", q("SELECT (SELECT count(*) FROM schedules WHERE id > :ms) + (SELECT count(*) FROM time_entries WHERE id > :mt) + (SELECT count(*) FROM push_notifications WHERE id > :mp)",
                            ms=MAX_S, mt=MAX_T, mp=MAX_P).scalar() == 0)
    print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
    sys.exit(1 if fehler else 0)

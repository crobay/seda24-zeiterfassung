"""Einmalig (Drazen 11.12.2026 18:36): Urlaubssatz der Konten 2027 = Richtwert nach § 11 BUrlG statt Platzhalter 15,50.

Richtwert = Verdienst je Arbeitstag im Schnitt der letzten 13 Wochen bis heute (_calc_vacation_rate, Krank/Feiertag
bezahlt wie bisher drin). Ohne Arbeitstage in den 13 Wochen: leer (NULL, Anzeige "–").
Aendert NUR vacation_entitlements.vacation_rate fuer das Jahr 2027 - keine Buchungen, keine festgelegten Saetze.
Audit je Konto. Aufruf (aus backend/, .env geladen): venv/bin/python ../tools/urlaubssatz_richtwert_2027.py [--ausfuehren]
Ohne --ausfuehren nur Anzeige."""
import os, sys
sys.path.insert(0, os.getcwd())
from sqlalchemy import text
from app.db.database import SessionLocal, engine
from app.api.v1.endpoints.vacation import _calc_vacation_rate
from app.services.booking_service import log_audit

JAHR = 2027
los = "--ausfuehren" in sys.argv
db = SessionLocal()
try:
    print(f"DB {engine.url.database}, {'AUSFUEHREN' if los else 'nur Anzeige'}")
    konten = db.execute(text("""SELECT v.id, v.employee_id, v.vacation_rate, e.personal_nr, e.first_name, e.last_name
                                  FROM vacation_entitlements v JOIN employees e ON e.id = v.employee_id
                                 WHERE v.year = :j ORDER BY e.personal_nr"""), {"j": JAHR}).fetchall()
    for k in konten:
        c = _calc_vacation_rate(db, k.employee_id)
        neu = c["vacation_rate"] if c["worked_days"] else None
        alt = None if k.vacation_rate is None else round(float(k.vacation_rate), 2)
        print(f"  {k.personal_nr} {k.first_name:<10} {alt!s:>7} -> {neu!s:>7} EUR/Tag "
              f"({c['worked_days']} Arbeitstage, {c['total_earnings']:.2f} EUR, {c['period_start']} bis {c['period_end']})")
        if los and alt != neu:
            db.execute(text("UPDATE vacation_entitlements SET vacation_rate = :r, updated_at = now() WHERE id = :i"), {"r": neu, "i": k.id})
            log_audit(db, 1, k.employee_id, 'vacation_rate_richtwert', 'vacation_entitlement', k.id,
                      old_value=str(alt), new_value=str(neu),
                      details=f"Konto {JAHR}: Urlaubssatz Richtwert nach § 11 BUrlG (13 Wochen bis {c['period_end']}, "
                              f"{c['worked_days']} Arbeitstage) statt Platzhalter {alt} (Drazen 11.12.2026 18:36)")
    if los:
        db.commit(); print("gespeichert")
finally:
    db.rollback()

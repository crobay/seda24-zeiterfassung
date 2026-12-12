"""Einmalig (Drazen 12.12.2026 12:07): schulpflichtige Kinder = ja bei Jana D0022 und Azra D0036, alle anderen bleiben nein.
Setzt nur employees.schulpflichtige_kinder, Audit je Aenderung. Zweiter Lauf aendert nichts.
Aufruf (aus backend/, .env geladen): venv/bin/python ../tools/kinder_vorbelegen.py [--ausfuehren]"""
import os, sys
sys.path.insert(0, os.getcwd())
from sqlalchemy import text
from app.db.database import SessionLocal, engine
from app.services.booking_service import log_audit

JA = ("D0022", "D0036")
los = "--ausfuehren" in sys.argv
db = SessionLocal()
try:
    print(f"DB {engine.url.database}, {'AUSFUEHREN' if los else 'nur Anzeige'}")
    for e in db.execute(text("SELECT id, personal_nr, first_name, schulpflichtige_kinder FROM employees WHERE personal_nr IN :p")
                        .bindparams(__import__('sqlalchemy').bindparam("p", expanding=True)), {"p": list(JA)}).fetchall():
        print(f"  {e.personal_nr} {e.first_name}: {'ja' if e.schulpflichtige_kinder else 'nein'} -> ja")
        if los and not e.schulpflichtige_kinder:
            db.execute(text("UPDATE employees SET schulpflichtige_kinder = true WHERE id = :i"), {"i": e.id})
            log_audit(db, 1, e.id, "employee_updated", entity_type="employee", entity_id=e.id,
                      old_value={"schulpflichtige_kinder": False}, new_value={"schulpflichtige_kinder": True},
                      details="Schulpflichtige Kinder: ja (Vorbelegung Drazen 12.12.2026 12:07)")
    print("  ja insgesamt:", ", ".join(r[0] for r in db.execute(text(
        "SELECT personal_nr FROM employees WHERE schulpflichtige_kinder ORDER BY personal_nr")).fetchall()) or "-")
    if los:
        db.commit(); print("gespeichert")
finally:
    db.rollback()

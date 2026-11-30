#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SEDA24 - Taegliche KM-Bereinigung
Laeuft um 23:59 Uhr, setzt alle Fahrten auf 0 km ausser der weitesten.
Kann auch fuer einen Datumsbereich ausgefuehrt werden:
  python cleanup_km_daily.py 2026-04-01 2026-04-30
Trockenlauf (zeigt nur, was sich aendern wuerde, speichert nichts):
  python cleanup_km_daily.py 2026-11-01 2026-11-30 --trocken
DB-Zugang aus backend/.env wie das Backend (Drazen 30.11.2026: frueher fest im Skript, nach Passwortwechsel lief der Job
seit 20.02.2026 nicht mehr).
"""

import sys
sys.path.append('/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/backend')

from datetime import date, timedelta
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

# Datenbank-Verbindung
import os
from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"))
DATABASE_URL = os.environ["DATABASE_URL"]
TROCKEN = "--trocken" in sys.argv
ARGS = [a for a in sys.argv[1:] if a != "--trocken"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(bind=engine)

def cleanup_km_for_date(target_date):
    """
    Bereinigt KM fuer ein bestimmtes Datum:
    - Findet weiteste Fahrt pro Mitarbeiter
    - Setzt alle anderen auf 0 km
    - Nur weiteste: is_billable = true, is_longest_trip = true
    """
    db = SessionLocal()
    if TROCKEN:   # commit -> nur flush; am Ende Unterschiede zeigen und zuruecknehmen
        db.commit = db.flush
        vorher = {r[0]: tuple(r[1:]) for r in db.execute(text(
            "SELECT id, distance_km, amount, is_billable, is_longest_trip FROM km_daily_entries WHERE date = :dt"), {"dt": target_date})}

    try:
        # Hole alle Mitarbeiter die heute gefahren sind
        employees = db.execute(
            text("SELECT DISTINCT employee_id FROM km_daily_entries WHERE date = :dt"),
            {"dt": target_date}
        ).fetchall()

        print(f"=== KM-BEREINIGUNG FUER {target_date} ===")
        print(f"Mitarbeiter: {len(employees)}")

        for (emp_id,) in employees:
            # Finde weiteste Fahrt dieses Mitarbeiters
            longest = db.execute(
                text("""SELECT id, distance_km, amount
                       FROM km_daily_entries
                       WHERE employee_id = :emp AND date = :dt
                       ORDER BY distance_km DESC LIMIT 1"""),
                {"emp": emp_id, "dt": target_date}
            ).fetchone()

            if not longest:
                continue

            longest_id, longest_km, longest_amount = longest

            # SPEZIALREGEL: Ljubica (5) & Matej (6) am gleichen Objekt
            if emp_id == 5:  # Ljubica
                # Finde Objekte wo beide waren
                common_objects = db.execute(
                    text("""SELECT DISTINCT object_id FROM km_daily_entries
                           WHERE employee_id = 6 AND date = :dt AND object_id IN (
                               SELECT object_id FROM km_daily_entries WHERE employee_id = 5 AND date = :dt
                           )"""),
                    {"dt": target_date}
                ).fetchall()

                if common_objects:
                    for (obj_id,) in common_objects:
                        print(f"  -> Ljubica (5): Fahrt zu Objekt {obj_id} auf 0 km (Matej war auch da)")
                        db.execute(
                            text("""UPDATE km_daily_entries
                                   SET distance_km = 0, amount = 0, is_billable = false, is_longest_trip = false
                                   WHERE employee_id = 5 AND date = :dt AND object_id = :obj"""),
                            {"dt": target_date, "obj": obj_id}
                        )
                    db.commit()

                    # Pruefe ob Ljubica noch andere Fahrten hat
                    remaining = db.execute(
                        text("""SELECT COUNT(*) FROM km_daily_entries
                               WHERE employee_id = 5 AND date = :dt AND distance_km > 0"""),
                        {"dt": target_date}
                    ).fetchone()[0]

                    if remaining == 0:
                        continue  # Alle auf 0, fertig mit Ljubica

                    # Neu berechnen welche die weiteste ist
                    longest = db.execute(
                        text("""SELECT id, distance_km, amount
                               FROM km_daily_entries
                               WHERE employee_id = :emp AND date = :dt AND distance_km > 0
                               ORDER BY distance_km DESC LIMIT 1"""),
                        {"emp": emp_id, "dt": target_date}
                    ).fetchone()
                    if not longest:
                        continue
                    longest_id, longest_km, longest_amount = longest

            # Normale Bereinigung: Alle ausser weiteste auf 0
            db.execute(
                text("""UPDATE km_daily_entries
                       SET distance_km = 0, amount = 0, is_billable = false, is_longest_trip = false
                       WHERE employee_id = :emp AND date = :dt AND id != :longest_id"""),
                {"emp": emp_id, "dt": target_date, "longest_id": longest_id}
            )

            # Weiteste Fahrt markieren (auch wenn nur EINE Fahrt vorhanden)
            db.execute(
                text("""UPDATE km_daily_entries
                       SET is_billable = true, is_longest_trip = true
                       WHERE id = :longest_id"""),
                {"longest_id": longest_id}
            )

            db.commit()

            # Info ausgeben
            emp_name = db.execute(
                text("SELECT first_name, last_name FROM employees WHERE id = :emp"),
                {"emp": emp_id}
            ).fetchone()

            print(f"  -> {emp_name[0]} {emp_name[1]}: Weiteste = {longest_km} km ({float(longest_amount):.2f} Euro)")

        if TROCKEN:
            nachher = {r[0]: tuple(r[1:]) for r in db.execute(text(
                "SELECT id, distance_km, amount, is_billable, is_longest_trip FROM km_daily_entries WHERE date = :dt"), {"dt": target_date})}
            diff = [(i, vorher[i], nachher.get(i)) for i in vorher if vorher[i] != nachher.get(i)]
            for i, a, b in diff:
                print(f"  TROCKEN Zeile {i}: km/EUR/abrechnen/weiteste {a} -> {b}")
            print(f"  TROCKEN: {len(diff)} Zeile(n) wuerden sich aendern - nichts gespeichert")
            db.rollback()
        print("=== BEREINIGUNG ABGESCHLOSSEN ===")

    except Exception as e:
        print(f"FEHLER: {e}")
        db.rollback()
    finally:
        db.close()

if __name__ == "__main__":
    if len(ARGS) == 2:
        # Datumsbereich: python cleanup_km_daily.py 2026-04-01 2026-04-30 [--trocken]
        start = date.fromisoformat(ARGS[0])
        end = date.fromisoformat(ARGS[1])
        current = start
        while current <= end:
            cleanup_km_for_date(current)
            current += timedelta(days=1)
    else:
        # Fuer heute
        today = date.today()
        cleanup_km_for_date(today)

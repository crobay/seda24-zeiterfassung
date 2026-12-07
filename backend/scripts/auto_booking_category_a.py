#!/usr/bin/env python3
import sys
sys.path.append('/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/backend')
from datetime import datetime, timedelta
import random
from app.db.database import SessionLocal
from app.models.models import Employee, Schedule, TimeEntry
from sqlalchemy import text
from sqlalchemy import and_

def auto_book_category_a():
    db = SessionLocal()
    now = datetime.now()
    current_weekday = now.weekday()
    
    print(f"\n[{now.strftime('%Y-%m-%d %H:%M:%S')}] Auto-Booking Check...")
    print(f"Wochentag: {current_weekday}, Uhrzeit: {now.strftime('%H:%M')}")
    
    # Automatisch: Zuordnung fuer dieses Objekt auf A oder Grundeinstellung A, nie bei Zuordnung C (Tablet)
    # - Regel in app/services/auto_kategorie.py (Drazen 07.12.2026 08:38)
    from app.services import auto_kategorie
    for schedule in auto_kategorie.schichten(db, now.date()):
            emp = schedule.employee
            # Schicht vorbei?
            end_dt = now.replace(hour=schedule.end_time.hour, minute=schedule.end_time.minute, second=0, microsecond=0)
            
            if now >= end_dt:
                # Gibt es schon einen Eintrag?
                existing = db.query(TimeEntry).filter(
                    TimeEntry.employee_id == emp.id,
                    TimeEntry.object_id == schedule.object_id,
                    TimeEntry.check_in >= now.replace(hour=0, minute=0, second=0)
                ).first()
                
                if not existing:
                    # Sonntagsregel D0002 ab 2027: max. 3 Sonntage/Monat, 30 Min Pause, Bestaetigung
                    from app.services import sonntag_d0002
                    if sonntag_d0002.applies(emp.id, schedule.date):
                        res = sonntag_d0002.book_sunday(db, schedule, emp.hourly_rate, 'Unterhaltsreinigung')
                        print(f"Sonntag D0002 {schedule.date}: {res}")
                        continue

                    # Festgehalt: keine Werktags-Automatik (Stempeln erlaubt, nicht lohnrelevant)
                    from app.services import festgehalt
                    if festgehalt.active_on(db, emp.id, schedule.date):
                        print(f"Festgehalt {emp.personal_nr} {schedule.date}: keine Werktags-Automatik")
                        continue

                    # Zufall +-1..2 Min, nie glatt; gebucht werden die vollen Planstunden (Drazen 07.12.2026 08:40)
                    start_var, end_var = auto_kategorie.minuten()
                    
                    check_in = now.replace(hour=schedule.start_time.hour, minute=schedule.start_time.minute) + timedelta(minutes=start_var)
                    check_out = end_dt + timedelta(minutes=end_var)
                    
                    entry = TimeEntry(
                        employee_id=emp.id,
                        object_id=schedule.object_id,
                        check_in=check_in,
                        check_out=check_out,
                        hourly_rate=emp.hourly_rate,
                        billed_hours=schedule.planned_hours,
                        is_manual_entry=True,
                        notes=f"Auto-Booking Kategorie A"
                    )
                    db.add(entry)
                    db.commit()
                    print(f"✅ Auto-Booking: {emp.first_name} {emp.last_name} - {schedule.planned_hours}h")

# KM-Eintrag mit direktem SQL erstellen
                    km_dist = db.execute(
                        text("SELECT distance_km FROM km_distances WHERE employee_id = :emp AND object_id = :obj"),
                        {"emp": emp.id, "obj": schedule.object_id}
                    ).fetchone()
                    
                    if km_dist and km_dist[0] > 0:
                        db.execute(
                            text("""INSERT INTO km_daily_entries 
                                    (employee_id, object_id, time_entry_id, date, distance_km, amount, is_billable)
                                    VALUES (:emp, :obj, :te, :dt, :dist, :amt, true)
                                    ON CONFLICT (employee_id, date, object_id) DO NOTHING"""),
                            {
                                "emp": emp.id,
                                "obj": schedule.object_id,
                                "te": entry.id,
                                "dt": now.date(),
                                "dist": km_dist[0],
                                "amt": float(km_dist[0]) * 0.30
                            }
                        )
                        db.commit()
                        print(f"   📍 KM: {km_dist[0]} km")
			
    
    db.close()
    print("Check abgeschlossen.\n")

if __name__ == "__main__":
    auto_book_category_a()

"""Automatische Buchung nach Dienstplan (Kategorie A) - gemeinsame Regel fuer das Cron-Skript
scripts/auto_booking_category_a.py und den App-Scheduler (auto_book_category_a), Drazen 07.12.2026 08:38/08:40.

Automatisch gebucht wird eine Schicht, wenn
  - die Zuordnung Mitarbeiter/Objekt auf A steht (auch wenn der Mitarbeiter sonst B/C ist, z. B. Azra Geiger), oder
  - der Mitarbeiter als Grundeinstellung A hat (employees.tracking_mode, z. B. Ruzica) -
aber nie, wenn die Zuordnung fuer genau dieses Objekt auf C (Tablet/Stempeln) steht.

Kommen/Gehen = Planzeit +-1..2 Minuten (nie glatt, jedes Mal anders), gebuchte Stunden = volle Planstunden."""
import random

from app.models.models import Employee, EmployeeObjectAssignment, Schedule


def ist_automatisch(tracking_mode, zuordnung):
    """tracking_mode = Grundeinstellung des MA, zuordnung = tracking_category der aktiven Zuordnung (oder None)."""
    z = (zuordnung or "").upper()
    if z == "C":
        return False
    return (tracking_mode or "").upper() == "A" or z == "A"


def zuordnung(db, employee_id, object_id):
    a = db.query(EmployeeObjectAssignment).filter(
        EmployeeObjectAssignment.employee_id == employee_id,
        EmployeeObjectAssignment.object_id == object_id,
        EmployeeObjectAssignment.is_active == True,
    ).first()
    return a.tracking_category if a else None


def schichten(db, tag):
    """Schichten des Tages (normal/Vertretung, aktive MA), die automatisch gebucht werden."""
    rows = db.query(Schedule).join(Employee, Schedule.employee_id == Employee.id).filter(
        Employee.is_active == True,
        Schedule.date == tag,
        Schedule.status.in_(["normal", "vertretung"]),
    ).all()
    return [s for s in rows if ist_automatisch(s.employee.tracking_mode, zuordnung(db, s.employee_id, s.object_id))]


def minuten():
    """Zufall fuer Kommen/Gehen: -2, -1, +1 oder +2 Minuten (nie 0 = nie glatt zur Planzeit)."""
    return random.choice((-2, -1, 1, 2)), random.choice((-2, -1, 1, 2))

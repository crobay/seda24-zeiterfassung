"""KM fuer eine Buchung wie beim normalen Stempeln - auch fuer Admin-Buchung, genehmigten Nachtrag, Push-Bestaetigung,
Offline-Stempel und verschobene Buchungen (Drazen 30.11.2026 17:19: "wenn jemand von mir, also ich oder meine Frau,
Stempel und genehmigen, dann muss unbedingt auch das Kilometer gebucht werden. Entweder falsch oder doppelt pruefen,
nicht das doppelt.").

Regeln wie time_entries.calculate_and_save_km (App-Stempeln):
- Strecke MA -> Objekt aus km_distances (0,30 EUR/km bzw. hinterlegter Satz), Sonderregel Ljubica/Matej
- eine Zeile je MA/Tag/Objekt (Unique-Index) - eine zweite Buchung am selben Objekt/Tag erzeugt keine zweite KM-Zeile
- abgerechnet wird je MA und Tag nur die weiteste Fahrt (is_billable + is_longest_trip), damit Lohn und KM-PDF gleich sind
Keine KM bei: Urlaub/Krank, ohne Objekt, ohne Gehen, MA ohne KM-Geld (D0002 Dienstwagen), keine Strecke hinterlegt.
"""
import logging

from sqlalchemy import text

logger = logging.getLogger(__name__)
OBJ_URLAUB, OBJ_KRANK = 999, 19


def weiteste_neu(db, employee_id, tag):
    """Je MA und Tag genau eine abrechenbare Fahrt: die weiteste (wie calculate_and_save_km). Ljubica-0-km-Zeilen bleiben 0."""
    db.execute(text("UPDATE km_daily_entries SET is_longest_trip = false, is_billable = false WHERE employee_id = :e AND date = :d"),
               {"e": employee_id, "d": tag})
    db.execute(text("""UPDATE km_daily_entries SET is_longest_trip = true, is_billable = true WHERE id = (
                         SELECT id FROM km_daily_entries WHERE employee_id = :e AND date = :d ORDER BY distance_km DESC, id LIMIT 1)"""),
               {"e": employee_id, "d": tag})


def km_fuer_buchung(db, time_entry_id, override_km=None, commit=True):
    """KM fuer die Buchung anlegen bzw. pruefen (idempotent). Rueckgabe: gebuchte km (float) oder None (keine KM).
    Gibt es fuer MA/Tag/Objekt schon eine KM-Zeile, wird keine zweite angelegt (nur verknuepft, Weiteste neu)."""
    t = db.execute(text("""SELECT t.id, t.employee_id, t.object_id, t.check_in, t.check_out, e.personal_nr
                             FROM time_entries t JOIN employees e ON e.id = t.employee_id WHERE t.id = :i"""),
                   {"i": time_entry_id}).mappings().first()
    if not t or not t["check_out"] or not t["object_id"] or t["object_id"] in (OBJ_URLAUB, OBJ_KRANK):
        return None
    from app.services import monatsabschluss as ma
    if (t["personal_nr"] or "") in ma.OHNE_KM_ANHANG:
        return None
    tag = t["check_in"].date()
    vorhanden = db.execute(text("""SELECT id, distance_km, time_entry_id FROM km_daily_entries
                                    WHERE employee_id = :e AND date = :d AND object_id = :o"""),
                           {"e": t["employee_id"], "d": tag, "o": t["object_id"]}).mappings().first()
    if vorhanden:   # Doppelschutz: schon da -> nichts Neues, nur Verknuepfung + Weiteste
        if not vorhanden["time_entry_id"]:
            db.execute(text("UPDATE km_daily_entries SET time_entry_id = :t WHERE id = :k"), {"t": t["id"], "k": vorhanden["id"]})
        weiteste_neu(db, t["employee_id"], tag)
        if commit:
            db.commit()
        return float(vorhanden["distance_km"])
    strecke = db.execute(text("SELECT distance_km, rate_per_km FROM km_distances WHERE employee_id = :e AND object_id = :o"),
                         {"e": t["employee_id"], "o": t["object_id"]}).first()
    if override_km is None and (not strecke or not strecke[0] or float(strecke[0]) <= 0):
        logger.info(f"KM: keine Strecke fuer MA {t['employee_id']} / Objekt {t['object_id']} - Buchung {t['id']} ohne KM")
        return None
    from app.api.v1.endpoints.time_entries import calculate_and_save_km
    calculate_and_save_km(t["employee_id"], t["object_id"], tag, t["id"], db)   # inkl. Ljubica/Matej + Weiteste, committet
    if override_km is not None:   # Genehmigung mit abweichenden km
        satz = float(strecke[1] or 0.30) if strecke else 0.30
        db.execute(text("""UPDATE km_daily_entries SET distance_km = :k, amount = round(:k * :s, 2)
                            WHERE employee_id = :e AND date = :d AND object_id = :o"""),
                   {"k": float(override_km), "s": satz, "e": t["employee_id"], "d": tag, "o": t["object_id"]})
        weiteste_neu(db, t["employee_id"], tag)
        if commit:
            db.commit()
    r = db.execute(text("SELECT distance_km FROM km_daily_entries WHERE employee_id = :e AND date = :d AND object_id = :o"),
                   {"e": t["employee_id"], "d": tag, "o": t["object_id"]}).scalar()
    return float(r) if r is not None else None

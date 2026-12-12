"""Schulferien Baden-Wuerttemberg - feste Tabelle, nur Hinweis beim Urlaub genehmigen (blockiert nichts).

Quelle (amtlich): Sekretariat der Kultusministerkonferenz, "Ferien im Schuljahr ..." Stand 09.10.2025
  https://www.kmk.org/fileadmin/Dateien/pdf/Ferienkalender/FER2025_26.pdf
  https://www.kmk.org/fileadmin/Dateien/pdf/Ferienkalender/FER2026_27.pdf
  https://www.kmk.org/fileadmin/Dateien/pdf/Ferienkalender/FER2027_28.pdf
  https://www.kmk.org/fileadmin/Dateien/pdf/Ferienkalender/FER2028_29.pdf
Angegeben ist jeweils der erste und letzte Ferientag; kursive "unterrichtsfreie Tage" der KMK (z. B. 31.10.2026,
25.03.2027, 13.04.2028) sind mit dem anschliessenden Ferienblock zusammengefasst, die Tage dazwischen sind
Wochenende oder Feiertag.
BW hat keine landesweiten Winter-/Fastnachtsferien ("--" in der KMK-Tabelle): Fastnacht liegt in BW meist auf den
beweglichen Ferientagen (3-5 je Schuljahr), die jede Schule selbst festlegt -> nur eigener Hinweis, keine Ferien.
Neue Schuljahre hier nachtragen (KMK veroeffentlicht fortlaufend).
"""
from datetime import date, timedelta

from app.services.holidays_bw import easter_sunday, is_feiertag_bw

D = date
FERIEN = [
    ("Herbstferien",     D(2025, 10, 27), D(2025, 10, 31)),
    ("Weihnachtsferien", D(2025, 12, 22), D(2026, 1, 5)),
    ("Osterferien",      D(2026, 3, 30),  D(2026, 4, 11)),
    ("Pfingstferien",    D(2026, 5, 26),  D(2026, 6, 5)),
    ("Sommerferien",     D(2026, 7, 30),  D(2026, 9, 12)),
    ("Herbstferien",     D(2026, 10, 26), D(2026, 10, 31)),
    ("Weihnachtsferien", D(2026, 12, 23), D(2027, 1, 9)),
    ("Osterferien",      D(2027, 3, 25),  D(2027, 4, 3)),
    ("Pfingstferien",    D(2027, 5, 18),  D(2027, 5, 29)),
    ("Sommerferien",     D(2027, 7, 29),  D(2027, 9, 11)),
    ("Herbstferien",     D(2027, 11, 2),  D(2027, 11, 6)),
    ("Weihnachtsferien", D(2027, 12, 23), D(2028, 1, 8)),
    ("Osterferien",      D(2028, 4, 13),  D(2028, 4, 22)),
    ("Pfingstferien",    D(2028, 6, 6),   D(2028, 6, 17)),
    ("Sommerferien",     D(2028, 7, 27),  D(2028, 9, 9)),
    ("Herbstferien",     D(2028, 10, 30), D(2028, 11, 3)),
    ("Weihnachtsferien", D(2028, 12, 23), D(2029, 1, 5)),
    ("Osterferien",      D(2029, 3, 26),  D(2029, 4, 7)),
    ("Pfingstferien",    D(2029, 5, 22),  D(2029, 6, 1)),
    ("Sommerferien",     D(2029, 7, 26),  D(2029, 9, 8)),
]
BEKANNT_VON, BEKANNT_BIS = D(2025, 9, 15), D(2029, 9, 8)   # Schuljahr 2025/26 bis Ende Sommerferien 2029


def _fmt(a, b):
    return f"{a:%d.%m.}–{b:%d.%m.%Y}" if a.year == b.year else f"{a:%d.%m.%Y}–{b:%d.%m.%Y}"


def _arbeitstage(a, b):
    """Mo-Fr ohne Feiertage BW."""
    n, d = 0, a
    while d <= b:
        n += d.weekday() < 5 and not is_feiertag_bw(d)
        d += timedelta(days=1)
    return n


def fastnacht(jahr):
    """Schmotziger Donnerstag bis Freitag nach Aschermittwoch (Rosenmontag = Ostern - 48)."""
    rm = easter_sunday(jahr) - timedelta(days=48)
    return rm - timedelta(days=4), rm + timedelta(days=4)


KINDER_JA = "\U0001f3eb Schulferien BW – hat schulpflichtige Kinder"
KINDER_NEIN = "⚠ Schulferien BW – ohne schulpflichtige Kinder"


def hat_kinder(db, employee_id):
    """Kennzeichen 'schulpflichtige Kinder' im Mitarbeiter-Profil (Drazen 12.12.2026). None = Feld fehlt in der DB."""
    from sqlalchemy import text
    r = db.execute(text("SELECT to_jsonb(e)->'schulpflichtige_kinder' FROM employees e WHERE e.id = :i"),
                   {"i": employee_id}).scalar()
    return None if r is None else bool(r)


def tage(jahr):
    """Kalender: {Datum: Ferienname} fuer alle Schulferientage BW im Jahr (inkl. Wochenende)."""
    out = {}
    for name, a, b in FERIEN:
        d = max(a, date(jahr, 1, 1))
        while d <= min(b, date(jahr, 12, 31)):
            out[d] = name
            d += timedelta(days=1)
    return out


def pruefen(start, ende, kinder=None):
    """Ueberschneidung des Zeitraums mit Schulferien BW -> dict fuer Liste/Dialog/Telegram.
    kinder (True/False/None): Kennzeichen des MA -> kinder_text nur wenn Schulferien im Zeitraum (nur Hinweis)."""
    ferien = []
    for name, a, b in FERIEN:
        va, vb = max(a, start), min(b, ende)
        if va <= vb:
            ferien.append({"name": name, "von": a.isoformat(), "bis": b.isoformat(), "zeitraum": _fmt(a, b),
                           "tage": _arbeitstage(va, vb)})
    fn = None
    for j in range(start.year, ende.year + 1):
        a, b = fastnacht(j)
        if max(a, start) <= min(b, ende):
            fn = {"von": a.isoformat(), "bis": b.isoformat(), "zeitraum": _fmt(a, b),
                  "tage": _arbeitstage(max(a, start), min(b, ende))}
    unbekannt = start < BEKANNT_VON or ende > BEKANNT_BIS
    if ferien:
        text = "Schulferien BW: " + "; ".join(
            f"{f['name']} {f['zeitraum']} ({f['tage']} {'Tag' if f['tage'] == 1 else 'Tage'} überschneiden)" for f in ferien)
    elif unbekannt:
        text = "Schulferien BW für diesen Zeitraum noch nicht hinterlegt"
    else:
        text = "Keine Schulferien BW im Zeitraum"
    hinweis = (f"Fastnacht {fn['zeitraum']}: keine Landesferien, aber viele Schulen haben hier bewegliche Ferientage"
               if fn else None)
    kt = (KINDER_JA if kinder else KINDER_NEIN) if ferien and kinder is not None else None
    return {"ferien": ferien, "keine": not ferien and not unbekannt, "unbekannt": unbekannt and not ferien,
            "text": text, "fastnacht": fn, "fastnacht_text": hinweis, "kinder": kinder, "kinder_text": kt}


def telegram_zeile(start, ende, kinder=None):
    """Eine Zeile (plus ggf. Kinder-Hinweis und Fastnacht) fuer die Genehmigungs-Nachricht, ohne HTML-Sonderzeichen."""
    p = pruefen(start, ende, kinder)
    z = ("\U0001f3eb " if p["keine"] else "\U0001f3eb ⚠️ ") + p["text"]
    z += f"\n{p['kinder_text']}" if p["kinder_text"] else ""
    return z + (f"\n\U0001f3ad {p['fastnacht_text']}" if p["fastnacht_text"] else "")

"""NUR DEV, ohne DB: Datumsregeln fuer den Startmonat im Monatsabschluss (services/monatsabschluss.startmonat,
Drazen 30.11.2026). Aufruf aus backend/: venv/bin/python ../tools/abschluss_startmonat_test.py"""
import os, sys
from datetime import date
from unittest import mock
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from app.services import monatsabschluss as ma

fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n} {i}")
    fehler += 0 if c else 1
def lauf(st, d):
    rows = [{"monat": k, "status": v} for k, v in st.items()]
    with mock.patch.object(ma, "tabellen", lambda db: None), mock.patch.object(ma, "_q", lambda db, sql, **p: rows):
        return ma.startmonat(None, d)
mon = lambda r: [x["monat"] for x in r["aeltere_offen"]]

LIVE = {"2026-09": "offen", "2026-10": "offen", "2026-11": "offen"}   # Stand LIVE 30.11.2026
r = lauf(LIVE, date(2026, 11, 30)); ok("30.11. (letzter Tag) -> November, Hinweis Sep/Okt", r["monat"] == "2026-11" and mon(r) == ["2026-09", "2026-10"], r)
r = lauf(LIVE, date(2026, 11, 25)); ok("25.11. -> November", r["monat"] == "2026-11", r["monat"])
r = lauf({"2026-11": "offen"}, date(2026, 12, 3)); ok("03.12., Nov offen -> November", r["monat"] == "2026-11" and mon(r) == [], r)
r = lauf({"2026-11": "abgeschlossen"}, date(2026, 12, 3)); ok("03.12., Nov abgeschlossen -> Dezember", r["monat"] == "2026-12", r["monat"])
r = lauf({"2026-11": "erzeugt"}, date(2026, 12, 20)); ok("20.12., Nov erzeugt -> November", r["monat"] == "2026-11", r["monat"])
r = lauf({"2026-11": "offen"}, date(2026, 12, 21)); ok("21.12. -> Dezember, Hinweis November", r["monat"] == "2026-12" and mon(r) == ["2026-11"], r)
r = lauf({"2026-12": "offen"}, date(2027, 1, 5)); ok("05.01.2027 -> Dezember 2026", r["monat"] == "2026-12", r["monat"])
r = lauf({"2026-09": "offen", "2026-10": "offen", "2026-12": "abgeschlossen"}, date(2027, 1, 31))
ok("31.01.2027 -> Januar, Hinweis nur 3 Monate zurueck (Okt ja, Sep nein)", r["monat"] == "2027-01" and mon(r) == ["2026-10"], r)
r = lauf({"2026-11": "offen"}, date(2027, 1, 10)); ok("10.01.2027, Dez ohne Zeile -> Dezember, Hinweis Nov", r["monat"] == "2026-12" and mon(r) == ["2026-11"], r)
print("ALLES OK" if not fehler else f"FEHLER: {fehler}")
sys.exit(1 if fehler else 0)

"""NUR DEV (Drazen 02.12.2026 09:18): 1) App-Stempel an Objekten mit Tablet gesperrt (ausser Admin/Objektleitung),
App bekommt Hinweis + Kuerzel; andere Objekte unveraendert. 2) Tablet ueber 30 Min ohne Kontakt -> Telegram rund um die
Uhr, nur eine Meldung je Ausfall, Entwarnung wenn wieder online (Meldungen hier nur gesammelt, nichts wird gesendet).
Legt in dev_cockpit kurz ein Test-Tablet fuer Lidl Bie2 (20) an und raeumt danach alles auf (Geraet, Testbuchungen,
app_settings 'terminal_offline').
Aufruf aus backend/: venv/bin/python ../tools/terminal_app_sperre_test.py"""
import json, os, secrets, subprocess, sys, urllib.error, urllib.request
from datetime import datetime, timedelta
sys.path.insert(0, os.getcwd())
from dotenv import load_dotenv
load_dotenv(".env")
from sqlalchemy import text
from app.db.database import SessionLocal
from app.services import terminal as tm

A = "https://dev.seda.de/api/v1"
BIE2, ANDERES = 20, 8
fehler = 0
def ok(n, c, i=""):
    global fehler
    print(f"  [{'OK ' if c else 'XX '}] {n}{' - ' + str(i) if i != '' else ''}")
    fehler += 0 if c else 1

db = SessionLocal()
q = lambda sql, **p: db.execute(text(sql), p)
mail = lambda e: q("SELECT u.email FROM users u JOIN employees e ON e.user_id = u.id WHERE e.id = :e", e=e).scalar()
def token(m):
    return subprocess.run(["venv/bin/python", "../tools/dev_token.py", m], capture_output=True, text=True).stdout.strip().splitlines()[-1]
def api(tk, m, p, body=None):
    r = urllib.request.Request(A + p, method=m, data=json.dumps(body).encode() if body is not None else None,
                               headers={"Authorization": f"Bearer {tk}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r) as x:
            return x.status, json.load(x)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")

HELENE = 33   # Mitarbeiterin mit C-Zuweisung Bie2
user = lambda e: q("SELECT u.* FROM users u JOIN employees e ON e.user_id = u.id WHERE e.id = :e", e=e).mappings().first()
start = q("SELECT coalesce(max(id), 0) FROM time_entries").scalar()
alt_einst = q("SELECT value FROM app_settings WHERE key = 'terminal_offline'").scalar()
gid = q("""INSERT INTO terminal_geraete (object_id, name, token_hash, zuletzt_gesehen) VALUES (:o, 'Test-Tablet App-Sperre', :h, now())
           RETURNING id""", o=BIE2, h=secrets.token_hex(32)).scalar()
db.commit()
try:
    tk = token(mail(HELENE))
    print("1) App-Sperre")
    s, objs = api(tk, "GET", "/time-entries/my-c-objects")
    b = next((o for o in objs if o["id"] == BIE2), {})
    oname = q("SELECT name FROM objects WHERE id = :o", o=BIE2).scalar()   # DEV "Lidl Neu Bie2", LIVE "Lidl Bie2"
    ok("App bekommt fuer Bie2 den Hinweis", b.get("tablet") == f"Für {oname} bitte am Tablet im Putzraum stempeln.", b.get("tablet"))
    ok("... und das eigene Kuerzel", b.get("kuerzel") == tm.kuerzel_alle(db).get(HELENE), b.get("kuerzel"))
    ok("andere Objekte ohne Hinweis", all("tablet" not in o for o in objs if o["id"] != BIE2), len(objs))
    s, r = api(tk, "POST", "/time-entries/check-in", {"object_id": BIE2})
    ok("KOMMEN in der App fuer Bie2 abgelehnt (403 + Hinweis)", s == 403 and "am Tablet" in r.get("detail", ""), f"{s} {r.get('detail')}")
    ok("... nichts gebucht", q("SELECT count(*) FROM time_entries WHERE id > :s AND employee_id = :e", s=start, e=HELENE).scalar() == 0)
    eid = q("""INSERT INTO time_entries (employee_id, object_id, check_in) VALUES (:e, :o, now() - interval '1 hour') RETURNING id""",
            e=HELENE, o=BIE2).scalar()
    db.commit()
    s, r = api(tk, "POST", "/time-entries/check-out", {})
    ok("GEHEN in der App fuer Bie2-Eintrag (vom Tablet) abgelehnt", s == 403 and "am Tablet" in r.get("detail", ""), s)
    s, r = api(tk, "POST", "/time-entries/switch-object", {"object_id": ANDERES})
    ok("Objektwechsel weg von Bie2 abgelehnt", s == 403, s)
    db.expire_all()
    ok("... Eintrag bleibt offen (Gehen am Tablet)", q("SELECT check_out IS NULL FROM time_entries WHERE id = :i", i=eid).scalar())
    q("DELETE FROM time_entries WHERE id = :i", i=eid); db.commit()
    s, r = api(tk, "POST", "/time-entries/war-anwesend", {"object_id": BIE2})
    ok("'War anwesend' fuer Bie2 abgelehnt", s == 403, s)
    s, r = api(tk, "POST", "/time-entries/check-in", {"object_id": ANDERES})
    ok("KOMMEN an anderem Objekt unveraendert moeglich", s == 200 and r.get("object_id") == ANDERES, f"{s} {r.get('detail', '')}")
    ok("Admin/Objektleitung duerfen weiter (App-Sperre greift nicht)",
       tm.app_sperre(db, type("U", (), {"role": "admin"})(), BIE2) is None
       and tm.app_sperre(db, type("U", (), {"role": "objektleiter"})(), BIE2) is None
       and tm.app_sperre(db, user(HELENE), BIE2) is not None)
    # Befristete Tablet-Pflicht fuer Objektleitung (Ruzica D0002 bis 14.12.2026)
    from datetime import date
    ol = user(4)
    alt_pflicht = q("SELECT value FROM app_settings WHERE key = 'terminal_pflicht_bis'").scalar()
    q("""INSERT INTO app_settings (key, value, updated_at) VALUES ('terminal_pflicht_bis', '{"4": "2026-12-14"}', now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"""); db.commit()
    ok("Objektleitung D0002 mit Befristung: heute gesperrt", ol["role"] in ("OBJEKTLEITER", "objektleiter") and tm.app_sperre(db, ol, BIE2) is not None)
    ok("... am 14.12. noch gesperrt", tm._pflicht_bis(db, ol, heute=date(2026, 12, 14)))
    ok("... ab 15.12. wieder Ausnahme", not tm._pflicht_bis(db, ol, heute=date(2026, 12, 15)))
    ok("... nur D0002, nicht andere Objektleitung/Admin", tm.app_sperre(db, type("U", (), {"role": "admin", "id": -1})(), BIE2) is None)
    ok("... an anderen Objekten frei", tm.app_sperre(db, ol, ANDERES) is None)
    tk_ol = token(mail(4))
    s, objs = api(tk_ol, "GET", "/time-entries/my-c-objects")
    kat_c = q("SELECT tracking_category FROM employee_object_assignments WHERE employee_id = 4 AND object_id = :o AND is_active", o=BIE2).scalar() == "C"
    ok("... App von D0002 zeigt Hinweis + Kuerzel R.SC (nur bei C-Zuweisung Bie2; DEV hat A)", not kat_c or any(o["id"] == BIE2 and o.get("tablet") and o.get("kuerzel") == tm.kuerzel_alle(db).get(4) for o in objs))
    s, r = api(tk_ol, "POST", "/time-entries/check-in", {"object_id": BIE2})
    ok("... KOMMEN in der App fuer Bie2 abgelehnt (403)", s == 403, s)
    q("DELETE FROM app_settings WHERE key = 'terminal_pflicht_bis'")
    if alt_pflicht is not None:
        q("INSERT INTO app_settings (key, value, updated_at) VALUES ('terminal_pflicht_bis', :v, now())", v=alt_pflicht)
    db.commit()
    ok("ohne Befristung: Objektleitung wieder frei", tm.app_sperre(db, user(4), BIE2) is None)
    q("UPDATE terminal_geraete SET widerrufen_am = now() WHERE id = :g", g=gid); db.commit()
    ok("Tablet widerrufen -> App darf wieder", tm.app_sperre(db, user(HELENE), BIE2) is None)
    q("UPDATE terminal_geraete SET widerrufen_am = NULL WHERE id = :g", g=gid); db.commit()

    print("1b) Alte App-Offline-Stempel (Handy-Zeit vor 02.12. 09:30, Schicht bis 01.12.) werden noch angenommen")
    T9 = q("SELECT id FROM employees WHERE personal_nr = 'T9999'").scalar()
    alt_t9 = q("SELECT count(*) FROM time_entries WHERE employee_id = :e AND check_in::date = '2026-12-01'", e=T9).scalar()
    g25 = q("""INSERT INTO terminal_geraete (object_id, name, token_hash, zuletzt_gesehen) VALUES (25, 'Test-Tablet Alt', :h, now())
               RETURNING id""", h=secrets.token_hex(32)).scalar()
    db.commit()
    try:
        tk9 = token(mail(T9))
        cid = "alt-" + secrets.token_hex(6)
        s, r = api(tk9, "POST", "/time-entries/check-in", {"object_id": 25, "client_id": cid + "-k", "client_timestamp": "2026-12-01T11:55:39Z"})
        ok("altes Offline-KOMMEN 01.12. 12:55 angenommen", s == 200 and str(r.get("check_in", "")).startswith("2026-12-01T12:55"), f"{s} {r.get('check_in', r.get('detail'))}")
        s2, r2 = api(tk9, "POST", "/time-entries/check-in", {"object_id": 25, "client_id": cid + "-k", "client_timestamp": "2026-12-01T11:55:39Z"})
        ok("... nochmal gesendet: kein zweiter Eintrag (Doppelschutz)", s2 == 200 and q("SELECT count(*) FROM time_entries WHERE employee_id = :e AND check_in::date = '2026-12-01'", e=T9).scalar() == alt_t9 + 1)
        s, r = api(tk9, "POST", "/time-entries/check-out", {"client_id": cid + "-g", "client_timestamp": "2026-12-01T14:59:21Z"})
        ok("altes Offline-GEHEN 01.12. 15:59 angenommen", s == 200 and str(r.get("check_out", "")).startswith("2026-12-01T15:59"), f"{s} {r.get('check_out', r.get('detail'))}")
        s, r = api(tk9, "POST", "/time-entries/check-in", {"object_id": 25, "client_id": cid + "-h", "client_timestamp": "2026-12-02T08:10:00Z"})
        ok("Offline-KOMMEN heute 02.12. 09:10 (vor 09:30, aber Schicht heute): gesperrt", s == 403, s)
        s, r = api(tk9, "POST", "/time-entries/check-in", {"object_id": 25})
        ok("KOMMEN ohne Handy-Zeit: gesperrt", s == 403, s)
        q("INSERT INTO time_entries (employee_id, object_id, check_in) VALUES (:e, 25, now() - interval '5 minutes')", e=T9); db.commit()
        s, r = api(tk9, "POST", "/time-entries/check-out", {"client_id": cid + "-x", "client_timestamp": "2026-12-01T14:59:21Z"})
        ok("altes GEHEN 01.12. bei heute offenem Tablet-Eintrag: gesperrt (schliesst nicht die heutige Schicht)", s == 403, s)
    finally:
        db.rollback()
        for (i,) in q("SELECT id FROM time_entries WHERE employee_id = :e AND id > :s", e=T9, s=start).fetchall():
            q("DELETE FROM km_daily_entries WHERE time_entry_id = :i", i=i)
            q("DELETE FROM audit_log WHERE entity_type = 'time_entry' AND entity_id = :i", i=i)
            q("DELETE FROM time_entries WHERE id = :i", i=i)
        q("DELETE FROM terminal_geraete WHERE id = :g", g=g25)
        db.commit()
        ok("T9999 aufgeraeumt", q("SELECT count(*) FROM time_entries WHERE employee_id = :e AND id > :s", e=T9, s=start).scalar() == 0)

    print("2) Ausfallmeldung rund um die Uhr")
    nacht = datetime.now().replace(hour=3, minute=0, second=0, microsecond=0)   # keine Schicht um 3 Uhr
    ok("um 3 Uhr keine Schicht an Bie2", not q("""SELECT 1 FROM schedules WHERE object_id = :o AND date = :d
        AND time '03:00' BETWEEN start_time - interval '15 minutes' AND end_time + interval '30 minutes'""", o=BIE2, d=nacht.date()).first())
    q("DELETE FROM app_settings WHERE key = 'terminal_offline'"); db.commit()
    def lauf(gesehen, jetzt):
        q("UPDATE terminal_geraete SET zuletzt_gesehen = :z WHERE id = :g", z=gesehen, g=gid); db.commit()
        m = []
        tm.offline_pruefen(db, jetzt=jetzt, melden=m.append)
        return [t for t in m if "Test-Tablet App-Sperre" in t]
    m = lauf(nacht - timedelta(minutes=20), nacht)
    ok("20 Min ohne Kontakt, keine Schicht: noch keine Meldung", m == [], m)
    m = lauf(nacht - timedelta(minutes=31), nacht)
    ok("31 Min ohne Kontakt nachts: eine Meldung (Diebstahl/Ausfall)", len(m) == 1 and "🚨" in m[0] and "02:29" in m[0], m)
    m = lauf(nacht - timedelta(minutes=31), nacht + timedelta(minutes=10))
    ok("10 Min spaeter: keine zweite Meldung", m == [], m)
    m = lauf(nacht - timedelta(minutes=31), nacht + timedelta(hours=3))
    ok("3 Std spaeter: immer noch nur die eine Meldung", m == [], m)
    m = lauf(nacht + timedelta(hours=3, minutes=1), nacht + timedelta(hours=3, minutes=2))
    ok("wieder online: Entwarnung", len(m) == 1 and "wieder online" in m[0], m)
    m = lauf(nacht + timedelta(hours=3, minutes=3), nacht + timedelta(hours=3, minutes=4))
    ok("danach Ruhe", m == [], m)
    gestern = nacht - timedelta(hours=5)   # gestern 22:00
    m = lauf(gestern, nacht)
    ok("Ausfall seit gestern: Datum in der Meldung", len(m) == 1 and gestern.strftime("%d.%m. 22:00") in m[0], m)
finally:
    db.rollback()
    for (i,) in q("SELECT id FROM time_entries WHERE id > :s AND employee_id = :e", s=start, e=HELENE).fetchall():
        q("DELETE FROM km_daily_entries WHERE time_entry_id = :i", i=i)
        q("DELETE FROM audit_log WHERE entity_type = 'time_entry' AND entity_id = :i", i=i)
        q("DELETE FROM time_entries WHERE id = :i", i=i)
    q("DELETE FROM terminal_geraete WHERE id = :g", g=gid)
    q("DELETE FROM app_settings WHERE key = 'terminal_offline'")
    if alt_einst is not None:
        q("INSERT INTO app_settings (key, value, updated_at) VALUES ('terminal_offline', :v, now())", v=alt_einst)
    db.commit()
    db.close()
print(f"FEHLER: {fehler}" if fehler else "ALLES OK")
sys.exit(1 if fehler else 0)

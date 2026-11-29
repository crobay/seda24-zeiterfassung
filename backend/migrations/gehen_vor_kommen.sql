-- Gehen vor Kommen verhindern (Drazen 29.11.2026, 6 Novemberbuchungen mit Gehen-Datum im alten Monat):
-- keine neue Buchung und keine Aenderung von Kommen/Gehen, nach der Gehen vor Kommen liegt - egal ueber welchen Weg
-- (Cockpit, klassischer Dialog, Korrekturantrag, MA-App, Telegram, SQL). Alte Zeilen mit Gehen vor Kommen bleiben
-- (14 Altfaelle Mai-Okt): sie lassen sich weiter bearbeiten, solange Kommen/Gehen gleich bleiben oder dabei repariert werden.
-- Fehlercode SD400 -> das Backend macht daraus HTTP 400 mit Klartext. Idempotent.

SET client_min_messages = warning;

CREATE OR REPLACE FUNCTION gehen_vor_kommen_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.check_out IS NULL OR NEW.check_in IS NULL OR NEW.check_out >= NEW.check_in THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.check_in IS NOT DISTINCT FROM OLD.check_in AND NEW.check_out IS NOT DISTINCT FROM OLD.check_out THEN
        RETURN NEW;   -- Altfall, Zeiten unveraendert (z. B. nur Notiz/Satz geaendert)
    END IF;
    RAISE EXCEPTION 'ZEITPRUEFUNG: Gehen (%) liegt vor Kommen (%) – bitte Datum/Uhrzeit prüfen',
        to_char(NEW.check_out, 'DD.MM.YYYY HH24:MI'), to_char(NEW.check_in, 'DD.MM.YYYY HH24:MI')
        USING ERRCODE = 'SD400';
END $$;

DROP TRIGGER IF EXISTS gehen_vor_kommen ON time_entries;
CREATE TRIGGER gehen_vor_kommen BEFORE INSERT OR UPDATE OF check_in, check_out ON time_entries
    FOR EACH ROW EXECUTE FUNCTION gehen_vor_kommen_trigger();

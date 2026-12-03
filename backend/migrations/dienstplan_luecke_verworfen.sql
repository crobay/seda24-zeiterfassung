-- Dienstplan: einzelne Luecke "nur diese Woche" entfernen (Drazen 03.12.2026 17:29). Die Vorlage bleibt unveraendert;
-- gespeichert wird je Datum/Objekt/Mitarbeiter, wer/wann; Wiederherstellen setzt aufgehoben_am (Eintrag bleibt stehen).
-- Idempotent; auf LIVE erst nach GO (als postgres).
CREATE TABLE IF NOT EXISTS dienstplan_luecke_verworfen (
    id             SERIAL PRIMARY KEY,
    datum          DATE NOT NULL,
    object_id      INTEGER NOT NULL REFERENCES objects(id),
    employee_id    INTEGER NOT NULL REFERENCES employees(id),
    vorlage_id     INTEGER,                         -- Vorlage-Eintrag zur Info (keine FK: Vorlage darf sich aendern)
    verworfen_von  INTEGER NOT NULL,
    verworfen_am   TIMESTAMP NOT NULL DEFAULT now(),
    aufgehoben_von INTEGER,
    aufgehoben_am  TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS dienstplan_luecke_verworfen_aktiv
    ON dienstplan_luecke_verworfen (datum, object_id, employee_id) WHERE aufgehoben_am IS NULL;
ALTER TABLE dienstplan_luecke_verworfen OWNER TO seda24_user;

-- Terminal speichert Stempel bei fehlendem Netz und reicht sie nach (Drazen 30.11.2026 20:45: vor Ort kaum Mobilfunk,
-- alle haengen am Lidl-WLAN). terminal_stempel = Doppelschutz: jede Stempel-ID des Tablets wird genau einmal gebucht.
-- warte_* = was das Tablet beim letzten Abgleich noch nicht senden konnte (Telegram nach 10 Min).
-- Idempotent; auf LIVE erst nach GO (als postgres).
CREATE TABLE IF NOT EXISTS terminal_stempel (
    stempel_id    VARCHAR(64) PRIMARY KEY,
    geraet_id     INTEGER NOT NULL REFERENCES terminal_geraete(id),
    employee_id   INTEGER NOT NULL,
    aktion        VARCHAR(10) NOT NULL,
    geraet_zeit   TIMESTAMP NOT NULL,
    gespeichert   TIMESTAMP,
    eingang       TIMESTAMP NOT NULL DEFAULT now(),
    status        VARCHAR(12) NOT NULL,          -- gebucht | abgelehnt
    time_entry_id INTEGER,
    grund         TEXT
);
ALTER TABLE terminal_stempel OWNER TO seda24_user;
ALTER TABLE terminal_geraete ADD COLUMN IF NOT EXISTS warte_anzahl INTEGER NOT NULL DEFAULT 0;
ALTER TABLE terminal_geraete ADD COLUMN IF NOT EXISTS warte_aeltester TIMESTAMP;

-- Terminal-PIN selbst vergeben (Drazen 30.11.2026 16:13: "jeder kriegt eine Start-PIN und vergibt dann selber, wie beim
-- Passwort. Ich vergebe keine PIN."). art = 'start' (Start-PIN, beim ersten Stempeln Pflicht zu aendern) | 'eigen'.
-- Die Start-PIN wird nicht gespeichert: nur ihr bcrypt-Hash + ein Zufallswert (start_nonce); angezeigt wird sie nur dem
-- MA selbst, berechnet aus Server-Schluessel + start_nonce. Idempotent; auf LIVE erst nach GO (als postgres).
ALTER TABLE terminal_pin ADD COLUMN IF NOT EXISTS art VARCHAR(10) NOT NULL DEFAULT 'eigen';
ALTER TABLE terminal_pin ADD COLUMN IF NOT EXISTS start_nonce VARCHAR(32);

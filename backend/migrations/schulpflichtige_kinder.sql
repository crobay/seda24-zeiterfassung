-- Kennzeichen "schulpflichtige Kinder" je Mitarbeiter fuer den Schulferien-Hinweis beim Urlaub (Drazen 12.12.2026)
-- Nur Hinweis, blockiert nichts. Vorbelegung (Jana D0022, Azra D0036 = ja) separat mit Audit: tools/kinder_vorbelegen.py
ALTER TABLE employees ADD COLUMN IF NOT EXISTS schulpflichtige_kinder boolean NOT NULL DEFAULT false;

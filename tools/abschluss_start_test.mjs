// NUR DEV: Monatsabschluss startet im Monat, der gerade dran ist (Drazen 30.11.2026: "Jedes Mal kommt Oktober, dann
// erschrecke ich"). Datumsregeln: tools/abschluss_startmonat_test.py (services/monatsabschluss.startmonat).
// Hier im Browser: Start ohne ?monat = Monat vom Server, aelterer offener Monat nur als kleiner Hinweis (klickbar),
// ?monat=... gilt weiter. Legt in dev_cockpit kurz eine Zeile September 2026 'offen' an (abgeschlossene Monate sind per
// DB-Waechter gesperrt) und loescht sie danach, falls es sie vorher nicht gab.
// Aufruf (aus backend/): CK_TOKEN=$(venv/bin/python ../tools/dev_token.py <admin-mail>) node ../tools/abschluss_start_test.mjs <ordner>
import path from 'path';
import { execFileSync } from 'child_process';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT] = process.argv.slice(2);
const TOKEN = process.env.CK_TOKEN;
const BASE = 'https://dev.seda.de';
const sql = (q) => execFileSync('sudo', ['-n', '-u', 'postgres', 'psql', '-d', 'dev_cockpit', '-X', '-tA', '-c', q], { cwd: '/tmp' }).toString().trim();
let fehler = 0;
const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; };
const heute = new Date();
const erwartet = (() => {   // gleiche Regel wie der Server (Status Vormonat aus dev_cockpit)
  const vm = new Date(heute.getFullYear(), heute.getMonth() - 1, 15).toLocaleDateString('sv-SE').slice(0, 7);
  const akt = heute.toLocaleDateString('sv-SE').slice(0, 7);
  return heute.getDate() <= 20 && sql(`SELECT status FROM monatsabschluss WHERE monat = '${vm}'`) !== 'abgeschlossen' ? vm : akt;
})();
const sepVorher = sql("SELECT count(*) FROM monatsabschluss WHERE monat = '2026-09'") !== '0';
const b = await chromium.launch();
const js = [];
try {
  const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  p.on('pageerror', (e) => js.push(e.message));
  await p.goto(`${BASE}/login`);
  await p.evaluate((tk) => { localStorage.setItem('token', tk); localStorage.setItem('userRole', 'admin'); }, TOKEN);
  await p.goto(`${BASE}/cockpit/abschluss`);
  await p.waitForSelector('[data-monat]', { timeout: 20000 });
  ok(`ohne ?monat: Start im Monat, der dran ist (${erwartet})`, (await p.getAttribute('[data-monat]', 'data-monat')) === erwartet);
  ok('kein Hinweis, wenn aeltere Monate abgeschlossen', sepVorher || await p.locator('[data-aeltere-offen]').count() === 0);
  await p.screenshot({ path: path.join(OUT, 'start.png') });

  if (!sepVorher) sql("INSERT INTO monatsabschluss (monat) VALUES ('2026-09')");
  await p.reload();
  await p.waitForSelector('[data-monat]', { timeout: 20000 });
  ok('September offen: trotzdem Start im aktuellen Monat', (await p.getAttribute('[data-monat]', 'data-monat')) === erwartet);
  await p.waitForSelector('[data-aeltere-offen]', { timeout: 10000 });
  ok('kleiner Hinweis "Noch nicht abgeschlossen: September 2026"', (await p.textContent('[data-aeltere-offen]')).includes('September 2026'));
  await p.screenshot({ path: path.join(OUT, 'hinweis.png') });
  await p.click('[data-aelter="2026-09"]');
  await p.waitForFunction(() => document.querySelector('[data-monat]')?.getAttribute('data-monat') === '2026-09');
  ok('Klick auf den Hinweis oeffnet September', true);

  await p.goto(`${BASE}/cockpit/abschluss?monat=2026-10`);
  await p.waitForSelector('[data-monat="2026-10"]', { timeout: 20000 });
  ok('?monat=2026-10 gilt weiter', true);
  ok('keine JS-Fehler', js.length === 0, js.slice(0, 3).join(' | '));
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
} finally {
  await b.close();
  if (!sepVorher) sql("DELETE FROM monatsabschluss WHERE monat = '2026-09' AND status = 'offen' AND erzeugt_am IS NULL");
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

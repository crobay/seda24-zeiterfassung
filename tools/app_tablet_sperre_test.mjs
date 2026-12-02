// NUR DEV (Drazen 02.12.2026 09:18): Mitarbeiter-App an einem Objekt mit Tablet - statt KOMMEN/GEHEN der Hinweis
// "Für <Objekt> bitte am Tablet im Putzraum stempeln" + eigenes Kuerzel; "Zeit nachtragen" bleibt; ohne Netz kein
// Offline-Stempel in der App. Ohne Tablet am Objekt: KOMMEN wie bisher. T9999 (iPhone 15) am Objekt TEST BrowserStack (25),
// dafuer kurz ein Test-Tablet an Objekt 25. Schicht, Eintraege und Tablet werden am Ende geloescht.
// Aufruf (aus backend/): CK_TOKEN=$(venv/bin/python ../tools/dev_token.py <T9999-mail>) node ../tools/app_tablet_sperre_test.mjs <ordner>
import path from 'path';
import { execFileSync } from 'child_process';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium, devices } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT] = process.argv.slice(2);
const TOKEN = process.env.CK_TOKEN;
const BASE = 'https://dev.seda.de';
const OBJ = 25;
const sql = (q) => execFileSync('sudo', ['-n', '-u', 'postgres', 'psql', '-d', 'dev_cockpit', '-X', '-tA', '-c', q], { cwd: '/tmp' }).toString().trim();
const EMP = sql("SELECT id FROM employees WHERE personal_nr = 'T9999'");
const MAX_TE = sql('SELECT coalesce(max(id),0) FROM time_entries');
const MAX_S = sql('SELECT coalesce(max(id),0) FROM schedules');
if (sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND (check_out IS NULL OR check_in >= current_date - 1)`) !== '0') { console.log('T9999 hat offene/heutige Eintraege - Abbruch'); process.exit(1); }
let fehler = 0;
const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; return c; };
const p2 = (n) => String(n).padStart(2, '0');
const jetzt = new Date();
const von = new Date(jetzt.getTime() - 5 * 60000), bis = new Date(jetzt.getTime() + 120 * 60000);
const hm = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
if (bis.getDate() !== von.getDate()) { console.log('Test braucht Schicht am selben Tag'); process.exit(1); }
const KZ = execFileSync('venv/bin/python', ['-c', `import sys; sys.path.insert(0,'.')
from dotenv import load_dotenv; load_dotenv('.env')
from app.db.database import SessionLocal; from app.services import terminal as tm
print(tm.kuerzel_alle(SessionLocal()).get(${EMP}))`]).toString().trim();
const ONAME = sql(`SELECT name FROM objects WHERE id = ${OBJ}`);

const { defaultBrowserType: _d, ...iphone } = devices['iPhone 15'];
const browser = await chromium.launch();
let GID = null;
async function seite() {
  const ctx = await browser.newContext({ ...iphone, locale: 'de-DE', timezoneId: 'Europe/Berlin', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => ok('kein JS-Fehler', false, e.message));
  await page.goto(BASE + '/login');
  await page.evaluate((tk) => { localStorage.clear(); localStorage.setItem('token', tk); localStorage.setItem('userRole', 'mitarbeiter'); }, TOKEN);
  await page.goto(BASE + '/dashboard');
  await page.locator('[data-ek-zustand]').first().waitFor();
  await page.waitForTimeout(1200);
  return { ctx, page };
}
const knopf = (page, n) => page.getByRole('button', { name: n, exact: true });
const shot = async (page, n) => {
  await page.locator('[data-ek-zustand]').first().evaluate((el) => el.scrollIntoView({ block: 'start' })).catch(() => {});
  await page.evaluate(() => window.scrollBy(0, -170));
  await page.screenshot({ path: path.join(OUT, `${n}.png`) });
};
console.log(`App-Tablet-Sperre DEV (T9999, Objekt ${OBJ}, Kuerzel ${KZ}), Schicht ${hm(von)}–${hm(bis)}`);
try {
  sql(`INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status)
       VALUES (${EMP}, ${OBJ}, current_date, extract(dow from current_date)::int, '${hm(von)}', '${hm(bis)}', 2, 'normal')`);
  // a) ohne Tablet: KOMMEN wie bisher
  let { ctx, page } = await seite();
  ok('ohne Tablet am Objekt: KOMMEN-Knopf wie bisher', await knopf(page, 'KOMMEN').isVisible());
  ok('... kein Tablet-Hinweis', await page.locator('[data-ek-tablet]').count() === 0);
  await ctx.close();
  // b) mit Tablet: Hinweis + Kuerzel statt KOMMEN
  GID = sql(`INSERT INTO terminal_geraete (object_id, name, token_hash, zuletzt_gesehen) VALUES (${OBJ}, 'Test-Tablet App', md5(random()::text), now()) RETURNING id`).split('\n')[0];
  ({ ctx, page } = await seite());
  const h = page.locator('[data-ek-tablet]');
  ok('mit Tablet: Hinweis statt KOMMEN', await h.isVisible() && !(await knopf(page, 'KOMMEN').isVisible()));
  const txt = (await h.textContent()) || '';
  ok(`Text "Für ${ONAME} bitte am Tablet im Putzraum stempeln"`, txt.includes(`Für ${ONAME} bitte am Tablet im Putzraum stempeln.`), txt);
  ok(`eigenes Kuerzel ${KZ}`, (await page.locator('[data-ek-tablet-kuerzel]').textContent()) === KZ);
  ok('"Zeit nachtragen" bleibt', await page.getByRole('button', { name: 'Zeit nachtragen / Meine Zeit stimmt nicht' }).isVisible());
  await shot(page, '1_kommen_tablet');
  // ohne Netz: weiter kein KOMMEN (kein Offline-Stempel in der App)
  await ctx.setOffline(true);
  await page.waitForTimeout(800);
  ok('ohne Netz: weiter Hinweis, kein KOMMEN', await h.isVisible() && !(await knopf(page, 'KOMMEN').isVisible()));
  ok('nichts in der Warteschlange', await page.evaluate(() => (localStorage.getItem('bie2_offline_queue') || '[]') === '[]' || JSON.parse(localStorage.getItem('bie2_offline_queue') || '[]').length === 0));
  await ctx.setOffline(false);
  await ctx.close();
  // c) am Tablet eingestempelt: Zaehler laeuft, statt GEHEN der Hinweis
  sql(`INSERT INTO time_entries (employee_id, object_id, check_in) VALUES (${EMP}, ${OBJ}, now() - interval '3 minutes')`);
  ({ ctx, page } = await seite());
  ok('eingestempelt (Tablet): Zustand gehen', (await page.locator('[data-ek-zustand]').first().getAttribute('data-ek-zustand')) === 'gehen');
  ok('... Hinweis statt GEHEN', await page.locator('[data-ek-tablet]').isVisible() && !(await knopf(page, 'GEHEN').isVisible()));
  ok('... "Arbeitszeit läuft" sichtbar', await page.getByText('Arbeitszeit läuft').isVisible());
  await shot(page, '2_gehen_tablet');
  await ctx.close();
  // d) Tablet widerrufen: GEHEN wieder in der App
  sql(`UPDATE terminal_geraete SET widerrufen_am = now() WHERE id = ${GID}`);
  ({ ctx, page } = await seite());
  ok('Tablet widerrufen: GEHEN wieder in der App', await knopf(page, 'GEHEN').isVisible());
  await ctx.close();
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
} finally {
  await browser.close();
  sql(`DELETE FROM time_entries WHERE employee_id = ${EMP} AND id > ${MAX_TE}`);
  sql(`UPDATE time_entries SET schedule_id = NULL WHERE schedule_id IN (SELECT id FROM schedules WHERE employee_id = ${EMP} AND id > ${MAX_S})`);
  sql(`DELETE FROM push_notifications WHERE schedule_id IN (SELECT id FROM schedules WHERE employee_id = ${EMP} AND id > ${MAX_S})`);
  sql(`DELETE FROM schedules WHERE employee_id = ${EMP} AND id > ${MAX_S}`);
  if (GID) sql(`DELETE FROM terminal_geraete WHERE id = ${GID}`);
  const rest = sql(`SELECT (SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND id > ${MAX_TE}) + (SELECT count(*) FROM schedules WHERE employee_id = ${EMP} AND id > ${MAX_S}) + (SELECT count(*) FROM terminal_geraete WHERE name = 'Test-Tablet App')`);
  ok('aufgeraeumt', rest === '0', rest);
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

// NUR DEV: Terminal bei Netzausfall + Einspringer per Handy (Drazen 30.11.2026 20:42). T9999, Test-Objekt 25, Tablet quer.
// 1) Einspringer: Admin traegt T9999 per Cockpit-Schnittstelle (wie am Handy) fuer in 1 Std. ein -> Kachel ohne Freischaltung.
// 2) Kommen mit Netz: gruen "Gebucht – am Server angekommen HH:MM" = Zeit in der DB; Netzanzeige oben gruen.
// 3) Netz weg (Drazen 20:45): Gehen + Kommen ORANGE "Gespeichert um HH:MM", PIN verschluesselt auf dem Tablet.
// 4) Netz zurueck: automatisch gesendet, gruen "am Server angekommen", DB mit Tablet-Zeit. 5) Doppelschutz.
// 6) Antwort geht verloren -> gespeichert -> nachgereicht ohne Doppelbuchung. 7) falsche PIN ohne Netz -> abgelehnt.
// 8) Fallback App: T9999 stempelt in der eigenen App, obwohl am Objekt ein Terminal angemeldet ist.
// Am Ende werden Testbuchungen, Plan, Test-Terminal, T9999-PIN und Protokolle in dev_cockpit geloescht.
// Aufruf (aus backend/): CK_TOKEN=$(venv/bin/python ../tools/dev_token.py <admin-mail>) node ../tools/terminal_netz_test.mjs <ordner>
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT] = process.argv.slice(2);
const TOKEN = process.env.CK_TOKEN;
const BASE = 'https://dev.seda.de';
const API = `${BASE}/api/v1`;
fs.mkdirSync(OUT, { recursive: true });
const sql = (q) => execFileSync('sudo', ['-n', '-u', 'postgres', 'psql', '-d', 'dev_cockpit', '-X', '-tA', '-F', '|', '-c', q], { cwd: '/tmp' }).toString().trim();
const EMP = sql("SELECT id FROM employees WHERE personal_nr = 'T9999'");
const EMAIL = sql(`SELECT u.email FROM users u JOIN employees e ON e.user_id = u.id WHERE e.id = ${EMP}`);
const MA_TOKEN = execFileSync('venv/bin/python', ['../tools/dev_token.py', EMAIL]).toString().trim().split('\n').pop();
const START_ID = Number(sql('SELECT coalesce(max(id),0) FROM time_entries'));
const START_G = Number(sql('SELECT coalesce(max(id),0) FROM terminal_geraete'));
const START_A = Number(sql('SELECT coalesce(max(id),0) FROM audit_log'));
const START_S = Number(sql('SELECT coalesce(max(id),0) FROM schedules'));
let fehler = 0;
const ok = (name, cond, info = '') => { console.log(`  [${cond ? 'OK ' : 'XX '}] ${name}${info ? ' - ' + info : ''}`); if (!cond) fehler++; return cond; };
const api = async (m, p, body, tk = TOKEN, extra = {}) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if (sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND check_out IS NULL`) !== '0') { console.log('T9999 ist eingestempelt - Abbruch'); process.exit(1); }
if (sql(`SELECT count(*) FROM terminal_pin WHERE employee_id = ${EMP}`) !== '0') { console.log('T9999 hat schon eine PIN - Abbruch'); process.exit(1); }
if (sql(`SELECT count(*) FROM schedules WHERE employee_id = ${EMP} AND date = current_date`) !== '0') { console.log('T9999 heute schon eingeplant - Abbruch'); process.exit(1); }
const PIN = '2580';
const hhmm = (d) => d.toTimeString().slice(0, 5);

const browser = await chromium.launch();
const jsFehler = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  userAgent: 'Mozilla/5.0 (Linux; Android 14; TB311FU) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
const tab = await ctx.newPage();
tab.on('pageerror', (e) => jsFehler.push(e.message));
const kachel = '[data-term-kachel="T.IE"]';
const shot = (n) => tab.screenshot({ path: path.join(OUT, `${n}.png`) });
const waehlen = async () => { await tab.click(kachel); for (const z of PIN) await tab.click(`[data-term-taste="${z}"]`); };

const ws = () => tab.evaluate(() => JSON.parse(localStorage.getItem('terminal_warteschlange') || '[]'));
const entries = () => sql(`SELECT id, to_char(check_in, 'HH24:MI:SS'), coalesce(to_char(check_out, 'HH24:MI:SS'), '-'), quelle FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID} ORDER BY id`).split('\n').filter(Boolean).map((z) => z.split('|'));
const sek = (a, b) => Math.abs((new Date(`2000-01-01T${a}`) - new Date(`2000-01-01T${b}`)) / 1000);

try {
  const reg = await api('POST', '/terminal/registrieren', { object_id: 25, name: 'Netz-Test Tablet' });
  const T = reg.data?.token;
  ok('Test-Terminal Objekt 25', reg.status === 200 && !!T);
  await api('PUT', '/terminal/mein-pin', { pin: PIN, pin2: PIN }, MA_TOKEN);
  await tab.goto(`${BASE}/terminal`);
  await tab.evaluate((t) => localStorage.setItem('terminal_token', t), T);
  await tab.goto(`${BASE}/terminal`);
  await tab.waitForSelector('[data-term-start]', { timeout: 20000 });
  ok('Netzanzeige oben gruen "Netz ok"', (await tab.getAttribute('[data-term-netz]', 'data-term-netz')) === 'ok');
  ok('vorher keine Kachel T9999', await tab.locator(kachel).count() === 0);

  console.log('1) Einspringer per Handy fuer in 1 Std.');
  const ab = new Date(Date.now() + 60 * 60000); ab.setMinutes(ab.getMinutes() - (ab.getMinutes() % 5), 0, 0);
  const bis = new Date(Math.min(ab.getTime() + 2 * 3600000, new Date().setHours(23, 55, 0, 0)));
  const sp = await api('POST', '/admin/schedules', { employee_id: Number(EMP), object_id: 25, date: new Date().toLocaleDateString('sv-SE'),
    start_time: hhmm(ab), end_time: hhmm(bis), status: 'normal', is_driver: false, notes: 'Terminal-Browsertest' });
  ok('Dienstplan-Eintrag ueber Cockpit-Schnittstelle (wie Handy)', sp.status === 200, `${hhmm(ab)}–${hhmm(bis)}`);
  const t0 = Date.now();
  await tab.waitForSelector(kachel, { timeout: 25000 });
  ok('Kachel erscheint ohne Freischaltung/Neuladen', true, `${Math.round((Date.now() - t0) / 1000)} s`);

  console.log('2) Kommen mit Netz');
  await waehlen();
  await tab.waitForSelector('[data-term-knopf="kommen"]');
  await tab.click('[data-term-knopf="kommen"]');
  await tab.waitForSelector('[data-term-gebucht]');
  let e = entries();
  const gruen = await tab.textContent('[data-term-gebucht]');
  ok('gruen "Gebucht – am Server angekommen HH:MM" = DB-Zeit', e.length === 1 && gruen.includes(`am Server angekommen ${e[0][1].slice(0, 5)}`), gruen);
  await shot('01_gebucht');
  await tab.click('[data-term-fertig]');
  await tab.waitForSelector('[data-term-start]');
  await tab.waitForTimeout(2000);   // Tablet-Uhr ist nur auf die Sekunde abgeglichen: Gehen nicht in derselben Sekunde wie Kommen

  console.log('3) Netz weg: Gehen + wieder Kommen werden gespeichert');
  await ctx.setOffline(true);
  await tab.waitForSelector('[data-term-netz="weg"]', { timeout: 20000 });
  ok('Netzanzeige rot + Hinweis "Stempeln geht trotzdem"', (await tab.textContent('[data-term-offline]')).includes('gespeichert'));
  ok('Namen bleiben (letzte Liste)', await tab.isVisible(kachel));
  await shot('02_kein_netz_start');
  await waehlen();
  await tab.waitForSelector('[data-term-knopf="gehen"]', { timeout: 5000 });
  ok('ohne Netz: nur GEHEN (Tablet weiss: zuletzt Kommen), mit Hinweis', await tab.isVisible('[data-term-knopf-offline]') && await tab.locator('[data-term-knopf="kommen"]').count() === 0);
  const tGehen = new Date();
  await tab.click('[data-term-knopf="gehen"]');
  await tab.waitForSelector('[data-term-gespeichert]');
  const orange = await tab.textContent('[data-term-gespeichert]');
  ok('ORANGE "Gespeichert um HH:MM – wird gesendet, sobald Netz da ist" + Name', /Gespeichert um \d\d:\d\d – wird gesendet, sobald Netz da ist/.test(orange) && orange.includes('T.IE'), orange.slice(0, 90));
  await shot('03_gespeichert_orange');
  let q = await ws();
  ok('1 Stempel auf dem Tablet gespeichert', q.length === 1 && q[0].aktion === 'gehen');
  ok('PIN nicht im Klartext gespeichert', !JSON.stringify(q).includes(`"${PIN}"`) && q[0].pin.length > 100);
  ok('am Server noch nichts', entries()[0][2] === '-');
  await tab.click('[data-term-fertig]');
  await tab.waitForSelector('[data-term-start]');
  ok('oben "1 Stempel wartet"', (await tab.getAttribute('[data-term-warten]', 'data-term-warten')) === '1');
  ok('Kachel: nur Kuerzel, kein Status (Datenschutz)', (await tab.textContent(kachel)).trim() === 'T.IE');
  await tab.waitForTimeout(2000);
  await waehlen();
  await tab.waitForSelector('[data-term-knopf="kommen"]', { timeout: 5000 });
  await tab.click('[data-term-knopf="kommen"]');
  await tab.waitForSelector('[data-term-gespeichert]');
  await tab.click('[data-term-fertig]');
  q = await ws();
  ok('2 Stempel warten', q.length === 2);
  const payload = q.map(({ name, ...x }) => x);

  console.log('4) Netz zurueck: automatisch senden');
  await ctx.setOffline(false);
  await tab.waitForSelector('[data-term-nachgereicht="ok"]', { timeout: 25000 });
  await tab.waitForFunction(() => document.querySelectorAll('[data-term-nachgereicht]').length === 2, null, { timeout: 20000 });
  const banner = await tab.locator('[data-term-nachgereicht]').allTextContents();
  ok('gruen "am Server angekommen" fuer beide, ohne Name/Zeit', banner.length === 2 && banner.every((b) => /am Server angekommen/.test(b) && !/\d\d:\d\d|T\.IE|Test/.test(b)), banner.join(' | '));
  await shot('04_nachgereicht');
  e = entries();
  ok('DB: Gehen mit Tablet-Zeit (±5 s)', e[0][2] !== '-' && sek(e[0][2], tGehen.toTimeString().slice(0, 8)) <= 5, `${e[0][2]} vs ${tGehen.toTimeString().slice(0, 8)}`);
  ok('DB: neues Kommen, quelle terminal', e.length === 2 && e[1][2] === '-' && e.every((z) => z[3] === 'terminal'));
  ok('Warteschlange leer, Anzeige weg', (await ws()).length === 0 && await tab.locator('[data-term-warten]').count() === 0);
  const prot = sql(`SELECT count(*) FROM audit_log WHERE id > ${START_A} AND details LIKE '%ohne Netz gespeichert, am Server angekommen%'`);
  ok('Protokoll: "ohne Netz gespeichert, am Server angekommen"', prot === '2');

  console.log('5) Doppelschutz');
  const noch = await api('POST', '/terminal/nachreichen', { stempel: payload }, null, { 'X-Terminal-Token': T });
  ok('nochmal gesendet: als gebucht bestaetigt, nichts doppelt', noch.data.ergebnisse.every((x) => x.status === 'gebucht') && entries().length === 2);

  console.log('6) Antwort geht verloren (Server hat gebucht)');
  await waehlen();
  await tab.waitForSelector('[data-term-knopf="gehen"]');
  await tab.route('**/api/v1/terminal/stempeln', async (r) => { await r.fetch(); await r.abort('internetdisconnected'); });
  await tab.click('[data-term-knopf="gehen"]');
  await tab.waitForSelector('[data-term-gespeichert]');
  await tab.unroute('**/api/v1/terminal/stempeln');
  ok('Tablet zeigt orange (Antwort nicht da)', true);
  await tab.click('[data-term-fertig]');
  await tab.waitForFunction(() => JSON.parse(localStorage.getItem('terminal_warteschlange') || '[]').length === 0, null, { timeout: 25000 });
  e = entries();
  ok('nachgereicht: genau 1 Gehen, keine Doppelbuchung', e.length === 2 && e[1][2] !== '-', JSON.stringify(e));

  console.log('7) Falsche PIN ohne Netz');
  await ctx.setOffline(true);
  await tab.waitForSelector('[data-term-netz="weg"]', { timeout: 20000 });
  await tab.click(kachel); for (const z of '1357') await tab.click(`[data-term-taste="${z}"]`);
  await tab.waitForSelector('[data-term-knopf="kommen"]');
  ok('ohne Netz nach Gehen: nur KOMMEN (kein Gehen vor einem Kommen)', await tab.locator('[data-term-knopf="gehen"]').count() === 0);
  ok('Hinweis "Gehen ohne Netz nur nach Kommen an diesem Tablet"', await tab.isVisible('[data-term-offline-nur-kommen]'));
  await tab.click('[data-term-knopf="kommen"]');
  await tab.waitForSelector('[data-term-gespeichert]');
  await tab.click('[data-term-fertig]');
  await ctx.setOffline(false);
  await tab.waitForSelector('[data-term-nachgereicht="abgelehnt"]', { timeout: 25000 });
  ok('rot "T.IE: Nicht gebucht – bitte Rosi oder Drazen melden"', (await tab.textContent('[data-term-nachgereicht="abgelehnt"]')).includes('T.IE: Nicht gebucht – bitte Rosi oder Drazen melden'));
  ok('nichts gebucht, Grund gespeichert', entries().length === 2 && sql(`SELECT grund FROM terminal_stempel WHERE geraet_id > ${START_G} AND status = 'abgelehnt' ORDER BY eingang DESC LIMIT 1`) === 'PIN falsch');
  await shot('05_abgelehnt');

  console.log('7b) Gehen vor Kommen (Server lehnt ab) -> abgelehnt, nicht endlos wiederholen');
  // Objekt mit Tablet: Kommen per App gesperrt (Drazen 02.12.2026) -> Kommen wie vom Tablet direkt anlegen
  const an0 = await api('POST', '/time-entries/check-in', { object_id: 25 }, MA_TOKEN);
  ok('Kommen (App) am Tablet-Objekt abgelehnt (403)', an0.status === 403, `${an0.status}`);
  sql(`INSERT INTO time_entries (employee_id, object_id, check_in) VALUES (${EMP}, 25, now())`);
  const { publicEncrypt, constants, randomUUID } = await import('crypto');
  const st0 = await api('GET', '/terminal/start', null, null, { 'X-Terminal-Token': T });
  const sid = randomUUID(); const vor = new Date(Date.now() - 90000);
  const pinEnc = publicEncrypt({ key: Buffer.from(st0.data.offline_schluessel, 'base64'), format: 'der', type: 'spki', padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(JSON.stringify({ pin: PIN, id: sid, e: Number(EMP) }))).toString('base64');
  const st = { id: sid, employee_id: Number(EMP), aktion: 'gehen', zeit: vor.toISOString(), gespeichert: vor.toISOString(), pin: pinEnc };   // wie das Tablet (UTC)
  const r1 = await api('POST', '/terminal/nachreichen', { stempel: [st] }, null, { 'X-Terminal-Token': T });
  const x1 = r1.data?.ergebnisse?.[0] || {};
  ok('Gehen 90 s vor dem Kommen -> "abgelehnt" (nicht "spaeter")', x1.status === 'abgelehnt' && /liegt vor dem Kommen/.test(x1.grund), JSON.stringify(x1));
  const r2 = await api('POST', '/terminal/nachreichen', { stempel: [st] }, null, { 'X-Terminal-Token': T });
  ok('nochmal gesendet: bleibt abgelehnt, keine zweite Meldung', r2.data.ergebnisse[0].status === 'abgelehnt' && sql(`SELECT count(*) FROM terminal_stempel WHERE stempel_id = '${sid}'`) === '1');
  ok('Buchung bleibt offen (Gehen nicht gebucht)', sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID} AND check_out IS NULL`) === '1');

  // Seit 02.12.2026 (Drazen): Objekt mit Tablet -> KOMMEN/GEHEN in der App gesperrt, nur am Tablet (kein App-Fallback mehr)
  console.log('8) Eigene App, Terminal am Objekt angemeldet: App-Stempel gesperrt');
  const aus = await api('POST', '/time-entries/check-out', {}, MA_TOKEN);
  ok('Gehen in der App gesperrt (403, Hinweis Tablet)', aus.status === 403 && /am Tablet/.test(aus.data?.detail || ''), `${aus.status} ${aus.data?.detail}`);
  const an = await api('POST', '/time-entries/check-in', { object_id: 25 }, MA_TOKEN);
  ok('Kommen in der App gesperrt (403)', an.status === 403, `${an.status}`);
  sql(`UPDATE time_entries SET check_out = now() WHERE employee_id = ${EMP} AND id > ${START_ID} AND check_out IS NULL`);
  const aus2 = await api('POST', '/time-entries/check-out', {}, MA_TOKEN);
  ok('App: Gehen ohne Kommen abgelehnt (4xx, kein Endlos-Wiederholen)', aus2.status === 400, `${aus2.status} ${aus2.data?.detail}`);
  ok('keine JS-Fehler', jsFehler.length === 0, jsFehler.slice(0, 3).join(' | '));
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
  await shot('99_fehler').catch(() => {});
} finally {
  await browser.close();
  sql(`DELETE FROM audit_log WHERE id > ${START_A} AND (action LIKE 'terminal_%' OR entity_type IN ('terminal_pin', 'terminal_geraet'))`);
  sql(`DELETE FROM audit_log WHERE id > ${START_A} AND entity_type = 'time_entry' AND entity_id > ${START_ID}`);
  sql(`DELETE FROM audit_log WHERE id > ${START_A} AND entity_type = 'schedule' AND entity_id > ${START_S}`);
  sql(`DELETE FROM km_daily_entries WHERE employee_id = ${EMP} AND time_entry_id > ${START_ID}`);
  sql(`DELETE FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID}`);
  sql(`DELETE FROM schedules WHERE employee_id = ${EMP} AND id > ${START_S}`);
  sql(`DELETE FROM terminal_stempel WHERE geraet_id > ${START_G}`);
  sql(`DELETE FROM terminal_geraete WHERE id > ${START_G}`);
  sql(`DELETE FROM terminal_pin WHERE employee_id = ${EMP}`);
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

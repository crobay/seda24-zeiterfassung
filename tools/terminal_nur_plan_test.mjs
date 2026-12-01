// NUR DEV: Terminal zeigt nur MA laut Dienstplan (Drazen 30.11.2026 20:33: "Die sollen wirklich nur die Leute sehen, die
// wirklich stempeln" / Einspringer = im Dienstplan eintragen). T9999, Test-Objekt 25 (TEST BrowserStack), Tablet quer + hoch.
// Ablauf: ohne Plan -> keine Kachel, keine Suche, /pin 403 (zaehlt nicht als Fehlversuch) -> Plan an anderem Objekt -> weiter
// nichts -> Plan an Objekt 25 -> Kachel erscheint ohne Neuladen (Abgleich 15 s) -> Kommen -> Plan geloescht -> Kachel bleibt
// zum Gehen. Am Ende werden Testbuchungen, Plan, Test-Terminal, T9999-PIN und Protokolle in dev_cockpit geloescht.
// Aufruf (aus backend/): CK_TOKEN=$(venv/bin/python ../tools/dev_token.py <admin-mail>) node ../tools/terminal_nur_plan_test.mjs <ordner>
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
const planen = (obj) => sql(`INSERT INTO schedules (employee_id, object_id, date, start_time, end_time, planned_hours, status, notes)
  VALUES (${EMP}, ${obj}, current_date, '00:05', '23:55', 23.8, 'normal', 'Terminal-Browsertest') RETURNING id`).split('\n')[0];
const PIN = '2580';

const browser = await chromium.launch();
const jsFehler = [];
const tablet = async (w, h) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, serviceWorkers: 'block',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X210) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => jsFehler.push(e.message));
  return p;
};
const kachel = '[data-term-kachel="T.IE"]';
const ohneQuerscroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

try {
  console.log('Vorbereitung');
  const reg = await api('POST', '/terminal/registrieren', { object_id: 25, name: 'Plan-Test Tablet' });
  const T = reg.data?.token;
  ok('Test-Terminal Objekt 25', reg.status === 200 && !!T);
  const tk = { 'X-Terminal-Token': T };
  await api('PUT', '/terminal/mein-pin', { pin: PIN, pin2: PIN }, MA_TOKEN);
  ok('T9999 hat eigene PIN', sql(`SELECT art FROM terminal_pin WHERE employee_id = ${EMP}`) === 'eigen');

  console.log('Nicht eingeplant');
  const quer = await tablet(1280, 800);
  await quer.goto(`${BASE}/terminal`);
  await quer.evaluate((t) => localStorage.setItem('terminal_token', t), T);
  await quer.goto(`${BASE}/terminal`);
  await quer.waitForSelector('[data-term-start]', { timeout: 20000 });
  ok('keine Kachel T9999', await quer.locator(kachel).count() === 0);
  ok('kein Knopf "Andere Mitarbeiter", kein Suchfeld', await quer.locator('[data-term-andere], [data-term-suche]').count() === 0);
  ok('Hinweis Einspringer', (await quer.textContent('[data-term-hinweis]')).includes('Rosi oder Drazen'));
  await quer.screenshot({ path: path.join(OUT, '01_quer_niemand.png') });
  const su = await api('GET', '/terminal/suche?q=Test', null, null, tk);
  ok('Namenssuche am Server weg', su.status === 404 || su.status === 405, String(su.status));
  const pr = await api('POST', '/terminal/pin', { employee_id: Number(EMP), pin: PIN }, null, tk);
  ok('PIN nicht eingeplant -> 403 mit Text', pr.status === 403 && /nicht im Dienstplan/.test(pr.data?.detail), `${pr.status} ${pr.data?.detail}`);
  ok('zaehlt nicht als Fehlversuch', sql(`SELECT coalesce(fehler, 0) FROM terminal_pin WHERE employee_id = ${EMP}`) === '0');

  console.log('Plan an anderem Objekt');
  const anderes = sql("SELECT id FROM objects WHERE id NOT IN (25, 999, 19) AND coalesce(is_active, true) ORDER BY id LIMIT 1");
  planen(anderes);
  const st = await api('GET', '/terminal/start', null, null, tk);
  ok(`eingeplant an Objekt ${anderes}: nicht am Terminal 25`, !st.data.kacheln.some((k) => k.employee_id === Number(EMP)));
  ok('PIN weiter 403', (await api('POST', '/terminal/pin', { employee_id: Number(EMP), pin: PIN }, null, tk)).status === 403);

  console.log('Einspringer: Plan an Objekt 25');
  const sid = planen(25);
  const t0 = Date.now();
  await quer.waitForSelector(kachel, { timeout: 25000 });
  ok('Kachel erscheint ohne Neuladen', true, `${Math.round((Date.now() - t0) / 1000)} s`);
  // Datenschutz (Drazen 01.12.2026 20:07): Startseite nur Kuerzel - keine Namen, Schicht-/Stempelzeiten, kein Status
  ok('Kachel nur Kuerzel "TIE" (kein Name, keine Schicht)', (await quer.textContent(kachel)).trim() === 'T.IE');
  const sd = await api('GET', '/terminal/start', null, null, tk);
  ok('Server schickt je Kachel nur employee_id + Kuerzel + da (true/false)', sd.data.kacheln.every((k) => Object.keys(k).sort().join() === 'da,employee_id,name' && typeof k.da === 'boolean'), JSON.stringify(sd.data.kacheln[0]));
  ok('nicht eingestempelt: kein Signal', await quer.locator(`${kachel}[data-term-da]`).count() === 0);
  ok('Startseite ohne Uhrzeiten/Nachnamen (ausser Kopf-Uhr)', !/\d\d:\d\d|iPhone|da seit|✓/.test(await quer.textContent('[data-term-start]')));
  ok('quer: kein waagrechtes Scrollen', await ohneQuerscroll(quer));
  await quer.screenshot({ path: path.join(OUT, '02_quer_eingeplant.png') });
  await quer.click(kachel);
  ok('PIN-Seite: nur Kuerzel', (await quer.textContent('[data-term-pin-name]')).trim() === 'T.IE');
  for (const z of PIN) await quer.click(`[data-term-taste="${z}"]`);
  await quer.waitForSelector('[data-term-knopf="kommen"]');
  ok('nach PIN: eigene Schicht sichtbar', (await quer.textContent('[data-term-eigen-schicht]')).includes('Deine Schicht heute: 00:05–23:55'));
  await quer.screenshot({ path: path.join(OUT, '02b_quer_nach_pin.png') });
  await quer.click('[data-term-knopf="kommen"]');
  await quer.waitForSelector('[data-term-fertig="kommen"]');
  await quer.click('[data-term-fertig]');
  await quer.waitForSelector(`${kachel}[data-term-da]`, { timeout: 20000 });
  const sig = await quer.evaluate((sel) => { const el = document.querySelector(sel); const a = getComputedStyle(el, '::after');
    return { schrift: getComputedStyle(el).color, bild: getComputedStyle(el).backgroundImage, haken: a.content, text: el.textContent }; }, kachel);
  ok('eingestempelt: Karte dunkelblau + weisse Schrift, kein Haekchen/Text/Zeit', sig.schrift === 'rgb(255, 255, 255)' && sig.bild.includes('gradient') && !String(sig.haken).includes('✓') && sig.text.trim() === 'T.IE', JSON.stringify(sig));
  await quer.screenshot({ path: path.join(OUT, '02c_quer_eingestempelt.png') });
  ok('KOMMEN gebucht', sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID} AND object_id = 25 AND quelle = 'terminal' AND check_out IS NULL`) === '1');

  console.log('Plan geloescht, MA noch eingestempelt');
  sql(`DELETE FROM schedules WHERE id = ${sid}`);
  const hoch = await tablet(800, 1280);
  await hoch.goto(`${BASE}/terminal`);
  await hoch.evaluate((t) => localStorage.setItem('terminal_token', t), T);
  await hoch.goto(`${BASE}/terminal`);
  await hoch.waitForSelector(kachel, { timeout: 20000 });
  ok('Kachel bleibt zum Gehen, ohne "da seit"/Haken', (await hoch.textContent(kachel)).trim() === 'T.IE');
  ok('hoch: kein waagrechtes Scrollen', await ohneQuerscroll(hoch));
  await hoch.screenshot({ path: path.join(OUT, '03_hoch_da.png') });
  await hoch.click(kachel);
  for (const z of PIN) await hoch.click(`[data-term-taste="${z}"]`);
  await hoch.waitForSelector('[data-term-knopf="gehen"]');
  ok('nach PIN: eigenes "Eingestempelt seit HH:MM"', /Eingestempelt seit \d\d:\d\d/.test(await hoch.textContent('[data-term-status]')));
  await hoch.screenshot({ path: path.join(OUT, '04_hoch_gehen.png') });
  await hoch.click('[data-term-knopf="gehen"]');
  await hoch.waitForSelector('[data-term-fertig="gehen"]');
  ok('GEHEN gebucht', sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID} AND check_out IS NULL`) === '0');
  await hoch.click('[data-term-fertig]');
  await hoch.waitForSelector('[data-term-start]');
  await hoch.waitForTimeout(500);
  ok('danach (ausgestempelt, nicht eingeplant): Kachel weg', await hoch.locator(kachel).count() === 0);
  const st2 = await api('GET', '/terminal/start', null, null, tk);
  ok('Server: ausgestempelt -> kein da', !st2.data.kacheln.some((k) => k.employee_id === Number(EMP) && k.da));
  await hoch.screenshot({ path: path.join(OUT, '05_hoch_niemand.png') });
  ok('keine JS-Fehler', jsFehler.length === 0, jsFehler.slice(0, 3).join(' | '));
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
} finally {
  await browser.close();
  sql(`DELETE FROM audit_log WHERE id > ${START_A} AND (action LIKE 'terminal_%' OR entity_type IN ('terminal_pin', 'terminal_geraet'))`);
  sql(`DELETE FROM audit_log WHERE id > ${START_A} AND entity_type = 'time_entry' AND entity_id > ${START_ID}`);
  sql(`DELETE FROM km_daily_entries WHERE employee_id = ${EMP} AND time_entry_id > ${START_ID}`);
  sql(`DELETE FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID}`);
  sql(`DELETE FROM schedules WHERE employee_id = ${EMP} AND id > ${START_S} AND notes = 'Terminal-Browsertest'`);
  sql(`DELETE FROM terminal_stempel WHERE geraet_id > ${START_G}`);
  sql(`DELETE FROM terminal_geraete WHERE id > ${START_G}`);
  sql(`DELETE FROM terminal_pin WHERE employee_id = ${EMP}`);
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

// NUR DEV: Terminal-PIN selbst vergeben (Drazen 30.11.2026 16:13). T9999 (Test-Objekt 25, TEST BrowserStack).
// Ablauf: App (Handy): Start-PIN-Karte + Mehr › Meine Stempeluhr-PIN -> Cockpit (PC): Status "Start-PIN aktiv", keine PIN
// sichtbar -> Terminal (Tablet quer): Start-PIN -> Pflicht eigene PIN (1234 abgelehnt, ungleich abgelehnt) -> KOMMEN/GEHEN
// -> App: Status eigen, aendern (Regeln) -> Fehlversuche -> Cockpit "gesperrt" -> "PIN zuruecksetzen" -> Start-PIN neu.
// Protokoll ohne PIN-Werte. Am Ende werden Testbuchungen, Test-Terminal, T9999-PIN und Protokolle in dev_cockpit geloescht.
// Aufruf (aus backend/): CK_TOKEN=$(venv/bin/python ../tools/dev_token.py <admin-mail>) node ../tools/terminal_pin_test.mjs <ordner>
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
let fehler = 0;
const ok = (name, cond, info = '') => { console.log(`  [${cond ? 'OK ' : 'XX '}] ${name}${info ? ' - ' + info : ''}`); if (!cond) fehler++; return cond; };
const api = async (m, p, body, tk = TOKEN, extra = {}) => {
  const r = await fetch(`${API}${p}`, { method: m, headers: { 'Content-Type': 'application/json', ...(tk ? { Authorization: `Bearer ${tk}` } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if (sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND check_out IS NULL`) !== '0') { console.log('T9999 ist eingestempelt - Abbruch'); process.exit(1); }
if (sql(`SELECT count(*) FROM terminal_pin WHERE employee_id = ${EMP}`) !== '0') { console.log('T9999 hat schon eine PIN - Abbruch'); process.exit(1); }

// Terminal zeigt nur MA laut Dienstplan (seit 30.11.2026 20:33): T9999 heute an Objekt 25 einplanen, am Ende wieder weg
const SCHED = sql(`INSERT INTO schedules (employee_id, object_id, date, start_time, end_time, planned_hours, status, notes)
                   VALUES (${EMP}, 25, current_date, '00:05', '23:55', 23.8, 'normal', 'Terminal-Browsertest') RETURNING id`).split('\n')[0];
const browser = await chromium.launch();
const jsFehler = [];
const neueSeite = async (w, h, mobil, ua) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: mobil, hasTouch: mobil, serviceWorkers: 'block', ...(ua ? { userAgent: ua } : {}) });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => jsFehler.push(e.message));
  return p;
};
const appSeite = async (w, h) => {
  const p = await neueSeite(w, h, true);
  await p.goto(`${BASE}/login`);
  await p.evaluate(([tk, em]) => { localStorage.clear(); localStorage.setItem('token', tk); localStorage.setItem('userEmail', em); localStorage.setItem('userRole', 'mitarbeiter'); }, [MA_TOKEN, EMAIL]);
  await p.goto(`${BASE}/dashboard`);
  return p;
};
const pinAusDb = () => sql(`SELECT art || '|' || coalesce(start_nonce, '') FROM terminal_pin WHERE employee_id = ${EMP}`);
let geraetToken = null;
const NEU = '5827', NEU2 = '6390';

try {
  console.log('Vorher');
  const r0 = await api('GET', '/terminal/mein-pin', null, MA_TOKEN);
  ok('ohne Terminal am Objekt: keine Start-PIN von selbst', r0.status === 200 && r0.data.status === 'keine' && !r0.data.relevant, JSON.stringify(r0.data));
  const reg = await api('POST', '/terminal/registrieren', { object_id: 25, name: 'PIN-Test Tablet' });
  geraetToken = reg.data.token;
  ok('Test-Terminal registriert (Objekt 25)', reg.status === 200 && !!geraetToken);

  console.log('App (Handy 390)');
  const app = await appSeite(390, 844);
  const karte = app.locator('[data-pin-karte]');
  await karte.waitFor({ timeout: 20000 });
  const startPin = (await app.textContent('[data-pin-start]')).trim();
  ok('Start-PIN-Karte "Deine Start-PIN für die Stempeluhr: xxxx – bitte ändern"', /^\d{4}$/.test(startPin) && (await karte.textContent()).includes('Bitte ändern'), startPin.replace(/\d/g, '•'));
  ok('DB: art=start, PIN nur als Hash (kein Klartext in terminal_pin)', pinAusDb().startsWith('start|') && sql(`SELECT count(*) FROM terminal_pin WHERE employee_id = ${EMP} AND (pin_hash LIKE '%${startPin}%' OR start_nonce LIKE '%${startPin}%')`) === '0');
  await app.screenshot({ path: path.join(OUT, '01_app_karte_handy.png') });
  await app.locator('nav, div').filter({ hasText: /^Mehr$/ }).last().click().catch(() => app.click('text=Mehr'));
  await app.click('[data-menu-pin]');
  await app.waitForSelector('[data-pin-dialog-start]');
  ok('Mehr › Meine Stempeluhr-PIN zeigt dieselbe Start-PIN', (await app.textContent('[data-pin-dialog-start]')).includes(startPin));
  ok('App: "Dein Kürzel am Tablet: T.IE"', (await app.textContent('[data-pin-kuerzel]')).includes('Dein Kürzel am Tablet: T.IE'));
  await app.screenshot({ path: path.join(OUT, '02_app_dialog_start_handy.png') });
  await app.click('[aria-label="Schließen"]');

  console.log('Cockpit (PC 1400)');
  const ck = await neueSeite(1400, 900, false);
  await ck.goto(`${BASE}/login`);
  await ck.evaluate((tk) => { localStorage.setItem('token', tk); localStorage.setItem('userRole', 'admin'); }, TOKEN);
  await ck.goto(`${BASE}/cockpit/terminal`);
  await ck.waitForSelector('[data-term-cockpit]');
  await ck.fill('[data-term-ma-suche]', 'Test iPhone');
  const zeile = ck.locator('[data-term-ma="Test iPhone"]');
  ok('Status "Start-PIN aktiv"', (await zeile.textContent()).includes('Start-PIN aktiv'));
  ok('Cockpit zeigt keine PIN (Zeile ohne 4er-Ziffernfolge)', !/\b\d{4}\b/.test((await zeile.textContent()).replace(/\d\d\.\d\d\.\d\d/g, '')), (await zeile.textContent()).trim());
  ok('kein Feld "PIN setzen" mehr', await ck.locator('[data-term-pin-eingabe], [data-term-zufall]').count() === 0);
  const ckApi = await api('GET', '/cockpit/terminal');
  ok('Cockpit-API liefert keine PIN', !JSON.stringify(ckApi.data).includes(`"${startPin}"`) && !('pin' in (ckApi.data.pins.find((p) => String(p.id) === EMP) || {})));
  const vorgabe = await api('PUT', `/cockpit/terminal/pins/${EMP}`, { pin: '4711' });
  ok('Cockpit kann keine PIN vorgeben (nur Start-PIN, Antwort ohne PIN)', vorgabe.status === 200 && !JSON.stringify(vorgabe.data).match(/\d{4}/));
  const startPin2 = (await api('GET', '/terminal/mein-pin', null, MA_TOKEN)).data.start_pin;
  ok('…dabei neue Start-PIN (nicht 4711)', /^\d{4}$/.test(startPin2) && startPin2 !== '4711');
  await ck.screenshot({ path: path.join(OUT, '03_cockpit_start_pc.png') });

  console.log('Terminal (Tablet quer 1280)');
  const tab = await neueSeite(1280, 800, true, 'Mozilla/5.0 (Linux; Android 14; SM-X210) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  await tab.goto(`${BASE}/terminal`);
  await tab.evaluate((t) => localStorage.setItem('terminal_token', t), geraetToken);
  await tab.goto(`${BASE}/terminal`);
  const tippe = async (pin) => { for (const z of pin) await tab.click(`[data-term-taste="${z}"]`); };
  const waehle = async () => {
    await tab.click('[data-term-kachel="T.IE"]'); await tab.waitForSelector('[data-term-pin-name]');
  };
  await tab.waitForSelector('[data-term-start]', { timeout: 20000 });
  await waehle();
  await tippe(startPin2);
  await tab.waitForFunction(() => document.querySelector('[data-term-pin-titel]')?.textContent.includes('Neue eigene PIN'), null, { timeout: 8000 });
  ok('Start-PIN -> Pflicht: neue eigene PIN', true);
  ok('noch nicht gestempelt', sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID}`) === '0');
  await tab.screenshot({ path: path.join(OUT, '04_terminal_neue_pin.png') });
  await tippe('1234');
  await tab.waitForSelector('[data-term-fehler]');
  ok('1234 abgelehnt', (await tab.textContent('[data-term-fehler]')).includes('leicht'));
  await tippe(NEU);
  await tab.waitForFunction(() => document.querySelector('[data-term-pin-titel]')?.textContent.includes('wiederholen'));
  await tippe('5828');
  await tab.waitForFunction(() => document.querySelector('[data-term-pin-titel]')?.textContent.includes('Neue eigene PIN'));
  ok('ungleich -> von vorn', (await tab.textContent('[data-term-fehler]')).includes('Nicht gleich'));
  await tippe(NEU); await tab.waitForFunction(() => document.querySelector('[data-term-pin-titel]')?.textContent.includes('wiederholen'));
  await tippe(NEU);
  await tab.waitForSelector('[data-term-knopf="kommen"]');
  ok('gespeichert, dann KOMMEN-Knopf', await tab.isVisible('[data-term-pin-neu-ok]'));
  ok('DB: art=eigen, Start-Wert weg', pinAusDb() === 'eigen|');
  await tab.screenshot({ path: path.join(OUT, '05_terminal_kommen.png') });
  await tab.click('[data-term-knopf="kommen"]');
  await tab.waitForSelector('[data-term-fertig="kommen"]');
  ok('KOMMEN gebucht (quelle terminal)', sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID} AND quelle = 'terminal'`) === '1');
  await tab.click('[data-term-fertig]'); await tab.waitForSelector('[data-term-start]');
  await waehle();
  await tippe(startPin2);
  await tab.waitForSelector('[data-term-fehler]');
  ok('alte Start-PIN gilt nicht mehr', (await tab.textContent('[data-term-fehler]')).includes('PIN falsch'));
  await tippe(NEU);
  await tab.waitForSelector('[data-term-knopf="gehen"]');
  ok('mit eigener PIN direkt GEHEN (kein Wechsel)', !(await tab.isVisible('[data-term-pin-neu-ok]')));
  await tab.click('[data-term-knopf="gehen"]');
  await tab.waitForSelector('[data-term-fertig="gehen"]');
  ok('GEHEN gebucht', sql(`SELECT count(*) FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID} AND check_out IS NULL`) === '0');
  await tab.click('[data-term-fertig]');

  console.log('App: eigene PIN aendern (Tablet hoch 1024)');
  const app2 = await appSeite(1024, 1366);
  await app2.waitForTimeout(2500);
  ok('keine Start-PIN-Karte mehr', await app2.locator('[data-pin-karte]').count() === 0);
  await app2.click('text=Mehr'); await app2.click('[data-menu-pin]');
  await app2.waitForSelector('[data-pin-dialog-eigen]');
  ok('Status: eigene PIN', true);
  for (const [a, b, soll] of [['0000', '0000', 'leicht'], ['9876', '9876', 'leicht'], [NEU2, '6391', 'nicht gleich']]) {
    await app2.fill('[data-pin-neu1]', a); await app2.fill('[data-pin-neu2]', b); await app2.click('[data-pin-speichern]');
    await app2.waitForSelector('[data-pin-fehler]');
    ok(`App lehnt ${a}/${b} ab`, (await app2.textContent('[data-pin-fehler]')).toLowerCase().includes(soll));
  }
  const srv = await api('PUT', '/terminal/mein-pin', { pin: '1111', pin2: '1111' }, MA_TOKEN);
  ok('Server lehnt 1111 auch ab (400)', srv.status === 400);
  await app2.fill('[data-pin-neu1]', NEU2); await app2.fill('[data-pin-neu2]', NEU2); await app2.click('[data-pin-speichern]');
  await app2.waitForSelector('[data-pin-ok]');
  ok('App: neue PIN gespeichert', true);
  await app2.screenshot({ path: path.join(OUT, '06_app_pin_geaendert_tablet.png') });
  const pr = await api('POST', '/terminal/pin', { employee_id: Number(EMP), pin: NEU2 }, null, { 'X-Terminal-Token': geraetToken });
  ok('Terminal nimmt die in der App geaenderte PIN', pr.status === 200 && !!pr.data.schein && !pr.data.pin_wechsel);

  console.log('Sperre + Zuruecksetzen');
  for (let i = 0; i < 5; i++) await api('POST', '/terminal/pin', { employee_id: Number(EMP), pin: '2580' }, null, { 'X-Terminal-Token': geraetToken });
  await ck.reload(); await ck.waitForSelector('[data-term-cockpit]'); await ck.fill('[data-term-ma-suche]', 'Test iPhone');
  ok('Cockpit: "gesperrt nach Fehlversuchen"', (await zeile.textContent()).includes('gesperrt nach Fehlversuchen'));
  await ck.screenshot({ path: path.join(OUT, '07_cockpit_gesperrt_pc.png') });
  ck.once('dialog', (d) => d.accept());
  await ck.click('[data-term-pin-reset="Test iPhone"]');
  await ck.waitForTimeout(1200);
  ok('nach "PIN zurücksetzen": Start-PIN aktiv, Sperre weg', (await zeile.textContent()).includes('Start-PIN aktiv') && pinAusDb().startsWith('start|'));
  const neu = (await api('GET', '/terminal/mein-pin', null, MA_TOKEN)).data;
  ok('MA sieht neue Start-PIN in der App', neu.status === 'start' && /^\d{4}$/.test(neu.start_pin) && neu.start_pin !== startPin2);

  console.log('Protokoll');
  const prot = sql(`SELECT action || ' ' || coalesce(details, '') || ' ' || coalesce(old_value::text, '') || ' ' || coalesce(new_value::text, '') FROM audit_log WHERE id > ${START_A} AND action LIKE 'terminal_pin%'`);
  ok('Einträge: Start-PIN, selbst gesetzt (Terminal/App)', /terminal_pin_start/.test(prot) && /Terminal 'PIN-Test Tablet'/.test(prot) && /\(App\)/.test(prot), prot.split('\n').length + ' Einträge');
  ok('Protokoll ohne PIN-Werte', ![startPin, startPin2, NEU, NEU2, neu.start_pin].some((x) => prot.includes(x)));
  ok('keine JS-Fehler', jsFehler.length === 0, jsFehler.slice(0, 3).join(' | '));
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
} finally {
  await browser.close();
  sql(`DELETE FROM audit_log WHERE id > ${START_A} AND (action LIKE 'terminal_%' OR entity_type IN ('terminal_pin', 'terminal_geraet'))`);
  sql(`DELETE FROM audit_log WHERE id > ${START_A} AND entity_type = 'time_entry' AND entity_id > ${START_ID}`);
  sql(`DELETE FROM time_entries WHERE employee_id = ${EMP} AND id > ${START_ID}`);
  sql(`DELETE FROM terminal_stempel WHERE geraet_id > ${START_G}`);
  sql(`DELETE FROM terminal_geraete WHERE id > ${START_G}`);
  sql(`DELETE FROM terminal_pin WHERE employee_id = ${EMP}`);
  sql(`DELETE FROM schedules WHERE id = ${SCHED}`);
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

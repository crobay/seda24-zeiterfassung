// NUR DEV (Drazen 03.12.2026 17:29): "Lücke entfernen (nur diese Woche)" im Cockpit-Dienstplan, PC 1600 + Handy (iPhone 15).
// Luecke Mi 09.12.2026 Bie2 Zyumbyul anklicken -> Knopf neben "Speichern" -> Luecke schwach/durchgestrichen "nicht nötig"
// + "Wiederherstellen" -> wieder offen. Kein Gruen, Text statt nur Farbe. Raeumt Testzeilen am Ende auf.
// Aufruf (aus backend/): CK_TOKEN=$(venv/bin/python ../tools/dev_token.py <admin-mail>) node ../tools/luecke_verwerfen_ui.mjs <ordner>
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium, devices } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'https://dev.seda.de';
const sql = (q) => execFileSync('sudo', ['-n', '-u', 'postgres', 'psql', '-d', 'dev_cockpit', '-X', '-tA', '-c', q], { cwd: '/tmp' }).toString().trim();
const EMP = sql("SELECT id FROM employees WHERE personal_nr = 'D0038'");
const MAX_V = sql('SELECT coalesce(max(id),0) FROM dienstplan_luecke_verworfen');
const MAX_A = sql('SELECT coalesce(max(id),0) FROM audit_log');
const VMD5 = () => sql("SELECT md5(string_agg(m::text, '|' ORDER BY id)) FROM master_schedule_entries m");
const V0 = VMD5();
// DEV: KW 50 ist dort noch ungeplant (dann zeigt die Ansicht nur "Woche noch nicht geplant" statt einzelner Luecken) ->
// kurz eine Schicht Helene Mo 07.12. Bie2 anlegen, am Ende geloescht
const MAX_S = sql('SELECT coalesce(max(id),0) FROM schedules');
const HEL = sql("SELECT id FROM employees WHERE personal_nr = 'D0039'");
sql(`INSERT INTO schedules (employee_id, object_id, date, weekday, start_time, end_time, planned_hours, status)
     VALUES (${HEL}, 20, '2026-12-07', 1, '12:55', '16:25', 3.5, 'normal')`);
let fehler = 0;
const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; return c; };
// "gruen" = Gruenanteil deutlich ueber Rot und Blau
const gruen = (rgb) => { const m = (rgb || '').match(/\d+/g); if (!m) return false; const [r, g, b] = m.map(Number); return g > r + 30 && g > b + 30; };
const browser = await chromium.launch();
const js = [];
const { defaultBrowserType: _d, ...iphone } = devices['iPhone 15'];
try {
  for (const [name, opts] of [['pc_1600', { viewport: { width: 1600, height: 1000 } }], ['handy_iphone15', iphone]]) {
    console.log(name);
    const ctx = await browser.newContext({ ...opts, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
    const p = await ctx.newPage();
    p.setDefaultTimeout(20000);
    p.on('pageerror', (e) => js.push(e.message));
    await p.goto(`${BASE}/login`);
    await p.evaluate((x) => { localStorage.setItem('token', x); localStorage.setItem('userRole', 'admin'); localStorage.setItem('ck_dp_ansicht', 'tage'); }, process.env.CK_TOKEN);
    await p.goto(`${BASE}/cockpit/dienstplan?start=2026-12-07`);
    const sel = `[data-tag="2026-12-09"] .ck-gap:has-text("Zyumbyul")`;
    const chip = p.locator(sel).first();
    await chip.waitFor();
    const nVor = await p.locator('[data-luecke]:not([data-verworfen])').count();
    await chip.scrollIntoViewIfNeeded();
    await chip.click();
    const weg = p.locator('[data-luecke-weg]');
    ok('Dialog: Knopf "Lücke entfernen (nur diese Woche)" neben Speichern', await weg.isVisible() && (await weg.textContent()).includes('Lücke entfernen (nur diese Woche)'));
    const bb = await weg.boundingBox();
    ok('Knopf gross genug zum Tippen', bb && bb.height >= 32, bb && `${Math.round(bb.width)}x${Math.round(bb.height)}`);
    await p.screenshot({ path: path.join(OUT, `${name}_1_dialog.png`) });
    await weg.click();
    const v = p.locator(`${sel}[data-verworfen]`);
    await v.waitFor();
    const m = await v.evaluate((el) => {
      const s = el.querySelector('s'); const cs = getComputedStyle(el); const b = el.querySelector('[data-luecke-wieder]');
      return { text: el.innerText, strich: s && getComputedStyle(s).textDecorationLine.includes('line-through'), farbe: cs.color, rand: cs.borderTopColor,
        tagFarbe: getComputedStyle(el.querySelector('.ck-gap-tag')).color, deck: parseFloat(getComputedStyle(el.querySelector('.ck-gap-tag')).opacity),
        knopf: b && b.getBoundingClientRect().height, knopfText: b && b.innerText };
    });
    ok('verworfen: "nicht nötig" + durchgestrichen', m.text.includes('nicht nötig') && m.strich, m.text.replace(/\s+/g, ' '));
    ok('verworfen: schwach (gedimmt)', m.deck < 1, `Deckkraft ${m.deck}`);
    ok('kein Gruen (Text, Rand, Hinweis)', ![m.farbe, m.rand, m.tagFarbe].some(gruen), `${m.farbe} / ${m.rand} / ${m.tagFarbe}`);
    ok('Knopf "Wiederherstellen" da, am Handy >= 40 px', m.knopfText?.includes('Wiederherstellen') && m.knopf >= (name.startsWith('handy') ? 40 : 28), `${m.knopf}px`);
    ok('Lueckenzahl eins weniger', await p.locator('[data-luecke]:not([data-verworfen])').count() === nVor - 1);
    ok('Plan-Status: "1 nicht nötig"', (await p.locator('[data-verworfen-n]').textContent())?.includes('1 nicht nötig'));
    ok('DB: eine Zeile, Vorlage unveraendert', sql(`SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > ${MAX_V} AND aufgehoben_am IS NULL`) === '1' && VMD5() === V0);
    await v.scrollIntoViewIfNeeded();
    await p.screenshot({ path: path.join(OUT, `${name}_2_verworfen.png`) });
    // verworfene Luecke anklicken oeffnet keinen Dialog (nur der Knopf)
    await v.locator('.ck-gap-tag').click();
    await p.waitForTimeout(300);
    ok('verworfene Luecke oeffnet keinen Schicht-Dialog', await p.locator('[data-luecke-weg]').count() === 0 && await p.locator('.ck-dialog, [role="dialog"]').count() === 0);
    await v.locator('[data-luecke-wieder]').click();
    await p.locator(`${sel}:not([data-verworfen])`).waitFor();
    ok('Wiederherstellen: Luecke wieder offen', await p.locator('[data-luecke]:not([data-verworfen])').count() === nVor);
    ok('DB: aufgehoben, Vorlage unveraendert', sql(`SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > ${MAX_V} AND aufgehoben_am IS NULL`) === '0' && VMD5() === V0);
    ok('kein Querscrollen', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await ctx.close();
  }
  ok('keine JS-Fehler', js.length === 0, js.slice(0, 3).join(' | '));
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
} finally {
  await browser.close();
  sql(`DELETE FROM push_notifications WHERE schedule_id IN (SELECT id FROM schedules WHERE id > ${MAX_S} AND employee_id = ${HEL})`);
  sql(`DELETE FROM schedules WHERE id > ${MAX_S} AND employee_id = ${HEL} AND date = '2026-12-07'`);
  sql(`DELETE FROM dienstplan_luecke_verworfen WHERE id > ${MAX_V}`);
  sql(`DELETE FROM audit_log WHERE id > ${MAX_A} AND action IN ('luecke_verworfen', 'luecke_wiederhergestellt')`);
  ok('aufgeraeumt', sql(`SELECT (SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > ${MAX_V}) + (SELECT count(*) FROM schedules WHERE id > ${MAX_S})`) === '0');
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

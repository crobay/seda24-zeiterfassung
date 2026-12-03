// NUR DEV (Drazen 03.12.2026 17:29): "Lücke entfernen (nur diese Woche)" im Cockpit-Dienstplan, PC 1600 + Handy (iPhone 15).
// Luecke Mi 09.12.2026 Bie2 Zyumbyul anklicken -> Knopf neben "Speichern" -> Luecke ganz ausgeblendet (Drazen 04.12. 00:05),
// Plan-Status "1 nicht nötig" anklickbar -> Liste mit "Wiederherstellen" -> wieder offen; "Rückgängig" im Hinweis. Kein Gruen, Text statt nur Farbe. Raeumt Testzeilen am Ende auf.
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
    const nVor = await p.locator('[data-luecke]').count();
    await chip.scrollIntoViewIfNeeded();
    await chip.click();
    const weg = p.locator('[data-luecke-weg]');
    ok('Dialog: Knopf "Lücke entfernen (nur diese Woche)" neben Speichern', await weg.isVisible() && (await weg.textContent()).includes('Lücke entfernen (nur diese Woche)'));
    const bb = await weg.boundingBox();
    ok('Knopf gross genug zum Tippen', bb && bb.height >= 32, bb && `${Math.round(bb.width)}x${Math.round(bb.height)}`);
    await p.screenshot({ path: path.join(OUT, `${name}_1_dialog.png`) });
    await weg.click();
    // Toast mit "Rückgängig" direkt nach dem Entfernen
    const undo = p.locator('.ck-toast').filter({ hasText: 'entfernt' }).last().locator('button', { hasText: 'Rückgängig' });
    ok('Hinweis mit "Rückgängig" nach dem Entfernen', await undo.waitFor({ timeout: 5000 }).then(() => true).catch(() => false));
    await p.locator('[data-verworfen-n]').waitFor();
    ok('entfernte Lücke ganz ausgeblendet (kein grau, kein durchgestrichen)', await p.locator(sel).count() === 0 && await p.locator('[data-verworfen]').count() === 0);
    ok('Lueckenzahl eins weniger', await p.locator('[data-luecke]').count() === nVor - 1);
    const st = p.locator('[data-verworfen-n]');
    const sm = await st.evaluate((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return { tag: el.tagName, text: el.innerText, farbe: cs.color, rand: cs.borderTopColor, h: r.height }; });
    ok('Plan-Status: klein "1 nicht nötig", anklickbar', sm.tag === 'BUTTON' && sm.text.includes('1 nicht nötig'), sm.text);
    ok('Plan-Status-Knopf tippbar (Handy >= 40 px)', sm.h >= (name.startsWith('handy') ? 40 : 28), `${sm.h}px`);
    ok('DB: eine Zeile, Vorlage unveraendert', sql(`SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > ${MAX_V} AND aufgehoben_am IS NULL`) === '1' && VMD5() === V0);
    await p.screenshot({ path: path.join(OUT, `${name}_2_ausgeblendet.png`) });
    await st.scrollIntoViewIfNeeded();
    await st.click();
    const li = p.locator('[data-entfernt-liste] li').first();
    await li.waitFor();
    const lt = (await li.innerText()).replace(/\s+/g, ' ');
    ok('Liste: Datum, Zeit, Objekt, Mitarbeiter', /Mi.*09\.12/.test(lt) && lt.includes('13:00') && /Bie2/.test(lt) && lt.includes('Zyumbyul'), lt);
    const b = li.locator('[data-luecke-wieder]');
    const bm = await b.evaluate((el) => ({ h: el.getBoundingClientRect().height, text: el.innerText, farbe: getComputedStyle(el).color, hg: getComputedStyle(el).backgroundColor }));
    ok('Knopf "Wiederherstellen" je Eintrag, am Handy >= 40 px', bm.text.includes('Wiederherstellen') && bm.h >= (name.startsWith('handy') ? 40 : 28), `${bm.h}px`);
    ok('kein Gruen (Status-Knopf, Liste)', ![sm.farbe, sm.rand, bm.farbe, bm.hg].some(gruen), `${sm.farbe} / ${bm.farbe} / ${bm.hg}`);
    await p.screenshot({ path: path.join(OUT, `${name}_3_liste.png`) });
    await b.click();
    await p.locator(sel).first().waitFor();
    ok('Wiederherstellen: Luecke wieder im Plan, Liste zu', await p.locator('[data-luecke]').count() === nVor && await p.locator('[data-entfernt-liste]').count() === 0);
    ok('Plan-Status ohne "nicht nötig"', await p.locator('[data-verworfen-n]').count() === 0);
    ok('DB: aufgehoben, Vorlage unveraendert', sql(`SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > ${MAX_V} AND aufgehoben_am IS NULL`) === '0' && VMD5() === V0);
    // "Rückgängig" im Hinweis: alte Hinweise ablaufen lassen, nochmal entfernen
    await p.waitForTimeout(7500);   // dann per Toast zurueck
    console.log('    (Schritt: Luecke erneut oeffnen)'); await p.locator(sel).first().click();
    console.log('    (Schritt: entfernen)'); await p.locator('[data-luecke-weg]').click();
    await p.locator('[data-verworfen-n]').waitFor();
    await p.screenshot({ path: path.join(OUT, `${name}_4_toast.png`) });
    console.log('    (Schritt: Rueckgaengig)'); await p.locator('.ck-toast').filter({ hasText: 'entfernt' }).last().locator('button', { hasText: 'Rückgängig' }).click();
    await p.locator(sel).first().waitFor();
    ok('"Rückgängig" im Hinweis stellt wieder her', await p.locator('[data-verworfen-n]').count() === 0 && sql(`SELECT count(*) FROM dienstplan_luecke_verworfen WHERE id > ${MAX_V} AND aufgehoben_am IS NULL`) === '0');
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

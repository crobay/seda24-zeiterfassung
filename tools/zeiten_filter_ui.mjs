// Cockpit > Zeiten: Filterzeile, Zeitraum, Summenkacheln, Sitzung merken, Handy einklappbar (Drazen 29.11.2026). Nur lesen.
// Aufruf: CK_TOKEN=... node zeiten_filter_ui.mjs <ordner> [BASE] [monat JJJJ-MM] [MA-Name] [erwartet Std.] [erwartet €]
import path from 'path';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT, BASE = 'https://dev.seda.de', MONAT = '2026-11', MA = 'Ljubica Stjepic', SOLL_H, SOLL_E] = process.argv.slice(2);
let fehler = 0;
const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; };
const zahl = (s) => Number(String(s).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.'));
const b = await chromium.launch();
const js = [];
for (const [w, h, mobil, tag] of [[1600, 1000, false, 'pc'], [1280, 800, true, 'tablet-quer'], [1024, 1366, true, 'tablet'], [390, 844, true, 'handy']]) {
  console.log(tag);
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: mobil, hasTouch: mobil });
  const p = await ctx.newPage();
  await p.route('**/api/**', (r) => (r.request().method() === 'GET' || r.request().url().includes('/auth/refresh') ? r.continue() : r.abort()));
  p.on('pageerror', (e) => js.push(`${tag}: ${e.message}`));
  await p.goto(`${BASE}/login`);
  await p.evaluate((x) => { localStorage.setItem('token', x); localStorage.setItem('userRole', 'admin'); sessionStorage.clear(); }, process.env.CK_TOKEN);
  await p.goto(`${BASE}/cockpit/zeiten?monat=${MONAT}&range=month`);
  const zeile = p.locator('[data-summe-zeile]'); await zeile.waitFor({ timeout: 20000 });
  await p.locator('.ck-table tbody tr').first().waitFor({ timeout: 20000 });
  const fz = p.locator('[data-filterzeile]');
  if (tag === 'handy') {
    ok('Handy: Filterzeile eingeklappt', !(await fz.isVisible()));
    await p.screenshot({ path: path.join(OUT, `zeiten_${tag}_zu.png`), fullPage: false });
    await p.locator('[data-filter-knopf]').click();
    ok('Handy: Klick auf "Filter" klappt auf', await fz.isVisible());
  } else ok('Filterzeile sichtbar', await fz.isVisible());
  const kh = async () => zahl(await p.locator('[data-summe-stunden] b').textContent());
  const ke = async () => zahl(await p.locator('[data-summe-betrag] b').textContent());
  const n = async () => p.locator('.ck-table tbody tr').count();
  const alleH = await kh(), alleN = await n();
  // Hinweis vorne als ⚠, Spalte "Hinweis" weg, Weg kurz, kein seitliches Scrollen (PC 1600 / Tablet quer 1280)
  const kopf = await p.$$eval('.ck-table thead th', (a) => a.map((x) => x.textContent.trim()));
  ok('Spalte "Hinweis" rechts entfernt, ⚠ vorne', !kopf.includes('Hinweis') && kopf[1].startsWith('Datum'), kopf.join(' | '));
  const warn = p.locator('.ck-table tbody [data-hinweis]');
  if (await warn.count()) ok('⚠ mit Tooltip', ((await warn.first().getAttribute('title')) || '').length > 3, await warn.first().getAttribute('title'));
  const wege = [...new Set(await p.locator('.ck-table tbody td[data-weg]').allTextContents())];
  ok('Weg kurz', wege.every((x) => ['Push', 'Auto', 'Manuell', 'App', 'Terminal', 'Nachtrag', ''].includes(x.trim())), wege.join(', '));
  if (w >= 1280) {
    const sc = await p.locator('.ck-table-wrap').evaluate((e) => [e.scrollWidth, e.clientWidth]);
    ok(`kein seitliches Scrollen (${w} px)`, sc[0] <= sc[1] + 1, `${sc[0]} / ${sc[1]}`);
  }
  ok('Summenkacheln da', alleH > 0 && (await ke()) > 0, `${alleH} Std. / ${await ke()} € / ${alleN} Einträge`);
  // Mitarbeiter
  await p.locator('[data-f="ma"]').selectOption({ label: MA });
  await p.waitForTimeout(200);
  const mh = await kh(), me = await ke();
  ok(`Filter Mitarbeiter ${MA}`, (await p.locator('.ck-table tbody tr td:nth-child(3)').allTextContents()).every((x) => x.includes(MA)), `${await n()} Einträge, ${mh} Std., ${me} €`);
  if (SOLL_H) ok(`Summen = Journal (${SOLL_H} Std. / ${SOLL_E} €)`, Math.abs(mh - Number(SOLL_H)) < 0.005 && Math.abs(me - Number(SOLL_E)) < 0.005);
  ok('Anzahl in der Kachel ("Std. · n Einträge")', (await p.locator('[data-summe-stunden]').textContent()).includes(`Std. · ${await n()} Einträge`), (await p.locator('[data-summe-stunden] div').textContent()).trim());
  if (tag === 'pc') await p.screenshot({ path: path.join(OUT, `zeiten_${tag}_ma.png`) });
  // + freie Suche kombiniert
  await p.locator('[data-f="ma"]').selectOption('');
  await p.locator('[data-suche]').fill('Fenster');
  await p.waitForTimeout(200);
  const artSp = await p.locator('.ck-table tbody tr').evaluateAll((tr) => tr.map((r) => r.innerText));
  ok('Freie Suche durchsucht Art ("Fenster")', artSp.length > 0 && artSp.every((x) => /Fenster/i.test(x)), `${artSp.length} Einträge`);
  await p.locator('[data-suche]').fill('15,50');
  await p.waitForTimeout(200);
  ok('Freie Suche durchsucht Satz ("15,50")', (await n()) > 0);
  await p.locator('[data-suche]').fill('');
  // Art + Erfassung + Buchungsart
  await p.locator('[data-f="art"]').selectOption('Unterhaltsreinigung');
  await p.locator('[data-f="erf"]').selectOption('push');
  await p.waitForTimeout(200);
  const pushRows = await p.locator('.ck-table tbody tr').evaluateAll((tr) => tr.map((r) => r.innerText));
  ok('Art Unterhalt + Erfassung Push kombiniert', pushRows.every((x) => /Push/i.test(x) && /Unterhalt/i.test(x)), `${pushRows.length} Einträge, ${await kh()} Std.`);
  ok('Filter-Knopf zählt aktive Filter', tag !== 'handy' || /\(2\)/.test(await p.locator('[data-filter-knopf]').textContent()));
  await p.locator('[data-f="art"]').selectOption(''); await p.locator('[data-f="erf"]').selectOption('');
  await p.locator('[data-f="typ"]').selectOption('urlaub');
  await p.waitForTimeout(200);
  const urlaub = await p.locator('.ck-table tbody tr').evaluateAll((tr) => tr.map((r) => r.innerText));
  ok('Buchungsart Urlaub', urlaub.every((x) => /Urlaub/i.test(x)), `${urlaub.length} Einträge`);
  await p.locator('[data-f="typ"]').selectOption('arbeit');
  await p.locator('[data-f="obj"]').selectOption({ index: 1 });
  await p.waitForTimeout(200);
  ok('Reset aktiv', await p.locator('[data-filter-reset]').isEnabled());
  await p.locator('[data-filter-reset]').click();
  await p.waitForTimeout(200);
  ok('Filter zurücksetzen -> alles wieder', (await n()) === alleN && (await kh()) === alleH, `${await n()} Einträge`);
  // Zeitraum
  for (const k of ['heute', 'week', '14', 'month']) {
    await p.locator(`[data-zr="${k}"]`).click();
    await p.waitForTimeout(600);
    const v = await p.locator('[data-von]').inputValue(), bi = await p.locator('[data-bis]').inputValue();
    const tage = Math.round((new Date(bi) - new Date(v)) / 86400000) + 1;
    ok(`Zeitraum ${k}`, k === 'heute' ? tage === 1 : k === 'week' ? tage === 7 : k === '14' ? tage === 14 : v.endsWith('-01'), `${v} – ${bi}`);
  }
  await p.locator('[data-von]').fill(`${MONAT}-10`);
  await p.locator('[data-bis]').fill(`${MONAT}-20`);
  await p.waitForTimeout(800);
  ok('Freies Von–Bis', p.url().includes('range=frei') && p.url().includes(`von=${MONAT}-10`) && p.url().includes(`bis=${MONAT}-20`));
  await p.locator('[data-monat-zurueck]').click(); await p.waitForTimeout(600);
  ok('Monatspfeil zurück -> ganzer Vormonat', p.url().includes('range=month') && !p.url().includes('von='));
  // Sitzung merken
  await p.goto(`${BASE}/cockpit/zeiten?monat=${MONAT}&range=month`); await zeile.waitFor({ timeout: 20000 });
  if (tag === 'handy') await p.locator('[data-filter-knopf]').click();
  await p.locator('[data-f="ma"]').selectOption({ label: MA });
  await p.locator('[data-suche]').fill('Unterhalt');
  await p.waitForTimeout(300);
  await p.goto(`${BASE}/cockpit/zeiten`); await zeile.waitFor({ timeout: 20000 });
  await p.waitForTimeout(800);
  if (tag === 'handy') ok('Handy nach Neuladen: Knopf zeigt aktive Filter', /\(2\)/.test(await p.locator('[data-filter-knopf]').textContent()));
  else ok('Sitzung: Filter + Zeitraum gemerkt', (await p.locator('[data-f="ma"] option:checked').textContent()) === MA && (await p.locator('[data-suche]').inputValue()) === 'Unterhalt'
    && p.url().includes(`monat=${MONAT}`) && p.url().includes('range=month'), p.url().split('?')[1]);
  if (tag === 'handy') { await p.locator('[data-filter-knopf]').click(); }
  await p.screenshot({ path: path.join(OUT, `zeiten_${tag}.png`), fullPage: false });
  await ctx.close();
}
ok('keine JS-Fehler', js.length === 0, js.join(' | '));
await b.close();
console.log(fehler ? `${fehler} FEHLER` : 'ALLES OK');
process.exit(fehler ? 1 : 0);

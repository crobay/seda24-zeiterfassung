// Cockpit: KW-Anzeige, Warnung beim Umhaengen gestempelter Schicht, Heute "x von 12 abgehakt", D0002 ohne "eigenes Auto",
// Zeiten-Dialog Datum aus Kommen + Speichern gesperrt > 16 Std. (Drazen 29.11.2026). Aendert nichts (Abbrechen).
// Aufruf: CK_TOKEN=... node verschiebe_schutz_ui.mjs <ordner> [BASE] <schicht-id gestempelt> <schicht-start JJJJ-MM-TT> <buchung gehen-vor-kommen | ->
import path from 'path';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT, BASE = 'https://dev.seda.de', SID, SSTART, GVK] = process.argv.slice(2);
let fehler = 0;
const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; };
const b = await chromium.launch();
const js = [];
const kw = (() => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); const j = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - j) / 86400000 - 3 + ((j.getDay() + 6) % 7)) / 7); })();
for (const [w, h, mobil, tag] of [[1600, 1000, false, 'pc'], [390, 844, true, 'handy']]) {
  console.log(tag);
  const p = await (await b.newContext({ viewport: { width: w, height: h }, isMobile: mobil, hasTouch: mobil })).newPage();
  // nur lesen: alles ausser GET (und Token-Refresh) blockieren - ausser den Test-PUT/DELETE, die der Server mit 409 abweist
  await p.route('**/api/**', (r) => { const q = r.request(); const u = q.url();
    if (q.method() === 'GET' || u.includes('/auth/refresh') || (SID && u.includes(`/dienstplan/${SID}`) && !q.postData()?.includes('"trotzdem":true'))) return r.continue();
    return r.abort(); });
  p.on('pageerror', (e) => js.push(e.message));
  await p.goto(`${BASE}/login`);
  await p.evaluate((x) => { localStorage.setItem('token', x); localStorage.setItem('userRole', 'admin'); }, process.env.CK_TOKEN);
  // Heute
  await p.goto(`${BASE}/cockpit`);
  const ab = p.locator('[data-ma-abgehakt]');
  await ab.waitFor({ timeout: 20000 });
  ok('Heute: "x von 12 abgehakt"', /\d+ von \d+ abgehakt/.test(await ab.textContent()), (await ab.textContent()).trim());
  ok('Heute: Zeile "Monat bestätigt" weg', await p.locator('[data-ma-bestaetigt]').count() === 0);
  await ab.scrollIntoViewIfNeeded(); await p.screenshot({ path: path.join(OUT, `heute_${tag}.png`) });
  // Dienstplan KW
  await p.goto(`${BASE}/cockpit/dienstplan`);
  const k = p.locator('[data-kw]'); await k.waitFor({ timeout: 20000 });
  ok(`Dienstplan: KW ${kw} neben "Woche ab"`, (await k.textContent()).trim() === `KW ${kw}` && (await p.locator('.ck-page-head p, h1 + p').first().textContent()).includes('Woche ab'),
    (await p.locator('h1 + p').first().textContent()).trim());
  await p.screenshot({ path: path.join(OUT, `kw_${tag}.png`) });
  // gestempelte Schicht umhaengen -> Warnung
  if (SID && !mobil) {
    await p.goto(`${BASE}/cockpit/dienstplan?start=${SSTART}`);
    const s = p.locator(`[data-schicht="${SID}"]`).first(); await s.waitFor({ timeout: 20000 }); await s.click();
    const sel = p.locator('.ck-dialog select').first(); await sel.waitFor();
    const opts = await sel.locator('option').evaluateAll((a) => a.map((o) => o.value).filter(Boolean));
    const cur = await sel.inputValue();
    await sel.selectOption(opts.find((v) => v !== cur));
    await p.locator('.ck-dialog button.ck-btn-primary').click();
    const wn = p.locator('[data-gestempelt-warnung]'); await wn.waitFor({ timeout: 10000 });
    ok('Umhängen gestempelter Schicht: Warnung mit "Trotzdem speichern"', (await wn.textContent()).includes('schon gestempelt') && await wn.locator('[data-trotzdem]').count() === 1,
      (await wn.textContent()).trim().slice(0, 120));
    await p.screenshot({ path: path.join(OUT, `warnung_${tag}.png`) });
    await wn.locator('button', { hasText: 'Abbrechen' }).click();
    ok('Abbrechen: Warnung weg', await p.locator('[data-gestempelt-warnung]').count() === 0);
    await p.keyboard.press('Escape');
  }
  // D0002: eigenes Auto gesperrt
  await p.goto(`${BASE}/cockpit/mitarbeiter/4`);
  await p.locator('button.ck-btn-primary', { hasText: 'zuteilen' }).first().click();
  const ea = p.locator('[data-eigenes-auto]'); await ea.waitFor({ timeout: 10000 });
  ok('D0002 Zuteilen: "eigenes Auto" gesperrt + aus', await ea.isDisabled() && !(await ea.isChecked()) && await p.locator('[data-kein-km-geld]').count() === 1);
  await p.screenshot({ path: path.join(OUT, `zuteilen_d0002_${tag}.png`) });
  await p.keyboard.press('Escape');
  // Zeiten: Datum aus Kommen, > 16 Std. gesperrt
  if (GVK && GVK !== '-') {
    await p.goto(`${BASE}/cockpit/zeiten?eintrag=${GVK}&monat=2026-11&range=month`);
    const dlg = p.locator('.ck-dialog'); await dlg.waitFor({ timeout: 20000 });
    const d = await dlg.locator('input[type=date]').inputValue();
    const r = await p.evaluate(async ([u, id]) => (await (await fetch(`${u}/api/v1/cockpit/zeiten/${id}`, { headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } })).json()), [BASE, GVK]);
    ok('Zeiten-Dialog: Datum = Kommen-Datum', d === r.datum, `${d} (Kommen ${r.datum}, Gehen ${r.gehen_datum})`);
    ok('Hinweis Gehen vor Kommen', await dlg.locator('[data-fix-hint]').count() === (r.hinweis?.includes('Gehen vor Kommen') ? 1 : 0));
    await p.screenshot({ path: path.join(OUT, `zeiten_dialog_${tag}.png`) });
    await p.keyboard.press('Escape');
  }
}
// > 16 Std. im Zeiten-Dialog (neue Buchung, nichts speichern)
{
  const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  await p.route('**/api/**', (r) => (r.request().method() === 'GET' || r.request().url().includes('/auth/refresh') ? r.continue() : r.abort()));
  await p.goto(`${BASE}/login`);
  await p.evaluate((x) => { localStorage.setItem('token', x); localStorage.setItem('userRole', 'admin'); }, process.env.CK_TOKEN);
  await p.goto(`${BASE}/cockpit/zeiten`);
  await p.locator('button.ck-btn-primary', { hasText: 'Buchung' }).first().click();
  const dlg = p.locator('.ck-dialog'); await dlg.waitFor();
  const fk = dlg.locator('[data-zeit="kommen"]'), fg = dlg.locator('[data-zeit="gehen"]');
  const n = await fk.count() + await fg.count();
  if (n >= 2) {
    await fk.fill('06:00'); await fk.blur(); await fg.fill('23:00'); await fg.blur();
    ok('Neue Buchung 17 Std.: Hinweis + Speichern gesperrt', await dlg.locator('[data-zu-lang]').count() === 1 && await dlg.locator('[data-speichern]').isDisabled());
    await fg.fill('14:00'); await fg.blur();
    ok('8 Std.: kein Hinweis', await dlg.locator('[data-zu-lang]').count() === 0);
    await p.screenshot({ path: path.join(OUT, 'zeiten_16h_pc.png') });
  } else ok('Zeitfelder gefunden', false, String(n));
}
ok('keine JS-Fehler', js.length === 0, js.join(' | '));
await b.close();
console.log(fehler ? `${fehler} FEHLER` : 'ALLES OK');
process.exit(fehler ? 1 : 0);

// Aufruf ueber tools/urlaub_kalender_test.py --ui tools/urlaub_monat_ui.mjs <ordner>
// NUR DEV: Kalender-Monatsauswahl - Klick = ein Monat, Haekchen "Mehrere" = hinzufuegen/entfernen (Drazen 12.12.2026 13:55)
import path from 'path';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const OUT = process.argv[2];
let fehler = 0; const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; };
const b = await chromium.launch();
for (const [rolle, tk] of [['admin', process.env.TK], ['objektleiter', process.env.TK_OL]]) {
  for (const [name, vp, mobil] of [['pc', { width: 1500, height: 950 }, false], ['handy', { width: 390, height: 844 }, true]]) {
    const w = `${rolle} ${name}`;
    const ctx = await b.newContext({ viewport: vp, locale: 'de-DE', timezoneId: 'Europe/Berlin', hasTouch: mobil, isMobile: mobil });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => ok(`${w}: kein JS-Fehler`, false, e.message));
    await p.goto('https://dev.seda.de/login');
    await p.evaluate(([t, r]) => { localStorage.setItem('token', t); localStorage.setItem('userRole', r); localStorage.setItem('ck_theme_v2', 'light'); }, [tk, rolle]);
    await p.goto('https://dev.seda.de/cockpit/urlaub'); await p.waitForLoadState('networkidle'); await p.waitForTimeout(1200);
    await p.getByRole('button', { name: 'Kalender' }).click(); await p.waitForTimeout(1500);
    const bloecke = async () => (await p.locator('[data-kal-monat-block]').evaluateAll((els) => els.map((e) => +e.dataset.kalMonatBlock)));
    const klick = async (m) => { const l = p.locator(`[data-kal-monat="${m}"]`); mobil ? await l.tap() : await l.click(); await p.waitForTimeout(400); };
    ok(`${w}: Haekchen "Mehrere" da, aus`, await p.locator('[data-kal-mehrere]').getAttribute('data-kal-mehrere') === 'aus'
       && /Mehrere Monate/.test(await p.locator('[data-kal-mehrere]').innerText()));
    await klick(2); ok(`${w}: Klick Maerz -> nur Maerz`, JSON.stringify(await bloecke()) === '[2]', JSON.stringify(await bloecke()));
    await klick(7); ok(`${w}: Klick Aug -> nur Aug (Maerz weg)`, JSON.stringify(await bloecke()) === '[7]', JSON.stringify(await bloecke()));
    const cb = p.locator('[data-kal-mehrere] input'); mobil ? await cb.tap() : await cb.click(); await p.waitForTimeout(300);
    ok(`${w}: Haekchen an`, await p.locator('[data-kal-mehrere]').getAttribute('data-kal-mehrere') === 'an');
    await klick(4); await klick(9);
    ok(`${w}: mit Mehrere: Mai + Aug + Okt`, JSON.stringify(await bloecke()) === '[4,7,9]', JSON.stringify(await bloecke()));
    ok(`${w}: Monatsknoepfe mit ✓`, /✓/.test(await p.locator('[data-kal-monat="4"]').innerText()));
    await klick(7); ok(`${w}: erneuter Klick Aug entfernt`, JSON.stringify(await bloecke()) === '[4,9]', JSON.stringify(await bloecke()));
    if (name === 'pc') await p.screenshot({ path: path.join(OUT, `monat_${rolle}_${name}.png`) });
    mobil ? await cb.tap() : await cb.click(); await p.waitForTimeout(300);
    await klick(0); ok(`${w}: Haekchen aus -> Klick Jan = nur Jan`, JSON.stringify(await bloecke()) === '[0]', JSON.stringify(await bloecke()));
    await p.getByRole('button', { name: 'Alle', exact: true }).click(); await p.waitForTimeout(600);
    ok(`${w}: "Alle" zeigt 12 Monate`, (await bloecke()).length === 12);
    ok(`${w}: kein Querscrollen der Seite`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    if (mobil) await p.screenshot({ path: path.join(OUT, `monat_${rolle}_${name}.png`) });
    await ctx.close();
  }
}
await b.close();
console.log(fehler ? `FEHLER ${fehler}` : 'ALLES OK');

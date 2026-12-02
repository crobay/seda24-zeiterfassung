// NUR DEV: Bildschirmschoner /terminal-ruhe.html fuer das Stempel-Tablet (Drazen 02.12.2026 08:08). Quer 1280x800 + hoch.
// Prueft: ohne Geraete-Schluessel nur statische Anfragen (keine /api/), mit Schluessel (nur DEV, kurz ein Test-Geraet an
// Objekt 25) jede Minute genau das Lebenszeichen POST /api/v1/terminal/lebenszeichen -> zuletzt gesehen; keine Mitarbeiter-Daten, Uhr = Tablet-Zeit, Zoom-Sperre, kein Scrollen,
// Logo/Uhr wandern alle 60 Sek. (Playwright-Uhr vorgespult), dunkler als die Startseite, startet auch ohne Netz (Service Worker).
// Aufruf (aus backend/): node ../tools/terminal_ruhe_test.mjs <ordner>
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.BASE || 'https://dev.seda.de';
let fehler = 0;
const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; return c; };
const browser = await chromium.launch();
const js = [];
try {
  for (const [w, h, lage] of [[1280, 800, 'quer'], [800, 1280, 'hoch']]) {
    console.log(`${lage} ${w}x${h}`);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Lenovo TB-X606F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => js.push(e.message));
    const anfragen = [];
    p.on('request', (r) => anfragen.push(new URL(r.url()).pathname));
    await p.clock.install();
    await p.goto(`${BASE}/terminal-ruhe.html`);
    await p.waitForSelector('[data-ruhe-uhr]');
    await p.evaluate(() => document.fonts.ready);
    await p.clock.runFor(1500);
    const m = await p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const lg = document.querySelector('[data-ruhe-logo]');
      return { vp: document.querySelector('meta[name="viewport"]').content, touch: getComputedStyle(document.body).touchAction,
        sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, iw: innerWidth, ih: innerHeight,
        uhr: document.querySelector('[data-ruhe-uhr]').textContent, datum: document.querySelector('[data-ruhe-datum]').textContent,
        text: document.body.innerText.replace(/\s+/g, ' ').trim(), logo: lg.complete && lg.naturalWidth > 0,
        hg: getComputedStyle(document.body).backgroundImage, ufs: parseFloat(getComputedStyle(document.querySelector('[data-ruhe-uhr]')).fontSize),
        tipp: document.querySelector('[data-ruhe-tipp]').textContent,
        poppins: document.fonts.check('700 40px Poppins') };
    });
    const jetzt = await p.evaluate(() => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); });
    ok('Uhr = Tablet-Zeit HH:MM', m.uhr === jetzt, m.uhr);
    ok('Datum ausgeschrieben', /\d{4}$/.test(m.datum) && m.datum.includes(','), m.datum);
    ok('Logo geladen', m.logo);
    ok('Uhr gross', m.ufs >= 110, `${m.ufs}px`);
    ok('"Zum Stempeln tippen" dezent darunter', m.tipp === 'Zum Stempeln tippen');
    ok('Keine Namen/Kuerzel/Zeiten von MA: nur Uhr, Datum, Hinweis', m.text === `${m.uhr} ${m.datum} Zum Stempeln tippen`, m.text);
    ok('Dunkler als Startseite (Verlauf #10283f -> #0a1a2b)', m.hg.includes('rgb(16, 40, 63)') && m.hg.includes('rgb(10, 26, 43)'));
    ok('Zoom gesperrt (user-scalable=no, maximum-scale=1), touch-action none', /user-scalable=no/.test(m.vp) && /maximum-scale=1/.test(m.vp) && m.touch === 'none');
    ok('kein Scrollen', m.sw <= m.iw && m.sh <= m.ih, `${m.sw}x${m.sh}`);
    await p.screenshot({ path: path.join(OUT, `${lage}.png`) });
    // Wandern: 3 x 60 Sek. vorspulen, Position aendert sich und bleibt im Bild
    const pos = [];
    for (let i = 0; i < 3; i++) {
      await p.clock.runFor(60000);
      await p.waitForTimeout(4300);   // Uebergang 4 s (echte Zeit fuer CSS)
      pos.push(await p.evaluate(() => { const g = document.querySelector('[data-ruhe-gruppe]'); const r = g.getBoundingClientRect();
        return { pos: g.getAttribute('data-ruhe-pos'), l: r.left, t: r.top, r: r.right, b: r.bottom }; }));
    }
    ok('Logo/Uhr wandern alle 60 Sek.', new Set(pos.map((x) => x.pos)).size >= 2 && pos.every((x) => x.pos), pos.map((x) => x.pos).join(' | '));
    ok('bleibt dabei ganz im Bild', pos.every((x) => x.l >= 0 && x.t >= 0 && x.r <= m.iw && x.b <= m.ih));
    await p.screenshot({ path: path.join(OUT, `${lage}_gewandert.png`) });
    ok('nur statische Anfragen, keine /api/', anfragen.length > 0 && !anfragen.some((u) => u.startsWith('/api/')), [...new Set(anfragen)].join(', '));
    if (lage === 'quer') {
      // ohne Netz: Service Worker (registriert die Terminal-Seite, wie am Tablet) liefert die Seite aus dem Cache
      await p.clock.resume();
      await p.goto(`${BASE}/terminal`);
      await p.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30000 });
      await p.goto(`${BASE}/terminal-ruhe.html`); await p.waitForTimeout(500);
      await ctx.setOffline(true);
      await p.goto(`${BASE}/terminal-ruhe.html`);
      ok('ohne Netz: Bildschirmschoner kommt trotzdem', await p.locator('[data-ruhe-uhr]').count() === 1);
      ok('ohne Netz: Logo da', await p.evaluate(() => { const lg = document.querySelector('[data-ruhe-logo]'); return lg && lg.complete && lg.naturalWidth > 0; }));
      await ctx.setOffline(false);
    }
    await ctx.close();
  }
  if (BASE.includes('dev.seda.de')) {
    console.log('Lebenszeichen (DEV, Test-Geraet an Objekt 25)');
    const sql = (q) => execFileSync('sudo', ['-n', '-u', 'postgres', 'psql', '-d', 'dev_cockpit', '-X', '-tA', '-c', q], { cwd: '/tmp' }).toString().trim();
    const tok = crypto.randomBytes(24).toString('hex');
    const gid = sql(`INSERT INTO terminal_geraete (object_id, name, token_hash, zuletzt_gesehen) VALUES (25, 'Test-Ruhe', '${crypto.createHash('sha256').update(tok).digest('hex')}', now() - interval '40 minutes') RETURNING id`).split('\n')[0];
    try {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
      const p = await ctx.newPage();
      const api = [];
      p.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/')) api.push(`${r.method()} ${new URL(r.url()).pathname} ${r.postData() || ''}`.trim()); });
      await p.clock.install();
      await p.goto(`${BASE}/terminal-ruhe.html`);
      await p.evaluate((t) => localStorage.setItem('terminal_token', t), tok);
      await p.reload(); await p.waitForSelector('[data-ruhe-uhr]');
      await p.waitForTimeout(1500);
      const vorher = Number(sql(`SELECT extract(epoch from now() - zuletzt_gesehen)::int FROM terminal_geraete WHERE id = ${gid}`));
      ok('beim Start: Lebenszeichen -> zuletzt gesehen aktuell', vorher < 10, `${vorher} s`);
      sql(`UPDATE terminal_geraete SET zuletzt_gesehen = now() - interval '40 minutes' WHERE id = ${gid}`);
      await p.clock.runFor(60000); await p.waitForTimeout(1500);
      const nach = Number(sql(`SELECT extract(epoch from now() - zuletzt_gesehen)::int FROM terminal_geraete WHERE id = ${gid}`));
      ok('nach 60 Sek. erneut Lebenszeichen', nach < 10, `${nach} s`);
      ok('nur Lebenszeichen, ohne Daten (POST ohne Inhalt)', api.length >= 2 && api.every((a) => a === 'POST /api/v1/terminal/lebenszeichen'), api.join(' | '));
      await ctx.close();
    } finally { sql(`DELETE FROM terminal_geraete WHERE id = ${gid}`); }
  }
  ok('keine JS-Fehler', js.length === 0, js.slice(0, 3).join(' | '));
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
} finally {
  await browser.close();
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

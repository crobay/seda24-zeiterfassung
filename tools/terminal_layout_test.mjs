// NUR DEV: Terminal-Startseite fest + Kachel-Raster (Drazen 01.12.2026 21:30). Tablet 1280x800 quer und 800x1280 hoch,
// je 1, 3, 4, 6 Kacheln. Kacheldaten, PIN-Antwort und Stempel werden im Browser nachgestellt (route) -> keine DB-Aenderung.
// Prueft: Viewport user-scalable=no/maximum-scale=1, touch-action manipulation, overscroll none, Seite = Bildschirm
// (kein Scrollen), 4 pro Reihe, gleich grosse Kacheln, Raster mittig (waagrecht + senkrecht), Hinweis klein grau unten rechts
// mit *, Kuerzel SEDA-Blau fett, Logo gross, Antipp-Feedback (Nachtrag 21:32),
// Zoom-Sperre auch auf PIN- und KOMMEN-Ansicht.
// Aufruf (aus backend/): node ../tools/terminal_layout_test.mjs <ordner>
import path from 'path';
import fs from 'fs';
const BT = '/var/www/vhosts/seda.de/app.seda.de/zeiterfassung/tools/browsertest';
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(BT, 'ms-playwright');
const { chromium } = await import(path.join(BT, 'node_modules/playwright/index.mjs'));
const [OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'https://dev.seda.de';
const KZ = ['H.MN', 'L.HS', 'R.SC', 'M.SC', 'R.RN', 'HE.MN'];
let fehler = 0;
const ok = (n, c, i = '') => { console.log(`  [${c ? 'OK ' : 'XX '}] ${n}${i ? ' - ' + i : ''}`); if (!c) fehler++; return c; };
const browser = await chromium.launch();
const js = [];
const nah = (a, b, t = 3) => Math.abs(a - b) <= t;
try {
  for (const [w, h, lage] of [[1280, 800, 'quer'], [800, 1280, 'hoch']]) {
    for (const n of [1, 3, 4, 6]) {
      console.log(`${lage} ${w}x${h}, ${n} Kachel(n)`);
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, serviceWorkers: 'block',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Lenovo TB-X606F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
      const p = await ctx.newPage();
      p.on('pageerror', (e) => js.push(e.message));
      const kacheln = KZ.slice(0, n).map((name, i) => ({ employee_id: 900 + i, name, da: i % 2 === 1 }));   // jede 2. eingestempelt
      await p.route('**/api/v1/terminal/start**', (r) => r.fulfill({ headers: { 'x-seda24': '1' }, json: { objekt: 'Lidl Bie2', object_id: 20, terminal: 'Layout-Test', jetzt: new Date().toISOString().slice(0, 19), kacheln } }));
      await p.route('**/api/v1/terminal/pin', (r) => r.fulfill({ headers: { 'x-seda24': '1' }, json: { schein: 'x', gueltig_sek: 90, name: kacheln[0].name, vorname: kacheln[0].name, aktion: 'kommen', da_seit: null, da_objekt: null, auto: false, schicht: '12:55–16:25', heute: [] } }));
      await p.goto(`${BASE}/terminal`);
      await p.evaluate(() => localStorage.setItem('terminal_token', 'layout-test'));
      await p.goto(`${BASE}/terminal`);
      await p.waitForSelector('[data-term-kachel]', { timeout: 20000 });
      await p.waitForTimeout(300);
      const m = await p.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        const k = [...document.querySelectorAll('[data-term-kachel]')].map(r);
        const b = r(document.querySelector('[data-term-raster-bereich]'));
        const ra = r(document.querySelector('[data-term-raster]'));
        const hi = document.querySelector('[data-term-hinweis]');
        const cs = getComputedStyle(document.documentElement);
        return { vp: document.querySelector('meta[name="viewport"]').content, touch: cs.touchAction, over: cs.overscrollBehaviorY || cs.overscrollBehavior,
          sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, iw: innerWidth, ih: innerHeight,
          k: k.map((x) => ({ l: x.left, t: x.top, w: x.width, h: x.height, r: x.right, b: x.bottom })),
          bereich: { l: b.left, r: b.right, t: b.top, b: b.bottom }, raster: { l: ra.left, r: ra.right, t: ra.top, b: ra.bottom },
          hinweis: { t: r(hi).top, b: r(hi).bottom, r: r(hi).right, fs: parseFloat(getComputedStyle(hi).fontSize), text: hi.textContent },
          kfarbe: getComputedStyle(document.querySelector('[data-term-kachel]')).color, kgewicht: Number(getComputedStyle(document.querySelector('[data-term-kachel]')).fontWeight),
          logo: r(document.querySelector('[data-term-logo]')).height,
          titel: document.querySelector('[data-term-titel]').textContent,
          tfs: parseFloat(getComputedStyle(document.querySelector('[data-term-titel]')).fontSize), th: r(document.querySelector('[data-term-titel]')).height,
          tgew: Number(getComputedStyle(document.querySelector('[data-term-titel]')).fontWeight),
          unterzeile: document.body.textContent.includes('Dann PIN eingeben'), hg: getComputedStyle(document.querySelector('[data-terminal]')).backgroundImage,
          kfs: parseFloat(getComputedStyle(document.querySelector('[data-term-kachel]')).fontSize) };
      });
      ok('Viewport fest (user-scalable=no, maximum-scale=1)', /user-scalable=no/.test(m.vp) && /maximum-scale=1/.test(m.vp));
      ok('touch-action manipulation, overscroll none', m.touch === 'manipulation' && m.over === 'none', `${m.touch}/${m.over}`);
      ok('Seite = Bildschirm (kein Scrollen waagrecht/senkrecht)', m.sw <= m.iw && m.sh <= m.ih, `${m.sw}x${m.sh} / ${m.iw}x${m.ih}`);
      const reihen = [...new Set(m.k.map((x) => Math.round(x.t)))];
      ok(`${n} Kacheln, max. 4 pro Reihe`, m.k.length === n && reihen.length === Math.ceil(n / 4) && m.k.filter((x) => Math.round(x.t) === reihen[0]).length === Math.min(n, 4));
      const sig = await p.evaluate(() => [...document.querySelectorAll('[data-term-kachel]')].map((el) => { const c = getComputedStyle(el);
        return { da: el.hasAttribute('data-term-da'), schrift: c.color, bild: c.backgroundImage, haken: getComputedStyle(el, '::after').content }; }));
      ok('Eingestempelt: Karte dunkelblau, Schrift weiss, ohne Haekchen; sonst weiss mit blauer Schrift', sig.every((x, i) => x.da === (i % 2 === 1)
        && (x.da ? x.schrift === 'rgb(255, 255, 255)' && x.bild.includes('gradient') : x.schrift === 'rgb(31, 78, 121)' && x.bild === 'none')
        && !String(x.haken).includes('✓')), JSON.stringify(sig.slice(0, 2)));
      ok('Schrift Poppins geladen (lokal, kein Google-CDN)', await p.evaluate(async () => { await document.fonts.ready; const f = await document.fonts.load('700 40px Poppins', 'H.MN'); return f.length > 0 && f.every((x) => x.status === 'loaded') && ![...document.styleSheets].some((x) => /googleapis|gstatic/.test(x.href || '')); }));
      ok('Leuchtrand nicht abgeschnitten (Abstand zum Rand des Bereichs)', m.k.every((x) => x.l - m.bereich.l >= 10 && m.bereich.r - x.r >= 10), `${Math.round(m.k[0].l - m.bereich.l)} px`);
      ok('Kuerzel passt in die Karte (auch 4 Buchstaben)', await p.evaluate(() => [...document.querySelectorAll('[data-term-kachel]')].every((el) => el.scrollWidth <= el.clientWidth + 1)));
      ok('alle Kacheln gleich gross', m.k.every((x) => nah(x.w, m.k[0].w, 1) && nah(x.h, m.k[0].h, 1)), `${Math.round(m.k[0].w)}x${Math.round(m.k[0].h)}, Schrift ${Math.round(m.kfs)}px`);
      const links = Math.min(...m.k.map((x) => x.l)), rechts = Math.max(...m.k.map((x) => x.r));
      const oben = Math.min(...m.k.map((x) => x.t)), unten = Math.max(...m.k.map((x) => x.b));
      ok('waagrecht mittig', nah(links - 0, m.iw - rechts, 3), `${Math.round(links)} | ${Math.round(m.iw - rechts)}`);
      // optisch mittig: im Bereich minimal hoeher (unten 12 px mehr Luft)
      ok('senkrecht optisch mittig im Bereich', nah(m.bereich.b - unten - (oben - m.bereich.t), 12, 3), `${Math.round(oben - m.bereich.t)} | ${Math.round(m.bereich.b - unten)}`);
      ok('Karten gross: Breite 20-24 % der Bildschirmbreite', m.k[0].w / m.iw >= 0.2 && m.k[0].w / m.iw <= 0.24, `${(100 * m.k[0].w / m.iw).toFixed(1)} %`);
      if (n === 6) {
        const zweite = m.k.filter((x) => Math.round(x.t) === reihen[1]);
        ok('letzte Reihe mittig', nah(Math.min(...zweite.map((x) => x.l)), m.iw - Math.max(...zweite.map((x) => x.r)), 3));
      }
      ok('Hinweis klein, grau, unten rechts mit *', m.hinweis.fs <= 13 && m.ih - m.hinweis.b < 40 && m.iw - m.hinweis.r < 40 && m.hinweis.text.startsWith('* Dein Kürzel fehlt?'), `${m.hinweis.fs}px, ${Math.round(m.ih - m.hinweis.b)}px unten / ${Math.round(m.iw - m.hinweis.r)}px rechts`);
      ok('Kuerzel SEDA-Dunkelblau #1f4e79, fett', m.kfarbe === 'rgb(31, 78, 121)' && m.kgewicht >= 700, `${m.kfarbe} ${m.kgewicht}`);
      ok('Logo etwas kleiner (48-70 px hoch)', m.logo >= 48 && m.logo <= 70, `${Math.round(m.logo)} px`);
      ok('Ueberschrift klein, eine Zeile, SemiBold, ohne Unterzeile', m.tfs <= 26 && m.th < m.tfs * 1.6 && m.tgew === 600 && !m.unterzeile, `${m.tfs}px ${m.tgew}`);
      ok('Hintergrund nur Blau-Verlauf (kein Glanz)', m.hg.startsWith('linear-gradient') && !m.hg.includes('radial'), m.hg.slice(0, 40));
      ok('Ueberschrift oben', m.titel.startsWith('Bitte auf dein Kürzel tippen'));
      await p.screenshot({ path: path.join(OUT, `${lage}_${n}.png`) });
      if (n === 4) {
        // PIN- und KOMMEN-Ansicht: gleiche Sperre, kein Scrollen
        const kz = p.locator(`[data-term-kachel="${KZ[0]}"]`);
        const bb = await kz.boundingBox();
        await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down();
        await p.waitForTimeout(150);
        const druck = await kz.evaluate((el) => getComputedStyle(el).transform);
        ok('Antippen: Kachel wird kurz eingedrueckt', druck !== 'none', druck);
        await p.screenshot({ path: path.join(OUT, `${lage}_gedrueckt.png`) });
        await p.mouse.up();
        await p.waitForSelector('[data-term-pin-name]');
        const pin = await p.evaluate(() => ({ vp: document.querySelector('meta[name="viewport"]').content, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, iw: innerWidth, ih: innerHeight }));
        ok('PIN-Ansicht: Zoom gesperrt, kein Scrollen', /user-scalable=no/.test(pin.vp) && pin.sw <= pin.iw && pin.sh <= pin.ih, `${pin.sw}x${pin.sh}`);
        await p.screenshot({ path: path.join(OUT, `${lage}_pin.png`) });
        for (const z of '2580') await p.click(`[data-term-taste="${z}"]`);
        await p.waitForSelector('[data-term-knopf="kommen"]');
        const kn = await p.evaluate(() => ({ vp: document.querySelector('meta[name="viewport"]').content, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, iw: innerWidth, ih: innerHeight }));
        ok('KOMMEN-Ansicht: Zoom gesperrt, kein Scrollen', /user-scalable=no/.test(kn.vp) && kn.sw <= kn.iw && kn.sh <= kn.ih, `${kn.sw}x${kn.sh}`);
        await p.screenshot({ path: path.join(OUT, `${lage}_kommen.png`) });
        // Doppeltipp darf nicht zoomen
        const vor = await p.evaluate(() => visualViewport.scale);
        await p.touchscreen.tap(w / 2, 40); await p.touchscreen.tap(w / 2, 40);
        await p.waitForTimeout(400);
        ok('Doppeltipp: kein Zoom', (await p.evaluate(() => visualViewport.scale)) === vor);
      }
      await ctx.close();
    }
  }
  // Mitarbeiter-App bleibt zoombar (Sperre nur auf /terminal)
  const ctx = await browser.newContext({ viewport: { width: 400, height: 800 } });
  const a = await ctx.newPage();
  await a.goto(`${BASE}/login`);
  ok('App/Login: Viewport unveraendert (zoombar)', !/user-scalable=no/.test(await a.evaluate(() => document.querySelector('meta[name="viewport"]').content)));
  await ctx.close();
  ok('keine JS-Fehler', js.length === 0, js.slice(0, 3).join(' | '));
} catch (x) {
  ok('Ablauf', false, x.message.split('\n')[0]);
} finally {
  await browser.close();
  console.log(fehler ? `FEHLER: ${fehler}` : 'ALLES OK');
  process.exit(fehler ? 1 : 0);
}

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL } from '../config';
import './terminal-marke.css';
import { Check, Wifi, WifiOff, X, Delete, LogIn, LogOut, UserRound, Lock, MapPin } from 'lucide-react';

// Terminal-Modus (Drazen 24.11.2026): festes Tablet am Objekt (erst Lidl Neu Bie2). MA tippt Namen + 4-stellige PIN,
// dann EIN grosser Knopf Kommen/Gehen. Online zaehlt die Server-Uhrzeit. Ohne Netz (Drazen 30.11.2026 20:45: vor Ort kaum
// Mobilfunk, alle haengen am Lidl-WLAN) wird der Stempel auf dem Tablet gespeichert (Tablet-Uhr + Versatz zur Server-Uhr,
// PIN mit dem Server-Schluessel verschluesselt) und automatisch gesendet, sobald das Netz wieder da ist. Der Server prueft
// die PIN dann und bucht jede Stempel-ID genau einmal.
// Eigener Geraete-Token (localStorage 'terminal_token'), unabhaengig vom normalen Login.
const KEY = 'terminal_token';
const WS_KEY = 'terminal_warteschlange';   // gespeicherte Stempel (ohne Netz), bis der Server sie bestaetigt
const CACHE_KEY = 'terminal_start';        // letzte Namensliste + Server-Schluessel + Uhr-Versatz (auch nach Neustart ohne Netz)
// Letzter bekannter Stempel je MA an diesem Tablet (nur intern, nie angezeigt): ohne Netz kein Gehen vor einem Kommen
// (Drazen 01.12.2026 20:53). Gilt 16 Std. (wie der Server: "hier eingestempelt").
const ZULETZT_KEY = 'terminal_zuletzt';
const ZULETZT_MS = 16 * 3600 * 1000;
const zuletztAlle = () => {
  const m = lies(ZULETZT_KEY, {});
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v && Date.now() - v.ts < ZULETZT_MS));
};
const zuletztSetzen = (eid, aktion) => {
  const m = zuletztAlle();
  if (aktion) m[eid] = { aktion, ts: Date.now() }; else delete m[eid];
  localStorage.setItem(ZULETZT_KEY, JSON.stringify(m));
};
const zuletzt = (eid) => zuletztAlle()[eid] || null;
// SEDA24-Markenbild wie seda24.de + Rechnungsvorlage (Drazen 01.12.2026 22:00): Dunkelblau, Orange/Gold als Akzent,
// Poppins fuer Ueberschriften, Open Sans fuer Text, heller Grund. Kein Gruen/Rot als einzige Unterscheidung
// (Drazen farbenblind): immer Wort + Form/Symbol.
const BLAU = '#1f4e79';
const BLAU_TIEF = '#163a5c';
const NAVY = BLAU;
const GOLD = '#F5B031';
const TEXT = '#1e293b';
const GRAU = '#64748b';
const ROT = '#b42318';            // nur fuer Fehlertexte, immer mit Wort/✗
const VERLAUF = `linear-gradient(120deg, ${BLAU} 0%, ${BLAU_TIEF} 100%)`;
// Hero wie seda24.de (Drazen 01.12.2026 22:47): ganze Seite dunkelblauer Verlauf, weisse Schrift, weisse Karten
// Nur sauberer Blau-Verlauf, kein Glanz/Muster (Drazen 02.12.2026 00:22)
const HERO = 'linear-gradient(135deg, #1f4e79 0%, #173d60 100%)';
const WEISS_70 = 'rgba(255,255,255,0.72)';
const POPPINS = "'Poppins', 'Open Sans', system-ui, sans-serif";
const ZURUECK_MS = 5000;        // nach der Bestaetigung zurueck zum Start
const LEERLAUF_MS = 30000;      // PIN-/Knopf-Bildschirm ohne Eingabe -> Start
const PING_MS = 15000;          // Netz pruefen / Liste auffrischen

class KeinNetz extends Error {}

async function rufe(pfad, { methode = 'GET', body, token, bearer } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  let r;
  try {
    r = await fetch(`${API_URL}${pfad}`, {
      method: methode, signal: ctl.signal, cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Terminal-Token': token } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new KeinNetz('offline');
  } finally {
    clearTimeout(timer);
  }
  // Antwort ohne unsere Kennung = WLAN-Anmeldeseite o. ae., nicht unser Server
  if (r.headers.get('X-Seda24') !== '1') throw new KeinNetz('portal');
  const daten = await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error(typeof daten?.detail === 'string' ? daten.detail : 'Fehler – bitte noch einmal');
    e.status = r.status;
    throw e;
  }
  return daten;
}

const lies = (k, leer) => { try { return JSON.parse(localStorage.getItem(k)) ?? leer; } catch (e) { return leer; } };
const neueId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`);
const hm = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
async function pinVerschluesseln(schluessel, pin, id, e) {
  const k = await crypto.subtle.importKey('spki', Uint8Array.from(atob(schluessel), (c) => c.charCodeAt(0)),
    { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const c = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, k, new TextEncoder().encode(JSON.stringify({ pin, id, e })));
  return btoa(String.fromCharCode(...new Uint8Array(c)));
}

function useWakeLock() {
  useEffect(() => {
    let lock = null;
    const holen = async () => {
      try { if ('wakeLock' in navigator && document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch (e) { /* Akku-Sparmodus o. ae. */ }
    };
    const sichtbar = () => { if (document.visibilityState === 'visible') holen(); };
    holen();
    document.addEventListener('visibilitychange', sichtbar);
    return () => { document.removeEventListener('visibilitychange', sichtbar); try { lock?.release(); } catch (e) { /* egal */ } };
  }, []);
}

// Seite fest (Drazen 01.12.2026 21:30: am Tablet versehentlich vergroessert/verschoben): kein Pinch-/Doppeltipp-Zoom,
// kein Verschieben/Ueberscrollen, Seite fuellt genau den Bildschirm. Gilt fuer alle Terminal-Ansichten und wird beim
// Verlassen der Terminal-Seite zurueckgesetzt (die Mitarbeiter-App bleibt zoombar).
const VIEWPORT_FEST = 'width=device-width, initial-scale=1, maximum-scale=1, minimum-scale=1, user-scalable=no, viewport-fit=cover';
const FEST_CSS = `
html, body, #root { height: 100%; margin: 0; overflow: hidden; overscroll-behavior: none; touch-action: manipulation; }
[data-terminal], [data-terminal] * { touch-action: manipulation; }
[data-terminal] { overscroll-behavior: none; }
/* Karten sind der Star: je ca. 22 % der Bildschirmbreite, 4 pro Reihe (Drazen 02.12.2026 00:22). Bereich geht bis zum Bildschirmrand (Glow nicht abgeschnitten), 96px = Randabstand */
.term-raster { --g: 1.2vw; --w: min(24vw, calc((100vw - 96px - 3 * var(--g)) / 4)); display: flex; flex-wrap: wrap; justify-content: center;
  align-content: center; gap: var(--g); max-width: calc(4 * var(--w) + 3 * var(--g) + 2px); margin: auto; }
/* Kuerzel-Karte wie Website-Formular: weiss, 24px rund, oben 6px oranger Balken, grosser Schatten, Kuerzel riesig dunkelblau */
.term-kachel { position: relative; overflow: hidden; width: var(--w); height: calc(var(--w) * 0.64); font-size: calc(var(--w) * min(0.32, 1 / var(--z, 3)));
  background: #ffffff; border: none; border-radius: 24px; padding: 6px 0 0;
  box-shadow: 0 24px 48px rgba(6, 22, 42, 0.38), 0 6px 14px rgba(6, 22, 42, 0.22);
  color: #1f4e79; font-family: 'Poppins', 'Open Sans', system-ui, sans-serif; font-weight: 700; letter-spacing: 0.03em; line-height: 1;
  cursor: pointer; display: flex; align-items: center; justify-content: center; -webkit-tap-highlight-color: transparent;
  transition: transform 0.12s ease, box-shadow 0.15s ease; }
.term-kachel::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 6px; background: #F5B031; }
/* Eingestempelt wie die hervorgehobene Website-Karte: dunkelblau, orange Umrandung + oranger Glow, Kuerzel weiss.
   Kein Haekchen, kein Text, keine Zeit. Weiss gegen Dunkelblau ist auch ohne Farbsehen klar (Drazen farbenblind). */
.term-kachel[data-term-da] { background: linear-gradient(160deg, #1f4e79 0%, #12324f 100%); color: #ffffff;
  box-shadow: 0 0 0 3px #F5B031, 0 0 0 9px rgba(245, 176, 49, 0.22), 0 0 26px 0 rgba(245, 176, 49, 0.34), 0 24px 48px rgba(6, 22, 42, 0.45); }
.term-kachel:active, .term-kachel[data-gedrueckt] { transform: scale(0.96); }
.term-kachel[data-term-da]:active, .term-kachel[data-term-da][data-gedrueckt] { transform: scale(0.96); }
@media (orientation: portrait) { .term-kachel { height: calc(var(--w) * 0.95); } }
.term-logo { height: 68px; }
@media (orientation: portrait) { .term-logo { height: 52px; } }
/* PIN-Tasten + Knoepfe: kurzes Eindruecken */
.term-taste { transition: transform 0.1s ease, background-color 0.1s ease; -webkit-tap-highlight-color: transparent; }
.term-taste:active { transform: scale(0.95); background: #eaf1f8 !important; }
.term-knopf { transition: transform 0.1s ease, filter 0.1s ease; -webkit-tap-highlight-color: transparent; }
.term-knopf:active { transform: scale(0.97); filter: brightness(0.95); }
`;
function useZoomSperre() {
  useEffect(() => {
    let meta = document.querySelector('meta[name="viewport"]');
    const neu = !meta;
    if (neu) { meta = document.createElement('meta'); meta.name = 'viewport'; document.head.appendChild(meta); }
    const alt = meta.getAttribute('content');
    meta.setAttribute('content', VIEWPORT_FEST);
    const st = document.createElement('style');
    st.setAttribute('data-term-fest', '');
    st.textContent = FEST_CSS;
    document.head.appendChild(st);
    const halt = (e) => e.preventDefault();
    const mehrfinger = (e) => { if (e.touches && e.touches.length > 1) e.preventDefault(); };
    const strgRad = (e) => { if (e.ctrlKey) e.preventDefault(); };
    const opt = { passive: false };
    ['gesturestart', 'gesturechange', 'gestureend', 'dblclick'].forEach((t) => document.addEventListener(t, halt, opt));
    document.addEventListener('touchmove', mehrfinger, opt);
    document.addEventListener('touchstart', mehrfinger, opt);
    document.addEventListener('wheel', strgRad, opt);
    return () => {
      if (neu) meta.remove(); else meta.setAttribute('content', alt);
      st.remove();
      ['gesturestart', 'gesturechange', 'gestureend', 'dblclick'].forEach((t) => document.removeEventListener(t, halt, opt));
      document.removeEventListener('touchmove', mehrfinger, opt);
      document.removeEventListener('touchstart', mehrfinger, opt);
      document.removeEventListener('wheel', strgRad, opt);
    };
  }, []);
}

const S = {
  seite: { position: 'fixed', inset: 0, background: HERO, fontFamily: "'Open Sans', system-ui, sans-serif", color: 'white', display: 'flex', flexDirection: 'column', userSelect: 'none', WebkitUserSelect: 'none', overflow: 'hidden', touchAction: 'manipulation', overscrollBehavior: 'none' },
  kopf: { color: 'white', display: 'flex', alignItems: 'center', gap: 24, padding: '22px 36px 6px', flex: 'none' },
  inhalt: { flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'none', padding: '18px 36px 24px' },
  titel: { fontFamily: POPPINS, fontWeight: 600, color: BLAU },
  knopfGross: (hg, farbe) => ({ background: hg, color: farbe, border: 'none', borderRadius: 24, fontFamily: POPPINS, fontSize: 54, fontWeight: 700, letterSpacing: '0.03em', padding: '0 48px', minHeight: 196, minWidth: 500, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 26, cursor: 'pointer', boxShadow: '0 14px 34px rgba(31, 78, 121, 0.25)' }),
  zweit: { background: 'transparent', color: 'white', border: '2px solid rgba(255,255,255,0.55)', borderRadius: 14, fontFamily: POPPINS, fontSize: 22, fontWeight: 600, minHeight: 64, padding: '0 26px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 10 },
  taste: { background: 'white', border: 'none', borderRadius: 20, fontFamily: POPPINS, fontSize: 42, fontWeight: 700, color: BLAU, height: 100, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 14px 30px rgba(6, 22, 42, 0.30)' },
  karte: { background: 'white', color: TEXT, borderRadius: 24, boxShadow: '0 30px 60px rgba(6, 22, 42, 0.40)', position: 'relative', overflow: 'hidden' },
  eingabe: { width: '100%', fontSize: 30, minHeight: 72, borderRadius: 14, border: '2px solid #cbd5e1', padding: '0 20px', boxSizing: 'border-box' },
  hinweisKarte: (rand) => ({ background: 'white', borderLeft: `6px solid ${rand}`, borderRadius: 14, boxShadow: '0 6px 18px rgba(31, 78, 121, 0.08)', color: BLAU_TIEF, padding: '12px 20px', fontSize: 21, fontWeight: 600, display: 'flex', gap: 12, alignItems: 'center' }),
};

function Uhr({ versatz }) {
  const [jetzt, setJetzt] = useState(() => new Date(Date.now() + versatz));
  useEffect(() => { const i = setInterval(() => setJetzt(new Date(Date.now() + versatz)), 1000); return () => clearInterval(i); }, [versatz]);
  return (
    <div style={{ textAlign: 'right', lineHeight: 1.1 }} data-term-uhr>
      <div style={{ fontFamily: POPPINS, fontSize: 52, fontWeight: 700, fontVariantNumeric: 'tabular-nums', letterSpacing: '0.01em' }}>{jetzt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</div>
      <div style={{ fontSize: 17, color: WEISS_70 }}>{jetzt.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit' })}</div>
    </div>
  );
}

// Kopf im Hero (Drazen 22:47): weisses Logo gross links, rechts dezente Netz-Pill (Wort, kein Gruen) + grosse Uhr.
// Objekt als orange Badge im Hero der Startseite (Text, kein Kunden-Logo).
function Kopf({ start, versatz, onLangDruck, online = true, wartend = 0 }) {
  const t = useRef(null);
  const drueck = () => { t.current = setTimeout(onLangDruck, 5000); };
  const los = () => clearTimeout(t.current);
  const pille = { display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 600, borderRadius: 999, padding: '7px 16px', whiteSpace: 'nowrap' };
  return (
    <header style={S.kopf}>
      <img src="/brand/seda24/logo-seda24-weiss.svg" alt="SEDA24" className="term-logo" style={{ flex: 'none' }} draggable={false}
        onPointerDown={drueck} onPointerUp={los} onPointerLeave={los} onContextMenu={(e) => e.preventDefault()} data-term-logo />
      <div style={{ flex: 1 }} />
      {wartend > 0 && <div data-term-warten={wartend} style={{ ...pille, background: GOLD, color: BLAU_TIEF, fontWeight: 700 }}>
        {wartend} {wartend === 1 ? 'Stempel wartet' : 'Stempel warten'}</div>}
      {start && <div data-term-netz={online ? 'ok' : 'weg'} style={online
        ? { ...pille, background: 'rgba(255,255,255,0.10)', border: '1.5px solid rgba(255,255,255,0.35)', color: 'white' }
        : { ...pille, background: 'white', color: BLAU_TIEF, fontWeight: 700 }}>
        {online ? <Wifi size={18} /> : <WifiOff size={18} />}{online ? 'Netz ok' : 'Kein Netz'}</div>}
            <Uhr versatz={versatz} />
    </header>
  );
}

// Datenschutz (Drazen 01.12.2026 20:07): das Tablet ist fuer jeden im Raum lesbar -> nur das Kuerzel (Drazens Schema:
// Helene Martin = HMN), keine Schicht, keine Stempelzeiten, kein Haken/Status. Die eigenen Daten erst nach der richtigen PIN.
// Moderne Karte, Kuerzel gross in SEDA-Blau, beim Antippen kurz eingedrueckt (Drazen 01.12.2026 21:32).
// Eingestempelt (k.da) = Karte dunkelblau mit weisser Schrift + blauer Glow, kein Haekchen/Text/Zeit (Drazen 22:00).
function Kachel({ k, onClick }) {
  const [gedrueckt, setGedrueckt] = useState(false);
  const los = () => setGedrueckt(false);
  return (
    <button type="button" className="term-kachel" data-gedrueckt={gedrueckt ? '' : undefined} data-term-da={k.da ? '' : undefined}
      aria-label={k.name} style={{ '--z': Math.max(3, k.name.replace('.', '').length + 0.4) }}
      onPointerDown={() => setGedrueckt(true)} onPointerUp={los} onPointerLeave={los} onPointerCancel={los}
      onClick={() => setTimeout(() => onClick(k), 120)} data-term-kachel={k.name} data-term-ma={k.employee_id}>
      {k.name}
    </button>
  );
}

// Nur wer heute laut Dienstplan hier eingeteilt ist (oder hier eingestempelt ist); keine Namenssuche.
// Einspringer: Rosi oder Drazen tragen ihn im Dienstplan ein, dann erscheint er beim naechsten Abgleich (Drazen 30.11.2026 20:33).
function StartSeite({ start, onWahl, online, meldungen }) {
  const kacheln = start?.kacheln || [];
  return (
    <div style={{ ...S.inhalt, display: 'flex', flexDirection: 'column', overflowY: 'hidden', paddingBottom: 14 }} data-term-start>
      {!online && <div role="status" data-term-offline style={{ ...S.hinweisKarte(GOLD), marginBottom: 12 }}>
        <WifiOff size={26} color={BLAU} />Kein Netz – Stempeln geht trotzdem: wird auf dem Tablet gespeichert und gesendet, sobald Netz da ist.</div>}
      {meldungen.map((m) => (
        <div key={m.id} data-term-nachgereicht={m.ok ? 'ok' : 'abgelehnt'} style={{ ...S.hinweisKarte(m.ok ? BLAU : ROT), marginBottom: 10, color: m.ok ? BLAU_TIEF : ROT }}>
          {m.ok ? '✓ Ein gespeicherter Stempel ist am Server angekommen'
            : `✗ ${m.name}: Nicht gebucht – bitte Rosi oder Drazen melden`}
        </div>))}
      {/* Orange Badge + kleine Ueberschrift (eine Zeile), die Karten sind der Star (Drazen 02.12.2026 00:22) */}
      <div style={{ flex: 'none' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, background: GOLD, color: BLAU_TIEF, borderRadius: 999, padding: '7px 18px 7px 14px',
          fontFamily: POPPINS, fontWeight: 600, fontSize: 18, boxShadow: '0 8px 20px rgba(245,176,49,0.30)' }} data-term-objekt>
          <MapPin size={19} strokeWidth={2.4} />{start?.objekt || 'Terminal'}</div>
        <div style={{ fontFamily: POPPINS, fontWeight: 600, fontSize: 24, lineHeight: 1.2, marginTop: 12, color: 'rgba(255,255,255,0.85)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} data-term-titel>
          {kacheln.length ? 'Bitte auf dein Kürzel tippen' : 'Heute ist hier niemand eingeplant'}<span style={{ color: GOLD }}>*</span></div>
      </div>
      {/* Raster horizontal + vertikal zentriert, 4 pro Reihe, letzte Reihe mittig (Drazen 01.12.2026 21:30) */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflowY: 'auto', overscrollBehavior: 'none', padding: '16px 48px 28px', margin: '0 -36px' }} data-term-raster-bereich>
        <div className="term-raster" data-term-raster>
          {kacheln.map((k) => <Kachel key={k.employee_id} k={k} onClick={onWahl} />)}
        </div>
      </div>
      <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)', flex: 'none', lineHeight: 1.35, textAlign: 'right', alignSelf: 'flex-end', maxWidth: 640 }} data-term-hinweis>* Dein Kürzel fehlt? Bitte Rosi oder Drazen anrufen – sie tragen dich im Dienstplan ein, dann erscheinst du hier. Dein Kürzel steht in der App unter Mehr › Meine Stempeluhr-PIN.</div>
    </div>
  );
}


// Start-PIN erkannt (Drazen 30.11.2026): erst eigene PIN zweimal, dann stempeln. Gleiche Regeln wie in der App.
const LEICHT = new Set([...'0123456789'].map((d) => d.repeat(4))
  .concat([0, 1, 2, 3, 4, 5, 6].map((i) => [0, 1, 2, 3].map((k) => i + k).join('')))
  .concat([3, 4, 5, 6, 7, 8, 9].map((i) => [0, 1, 2, 3].map((k) => i - k).join(''))));

function PinSeite({ ma, fehler, busy, onPin, onZurueck, titel = 'Deine PIN', hinweis = null }) {
  const [pin, setPin] = useState('');
  const tippe = (z) => {
    if (busy || pin.length >= 4) return;
    const n = pin + z;
    setPin(n);
    if (n.length === 4) Promise.resolve(onPin(n)).finally(() => setPin(''));
  };
  const neben = { ...S.taste, background: 'rgba(255,255,255,0.12)', color: 'white', boxShadow: 'none', border: '1.5px solid rgba(255,255,255,0.25)' };
  return (
    <div style={{ ...S.inhalt, display: 'flex', gap: 64, alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ flex: '0 1 440px' }}>
        <div style={{ fontSize: 22, color: WEISS_70 }}>Hallo</div>
        <div style={{ fontFamily: POPPINS, fontSize: 72, fontWeight: 700, color: 'white', lineHeight: 1.05, letterSpacing: '0.02em' }} data-term-pin-name>{ma.name}</div>
        <div style={{ width: 56, height: 5, background: GOLD, borderRadius: 3, margin: '16px 0 22px' }} />
        <div style={{ fontFamily: POPPINS, fontWeight: 600, color: 'white', fontSize: 26, display: 'flex', alignItems: 'center', gap: 10 }} data-term-pin-titel><Lock size={26} color={GOLD} />{titel}</div>
        {hinweis && <div style={{ fontSize: 19, marginTop: 10, color: WEISS_70, maxWidth: 440 }} data-term-pin-hinweis>{hinweis}</div>}
        <div style={{ display: 'flex', gap: 18, marginTop: 18 }} data-term-pin-punkte={pin.length}>
          {[0, 1, 2, 3].map((i) => <span key={i} style={{ width: 42, height: 42, borderRadius: 21, border: `3px solid ${i < pin.length ? GOLD : 'rgba(255,255,255,0.7)'}`, background: i < pin.length ? GOLD : 'transparent', transition: 'all 0.1s' }} />)}
        </div>
        {fehler && <div role="alert" data-term-fehler style={{ ...S.hinweisKarte(ROT), marginTop: 20, color: ROT, fontSize: 20 }}>✗ {fehler}</div>}
        <button type="button" className="term-knopf" style={{ ...S.zweit, marginTop: 30 }} onClick={onZurueck} data-term-zurueck><X size={24} />Zurück</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 124px)', gap: 16 }}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((z) => <button type="button" key={z} className="term-taste" style={S.taste} onClick={() => tippe(z)} data-term-taste={z}>{z}</button>)}
        <button type="button" className="term-taste" style={{ ...neben, fontSize: 24 }} onClick={() => setPin('')} aria-label="Löschen">C</button>
        <button type="button" className="term-taste" style={S.taste} onClick={() => tippe('0')} data-term-taste="0">0</button>
        <button type="button" className="term-taste" style={neben} onClick={() => setPin(pin.slice(0, -1))} aria-label="Zurück"><Delete size={34} /></button>
      </div>
    </div>
  );
}

// KOMMEN = Orange mit dunkelblauer Schrift + Pfeil hinein, GEHEN = Dunkelblau mit weisser Schrift + Pfeil hinaus:
// Unterschied ueber Wort, Symbol und Hell/Dunkel - nicht nur ueber die Farbe (Drazen farbenblind).
function Stempelknopf({ aktion, busy, onStempeln }) {
  const kommen = aktion === 'kommen';
  return (
    <button type="button" className="term-knopf" disabled={busy} onClick={() => onStempeln(aktion)} data-term-knopf={aktion}
      style={{ ...S.knopfGross(kommen ? GOLD : VERLAUF, kommen ? BLAU_TIEF : 'white'), opacity: busy ? 0.6 : 1 }}>
      {kommen ? <LogIn size={68} strokeWidth={2.5} /> : <LogOut size={68} strokeWidth={2.5} />}{busy ? 'Moment …' : kommen ? 'KOMMEN' : 'GEHEN'}
    </button>
  );
}

// Erst nach richtiger PIN: eigene Schicht heute + eigenes Kommen/Gehen heute. Immer nur EIN Knopf: Gehen nur nach einem
// Kommen (Drazen 01.12.2026 20:53). Ohne Netz entscheidet der letzte Stempel an diesem Tablet (terminal_zuletzt).
function KnopfSeite({ info, fehler, busy, onStempeln, onZurueck }) {
  const kommen = info.aktion === 'kommen';
  const heute = info.heute || [];
  return (
    <div style={{ ...S.inhalt, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 22, textAlign: 'center' }}>
      {/* Weisse Karte mit orangem Balken (wie Website-Formular) auf dem dunklen Hero */}
      <div style={{ ...S.karte, padding: '40px 56px 44px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18, maxWidth: 940 }} data-term-knopf-karte>
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 6, background: GOLD }} />
        <div style={{ fontFamily: POPPINS, fontSize: 60, fontWeight: 700, color: BLAU, letterSpacing: '0.02em', lineHeight: 1 }}>{info.name}</div>
        {info.offline && <div style={{ ...S.hinweisKarte(GOLD), boxShadow: 'none', background: '#fff8ea', maxWidth: 820 }} data-term-knopf-offline><WifiOff size={24} color={BLAU} />Kein Netz – dein Stempel wird auf dem Tablet gespeichert und gesendet, sobald Netz da ist.</div>}
        {info.pin_neu_ok && <div style={{ fontSize: 22, fontWeight: 700, color: BLAU }} data-term-pin-neu-ok><Check size={24} style={{ verticalAlign: '-4px' }} /> Deine neue PIN ist gespeichert</div>}
        {!info.offline && (
          <div style={{ fontSize: 23, color: GRAU, display: 'flex', flexDirection: 'column', gap: 4 }} data-term-eigen>
            <span data-term-eigen-schicht>{info.schicht ? `Deine Schicht heute: ${info.schicht}` : 'Heute hier keine Schicht im Plan'}</span>
            <span data-term-status>
              {info.da_seit ? `Eingestempelt seit ${info.da_seit}${info.da_objekt ? ` (${info.da_objekt})` : ''}` : 'Nicht eingestempelt'}
              {heute.filter((h) => !h.startsWith('seit')).length ? ` · heute: ${heute.filter((h) => !h.startsWith('seit')).join(', ')}` : ''}
            </span>
          </div>)}
        {info.offline && kommen && <div style={{ fontSize: 18, color: GRAU, maxWidth: 760 }} data-term-offline-nur-kommen>
          Ohne Netz geht Gehen hier nur, wenn du heute an diesem Tablet Kommen gestempelt hast. Sonst bitte in deiner App stempeln.</div>}
        <div style={{ marginTop: 8 }}>
          {info.offline
            ? <Stempelknopf aktion={info.aktion} busy={busy} onStempeln={onStempeln} />
            : info.auto && kommen
              ? <div style={{ ...S.titel, fontSize: 28, maxWidth: 760 }} data-term-auto>Du wirst hier automatisch gebucht – Stempeln ist nicht nötig.</div>
              : <Stempelknopf aktion={info.aktion} busy={busy} onStempeln={onStempeln} />}
        </div>
        {fehler && <div role="alert" data-term-fehler style={{ fontSize: 22, fontWeight: 700, color: ROT, maxWidth: 820 }}>✗ {fehler}</div>}
      </div>
      <button type="button" className="term-knopf" style={S.zweit} onClick={onZurueck} data-term-zurueck><X size={24} />Abbrechen</button>
    </div>
  );
}

function FertigSeite({ r, onWeiter }) {
  const [rest, setRest] = useState(ZURUECK_MS / 1000);
  useEffect(() => {
    const i = setInterval(() => setRest((x) => x - 1), 1000);
    const t = setTimeout(onWeiter, ZURUECK_MS);
    return () => { clearInterval(i); clearTimeout(t); };
  }, []); // eslint-disable-line
  const kommen = r.aktion === 'kommen';
  if (r.gespeichert) {
    return (
      <div onClick={onWeiter} data-term-fertig={r.aktion} data-term-gespeichert
        style={{ ...S.inhalt, background: GOLD, color: BLAU_TIEF, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, textAlign: 'center' }}>
        <WifiOff size={110} strokeWidth={2.2} />
        <div style={{ fontFamily: POPPINS, fontSize: 52, fontWeight: 700, maxWidth: 1100, lineHeight: 1.15 }}>Gespeichert um {r.zeit} – wird gesendet, sobald Netz da ist</div>
        <div style={{ fontFamily: POPPINS, fontSize: 36, fontWeight: 600 }}>{r.name} · {kommen ? 'Kommen' : 'Gehen'} {r.zeit} Uhr</div>
        <div style={{ fontSize: 21 }}>Du musst nichts weiter tun. Das Tablet sendet automatisch. · zurück in {Math.max(rest, 0)} s</div>
      </div>
    );
  }
  return (
    <div onClick={onWeiter} data-term-fertig={r.aktion}
      style={{ ...S.inhalt, background: 'transparent', color: 'white', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, textAlign: 'center' }}>
      <div style={{ width: 160, height: 160, borderRadius: 80, background: kommen ? GOLD : 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 0 10px rgba(255,255,255,0.12)' }}>
        {kommen ? <LogIn size={92} color={BLAU_TIEF} strokeWidth={2.6} /> : <LogOut size={92} color={BLAU} strokeWidth={2.6} />}</div>
      <div style={{ fontFamily: POPPINS, fontSize: 54, fontWeight: 700 }} data-term-gebucht>Gebucht – am Server angekommen {r.angekommen || r.zeit}</div>
      <div style={{ width: 64, height: 5, background: GOLD, borderRadius: 3 }} />
      <div style={{ fontFamily: POPPINS, fontSize: 38, fontWeight: 600 }}>{kommen ? 'Kommen' : 'Gehen'} {r.zeit} Uhr</div>
      <div style={{ fontSize: 30, opacity: 0.92 }}>{kommen ? `Hallo ${r.vorname}, gute Arbeit!` : `Danke ${r.vorname}, schönen Feierabend!`}</div>
      <div style={{ fontSize: 19, opacity: 0.75 }}>zurück in {Math.max(rest, 0)} s</div>
    </div>
  );
}

// Einrichtung: Admin/Objektleitung meldet sich an, waehlt das Objekt -> Geraete-Token. Login-Token wird NICHT gespeichert.
function Einrichtung({ onFertig, hinweis }) {
  const [f, setF] = useState({ email: '', passwort: '', name: '' });
  const [login, setLogin] = useState(null);
  const [objekte, setObjekte] = useState([]);
  const [objekt, setObjekt] = useState('');
  const [fehler, setFehler] = useState(hinweis || null);
  const [busy, setBusy] = useState(false);
  const anmelden = async (e) => {
    e.preventDefault(); setBusy(true); setFehler(null);
    try {
      const r = await rufe('/auth/login', { methode: 'POST', body: { email: f.email.trim(), password: f.passwort } });
      if (!['admin', 'objektleiter'].includes(String(r.role).toLowerCase())) throw new Error('Nur Admin oder Objektleitung kann ein Terminal einrichten');
      const o = await rufe('/terminal/objekte', { bearer: r.access_token });
      setLogin(r.access_token); setObjekte(o.objekte || []);
    } catch (x) { setFehler(x instanceof KeinNetz ? 'Keine Verbindung – erst WLAN verbinden' : x.status === 401 ? 'E-Mail oder Passwort falsch' : x.message); }
    setBusy(false);
  };
  const registrieren = async () => {
    setBusy(true); setFehler(null);
    try {
      const r = await rufe('/terminal/registrieren', { methode: 'POST', bearer: login, body: { object_id: Number(objekt), name: f.name.trim() } });
      localStorage.setItem(KEY, r.token);
      onFertig();
    } catch (x) { setFehler(x.message); }
    setBusy(false);
  };
  const feld = { ...S.eingabe, fontSize: 24, minHeight: 60, marginTop: 6 };
  return (
    <div style={{ ...S.inhalt, display: 'flex', justifyContent: 'center' }}>
      <div style={{ ...S.karte, padding: 32, width: 640, maxWidth: '100%', alignSelf: 'flex-start' }} data-term-einrichtung>
        <div style={{ ...S.titel, fontSize: 32 }}>Terminal einrichten</div>
        <div style={{ fontSize: 19, color: '#475569', marginTop: 6 }}>Einmalig durch Admin oder Objektleitung. Danach stempeln die Mitarbeiter hier mit Kürzel und PIN.</div>
        {!login ? (
          <form onSubmit={anmelden} style={{ marginTop: 20, display: 'grid', gap: 14 }}>
            <label style={{ fontSize: 20 }}>E-Mail<input style={feld} type="email" autoComplete="off" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} data-term-email /></label>
            <label style={{ fontSize: 20 }}>Passwort<input style={feld} type="password" autoComplete="off" value={f.passwort} onChange={(e) => setF({ ...f, passwort: e.target.value })} data-term-passwort /></label>
            <button type="submit" disabled={busy || !f.email || !f.passwort} style={{ ...S.zweit, background: NAVY, color: 'white', justifyContent: 'center' }} data-term-anmelden><UserRound size={26} />Anmelden</button>
          </form>
        ) : (
          <div style={{ marginTop: 20, display: 'grid', gap: 14 }}>
            <label style={{ fontSize: 20 }}>Objekt
              <select style={feld} value={objekt} onChange={(e) => setObjekt(e.target.value)} data-term-objektwahl>
                <option value="">– bitte wählen –</option>
                {objekte.map((o) => <option key={o.id} value={o.id}>{o.name}{o.test ? ' (Test)' : ''}</option>)}
              </select></label>
            <label style={{ fontSize: 20 }}>Name des Geräts (optional)<input style={feld} value={f.name} placeholder="z. B. Tablet Eingang" onChange={(e) => setF({ ...f, name: e.target.value })} data-term-geraetename /></label>
            <button type="button" disabled={busy || !objekt} onClick={registrieren} style={{ ...S.zweit, background: GOLD, borderColor: GOLD, color: BLAU_TIEF, justifyContent: 'center' }} data-term-registrieren><Check size={26} />Als Terminal registrieren</button>
          </div>
        )}
        {fehler && <div role="alert" data-term-fehler style={{ marginTop: 16, fontSize: 20, fontWeight: 700, color: ROT }}>{fehler}</div>}
      </div>
    </div>
  );
}

// Langer Druck aufs Logo (5 Sek): Terminal auf diesem Geraet abmelden - nur mit Admin/OL-Login
function Abmelden({ onAbbruch, onFertig }) {
  const [f, setF] = useState({ email: '', passwort: '' });
  const [fehler, setFehler] = useState(null);
  const los = async (e) => {
    e.preventDefault();
    try {
      const r = await rufe('/auth/login', { methode: 'POST', body: { email: f.email.trim(), password: f.passwort } });
      if (!['admin', 'objektleiter'].includes(String(r.role).toLowerCase())) throw new Error('Nur Admin oder Objektleitung');
      localStorage.removeItem(KEY); localStorage.removeItem(CACHE_KEY); onFertig();
    } catch (x) { setFehler(x.status === 401 ? 'E-Mail oder Passwort falsch' : x.message); }
  };
  const feld = { ...S.eingabe, fontSize: 22, minHeight: 56, marginTop: 6 };
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.6)', zIndex: 40, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <form onSubmit={los} style={{ color: TEXT, background: 'white', borderRadius: 20, padding: 28, width: 560, display: 'grid', gap: 12 }} data-term-abmelden>
        <div style={{ fontSize: 28, fontWeight: 800, color: NAVY }}>Terminal auf diesem Gerät abmelden?</div>
        <div style={{ fontSize: 18, color: '#475569' }}>Nur Admin oder Objektleitung. Im Cockpit bleibt das Gerät gelistet, bis es dort widerrufen wird.</div>
        <input style={feld} type="email" placeholder="E-Mail" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <input style={feld} type="password" placeholder="Passwort" value={f.passwort} onChange={(e) => setF({ ...f, passwort: e.target.value })} />
        {fehler && <div role="alert" style={{ fontSize: 18, fontWeight: 700, color: ROT }}>{fehler}</div>}
        <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
          <button type="button" style={S.zweit} onClick={onAbbruch}>Abbrechen</button>
          <button type="submit" style={{ ...S.zweit, background: ROT, borderColor: ROT, color: 'white' }}>Abmelden</button>
        </div>
      </form>
    </div>
  );
}

export default function Terminal() {
  const [token, setToken] = useState(() => localStorage.getItem(KEY));
  const [hinweis, setHinweis] = useState(null);
  const [start, setStart] = useState(() => lies(CACHE_KEY, null));
  const [online, setOnline] = useState(true);
  const [versatz, setVersatz] = useState(() => lies(CACHE_KEY, {}).versatz || 0);
  const [seite, setSeite] = useState('start');   // start | pin | pinneu1 | pinneu2 | knopf | fertig
  const [ma, setMa] = useState(null);
  const [info, setInfo] = useState(null);
  const [ergebnis, setErgebnis] = useState(null);
  const [fehler, setFehler] = useState(null);
  const [busy, setBusy] = useState(false);
  const [abmelden, setAbmelden] = useState(false);
  const [ws, setWs] = useState(() => lies(WS_KEY, []));          // gespeicherte, noch nicht bestaetigte Stempel
  const [meldungen, setMeldungen] = useState([]);                // nachgereicht: gruen angekommen / rot abgelehnt
  const leerlauf = useRef(null);
  const pinRef = useRef(null);       // PIN nur bis zum Knopfdruck im Speicher (fuer einen evtl. gespeicherten Stempel)
  const sendet = useRef(false);
  useWakeLock();
  useZoomSperre();

  useEffect(() => {  // Terminal-Manifest (Querformat, Vollbild) + Titel
    document.title = 'SEDA24 Terminal';
    try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch (e) { /* nur im Vollbild/App-Modus */ }
  }, []);

  const wsSetzen = useCallback((f) => {   // Warteschlange immer sofort auf das Tablet schreiben (uebersteht Neustart)
    setWs((alt) => { const n = f(alt); localStorage.setItem(WS_KEY, JSON.stringify(n)); return n; });
  }, []);

  const zumStart = useCallback(() => { setSeite('start'); setMa(null); setInfo(null); setErgebnis(null); setFehler(null); setBusy(false); pinRef.current = null; }, []);

  // Gespeicherte Stempel senden; der Server bucht jede id genau einmal (auch wenn eine Antwort verloren ging)
  const senden = useCallback(async () => {
    const liste = lies(WS_KEY, []);
    if (!token || !liste.length || sendet.current) return;
    sendet.current = true;
    try {
      const r = await rufe('/terminal/nachreichen', { methode: 'POST', token, body: { stempel: liste.map(({ name, ...x }) => x) } });
      const fertig = {};
      (r.ergebnisse || []).forEach((x) => { if (x.status === 'gebucht' || x.status === 'abgelehnt') fertig[x.id] = x; });
      const neu = liste.filter((x) => fertig[x.id]).map((x) => ({ id: x.id, name: x.name, aktion: x.aktion, ok: fertig[x.id].status === 'gebucht',
        zeit: fertig[x.id].zeit, angekommen: fertig[x.id].angekommen, grund: fertig[x.id].grund }));
      wsSetzen((alt) => alt.filter((x) => !fertig[x.id]));
      liste.filter((x) => fertig[x.id] && fertig[x.id].status === 'abgelehnt').forEach((x) => zuletztSetzen(x.employee_id, null));
      if (neu.length) {
        setMeldungen((m) => [...neu, ...m].slice(0, 6));
        neu.forEach((n) => setTimeout(() => setMeldungen((m) => m.filter((x) => x.id !== n.id)), n.ok ? 120000 : 1800000));   // rot 30 Min
      }
    } catch (e) {
      if (e instanceof KeinNetz) setOnline(false);
    } finally {
      sendet.current = false;
    }
  }, [token, wsSetzen]);

  const laden = useCallback(async () => {
    if (!token) return;
    try {
      const liste = lies(WS_KEY, []);
      const q = liste.length ? `?wartend=${liste.length}&aeltester=${encodeURIComponent(liste.map((x) => x.gespeichert).sort()[0])}` : '';
      const t0 = Date.now();
      const r = await rufe(`/terminal/start${q}`, { token });
      const v = new Date(r.jetzt).getTime() - Math.round((t0 + Date.now()) / 2);
      setVersatz(v);
      setStart(r); setOnline(true);
      localStorage.setItem(CACHE_KEY, JSON.stringify({ ...r, versatz: v }));
      if (liste.length) senden();
    } catch (e) {
      if (e instanceof KeinNetz) setOnline(false);
      else if (e.status === 401) { localStorage.removeItem(KEY); localStorage.removeItem(CACHE_KEY); setToken(null); setHinweis('Dieses Terminal wurde im Cockpit abgemeldet – bitte neu einrichten.'); }
    }
  }, [token, senden]);

  useEffect(() => {
    laden();
    const i = setInterval(laden, PING_MS);
    const an = () => laden();
    const aus = () => setOnline(false);
    window.addEventListener('online', an);
    window.addEventListener('offline', aus);
    return () => { clearInterval(i); window.removeEventListener('online', an); window.removeEventListener('offline', aus); };
  }, [laden]);

  // Leerlauf: PIN-/Knopf-Bildschirm nach 30 Sek ohne Eingabe zurueck
  useEffect(() => {
    clearTimeout(leerlauf.current);
    if (seite === 'start' || seite === 'fertig') return undefined;
    const neu = () => { clearTimeout(leerlauf.current); leerlauf.current = setTimeout(zumStart, LEERLAUF_MS); };
    neu();
    window.addEventListener('pointerdown', neu);
    window.addEventListener('keydown', neu);
    return () => { clearTimeout(leerlauf.current); window.removeEventListener('pointerdown', neu); window.removeEventListener('keydown', neu); };
  }, [seite, zumStart]);

  // Eingestempelt-Signal auch fuer Stempel, die dieses Tablet noch nicht senden konnte (letzter wartender Stempel je MA)
  const mitWartenden = (liste) => (liste || []).map((k) => {
    const l = ws.filter((x) => x.employee_id === k.employee_id).slice(-1)[0];
    return l ? { ...k, da: l.aktion === 'kommen' } : k;
  });

  const ohneNetz = (k, pin) => {   // PIN kann ohne Netz nicht geprueft werden -> der Server prueft sie beim Senden
    if (!start?.offline_schluessel) { setFehler('Kein Netz – dieses Tablet war noch nie verbunden. Bitte in der App stempeln.'); return; }
    pinRef.current = pin;
    const z = zuletzt(k.employee_id);
    setInfo({ offline: true, name: k.name, vorname: k.name, aktion: z && z.aktion === 'kommen' ? 'gehen' : 'kommen' });
    setSeite('knopf');
  };

  const netzFehler = (e) => {
    if (e instanceof KeinNetz) { setOnline(false); return true; }
    return false;
  };

  const wahl = (k) => { setMa(k); setFehler(null); setSeite('pin'); };

  const pinPruefen = async (pin) => {
    setBusy(true); setFehler(null);
    if (!online) { ohneNetz(ma, pin); setBusy(false); return; }
    try {
      const r = await rufe('/terminal/pin', { methode: 'POST', token, body: { employee_id: ma.employee_id, pin } });
      pinRef.current = pin;
      if (!r.pin_wechsel) zuletztSetzen(ma.employee_id, r.aktion === 'gehen' ? 'kommen' : null);
      setInfo(r); setSeite(r.pin_wechsel ? 'pinneu1' : 'knopf');
    } catch (e) { if (netzFehler(e)) ohneNetz(ma, pin); else setFehler(e.message); }
    setBusy(false);
  };

  // Start-PIN -> eigene PIN festlegen (zweimal), dann wie gewohnt Kommen/Gehen
  const neuErste = (pin) => {
    if (LEICHT.has(pin)) { setFehler('Zu leicht zu erraten (z. B. 1234, 0000, gleiche Ziffern) – bitte eine andere'); return; }
    setFehler(null); setInfo((x) => ({ ...x, neu1: pin })); setSeite('pinneu2');
  };
  const neuZweite = async (pin) => {
    if (pin !== info.neu1) { setFehler('Nicht gleich – bitte die neue PIN noch einmal von vorn'); setSeite('pinneu1'); return; }
    setBusy(true); setFehler(null);
    try {
      const r = await rufe('/terminal/pin-neu', { methode: 'POST', token, body: { wechsel_schein: info.wechsel_schein, pin: info.neu1, pin2: pin } });
      zuletztSetzen(ma.employee_id, r.aktion === 'gehen' ? 'kommen' : null);
      setInfo({ ...r, pin_neu_ok: true }); setSeite('knopf');
    } catch (e) {
      if (netzFehler(e)) ohneNetz(ma, pinRef.current);   // neue PIN nicht gespeichert -> mit der Start-PIN speichern
      else { setFehler(e.message); if (e.status === 401) setTimeout(zumStart, 3000); else setSeite('pinneu1'); }
    }
    setBusy(false);
  };

  const speichern = async (id, aktion) => {
    const jetzt = new Date(Date.now() + versatz);
    const pin = await pinVerschluesseln(start.offline_schluessel, pinRef.current, id, ma.employee_id);
    const x = { id, employee_id: ma.employee_id, name: ma.name, aktion, zeit: jetzt.toISOString(), gespeichert: jetzt.toISOString(), pin };
    wsSetzen((alt) => (alt.some((a) => a.id === id) ? alt : [...alt, x]));
    zuletztSetzen(ma.employee_id, aktion);
    pinRef.current = null;
    setErgebnis({ gespeichert: true, aktion, zeit: hm(jetzt), name: ma.name, vorname: ma.name }); setSeite('fertig');
  };

  const stempeln = async (aktion) => {
    setBusy(true); setFehler(null);
    const id = neueId();
    try {
      if (info.offline) await speichern(id, aktion);
      else {
        try {
          const r = await rufe('/terminal/stempeln', { methode: 'POST', token, body: { schein: info.schein, aktion, id } });
          zuletztSetzen(ma.employee_id, aktion);
          pinRef.current = null;
          setErgebnis({ ...r, name: r.name || info.name, vorname: r.vorname || info.vorname }); setSeite('fertig'); laden();
        } catch (e) {
          if (netzFehler(e)) await speichern(id, aktion);   // kam die Anfrage doch an, bucht der Server die id nicht doppelt
          else if (e.status === 401) { setFehler(e.message); setTimeout(zumStart, 3000); } else setFehler(e.message);
        }
      }
    } catch (e) {
      setFehler('Speichern auf dem Tablet fehlgeschlagen – bitte in der App stempeln.');
    }
    setBusy(false);
  };

  if (!token) {
    return (
      <div style={S.seite} data-terminal>
        <Kopf start={null} versatz={0} onLangDruck={() => {}} />
        <Einrichtung hinweis={hinweis} onFertig={() => { setHinweis(null); setToken(localStorage.getItem(KEY)); zumStart(); }} />
      </div>
    );
  }

  return (
    <div style={S.seite} data-terminal>
      <Kopf start={start} versatz={versatz} online={online} wartend={ws.length} onLangDruck={() => setAbmelden(true)} />
      {seite === 'start' && <StartSeite start={start && { ...start, kacheln: mitWartenden(start.kacheln) }} onWahl={wahl} online={online} meldungen={meldungen} />}
      {seite === 'pin' && ma && <PinSeite ma={ma} fehler={fehler} busy={busy} onPin={pinPruefen} onZurueck={zumStart} />}
      {seite === 'pinneu1' && ma && <PinSeite key="neu1" ma={ma} fehler={fehler} busy={busy} onPin={neuErste} onZurueck={zumStart} titel="Neue eigene PIN"
        hinweis="Das war deine Start-PIN. Lege jetzt deine eigene 4-stellige PIN fest (nicht 1234, 0000 oder gleiche Ziffern)." />}
      {seite === 'pinneu2' && ma && <PinSeite key="neu2" ma={ma} fehler={fehler} busy={busy} onPin={neuZweite} onZurueck={zumStart} titel="Neue PIN wiederholen"
        hinweis="Bitte die neue PIN noch einmal eingeben." />}
      {seite === 'knopf' && info && <KnopfSeite info={info} fehler={fehler} busy={busy} onStempeln={stempeln} onZurueck={zumStart} />}
      {seite === 'fertig' && ergebnis && <FertigSeite r={ergebnis} onWeiter={zumStart} />}
      {abmelden && <Abmelden onAbbruch={() => setAbmelden(false)} onFertig={() => { setAbmelden(false); setToken(null); setStart(null); }} />}
    </div>
  );
}

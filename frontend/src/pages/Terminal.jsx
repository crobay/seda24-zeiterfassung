import React, { useCallback, useEffect, useRef, useState } from 'react';
import { API_URL } from '../config';
import { Check, Wifi, WifiOff, X, Delete, LogIn, LogOut, UserRound, Lock } from 'lucide-react';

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
const NAVY = '#163d5c';
const GOLD = '#F9B233';
const GRUEN = '#15803d';
const ROT = '#b91c1c';
const ORANGE = '#c2410c';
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
.term-raster { --w: min(280px, calc((100vw - 56px - 32px - 3 * 28px) / 4)); display: flex; flex-wrap: wrap; justify-content: center;
  align-content: center; gap: 28px; max-width: calc(4 * var(--w) + 3 * 28px); margin: auto; }
.term-kachel { width: var(--w); height: calc(var(--w) * 0.64); font-size: calc(var(--w) * min(0.27, 0.86 / var(--z, 3)));
  background: #ffffff; border: 1px solid #e2e8f0; border-radius: 28px; box-shadow: 0 8px 22px rgba(22, 61, 92, 0.10), 0 1px 3px rgba(22, 61, 92, 0.08);
  color: #2d5277; font-weight: 800; letter-spacing: 0.06em; line-height: 1; padding: 0; cursor: pointer;
  display: flex; align-items: center; justify-content: center; -webkit-tap-highlight-color: transparent;
  transition: transform 0.12s ease, background-color 0.12s ease, box-shadow 0.12s ease; }
.term-kachel { position: relative; }
/* Eingestempelt: kraeftiger blauer Rand + hellblaues Leuchten + Haekchen-Kreis oben rechts (Form + Farbe, kein Gruen:
   Drazen farbenblind, 01.12.2026 21:4x) */
.term-kachel[data-term-da] { border: 4px solid #2d5277; box-shadow: 0 0 0 7px rgba(96, 165, 250, 0.45), 0 0 14px 4px rgba(96, 165, 250, 0.40); }
.term-kachel[data-term-da]::after { content: '\\2713'; position: absolute; top: 9px; right: 9px; width: 28px; height: 28px; border-radius: 50%;
  background: #2d5277; color: #ffffff; font-size: 18px; line-height: 28px; font-weight: 800; letter-spacing: 0; text-align: center;
  box-shadow: 0 0 0 3px #ffffff, 0 0 0 5px rgba(96, 165, 250, 0.6); }
.term-kachel:active, .term-kachel[data-gedrueckt] { transform: scale(0.95); background: #e6eef6; box-shadow: 0 2px 6px rgba(22, 61, 92, 0.12); }
@media (orientation: portrait) { .term-kachel { height: calc(var(--w) * 0.95); } }
.term-logo { height: 76px; }
@media (orientation: portrait) { .term-logo { height: 58px; } }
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
  seite: { position: 'fixed', inset: 0, background: '#eef2f6', fontFamily: "'Segoe UI', Roboto, Arial, sans-serif", color: '#0f172a', display: 'flex', flexDirection: 'column', userSelect: 'none', WebkitUserSelect: 'none', overflow: 'hidden', touchAction: 'manipulation', overscrollBehavior: 'none' },
  kopf: { background: NAVY, color: 'white', display: 'flex', alignItems: 'center', gap: 28, padding: '14px 32px', flex: 'none' },
  inhalt: { flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'none', padding: '24px 28px' },
  knopfGross: (farbe) => ({ background: farbe, color: 'white', border: 'none', borderRadius: 28, fontSize: 56, fontWeight: 800, padding: '0 40px', minHeight: 200, minWidth: 480, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 24, cursor: 'pointer', boxShadow: '0 6px 16px rgba(0,0,0,0.18)' }),
  zweit: { background: 'white', color: NAVY, border: `3px solid ${NAVY}`, borderRadius: 18, fontSize: 26, fontWeight: 700, minHeight: 72, padding: '0 28px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 12 },
  taste: { background: 'white', border: '3px solid #cbd5e1', borderRadius: 20, fontSize: 44, fontWeight: 700, color: NAVY, height: 96, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  eingabe: { width: '100%', fontSize: 30, minHeight: 72, borderRadius: 16, border: '3px solid #94a3b8', padding: '0 20px', boxSizing: 'border-box' },
};

function Uhr({ versatz }) {
  const [jetzt, setJetzt] = useState(() => new Date(Date.now() + versatz));
  useEffect(() => { const i = setInterval(() => setJetzt(new Date(Date.now() + versatz)), 1000); return () => clearInterval(i); }, [versatz]);
  return (
    <div style={{ textAlign: 'right', lineHeight: 1.1 }} data-term-uhr>
      <div style={{ fontSize: 44, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{jetzt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</div>
      <div style={{ fontSize: 18, opacity: 0.85 }}>{jetzt.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit' })}</div>
    </div>
  );
}

function Kopf({ start, versatz, onLangDruck, online = true, wartend = 0 }) {
  const t = useRef(null);
  const drueck = () => { t.current = setTimeout(onLangDruck, 5000); };
  const los = () => clearTimeout(t.current);
  return (
    <header style={S.kopf}>
      <img src="/brand/seda24/logo-seda24-weiss.svg" alt="SEDA24" className="term-logo" style={{ flex: 'none' }} draggable={false}
        onPointerDown={drueck} onPointerUp={los} onPointerLeave={los} onContextMenu={(e) => e.preventDefault()} data-term-logo />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 28, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} data-term-objekt>{start?.objekt || 'Terminal'}</div>
        <div style={{ fontSize: 17, color: GOLD, fontWeight: 600 }}>Zeiterfassung</div>
      </div>
      {wartend > 0 && <div data-term-warten={wartend} style={{ fontSize: 20, fontWeight: 700, background: ORANGE, borderRadius: 999, padding: '8px 18px', whiteSpace: 'nowrap' }}>
        {wartend} {wartend === 1 ? 'Stempel wartet' : 'Stempel warten'}</div>}
      {start && <div data-term-netz={online ? 'ok' : 'weg'} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 20, fontWeight: 700,
        background: online ? GRUEN : ROT, borderRadius: 999, padding: '8px 18px', whiteSpace: 'nowrap' }}>
        {online ? <Wifi size={24} /> : <WifiOff size={24} />}{online ? 'Netz ok' : 'Kein Netz'}</div>}
      <Uhr versatz={versatz} />
    </header>
  );
}

// Datenschutz (Drazen 01.12.2026 20:07): das Tablet ist fuer jeden im Raum lesbar -> nur das Kuerzel (Drazens Schema:
// Helene Martin = HMN), keine Schicht, keine Stempelzeiten, kein Haken/Status. Die eigenen Daten erst nach der richtigen PIN.
// Moderne Karte, Kuerzel gross in SEDA-Blau, beim Antippen kurz eingedrueckt (Drazen 01.12.2026 21:32).
// Eingestempelt (k.da) = blauer Leuchtrand + Haekchen-Kreis, kein Text, keine Zeit (Drazen 21:41, kein Gruen).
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
    <div style={{ ...S.inhalt, display: 'flex', flexDirection: 'column', overflowY: 'hidden', paddingBottom: 12 }} data-term-start>
      {!online && <div role="status" data-term-offline style={{ background: ROT, color: 'white', borderRadius: 16, padding: '14px 20px', marginBottom: 18, fontSize: 24, fontWeight: 700, display: 'flex', gap: 14, alignItems: 'center' }}>
        <WifiOff size={30} />Kein Netz – Stempeln geht trotzdem: wird auf dem Tablet gespeichert und gesendet, sobald Netz da ist.</div>}
      {meldungen.map((m) => (
        <div key={m.id} data-term-nachgereicht={m.ok ? 'ok' : 'abgelehnt'} style={{ background: m.ok ? GRUEN : ROT, color: 'white', borderRadius: 16, padding: '12px 20px', marginBottom: 12, fontSize: 22, fontWeight: 700 }}>
          {m.ok ? '✓ Ein gespeicherter Stempel ist am Server angekommen'
            : `✗ ${m.name}: Nicht gebucht – bitte Rosi oder Drazen melden`}
        </div>))}
      <div style={{ fontSize: 30, fontWeight: 700, color: NAVY, flex: 'none' }} data-term-titel>{kacheln.length ? 'Bitte auf dein Kürzel tippen*' : 'Heute ist hier niemand eingeplant*'}</div>
      {/* Raster horizontal + vertikal zentriert, 4 pro Reihe, letzte Reihe mittig (Drazen 01.12.2026 21:30) */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', overflowY: 'auto', overscrollBehavior: 'none', padding: '18px 16px' }} data-term-raster-bereich>
        <div className="term-raster" data-term-raster>
          {kacheln.map((k) => <Kachel key={k.employee_id} k={k} onClick={onWahl} />)}
        </div>
      </div>
      <div style={{ fontSize: 13, color: '#94a3b8', flex: 'none', lineHeight: 1.35, textAlign: 'right', alignSelf: 'flex-end', maxWidth: 640 }} data-term-hinweis>* Dein Kürzel fehlt? Bitte Rosi oder Drazen anrufen – sie tragen dich im Dienstplan ein, dann erscheinst du hier. Dein Kürzel steht in der App unter Mehr › Meine Stempeluhr-PIN.</div>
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
  return (
    <div style={{ ...S.inhalt, display: 'flex', gap: 48, alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ flex: '0 1 420px' }}>
        <div style={{ fontSize: 26, color: '#475569' }}>Hallo</div>
        <div style={{ fontSize: 46, fontWeight: 800, color: NAVY, lineHeight: 1.1 }} data-term-pin-name>{ma.name}</div>
        <div style={{ fontSize: 28, marginTop: 24, display: 'flex', alignItems: 'center', gap: 10 }} data-term-pin-titel><Lock size={28} />{titel}</div>
        {hinweis && <div style={{ fontSize: 20, marginTop: 10, color: '#334155', maxWidth: 420 }} data-term-pin-hinweis>{hinweis}</div>}
        <div style={{ display: 'flex', gap: 16, marginTop: 14 }} data-term-pin-punkte={pin.length}>
          {[0, 1, 2, 3].map((i) => <span key={i} style={{ width: 52, height: 52, borderRadius: 26, border: `4px solid ${NAVY}`, background: i < pin.length ? NAVY : 'white' }} />)}
        </div>
        {fehler && <div role="alert" data-term-fehler style={{ marginTop: 22, fontSize: 24, fontWeight: 700, color: ROT }}>{fehler}</div>}
        <button type="button" style={{ ...S.zweit, marginTop: 32 }} onClick={onZurueck} data-term-zurueck><X size={28} />Zurück</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 120px)', gap: 16 }}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((z) => <button type="button" key={z} style={S.taste} onClick={() => tippe(z)} data-term-taste={z}>{z}</button>)}
        <button type="button" style={{ ...S.taste, fontSize: 26 }} onClick={() => setPin('')} aria-label="Löschen">C</button>
        <button type="button" style={S.taste} onClick={() => tippe('0')} data-term-taste="0">0</button>
        <button type="button" style={S.taste} onClick={() => setPin(pin.slice(0, -1))} aria-label="Zurück"><Delete size={36} /></button>
      </div>
    </div>
  );
}

function Stempelknopf({ aktion, busy, onStempeln }) {
  const kommen = aktion === 'kommen';
  return (
    <button type="button" disabled={busy} onClick={() => onStempeln(aktion)} data-term-knopf={aktion}
      style={{ ...S.knopfGross(kommen ? GRUEN : ROT), opacity: busy ? 0.6 : 1 }}>
      {kommen ? <LogIn size={72} /> : <LogOut size={72} />}{busy ? 'Moment …' : kommen ? 'KOMMEN' : 'GEHEN'}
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
      <div style={{ fontSize: 44, fontWeight: 800, color: NAVY }}>{info.name}</div>
      {info.offline && <div style={{ fontSize: 24, fontWeight: 700, color: ORANGE, maxWidth: 900 }} data-term-knopf-offline>Kein Netz – dein Stempel wird auf dem Tablet gespeichert und gesendet, sobald Netz da ist.</div>}
      {info.pin_neu_ok && <div style={{ fontSize: 24, fontWeight: 700, color: GRUEN }} data-term-pin-neu-ok><Check size={26} style={{ verticalAlign: '-4px' }} /> Deine neue PIN ist gespeichert</div>}
      {!info.offline && (
        <div style={{ fontSize: 26, color: '#334155', display: 'flex', flexDirection: 'column', gap: 6 }} data-term-eigen>
          <span data-term-eigen-schicht>{info.schicht ? `Deine Schicht heute: ${info.schicht}` : 'Heute hier keine Schicht im Plan'}</span>
          <span data-term-status>
            {info.da_seit ? `Eingestempelt seit ${info.da_seit}${info.da_objekt ? ` (${info.da_objekt})` : ''}` : 'Nicht eingestempelt'}
            {heute.filter((h) => !h.startsWith('seit')).length ? ` · heute: ${heute.filter((h) => !h.startsWith('seit')).join(', ')}` : ''}
          </span>
        </div>)}
      {info.offline && kommen && <div style={{ fontSize: 20, color: '#475569', maxWidth: 820 }} data-term-offline-nur-kommen>
        Ohne Netz geht Gehen hier nur, wenn du heute an diesem Tablet Kommen gestempelt hast. Sonst bitte in deiner App stempeln.</div>}
      {info.offline
        ? <Stempelknopf aktion={info.aktion} busy={busy} onStempeln={onStempeln} />
        : info.auto && kommen
          ? <div style={{ fontSize: 30, fontWeight: 700, color: NAVY, maxWidth: 800 }} data-term-auto>Du wirst hier automatisch gebucht – Stempeln ist nicht nötig.</div>
          : <Stempelknopf aktion={info.aktion} busy={busy} onStempeln={onStempeln} />}
      {fehler && <div role="alert" data-term-fehler style={{ fontSize: 26, fontWeight: 700, color: ROT, maxWidth: 900 }}>{fehler}</div>}
      <button type="button" style={S.zweit} onClick={onZurueck} data-term-zurueck><X size={28} />Abbrechen</button>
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
        style={{ ...S.inhalt, background: ORANGE, color: 'white', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, textAlign: 'center' }}>
        <WifiOff size={120} />
        <div style={{ fontSize: 56, fontWeight: 800, maxWidth: 1100 }}>Gespeichert um {r.zeit} – wird gesendet, sobald Netz da ist</div>
        <div style={{ fontSize: 40, fontWeight: 700 }}>{r.name} · {kommen ? 'Kommen' : 'Gehen'} {r.zeit} Uhr</div>
        <div style={{ fontSize: 22, opacity: 0.9 }}>Du musst nichts weiter tun. Das Tablet sendet automatisch. · zurück in {Math.max(rest, 0)} s</div>
      </div>
    );
  }
  return (
    <div onClick={onWeiter} data-term-fertig={r.aktion}
      style={{ ...S.inhalt, background: kommen ? GRUEN : NAVY, color: 'white', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, textAlign: 'center' }}>
      <div style={{ width: 170, height: 170, borderRadius: 85, background: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={130} color={kommen ? GRUEN : NAVY} strokeWidth={3.5} /></div>
      <div style={{ fontSize: 60, fontWeight: 800 }} data-term-gebucht>Gebucht – am Server angekommen {r.angekommen || r.zeit}</div>
      <div style={{ fontSize: 40, fontWeight: 700 }}>{kommen ? 'Kommen' : 'Gehen'} {r.zeit} Uhr</div>
      <div style={{ fontSize: 34 }}>{kommen ? `Hallo ${r.vorname}, gute Arbeit!` : `Danke ${r.vorname}, schönen Feierabend!`}</div>
      <div style={{ fontSize: 22, opacity: 0.85 }}>zurück in {Math.max(rest, 0)} s</div>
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
      <div style={{ background: 'white', borderRadius: 20, padding: 32, width: 640, maxWidth: '100%', alignSelf: 'flex-start' }} data-term-einrichtung>
        <div style={{ fontSize: 32, fontWeight: 800, color: NAVY }}>Terminal einrichten</div>
        <div style={{ fontSize: 19, color: '#475569', marginTop: 6 }}>Einmalig durch Admin oder Objektleitung. Danach stempeln die Mitarbeiter hier mit Name und PIN.</div>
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
            <button type="button" disabled={busy || !objekt} onClick={registrieren} style={{ ...S.zweit, background: GRUEN, borderColor: GRUEN, color: 'white', justifyContent: 'center' }} data-term-registrieren><Check size={26} />Als Terminal registrieren</button>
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
      <form onSubmit={los} style={{ background: 'white', borderRadius: 20, padding: 28, width: 560, display: 'grid', gap: 12 }} data-term-abmelden>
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

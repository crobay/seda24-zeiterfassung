import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { KeyRound, X as CloseIcon } from 'lucide-react';
import { API_URL } from '../config.js';

// Terminal-PIN selbst vergeben (Drazen 30.11.2026 16:13): "jeder kriegt eine Start-PIN und vergibt dann selber, wie beim
// Passwort." Die Start-PIN sieht nur der MA selbst (hier bzw. per Telegram); im Cockpit steht nur der Status.
const kopf = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('token') || sessionStorage.getItem('token')}` } });
const LEICHT = new Set([...'0123456789'].map((d) => d.repeat(4))
  .concat([0, 1, 2, 3, 4, 5, 6].map((i) => [0, 1, 2, 3].map((k) => i + k).join('')))
  .concat([3, 4, 5, 6, 7, 8, 9].map((i) => [0, 1, 2, 3].map((k) => i - k).join(''))));
export const pinFehler = (a, b) => (!/^\d{4}$/.test(a) ? 'Die PIN muss genau 4 Ziffern haben'
  : LEICHT.has(a) ? 'Zu leicht zu erraten (z. B. 1234, 0000 oder gleiche Ziffern) – bitte eine andere wählen'
    : b !== undefined && a !== b ? 'Die beiden Eingaben sind nicht gleich' : null);

export const ladePin = (anlegen = false) => axios.get(`${API_URL}/terminal/mein-pin${anlegen ? '?anlegen=1' : ''}`, kopf())
  .then((r) => r.data).catch(() => null);   // 404 = Terminal auf dem Server aus

// Hinweis-Karte auf der Startseite: nur mit Start-PIN und wenn der MA an einem Objekt mit Terminal arbeitet
export function StempeluhrPinKarte({ info, onAendern }) {
  if (!info || info.status !== 'start' || !info.start_pin || !info.relevant) return null;
  return (
    <div data-pin-karte style={{ background: '#fff7e6', border: '2px solid #F9B233', borderRadius: 16, padding: '14px 16px', marginBottom: 16,
      display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
      <KeyRound size={28} color="#b45309" style={{ flex: 'none' }} />
      <div style={{ flex: '1 1 200px', fontSize: 16, color: '#1e3a5f' }}>
        Deine Start-PIN für die Stempeluhr: <b style={{ fontSize: 22, letterSpacing: 4 }} data-pin-start>{info.start_pin}</b>
        <div style={{ fontSize: 14, color: '#6b7280' }}>Bitte ändern – beim ersten Stempeln am Terminal musst du sonst dort eine eigene festlegen.</div>
      </div>
      <button type="button" onClick={onAendern} data-pin-karte-aendern
        style={{ background: '#1e3a5f', color: 'white', border: 0, borderRadius: 10, padding: '10px 16px', fontWeight: 700, cursor: 'pointer' }}>Jetzt ändern</button>
    </div>
  );
}

export function StempeluhrPinDialog({ onClose }) {
  const [info, setInfo] = useState(null);
  const [laedt, setLaedt] = useState(true);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [fehler, setFehler] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { ladePin(true).then((d) => { setInfo(d); setLaedt(false); }); }, []);
  const speichern = async () => {
    const f = pinFehler(a, b);
    if (f) { setFehler(f); return; }
    setBusy(true); setFehler(''); setOk('');
    try {
      await axios.put(`${API_URL}/terminal/mein-pin`, { pin: a, pin2: b }, kopf());
      setOk('Deine neue PIN ist gespeichert. Ab jetzt stempelst du am Terminal damit.');
      setA(''); setB('');
      setInfo(await ladePin());
    } catch (e) { setFehler(e?.response?.data?.detail || 'Fehler beim Speichern'); }
    setBusy(false);
  };
  const feld = { width: '100%', padding: '12px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 24, letterSpacing: 10, textAlign: 'center' };
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={onClose}>
      <div style={{ background: 'white', borderRadius: 16, width: '100%', maxWidth: 400, padding: 24, position: 'relative' }} onClick={(e) => e.stopPropagation()} data-pin-dialog>
        <button type="button" onClick={onClose} aria-label="Schließen" style={{ position: 'absolute', top: 12, right: 12, background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', padding: 4 }}><CloseIcon size={20} /></button>
        <h3 style={{ fontSize: 20, fontWeight: 'bold', marginBottom: 12 }}>Meine Stempeluhr-PIN</h3>
        {laedt ? <p>Lädt …</p> : !info ? <p>Die Stempeluhr (Terminal) ist gerade nicht verfügbar.</p> : (<>
          {info.kuerzel && (   /* am Tablet stehen nur Kuerzel (Datenschutz, Drazen 01.12.2026) */
            <div style={{ background: '#eef2f7', borderRadius: 10, padding: 12, marginBottom: 14, fontSize: 15 }} data-pin-kuerzel>
              Dein Kürzel am Tablet: <b style={{ fontSize: 22, letterSpacing: 3, color: '#1e3a5f' }}>{info.kuerzel}</b><br />
              <span style={{ color: '#6b7280' }}>Am Tablet stehen nur Kürzel – tippe auf deins.</span></div>)}
          {info.status === 'start' && info.start_pin && (
            <div style={{ background: '#fff7e6', borderRadius: 10, padding: 12, marginBottom: 14, fontSize: 15 }} data-pin-dialog-start>
              Deine Start-PIN: <b style={{ fontSize: 22, letterSpacing: 4 }}>{info.start_pin}</b><br />
              <span style={{ color: '#6b7280' }}>Bitte lege jetzt deine eigene PIN fest.</span></div>)}
          {info.status === 'eigen' && <p style={{ marginBottom: 14, color: '#16a34a', fontWeight: 600 }} data-pin-dialog-eigen>Du hast eine eigene PIN. Du kannst sie hier jederzeit ändern.</p>}
          {info.gesperrt_bis && <p style={{ marginBottom: 14, color: '#dc2626', fontWeight: 600 }} data-pin-dialog-gesperrt>Nach zu vielen falschen Eingaben gesperrt bis {info.gesperrt_bis} Uhr. Mit einer neuen PIN ist die Sperre sofort weg.</p>}
          {fehler && <div role="alert" style={{ background: '#fef2f2', color: '#dc2626', padding: 10, borderRadius: 8, marginBottom: 12, fontSize: 14 }} data-pin-fehler>{fehler}</div>}
          {ok && <div style={{ background: '#f0fdf4', color: '#16a34a', padding: 10, borderRadius: 8, marginBottom: 12, fontSize: 14 }} data-pin-ok>{ok}</div>}
          <label style={{ display: 'block', fontSize: 14, fontWeight: 600, marginBottom: 4 }}>Neue PIN (4 Ziffern)</label>
          <input type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} value={a} style={feld} data-pin-neu1
            onChange={(e) => { setA(e.target.value.replace(/\D/g, '').slice(0, 4)); setFehler(''); setOk(''); }} />
          <label style={{ display: 'block', fontSize: 14, fontWeight: 600, margin: '12px 0 4px' }}>PIN wiederholen</label>
          <input type="password" inputMode="numeric" autoComplete="new-password" maxLength={4} value={b} style={feld} data-pin-neu2
            onChange={(e) => { setB(e.target.value.replace(/\D/g, '').slice(0, 4)); setFehler(''); setOk(''); }}
            onKeyDown={(e) => e.key === 'Enter' && speichern()} />
          <p style={{ fontSize: 13, color: '#6b7280', margin: '8px 0 14px' }}>Nicht erlaubt: 1234, 0000, gleiche Ziffern oder Zahlenfolgen. Die PIN kennt nur du – auch die Firma sieht sie nicht.</p>
          <button type="button" disabled={busy || a.length !== 4 || b.length !== 4} onClick={speichern} data-pin-speichern
            style={{ width: '100%', padding: 14, background: '#1e3a5f', color: 'white', border: 0, borderRadius: 10, fontSize: 16, fontWeight: 700, cursor: 'pointer', opacity: busy || a.length !== 4 || b.length !== 4 ? 0.5 : 1 }}>
            {busy ? 'Speichert …' : 'PIN speichern'}</button>
        </>)}
      </div>
    </div>
  );
}

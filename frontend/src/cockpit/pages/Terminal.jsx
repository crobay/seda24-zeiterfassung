import React, { useMemo, useState } from 'react';
import { Tablet, KeyRound, RotateCcw, ShieldOff } from 'lucide-react';
import { api, apiError, t, useApi, useApp, SkeletonRows, ErrorBox, Status } from '../core';

// Terminal-Modus (Drazen 24.11.2026): registrierte Tablets (widerrufbar) + persoenliche 4-stellige PIN je MA.
const fmt = (iso) => iso ? new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–';

// PIN-Status je MA (Drazen 30.11.2026 16:13): nie die PIN selbst, nur Status + "PIN zurücksetzen" (neue Start-PIN, die nur
// der MA in seiner App bzw. per Telegram sieht).
function PinStatus({ p }) {
  if (p.gesperrt) return <Status s="offen" label={t('term.st_gesperrt', { bis: p.gesperrt_bis ? new Date(p.gesperrt_bis).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '' })} />;
  if (p.status === 'eigen') return <Status s="aktiv" label={t('term.st_eigen', { am: fmt(p.gesetzt_am) })} />;
  if (p.status === 'start') return <Status s="fehlt" label={t('term.st_start', { am: fmt(p.gesetzt_am) })} />;
  return <span className="ck-subtle">{t('term.st_keine')}</span>;
}

export default function Terminal() {
  const { toast } = useApp();
  const { data, loading, error, reload } = useApi('/terminal');
  const [q, setQ] = useState('');
  const [nurOhne, setNurOhne] = useState(false);

  const pins = useMemo(() => (data?.pins || []).filter((p) => (!nurOhne || p.status !== 'eigen')
    && (!q || `${p.name} ${p.personal_nr || ''}`.toLowerCase().includes(q.toLowerCase()))), [data, q, nurOhne]);
  const mitPin = (data?.pins || []).filter((p) => p.status === 'eigen' && !p.test).length;

  const widerrufen = async (g) => {
    if (!window.confirm(t('term.widerruf_frage', { name: g.name }))) return;
    try { await api.delete(`/terminal/geraete/${g.id}`); toast(t('term.widerrufen_ok')); reload(); } catch (e) { toast(apiError(e), { tone: 'warn' }); }
  };
  const zuruecksetzen = async (p) => {
    if (!window.confirm(t('term.reset_frage', { name: p.name }))) return;
    try {
      const r = await api.put(`/terminal/pins/${p.id}`, {});
      toast(t(r.data.telegram ? 'term.reset_ok_tg' : 'term.reset_ok', { name: p.name })); reload();
    } catch (e) { toast(apiError(e), { tone: 'warn' }); }
  };

  if (loading && !data) return <div className="ck-card"><SkeletonRows n={6} /></div>;
  if (error) return <ErrorBox text={error} onRetry={reload} />;

  return (
    <div data-term-cockpit>
      <div className="ck-page-head"><div><h1>{t('term.title')}</h1><p>{t('term.sub')}</p></div></div>

      <section className="ck-card" style={{ marginBottom: 'var(--ck-s6)' }}>
        <div className="ck-card-head"><h2><Tablet size={20} />{t('term.geraete')}</h2></div>
        <div className="ck-card-body">
          <p className="ck-subtle" style={{ marginTop: 0 }}>{t('term.einrichten_hint')} <a href="/hilfe/terminal/" target="_blank" rel="noreferrer" data-term-anleitung>{t('term.anleitung')}</a></p>
          {!data.geraete.length ? <p>{t('term.keine_geraete')}</p> : (
            <div className="ck-table-wrap"><table className="ck-table">
              <thead><tr><th>{t('term.c_name')}</th><th>{t('term.c_objekt')}</th><th>{t('term.c_seit')}</th><th>{t('term.c_gesehen')}</th><th>{t('term.c_status')}</th><th /></tr></thead>
              <tbody>{data.geraete.map((g) => (
                <tr key={g.id} data-term-geraet={g.id}>
                  <td><b>{g.name}</b></td><td>{g.objekt}</td>
                  <td>{fmt(g.erstellt_am)}<div className="ck-subtle">{g.erstellt_von}</div></td>
                  <td>{fmt(g.zuletzt_gesehen)}</td>
                  <td>{g.widerrufen_am ? <Status s="inaktiv" label={t('term.st_widerrufen', { am: fmt(g.widerrufen_am) })} /> : <Status s="aktiv" label={t('term.st_aktiv')} />}</td>
                  <td>{!g.widerrufen_am && <button className="ck-btn ck-btn-sm" onClick={() => widerrufen(g)} data-term-widerrufen={g.id}><ShieldOff size={16} />{t('term.widerrufen')}</button>}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </div>
      </section>

      <section className="ck-card">
        <div className="ck-card-head"><h2><KeyRound size={20} />{t('term.pins', { n: mitPin })}</h2></div>
        <div className="ck-card-body">
          <p className="ck-subtle" style={{ marginTop: 0 }} data-term-pin-info>{t('term.pin_info')}</p>
          <div className="ck-toolbar" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            <input className="ck-input" placeholder={t('term.suche')} value={q} onChange={(e) => setQ(e.target.value)} data-term-ma-suche />
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={nurOhne} onChange={(e) => setNurOhne(e.target.checked)} />{t('term.nur_ohne')}</label>
          </div>
          <div className="ck-table-wrap"><table className="ck-table">
            <thead><tr><th>{t('term.c_ma')}</th><th>{t('term.c_pin')}</th><th /></tr></thead>
            <tbody>{pins.map((p) => (
              <tr key={p.id} data-term-ma={p.name}>
                <td><b>{p.name}</b> <span className="ck-subtle">{p.personal_nr}{p.test ? ' · Test' : ''}</span></td>
                <td data-term-pin-status={p.status}><PinStatus p={p} /></td>
                <td style={{ textAlign: 'right' }}>
                  <button className="ck-btn ck-btn-sm" onClick={() => zuruecksetzen(p)} data-term-pin-reset={p.name}><RotateCcw size={16} />{t(p.status === 'keine' ? 'term.start_anlegen' : 'term.reset')}</button>
                </td>
              </tr>))}</tbody>
          </table></div>
        </div>
      </section>
    </div>
  );
}

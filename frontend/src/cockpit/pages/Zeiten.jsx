import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Clock3, ArrowUpDown, ArrowUp, ArrowDown, ClipboardCheck, Plus, Pencil, Trash2, AlertTriangle, X, Moon, ChevronLeft, ChevronRight, Lock, SlidersHorizontal, RotateCcw, Euro } from 'lucide-react';
import { api, apiError, t, fmtNum, fmtDate, useApi, useApp, Status, SkeletonRows, Empty, ErrorBox, Skeleton, Dialog, Zeitfeld, zeitOk, ObjektMarke } from '../core';

const GenehmigungenTab = lazy(() => import('../../pages/GenehmigungenTab'));
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Verspaetet uebertragen (offline nachgereicht, Drazen 24.11.2026): unter der Zeit immer sichtbar klein, grau
// "📶 +3:40 h verspätet"; am PC Tooltip mit Handy-/Server-Zeit
const VerspKurz = ({ r, art }) => {
  const v = (r.verspaetet || []).find((x) => x.art === art);
  return v ? <div className="ck-subtle" title={v.text} onClick={(e) => e.stopPropagation()} style={{ fontSize: '75%', fontWeight: 400, whiteSpace: 'nowrap', lineHeight: 1.3, cursor: 'help' }} data-versp-kurz={art}>{v.kurz}</div> : null;
};
// Art wie alte Ansicht/App (gleiche gespeicherte Werte); Grund/Sonder/Fenster = Lohnart Sonder
const ARTEN = ['Unterhaltsreinigung', 'Grundreinigung', 'Sonderreinigung', 'Fensterreinigung'];
const FEIERTAG_BEZAHLT = 'Feiertag bezahlt';   // nur beim Nachtragen, nur an Feiertagen (Drazen 09.12.2026)
const LINK = { background: 'none', border: 0, padding: 0, font: 'inherit', color: 'var(--ck-accent-ink)', textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' };
// Hinweis als ⚠ vorne statt eigener Spalte, Weg kurz (Drazen 29.11.2026 12:56)
const COLS = [['hinweis', null], ['datum', 'zeiten.date'], ['name', 'zeiten.name'], ['objekt', 'zeiten.object'], ['kommen', 'zeiten.in'], ['gehen', 'zeiten.out'], ['stunden', 'zeiten.hours'], ['service_type', 'zeiten.art_col'], ['hourly_rate', 'zeiten.rate'], ['weg', 'zeiten.way']];
const WEG_KURZ = { push: 'Push', auto: 'Auto', manuell: 'Manuell', stempeln: 'App', terminal: 'Terminal' };
const wegKurz = (r) => (r.erfassung === 'manuell' && /nachtrag|nachgetragen|nachgebucht|nachgereicht/i.test(`${r.notes || ''} ${r.weg || ''}`) ? 'Nachtrag'
  : WEG_KURZ[r.erfassung] || r.weg || '');

const ZEITRAUM = ['heute', 'week', '14', 'month'];
const ERFASSUNG = ['stempeln', 'push', 'auto', 'manuell', 'terminal'];
const FILTER_KEY = 'ck_zeiten_filter';
const FILTER_LEER = { ma: '', obj: '', art: '', erf: '', typ: '', maName: '', objName: '' };
// Freies Suchfeld: alle sichtbaren Spalten (Datum, Name/Pers.-Nr., Objekt, Kommen, Gehen, Std., Art, Satz, Weg, Hinweis)
const suchtext = (r) => [fmtDate(r.datum), r.datum, r.name, r.personal_nr, r.objekt, r.kommen, r.gehen, fmtNum(r.stunden, 2),
  r.service_type, ART_KURZ[r.service_type], r.buchungsart === 'urlaub' ? 'Urlaub' : r.service_type === FEIERTAG_BEZAHLT ? FEIERTAG_BEZAHLT : r.buchungsart === 'krank' ? 'Krank' : '',
  r.hourly_rate != null ? fmtNum(r.hourly_rate, 2) : '', r.weg, r.erfassung ? t(`zeiten.erf_${r.erfassung}`) : '', r.hinweis].join(' ').toLowerCase();
// Gesamt Betrag wie die Abrechnung: Unterhalt = Std. (je MA gerundet) x Stammblatt-Satz, Grund/Sonder/Fenster = Std. x Satz der
// Buchung, Urlaub = Tagessatz, Krank 0 (laeuft ueber die Krankmeldung)
const summeBetrag = (rows) => {
  const unt = new Map(); let x = 0;
  rows.forEach((r) => {
    if (r.fehlt || r.buchungsart === 'krank') return;
    if (r.buchungsart === 'urlaub') { x += r.hourly_rate > 0 ? r.hourly_rate : 0; return; }
    const h = r.stunden_genau ?? r.stunden;
    if (SONDER.includes(r.service_type)) { x += h * (r.hourly_rate ?? 20); return; }
    const k = `${r.employee_id}|${r.stammsatz ?? 15.5}`; unt.set(k, (unt.get(k) || 0) + h);
  });
  unt.forEach((h, k) => { x += (Math.round(h * 100) / 100) * Number(k.split('|')[1]); });
  return Math.round(x * 100) / 100;
};

export default function Zeiten() {
  const { me, toast } = useApp();
  const [params, setParams] = useSearchParams();
  const pruef = params.get('pruef');
  const monat = params.get('monat');
  // Zeitraum (Drazen 29.11.2026): heute | week (7 Tage) | 14 | month | frei (?von=&bis=); Deep-Link ?von&bis ohne monat = frei
  const range = params.get('range') || (params.get('von') && params.get('bis') && !monat ? 'frei' : 'week');
  const [classic, setClassic] = useState(false);
  const now = new Date();
  // Monat blaettern (‹ Oktober 2026 ›): ?monat=JJJJ-MM, sonst laufender Monat. "Monat" = ganzer Monat (laufender bis heute),
  // "7 Tage" = die letzten 7 Tage des Monats (laufender: bis heute). ?von=&bis= (Deep-Link aus dem Monatsabschluss) geht vor.
  const aktM = iso(now).slice(0, 7);
  const m = monat || aktM;
  const [my, mm] = m.split('-').map(Number);
  const ende = m >= aktM ? now : new Date(my, mm, 0);
  const zurueck = (n) => iso(new Date(ende.getFullYear(), ende.getMonth(), ende.getDate() - n));
  const [von, bis] = range === 'frei' ? [params.get('von') || `${m}-01`, params.get('bis') || iso(ende)]
    : range === 'heute' ? [iso(ende), iso(ende)] : range === '14' ? [zurueck(13), iso(ende)]
      : range === 'month' ? [`${m}-01`, iso(ende)] : [zurueck(6), iso(ende)];
  // Urlaub/Krank mitladen (Filter "Buchungsart"); Pruefpunkte wie bisher ohne
  const path = pruef ? `/zeiten?pruef=${pruef}&monat=${m}` : `/zeiten?von=${von}&bis=${bis}&mit_abwesend=1`;
  const blaettern = (n) => {
    const d = new Date(my, mm - 1 + n, 1);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const x = new URLSearchParams(params); x.set('monat', k); x.delete('von'); x.delete('bis'); x.delete('eintrag'); x.delete('neu');
    if (range === 'frei' || range === 'heute') x.set('range', 'month');
    setParams(x, { replace: true });
  };
  const setRange = (k) => {
    const x = new URLSearchParams(params); x.set('range', k);
    if (k === 'heute') x.delete('monat');
    if (k === 'frei') { x.set('von', von); x.set('bis', bis); x.delete('monat'); } else { x.delete('von'); x.delete('bis'); }
    setParams(x, { replace: true });
  };
  const setFrei = (k, v) => { if (!v) return; const x = new URLSearchParams(params); x.set('range', 'frei'); x.delete('monat'); x.set('von', k === 'von' ? v : von); x.set('bis', k === 'bis' ? v : bis); setParams(x, { replace: true }); };
  const monatName = new Date(my, mm - 1, 15).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  const { data, loading, error, reload } = useApi(path);
  // Filter wie das klassische Journal, je Sitzung gemerkt (sessionStorage)
  const gemerkt = useMemo(() => { try { return JSON.parse(sessionStorage.getItem(FILTER_KEY)) || {}; } catch { return {}; } }, []);
  const [q, setQ] = useState(() => params.get('q') || gemerkt.q || '');
  const [onlyHint, setOnlyHint] = useState(() => !!gemerkt.onlyHint);
  const [fl, setFl] = useState(() => ({ ...FILTER_LEER, ...(gemerkt.fl || {}) }));
  const [filterAuf, setFilterAuf] = useState(false);   // Handy: Filterzeile einklappbar
  useEffect(() => {   // Zeitraum der Sitzung wiederherstellen, wenn die Seite ohne eigene Parameter geoeffnet wird
    const z = gemerkt.zr;
    if (z && !['pruef', 'monat', 'range', 'von', 'bis', 'eintrag', 'neu', 'q'].some((k) => params.has(k))) {
      const x = new URLSearchParams(); Object.entries(z).forEach(([k, v]) => v && x.set(k, v)); setParams(x, { replace: true });
    }
  }, []); // eslint-disable-line
  useEffect(() => {
    const zr = pruef ? gemerkt.zr : { range: params.get('range'), monat: params.get('monat'), von: params.get('von'), bis: params.get('bis') };
    sessionStorage.setItem(FILTER_KEY, JSON.stringify({ q, onlyHint, fl, zr }));
  }, [q, onlyHint, fl, params]); // eslint-disable-line
  const setF1 = (k) => (e) => setFl((x) => ({ ...x, [k]: e.target.value }));
  const nFilter = ['ma', 'obj', 'art', 'erf', 'typ'].filter((k) => fl[k]).length + (q.trim() ? 1 : 0) + (onlyHint ? 1 : 0);
  const zuruecksetzen = () => { setFl(FILTER_LEER); setQ(''); setOnlyHint(false); };
  const [sort, setSort] = useState({ k: 'datum', dir: -1 });
  const [edit, setEdit] = useState(null); // {eintrag} | {neu: {...}}
  const [satzAuf, setSatzAuf] = useState(null);   // nach Wechsel auf Grund/Sonder/Fenster: Satz sofort editierbar
  const setParam = (k, v) => { const n = new URLSearchParams(params); if (v == null) n.delete(k); else n.set(k, v); setParams(n, { replace: true }); };

  // Deep-Links aus der Leitstelle: ?eintrag=ID (bearbeiten), ?neu=SCHICHT (für Schicht nachtragen)
  useEffect(() => {
    const e = params.get('eintrag'); const n = params.get('neu');
    if (e) api.get(`/zeiten/${e}`).then((r) => setEdit({ eintrag: r.data })).catch((x) => toast(apiError(x), { tone: 'warn' }));
    if (n) api.get(`/schicht/${n}`).then((r) => setEdit({ neu: { employee_id: r.data.employee_id, object_id: r.data.object_id, datum: r.data.datum, kommen: r.data.beginn, gehen: r.data.ende, schedule_id: r.data.id } }))
      .catch((x) => toast(apiError(x), { tone: 'warn' }));
  }, []); // eslint-disable-line

  const alle = data?.eintraege || [];
  const auswahl = useMemo(() => {   // Auswahllisten aus den geladenen Eintraegen (+ gemerkte Auswahl, auch wenn gerade nicht dabei)
    const ma = new Map(), ob = new Map();
    alle.forEach((r) => { ma.set(String(r.employee_id), r.name); if (r.object_id != null && r.objekt) ob.set(String(r.object_id), r.objekt); });
    if (fl.ma && !ma.has(fl.ma)) ma.set(fl.ma, fl.maName || fl.ma);
    if (fl.obj && !ob.has(fl.obj)) ob.set(fl.obj, fl.objName || fl.obj);
    const sortiert = (m) => [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], 'de'));
    return { ma: sortiert(ma), obj: sortiert(ob) };
  }, [alle, fl.ma, fl.obj, fl.maName, fl.objName]);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return alle
      .filter((r) => (!onlyHint || r.hinweis || r.verspaetet?.length)
        && (!fl.ma || String(r.employee_id) === fl.ma) && (!fl.obj || String(r.object_id) === fl.obj)
        && (!fl.art || r.service_type === fl.art) && (!fl.erf || r.erfassung === fl.erf) && (!fl.typ || (r.buchungsart || 'arbeit') === fl.typ)
        && (!s || suchtext(r).includes(s)))
      .sort((a, b) => { const x = a[sort.k] ?? '', y = b[sort.k] ?? ''; return (x > y ? 1 : x < y ? -1 : 0) * sort.dir || (a.check_in > b.check_in ? -1 : 1); });
  }, [alle, q, onlyHint, fl, sort]);
  const sum = rows.reduce((a, r) => a + (r.stunden_genau ?? r.stunden), 0);
  const betrag = summeBetrag(rows);
  const SortIcon = ({ k }) => sort.k !== k ? <ArrowUpDown size={14} opacity={.5} /> : sort.dir > 0 ? <ArrowUp size={14} /> : <ArrowDown size={14} />;
  // Pruefpunkt "geplant, nicht gestempelt": Zeile oeffnet "Buchung nachtragen" mit den Plan-Zeiten der Schicht
  const oeffnen = (r) => setEdit(r.fehlt ? { neu: { employee_id: r.employee_id, object_id: r.object_id, datum: r.datum, kommen: r.kommen, gehen: r.gehen, schedule_id: r.schicht_id } } : { eintrag: r });
  const closeEdit = () => { setEdit(null); setParam('eintrag', null); setParam('neu', null); };

  return (
    <>
      <div className="ck-page-head">
        <div><h1>{t('zeiten.title')}</h1><p>{data ? t('zeiten.subtitle', { from: fmtDate(data.von), to: fmtDate(data.bis, { day: '2-digit', month: '2-digit', year: 'numeric' }) }) : <Skeleton w={160} h={16} />}</p></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }} data-monat-nav>
            <button className="ck-btn ck-btn-icon" onClick={() => blaettern(-1)} aria-label={t('abr.prev')} data-monat-zurueck><ChevronLeft size={18} /></button>
            <span className="ck-card" style={{ padding: '6px 14px', fontWeight: 650, minWidth: 150, textAlign: 'center' }} data-zeiten-monat={m}>{monatName}</span>
            <button className="ck-btn ck-btn-icon" onClick={() => blaettern(1)} disabled={m >= aktM} aria-label={t('abr.next')} data-monat-vor><ChevronRight size={18} /></button>
          </div>
          {!pruef && <div className="ck-seg" data-zeitraum>{ZEITRAUM.map((k) => <button key={k} className={(range === k || (k === 'week' && !ZEITRAUM.includes(range) && range !== 'frei')) ? 'is-on' : ''} onClick={() => setRange(k)} data-zr={k}>{t(`zeiten.zr_${k}`)}</button>)}</div>}
          {!pruef && <div style={{ display: 'flex', gap: 6, alignItems: 'center' }} data-von-bis>
            <input type="date" className="ck-input" style={{ width: 'auto', height: 38 }} value={von} max={bis} onChange={(e) => setFrei('von', e.target.value)} aria-label={t('zeiten.from')} data-von />
            <span className="ck-subtle">–</span>
            <input type="date" className="ck-input" style={{ width: 'auto', height: 38 }} value={bis} min={von} onChange={(e) => setFrei('bis', e.target.value)} aria-label={t('zeiten.to')} data-bis /></div>}
          <button className="ck-btn" onClick={() => setClassic(!classic)}><ClipboardCheck size={16} />{t('zeiten.approvals')}</button>
          <button className="ck-btn ck-btn-primary" onClick={() => setEdit({ neu: { datum: iso(now), kommen: '', gehen: '' } })}><Plus size={17} />{t('zeiten.new')}</button>
        </div>
      </div>
      {pruef && (
        <div className="ck-callout" style={{ marginBottom: 16, alignItems: 'center' }}><AlertTriangle size={20} style={{ flex: 'none' }} />
          <span>{t(`ls.chk_${pruef}`)} · {data ? new Date(`${data.monat}-01T12:00`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }) : ''} · {t('zeiten.pruef_hint')}</span>
          <button className="ck-btn ck-btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setParam('pruef', null)}><X size={15} />{t('zeiten.pruef_off')}</button></div>
      )}
      {classic ? (
        <section className="ck-card"><div className="ck-card-head"><h2>{t('zeiten.approvals')}</h2><button className="ck-btn ck-btn-sm" onClick={() => setClassic(false)}>{t('app.back')}</button></div>
          <div className="ck-embed"><Suspense fallback={<SkeletonRows n={5} />}><GenehmigungenTab showToast={(m) => toast(m)} /></Suspense></div></section>
      ) : (
        <section className="ck-card">
          <div className="ck-toolbar">
            <input className="ck-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('zeiten.filter')} aria-label={t('zeiten.filter')} data-suche />
            <button className="ck-btn ck-btn-sm ck-zf-knopf" onClick={() => setFilterAuf(!filterAuf)} aria-expanded={filterAuf} data-filter-knopf>
              <SlidersHorizontal size={15} />{nFilter ? t('zeiten.f_toggle_n', { n: nFilter }) : t('zeiten.f_toggle')}</button>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500 }}><input type="checkbox" checked={onlyHint} onChange={(e) => setOnlyHint(e.target.checked)} style={{ width: 18, height: 18 }} />{t('zeiten.only_hints')}</label>
          </div>
          <div className={`ck-zf${filterAuf ? ' is-open' : ''}`} data-filterzeile>
            <select className="ck-input" value={fl.ma} onChange={(e) => setFl((x) => ({ ...x, ma: e.target.value, maName: e.target.selectedOptions[0]?.text }))} aria-label={t('zeiten.f_ma')} data-f="ma">
              <option value="">{t('zeiten.f_ma_alle')}</option>{auswahl.ma.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
            <select className="ck-input" value={fl.obj} onChange={(e) => setFl((x) => ({ ...x, obj: e.target.value, objName: e.target.selectedOptions[0]?.text }))} aria-label={t('zeiten.f_obj')} data-f="obj">
              <option value="">{t('zeiten.f_obj_alle')}</option>{auswahl.obj.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
            <select className="ck-input" value={fl.art} onChange={setF1('art')} aria-label={t('zeiten.art_col')} data-f="art">
              <option value="">{t('zeiten.f_art_alle')}</option>{ARTEN.map((a) => <option key={a} value={a}>{ART_KURZ[a]}</option>)}</select>
            <select className="ck-input" value={fl.erf} onChange={setF1('erf')} aria-label={t('zeiten.f_erf')} data-f="erf">
              <option value="">{t('zeiten.f_erf_alle')}</option>{ERFASSUNG.map((k) => <option key={k} value={k}>{t(`zeiten.erf_${k}`)}</option>)}</select>
            <select className="ck-input" value={fl.typ} onChange={setF1('typ')} aria-label={t('zeiten.f_typ')} data-f="typ">
              <option value="">{t('zeiten.f_typ_alle')}</option>{['arbeit', 'urlaub', 'krank'].map((k) => <option key={k} value={k}>{t(`zeiten.typ_${k}`)}</option>)}</select>
            <button className="ck-btn ck-btn-sm ck-btn-ghost" disabled={!nFilter} onClick={zuruecksetzen} data-filter-reset><RotateCcw size={15} />{t('zeiten.f_reset')}</button>
          </div>
          {data && <div className="ck-zsum" data-summen>
            <div className="ck-zsum-k" data-summe-stunden><span><Clock3 size={16} />{t('zeiten.sum_hours')}</span><div><b className="ck-num">{fmtNum(sum, 2)} Std.</b><small className="ck-subtle" data-summe-zeile> · {t('zeiten.n_entries', { n: rows.length })}</small></div></div>
            <div className="ck-zsum-k" data-summe-betrag title={t('zeiten.sum_amount_hint')}><span><Euro size={16} />{t('zeiten.sum_amount')}</span><b className="ck-num">{fmtNum(betrag, 2)} €</b></div>
          </div>}
          {error ? <ErrorBox text={error} onRetry={reload} /> : loading ? <SkeletonRows n={6} /> : rows.length === 0 ? (
            pruef ? <Empty icon={ClipboardCheck} title={t('zeiten.pruef_empty_title')} text={t('zeiten.pruef_empty')} /> : <Empty icon={Clock3} title={t('zeiten.empty_title')} text={t('zeiten.empty')} />
          ) : (
            <div className="ck-table-wrap">
              <table className="ck-table ck-table-click ck-zt">
                <thead><tr>{COLS.map(([k, l]) => (l ? (
                  <th key={k} aria-sort={sort.k === k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}>
                    <button onClick={() => setSort((s) => ({ k, dir: s.k === k ? -s.dir : 1 }))}>{t(l)}<SortIcon k={k} /></button></th>)
                  : <th key={k} className="ck-zt-hw" aria-label={t('zeiten.hint')}><button onClick={() => setSort((s) => ({ k, dir: s.k === k ? -s.dir : -1 }))} title={t('zeiten.hint')}><AlertTriangle size={14} opacity={.55} /></button></th>))}<th aria-label={t('zeiten.edit')} /></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.id} onClick={() => oeffnen(r)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && oeffnen(r)}>
                    <td className="ck-zt-hw">{r.hinweis && <button className="ck-zt-warn" title={r.hinweis} aria-label={`${t('zeiten.hint')}: ${r.hinweis}`} data-hinweis={r.hinweis}
                      onClick={(e) => { e.stopPropagation(); toast(r.hinweis, { tone: 'warn' }); }}><AlertTriangle size={16} /></button>}</td>
                    <td className="ck-num">{fmtDate(r.datum)}</td>
                    <td className="ck-zt-name"><Link className="ck-link" to={`/cockpit/mitarbeiter/${r.employee_id}`} onClick={(e) => e.stopPropagation()} style={{ fontWeight: 600 }} title={`${r.name} · ${r.personal_nr || ''}`}>{r.name}</Link></td>
                    <td className="ck-zt-obj">{r.objekt ? <ObjektMarke id={r.object_id} name={r.objekt} size="xs" /> : '–'}</td>
                    <td className="ck-num ck-zt-zeit">{r.kommen}<VerspKurz r={r} art="kommen" /></td>
                    <td className="ck-num ck-zt-zeit">{r.gehen ? <>{r.gehen}{r.gehen_datum && r.gehen_datum !== r.datum && <span className="ck-subtle"> ({fmtDate(r.gehen_datum)})</span>}<VerspKurz r={r} art="gehen" /></> : r.buchungsart && r.buchungsart !== 'arbeit' ? '–' : <Status s="da" label={t('status.da')} />}</td>
                    <td className="ck-num" style={{ textAlign: 'right' }}>{fmtNum(r.stunden, 2)}</td>
                    <ArtZelle r={r} onDone={(id) => { setSatzAuf(id); reload(); }} />
                    <SatzZelle r={r} onDone={reload} auf={satzAuf === r.id} onAuf={() => setSatzAuf(null)} />
                    <td className="ck-subtle" title={r.weg || undefined} data-weg>{wegKurz(r)}</td>
                    <td>{r.fehlt ? <Plus size={15} className="ck-muted" aria-hidden="true" /> : r.gesperrt ? <Lock size={15} className="ck-muted" aria-label={t('zeiten.locked_short')} /> : <Pencil size={15} className="ck-muted" aria-hidden="true" />}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {edit && <BuchungDialog eintrag={edit.eintrag} neu={edit.neu} onClose={closeEdit} onDone={() => { closeEdit(); reload(); }} />}
    </>
  );
}

// Spalte "Satz" (Drazen 28.11.2026 08:46/09:11): bei Grund/Sonder/Fenster Klick -> direkt aendern, Enter speichert,
// Esc/Verlassen bricht ab. Unterhalt grau, nicht editierbar (Lohn aus Stammblatt/Lexware). Protokoll alt/neu (Server).
// Gesperrter Monat: nur nach Oeffnen mit Super-PIN im Monatsabschluss (Server 423). Urlaub/Krank nie.
const SONDER = ['Grundreinigung', 'Sonderreinigung', 'Fensterreinigung'];
const ART_KURZ = { Unterhaltsreinigung: 'Unterhalt', Grundreinigung: 'Grund', Sonderreinigung: 'Sonder', Fensterreinigung: 'Fenster' };
const istFest = (r) => r.fehlt || r.object_id === 999 || r.object_id === 19 || (r.hourly_rate != null && r.hourly_rate < 0);

function ArtZelle({ r, onDone }) {
  const { toast } = useApp();
  const [auf, setAuf] = useState(false);
  const [busy, setBusy] = useState(false);
  const art = r.service_type && ARTEN.includes(r.service_type) ? r.service_type : 'Unterhaltsreinigung';
  const stop = (e) => e.stopPropagation();
  if (istFest(r)) return <td className="ck-subtle" data-art={r.id}>{r.fehlt ? '' : r.object_id === 999 ? t('zeiten.art_urlaub') : r.service_type === FEIERTAG_BEZAHLT ? t('zeiten.art_feiertag') : r.object_id === 19 ? t('zeiten.art_krank') : '–'}</td>;
  const wechseln = async (neu) => {
    setAuf(false);
    if (neu === art) return;
    setBusy(true);
    try {
      const n = (await api.put(`/zeiten/${r.id}/art`, { art: neu })).data;
      toast(t('zeiten.art_saved', { name: r.name, alt: ART_KURZ[art], neu: ART_KURZ[neu], satz: fmtNum(n.hourly_rate, 2) }),
        { undo: async () => { await api.put(`/zeiten/${r.id}/art`, { art }); if (SONDER.includes(art) && r.hourly_rate != null) await api.put(`/zeiten/${r.id}/satz`, { stundensatz: r.hourly_rate }); onDone(null); } });
      onDone(SONDER.includes(neu) ? r.id : null);
    } catch (e) { toast(apiError(e), { tone: 'warn' }); }
    setBusy(false);
  };
  if (!auf) return (
    <td data-art={r.id}><button type="button" className={`ck-satz-btn ck-art-btn${SONDER.includes(art) ? ' is-sonder' : ''}`} disabled={busy} title={art}
      onClick={(e) => { stop(e); if (r.gesperrt) { toast(t('zeiten.rate_locked'), { tone: 'warn' }); return; } setAuf(true); }} onKeyDown={stop} data-art-knopf>
      {r.gesperrt && <Lock size={12} style={{ marginRight: 3, verticalAlign: '-1px' }} />}{ART_KURZ[art]}</button></td>);
  return (
    <td onClick={stop} data-art={r.id}>
      <select className="ck-input ck-art-select" autoFocus value={art} aria-label={t('zeiten.art')} data-art-auswahl
        onChange={(e) => wechseln(e.target.value)} onBlur={() => setAuf(false)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setAuf(false); }}>
        {ARTEN.map((a) => <option key={a} value={a}>{a}</option>)}</select></td>);
}

function SatzZelle({ r, onDone, auf, onAuf }) {
  const { toast } = useApp();
  const [wert, setWert] = useState(null);
  const [busy, setBusy] = useState(false);
  const fest = istFest(r);
  const unterhalt = !SONDER.includes(r.service_type);
  useEffect(() => { if (auf && !fest && !unterhalt && !r.gesperrt) { setWert(r.hourly_rate != null ? fmtNum(r.hourly_rate, 2) : ''); onAuf(); } }, [auf, r.service_type, r.hourly_rate]); // eslint-disable-line
  const ok = wert != null && /^\d{1,3}([.,]\d{1,2})?$/.test(wert.trim());
  const stop = (e) => e.stopPropagation();
  const speichern = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      const alt = r.hourly_rate;
      const n = (await api.put(`/zeiten/${r.id}/satz`, { stundensatz: wert.trim() })).data;
      setWert(null);
      toast(t('zeiten.rate_saved', { name: r.name, alt: alt != null ? fmtNum(alt, 2) : '–', neu: fmtNum(n.hourly_rate, 2) }),
        alt != null ? { undo: async () => { await api.put(`/zeiten/${r.id}/satz`, { stundensatz: alt }); onDone(); } } : {});
      onDone();
    } catch (e) { toast(apiError(e), { tone: 'warn' }); }
    setBusy(false);
  };
  const anzeige = r.hourly_rate != null && r.hourly_rate >= 0 ? `${fmtNum(r.hourly_rate, 2)} €` : '–';
  if (fest || unterhalt) return (
    <td className="ck-num ck-subtle" style={{ textAlign: 'right', whiteSpace: 'nowrap' }} data-satz={r.id} data-satz-grau={unterhalt && !fest ? '' : undefined}
      title={unterhalt && !fest ? t('zeiten.rate_hint_normal') : undefined} onClick={stop}>{r.fehlt ? '' : anzeige}</td>);
  if (wert == null) return (
    <td className="ck-num" style={{ textAlign: 'right', whiteSpace: 'nowrap' }} data-satz={r.id}>
      <button type="button" className="ck-satz-btn" onClick={(e) => { stop(e); if (r.gesperrt) { toast(t('zeiten.rate_locked'), { tone: 'warn' }); return; } setWert(r.hourly_rate != null ? fmtNum(r.hourly_rate, 2) : ''); }}
        onKeyDown={stop} title={r.gesperrt ? t('zeiten.rate_locked') : t('zeiten.rate_hint')} aria-label={`${t('zeiten.rate')} ${anzeige}`} data-satz-knopf>
        {r.gesperrt && <Lock size={12} style={{ marginRight: 3, verticalAlign: '-1px' }} />}{anzeige}</button></td>);
  return (
    <td className="ck-num" style={{ textAlign: 'right' }} onClick={stop} data-satz={r.id}>
      <input className="ck-input ck-satz-input" value={wert} inputMode="decimal" autoFocus disabled={busy} aria-label={t('zeiten.rate_label')} data-satz-eingabe
        aria-invalid={!ok} onChange={(e) => setWert(e.target.value)} onBlur={() => !busy && setWert(null)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') speichern(); if (e.key === 'Escape') setWert(null); }} />
    </td>);
}

export function BuchungDialog({ eintrag, neu, onClose, onDone }) {
  const { toast } = useApp();
  const { data: aus } = useApi('/auswahl');
  const init = eintrag ? { employee_id: eintrag.employee_id, object_id: eintrag.object_id || '', datum: eintrag.datum,   // immer das Kommen-Datum (29.11.2026: alte Vorbelegung mit Gehen-Datum schob Buchungen zurueck)
    kommen: eintrag.kommen, gehen: eintrag.gehen || '', notes: eintrag.notes || '',
    art: ARTEN.includes(eintrag.service_type) ? eintrag.service_type : 'Unterhaltsreinigung', fahrt: !!eintrag.fahrt }
    : { employee_id: '', object_id: '', notes: '', art: 'Unterhaltsreinigung', fahrt: false, ...neu };
  const [f, setF] = useState(init);
  // Art / Satz / Fahrt mit KM (Drazen 25.11.2026): Satz je Art vorbelegt, ueber "ändern" eigener Satz.
  // Nachtragen (15:09): Kommen/Gehen aus Dienstplan -> Zuweisung (Vorlage) -> Objekt-Standard, bis man selbst tippt;
  // "Fahrt mit KM" an fuer alle mit KM-Geld (D0002 aus). Bearbeiten zeigt das Gespeicherte.
  const [satz, setSatz] = useState(null);
  const [fahrtAngefasst, setFahrtAngefasst] = useState(!!eintrag);
  const zeitAngefasst = useRef(!!eintrag || !!neu?.kommen);   // Ref: Antwort darf eine inzwischen getippte Zeit nicht ueberschreiben
  const [zeitQuelle, setZeitQuelle] = useState(null);
  const [ftVorlage, setFtVorlage] = useState(null);   // Feiertag bezahlt: Vorschlag aus der Vorlage (oder {leer: true})
  const eid = f.employee_id || eintrag?.employee_id;
  useEffect(() => {
    if (!eid) { setSatz(null); return undefined; }
    let aktiv = true;
    api.get('/zeiten-satz', { params: { employee_id: eid, object_id: f.object_id || undefined, art: f.art, schedule_id: f.schedule_id || undefined,
      datum: !eintrag && f.datum ? f.datum : undefined } })
      .then((r) => {
        if (!aktiv) return;
        setSatz(r.data);
        if (!fahrtAngefasst) setF((x) => ({ ...x, fahrt: !!r.data.km_berechtigt && !!x.object_id }));
        if (eintrag) return;
        const z = r.data.zeit;
        // Schicht-Verknuepfung immer passend zu MA/Objekt/Datum, auch wenn die Zeit selbst getippt wurde
        setF((x) => ({ ...x, schedule_id: (neu?.schedule_id && String(x.employee_id) === String(neu.employee_id) && String(x.object_id) === String(neu.object_id)
          && x.datum === neu.datum ? neu.schedule_id : z?.schedule_id) || undefined }));
        const ft = r.data && f.art === FEIERTAG_BEZAHLT && f.datum;
        setFtVorlage(ft ? (z || { leer: true }) : null);
        if (!zeitAngefasst.current && z) { setZeitQuelle(z.quelle); setF((x) => ({ ...x, kommen: z.kommen, gehen: z.gehen })); }
        else if (!zeitAngefasst.current) { setZeitQuelle(null); if (ft) setF((x) => ({ ...x, kommen: '', gehen: '' })); }   // ohne Vorlage leer
      })
      .catch(() => aktiv && setSatz(null));
    return () => { aktiv = false; };
  }, [eid, f.object_id, f.art, f.datum]); // eslint-disable-line
  const [eigen, setEigen] = useState(null);   // null = Vorbelegung, sonst eingegebener Satz (Text)
  const gespeichert = eintrag && f.art === (eintrag.service_type || 'Unterhaltsreinigung') && eintrag.hourly_rate != null;
  const satzAnzeige = gespeichert ? eintrag.hourly_rate : satz?.satz;
  const eigenerSatz = gespeichert && satz && Math.abs(eintrag.hourly_rate - satz.satz) > 0.004;
  const eigenOk = eigen == null || /^\d{1,3}([.,]\d{1,2})?$/.test(eigen.trim());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);
  const set = (k) => (e) => { if (k === 'kommen' || k === 'gehen') { zeitAngefasst.current = true; setZeitQuelle(null); } setF({ ...f, [k]: e.target.value }); };
  const nacht = zeitOk(f.kommen) && zeitOk(f.gehen) && f.gehen <= f.kommen;
  const dauer = (() => {
    if (!zeitOk(f.kommen) || !zeitOk(f.gehen)) return null;
    const [a, b] = [f.kommen, f.gehen].map((x) => { const [h, m] = x.split(':').map(Number); return h * 60 + m; });
    return ((b - a + 1440) % 1440 || 1440) / 60;
  })();
  const fixed = eintrag?.hinweis?.includes('Gehen vor Kommen');
  const zuLang = dauer != null && dauer > 16;   // gleiche Grenze wie der Server (max. 16 Std.)
  const gesperrt = !!eintrag?.gesperrt;   // abgeschlossener Monat: Server lehnt ab (423), hier gleich sichtbar
  const feiertag = !eintrag && f.art === FEIERTAG_BEZAHLT;   // ohne Objekt/Satz/KM: Objekt Krank, Stundenlohn, kein KM

  const save = async () => {
    setBusy(true); setErr('');
    try {
      if (eintrag) {
        const before = { datum: eintrag.datum, kommen: eintrag.kommen, gehen: eintrag.gehen, object_id: eintrag.object_id, notes: eintrag.notes,
          art: eintrag.service_type || 'Unterhaltsreinigung', stundensatz: eintrag.hourly_rate ?? undefined, fahrt: !!eintrag.fahrt };
        await api.put(`/zeiten/${eintrag.id}`, { datum: f.datum, kommen: f.kommen, gehen: f.gehen, object_id: f.object_id ? Number(f.object_id) : undefined, notes: f.notes,
          art: f.art, stundensatz: eigen ?? undefined, fahrt: !!f.fahrt });
        toast(t('zeiten.saved', { name: eintrag.name }), before.gehen && !fixed ? { undo: async () => { await api.put(`/zeiten/${eintrag.id}`, before); onDone(); } } : {});
      } else {
        const r = await api.post('/zeiten', { ...f, stundensatz: eigen ?? undefined, fahrt: !!f.fahrt, employee_id: Number(f.employee_id), object_id: Number(f.object_id) });
        toast(t('zeiten.created', { name: r.data.name }), { undo: async () => { await api.delete(`/zeiten/${r.data.id}`); onDone(); } });
      }
      onDone();
    } catch (e) { setErr(apiError(e)); }
    setBusy(false);
  };
  const del = async () => {
    setBusy(true);
    try {
      const r = await api.delete(`/zeiten/${eintrag.id}`);
      const a = r.data.alt;
      toast(t('zeiten.deleted', { name: eintrag.name }), a.gehen ? { undo: async () => { await api.post('/zeiten', { employee_id: a.employee_id, object_id: a.object_id, datum: a.datum, kommen: a.kommen, gehen: a.gehen, notes: a.notes, schedule_id: a.schedule_id,
        art: a.service_type, stundensatz: a.hourly_rate ?? undefined, fahrt: !!a.fahrt }); onDone(); } } : {});
      onDone();
    } catch (e) { setErr(apiError(e)); setBusy(false); }
  };

  return (
    <Dialog title={eintrag ? t('zeiten.edit_title', { name: eintrag.name }) : t('zeiten.new_title')} onClose={onClose} footer={<>
      {eintrag && !gesperrt && (confirmDel ? <button className="ck-btn" style={{ marginRight: 'auto', color: 'var(--ck-warn)', borderColor: 'var(--ck-warn)' }} disabled={busy} onClick={del}><Trash2 size={16} />{t('zeiten.delete_confirm')}</button>
        : <button className="ck-btn ck-btn-ghost" style={{ marginRight: 'auto' }} onClick={() => setConfirmDel(true)}><Trash2 size={16} />{t('zeiten.delete')}</button>)}
      <button className="ck-btn" onClick={onClose}>{t('app.cancel')}</button>
      <button className="ck-btn ck-btn-primary" disabled={gesperrt || busy || !eigenOk || zuLang || !f.datum || !zeitOk(f.kommen) || !zeitOk(f.gehen) || (!eintrag && (!f.employee_id || (!f.object_id && !feiertag)))} onClick={save} data-speichern>{t('app.save')}</button></>}>
      {gesperrt && <div className="ck-callout" data-gesperrt><Lock size={20} style={{ flex: 'none' }} />{t('zeiten.locked')}</div>}
      {fixed && <div className="ck-callout" data-fix-hint><AlertTriangle size={20} style={{ flex: 'none' }} />{t('zeiten.fix_hint', { kommen: fmtDate(eintrag.datum), gehen: fmtDate(eintrag.gehen_datum) })}</div>}
      {zuLang && <div className="ck-callout" data-zu-lang><AlertTriangle size={20} style={{ flex: 'none' }} />{t('zeiten.too_long', { h: fmtNum(dauer, 2) })}</div>}
      {!eintrag && (
        <label className="ck-field">{t('zeiten.name')}
          <select className="ck-input" value={f.employee_id} onChange={set('employee_id')} autoFocus>
            <option value="">{t('ma.choose')}</option>{(aus?.mitarbeiter || []).map((m) => <option key={m.id} value={m.id}>{m.name} · {m.personal_nr}</option>)}</select></label>)}
      {!feiertag && <label className="ck-field">{t('zeiten.object')}
        <select className="ck-input" value={f.object_id} onChange={set('object_id')}>
          <option value="">{t('ma.choose')}</option>{(aus?.objekte || []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr', gap: 12 }}>
        <label className="ck-field">{t('zeiten.date')}<input type="date" className="ck-input" value={f.datum} onChange={set('datum')} /></label>
        <label className="ck-field">{t('zeiten.in')}<Zeitfeld value={f.kommen} onChange={set('kommen')} data-zeit="kommen" /></label>
        <label className="ck-field">{t('zeiten.out')}<Zeitfeld value={f.gehen} onChange={set('gehen')} data-zeit="gehen" /></label>
      </div>
      {dauer != null && <div className="ck-subtle" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: -6 }}>
        {nacht && <><Moon size={15} />{t('zeiten.next_day')} · </>}{t('zeiten.duration', { h: fmtNum(dauer, 2) })}
        {zeitQuelle && <span data-buchung-zeitquelle> · {t(`zeiten.vorbelegt_${zeitQuelle}`)}</span>}</div>}
      <label className="ck-field">{t('zeiten.art')}
        <select className="ck-input" value={f.art} onChange={set('art')} data-buchung-art>
          {ARTEN.map((a) => <option key={a} value={a}>{a}</option>)}
          {!eintrag && <option value={FEIERTAG_BEZAHLT}>{t('zeiten.art_feiertag_opt')}</option>}</select></label>
      {feiertag && <div className="ck-callout" data-feiertag-hinweis><AlertTriangle size={18} style={{ flex: 'none' }} />{t('zeiten.feiertag_hint')}</div>}
      {feiertag && ftVorlage && (ftVorlage.leer
        ? <div className="ck-callout" data-feiertag-keine-vorlage><AlertTriangle size={18} style={{ flex: 'none' }} />{t('zeiten.feiertag_keine_vorlage')}</div>
        : <div className="ck-subtle" style={{ marginTop: -6 }} data-feiertag-vorlage>{t('zeiten.feiertag_vorlage', { h: fmtNum(ftVorlage.stunden, 2), teile: ftVorlage.teile.join(' + ') })}</div>)}
      {!feiertag && <>
      <div className="ck-subtle" style={{ marginTop: -6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }} data-buchung-satz>
        {eigen == null ? <>
          {satzAnzeige != null && t('zeiten.satz', { satz: fmtNum(satzAnzeige, 2) })}
          {eigenerSatz && <> · {t('zeiten.satz_eigen')}</>}
          {eintrag && !gespeichert && <> · {t('zeiten.satz_neu')}</>}
          {satzAnzeige != null && <button type="button" style={LINK} onClick={() => setEigen(fmtNum(satzAnzeige, 2))} data-buchung-satz-aendern>{t('zeiten.satz_aendern')}</button>}
        </> : <>
          <input className="ck-input" value={eigen} inputMode="decimal" style={{ width: 96 }} autoFocus aria-label={t('zeiten.satz_label')}
            onChange={(e) => setEigen(e.target.value)} data-buchung-satz-eingabe /> €/h
          <button type="button" style={LINK} onClick={() => setEigen(null)}>{t('zeiten.satz_zurueck')}</button>
          {!eigenOk && <span style={{ color: 'var(--ck-warn)' }}>{t('zeiten.satz_falsch')}</span>}
        </>}
        {satz?.lohnart && <span>· {t('zeiten.lohnart', { nr: satz.lohnart })}</span>}
      </div>
      <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontWeight: 500 }}>
        <input type="checkbox" checked={!!f.fahrt} disabled={!f.object_id} style={{ width: 18, height: 18 }} data-buchung-fahrt
          onChange={(e) => { setFahrtAngefasst(true); setF({ ...f, fahrt: e.target.checked }); }} />
        {t('zeiten.fahrt')}
        {f.fahrt && satz && <span className="ck-subtle" style={{ fontWeight: 400 }}>· {satz.km ? t('zeiten.fahrt_km', { km: fmtNum(satz.km, 1) }) : t('zeiten.fahrt_ohne')}</span>}
        {satz?.fahrer && <span className="ck-subtle" style={{ fontWeight: 400 }}>· {t('zeiten.fahrt_fahrer')}</span>}
      </label></>}
      <label className="ck-field">{t('zeiten.note')}<input className="ck-input" value={f.notes} onChange={set('notes')} /></label>
      {err && <div className="ck-callout"><AlertTriangle size={18} />{err}</div>}
    </Dialog>
  );
}

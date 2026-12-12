import React, { Suspense, lazy } from 'react';
import { t, SkeletonRows } from '../core';

// Eigener Menuepunkt Urlaub (Drazen 12.12.2026): Antraege, Kalender mit Schulferien/Feiertagen, Uebersicht
const UrlaubVerwaltungTab = lazy(() => import('../../pages/UrlaubVerwaltungTab'));

export default function Urlaub() {
  return (
    <>
      <div className="ck-page-head">
        <div><h1>{t('urlaub.title')}</h1><p>{t('urlaub.subtitle')}</p></div>
      </div>
      <section className="ck-card">
        <div className="ck-embed"><Suspense fallback={<SkeletonRows n={6} />}>
          <UrlaubVerwaltungTab menue />
        </Suspense></div>
      </section>
    </>
  );
}

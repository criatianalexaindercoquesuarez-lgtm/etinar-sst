import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { Card, Pct } from './shared';
import { GROUP_ORDER, GROUP_TITLE, IND_STATUS } from './IndicatorsMatrix';

const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

/** Proactivos y reactivos de todas las obras: qué no están subiendo y qué no considera el consolidado. */
export default function IndicatorsCoverage({ reloadKey }: { reloadKey?: unknown }) {
  const [d, setD] = useState<any>(null);
  useEffect(() => {
    api.get('/internal/indicators/coverage').then((r) => setD(r.data));
  }, [reloadKey]);
  if (!d || (!d.projects.length && !d.metrics.length)) return null;
  const cols = GROUP_ORDER.filter((g) => g !== 'base').flatMap((g) => d.catalog.filter((c: any) => c.group === g));

  return (
    <Card title={`Proactivos y reactivos por obra — ${d.year}`}>
      {d.notConsidered.some((c: any) => c.group !== 'base') && (
        <p className="text-sm mb-3 px-3 py-2 rounded bg-amarillo-100 text-amarillo-600">
          <b>No se están considerando</b> (ninguna hoja del Excel corresponde a ellos):{' '}
          {d.notConsidered
            .filter((c: any) => c.group !== 'base')
            .map((c: any) => c.name)
            .join(' · ')}
          . Si sí existen con otro nombre, clasifica la hoja desde la pestaña Indicadores de una obra.
        </p>
      )}
      {d.unclassified.length > 0 && (
        <p className="text-xs text-steel-600 mb-3">
          Hojas leídas sin clasificar como proactivo/reactivo: <b>{d.unclassified.join(', ')}</b>.
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-steel-600">
            <tr>
              <th />
              {GROUP_ORDER.filter((g) => g !== 'base').map((g) => (
                <th key={g} colSpan={d.catalog.filter((c: any) => c.group === g).length} className="text-center uppercase tracking-wide py-1 border-b border-steel-200">
                  {GROUP_TITLE[g]}
                </th>
              ))}
              <th />
            </tr>
            <tr className="border-b border-steel-200">
              <th className="text-left py-2 pr-2">Obra</th>
              {cols.map((c: any) => (
                <th key={c.code} className="text-center px-1 py-2" title={c.name}>
                  {c.code}
                </th>
              ))}
              <th className="text-right pl-2">Reporte</th>
            </tr>
          </thead>
          <tbody>
            {d.projects.map((p: any) => (
              <tr key={p.project.id} className="border-b border-steel-100">
                <td className="py-1.5 pr-2">
                  <Link className="text-safety-600 hover:underline" to={`/interna/obras/${p.project.id}?tab=indicadores`}>
                    {p.project.code} · {p.project.name}
                  </Link>
                </td>
                {cols.map((col: any) => {
                  const c = p.catalog.find((x: any) => x.code === col.code);
                  const st = IND_STATUS[c.status];
                  const title =
                    c.status === 'incompleto'
                      ? `Faltan: ${c.missingMonths.map((m: number) => MES[m - 1]).join(', ')}`
                      : c.status === 'obra_ausente'
                        ? `No aparece en la hoja ${c.sheets.join(', ')}`
                        : st.label;
                  return (
                    <td key={col.code} className="text-center px-0.5 py-1">
                      <span className={`inline-block min-w-10 rounded py-1 font-semibold ${st.cls}`} title={`${col.name}: ${title}`}>
                        {c.status === 'al_dia' ? '✓' : c.status === 'incompleto' ? `${c.missingMonths.length} m` : c.status === 'obra_ausente' ? '✗' : '—'}
                      </span>
                    </td>
                  );
                })}
                <td className="text-right pl-2 whitespace-nowrap">
                  <Pct value={p.pct} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-steel-400 mt-2">
        ✓ al día · <b>n m</b> meses sin dato · ✗ la obra no aparece en esa hoja (no lo está subiendo) · — el indicador no está en el consolidado. Pasa el cursor sobre una celda para ver el detalle.
      </p>
    </Card>
  );
}

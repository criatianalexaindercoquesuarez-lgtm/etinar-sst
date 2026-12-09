import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Card, Empty, Pct, btnSecondary, errMsg, fmtDateTime } from './shared';

const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const STYLE: Record<string, { cls: string; label: string }> = {
  con_dato: { cls: 'bg-verde-100 text-verde-600', label: 'Con dato' },
  cero: { cls: 'bg-verde-100 text-verde-600', label: '0 (sin eventos, mes con HHT reportado)' },
  falta: { cls: 'bg-rojo-100 text-rojo-600', label: 'Falta el dato' },
  pendiente: { cls: 'bg-steel-50 text-steel-400', label: 'Mes en curso' },
  vacio: { cls: '', label: '' },
};

export const IND_STATUS: Record<string, { cls: string; label: string }> = {
  al_dia: { cls: 'bg-verde-100 text-verde-600', label: 'Al día' },
  incompleto: { cls: 'bg-rojo-100 text-rojo-600', label: 'Faltan meses' },
  obra_ausente: { cls: 'bg-rojo-100 text-rojo-600', label: 'La obra no lo está subiendo' },
  no_considerado: { cls: 'bg-amarillo-100 text-amarillo-600', label: 'No se considera en el consolidado' },
};
export const GROUP_ORDER = ['proactivo', 'reactivo', 'base'];
export const GROUP_TITLE: Record<string, string> = { proactivo: 'Proactivos', reactivo: 'Reactivos', base: 'Datos base', otros: 'Otras hojas (sin clasificar)' };

function fmt(v: number | null) {
  if (v == null) return '—';
  const a = Math.abs(v);
  if (a >= 10000) return `${Math.round(v / 1000)}k`;
  if (a >= 100) return Math.round(v).toLocaleString('es-EC');
  return String(Math.round(v * 100) / 100);
}

/** Cumplimiento de la obra en cada hoja del consolidado de indicadores, mes a mes. */
export default function IndicatorsMatrix({ projectId }: { projectId: string }) {
  const { user } = useAuth();
  const canEdit = user && ['admin', 'coordinador_sst'].includes(user.role);
  const [d, setD] = useState<any>(null);
  const [reading, setReading] = useState(false);

  function load() {
    api.get(`/internal/projects/${projectId}/indicators-matrix`).then((r) => setD(r.data));
  }
  useEffect(load, [projectId]);

  async function classify(metric: string, code: string) {
    try {
      await api.put('/internal/indicators/classify', { metric, code: code === 'auto' ? null : code });
      load();
    } catch (e) {
      alert(errMsg(e));
    }
  }

  async function readNow() {
    setReading(true);
    try {
      await api.post('/internal/indicators/read');
      load();
    } catch (e) {
      alert(errMsg(e));
    } finally {
      setReading(false);
    }
  }

  if (!d) return <p className="text-steel-400">Cargando indicadores…</p>;
  const st = d.status;

  return (
    <Card
      title={
        <span>
          Indicadores del consolidado — {st.fileName || 'sin configurar'}
          <span className="block text-xs font-normal text-steel-600 mt-0.5">
            Cada fila es una hoja/tabla de tu matriz donde aparece esta obra{d.sourceNames.length ? ` (como "${d.sourceNames.join('", "')}")` : ''}. Verde: la obra tiene su dato del mes. Rojo: falta el dato.
            {st.lastRead && <> Última lectura: {fmtDateTime(st.lastRead)}.</>}
          </span>
        </span>
      }
      actions={
        <>
          {st.webUrl && (
            <a className={btnSecondary} href={st.webUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} /> Abrir Excel
            </a>
          )}
          {canEdit && st.url && (
            <button className={btnSecondary} onClick={readNow} disabled={reading}>
              <RefreshCw size={14} className={reading ? 'animate-spin' : ''} /> Leer ahora
            </button>
          )}
        </>
      }
    >
      {!st.url ? (
        <Empty>Configura el consolidado en Reportes y configuración → Consolidado de indicadores.</Empty>
      ) : d.rows.length === 0 ? (
        <Empty>
          Esta obra no está asociada a ningún proyecto del consolidado. Asígnala en <b>Perfil de la obra → Nombre de la obra en el consolidado</b>.
        </Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4 mb-3 text-xs text-steel-600">
            <span>
              Cumplimiento de reporte {d.year}: <Pct value={d.pct} />
            </span>
            <span className="ml-auto flex flex-wrap gap-2">
              {['con_dato', 'falta', 'pendiente'].map((k) => (
                <span key={k} className={`px-1.5 py-0.5 rounded ${STYLE[k].cls}`}>
                  {STYLE[k].label}
                </span>
              ))}
            </span>
          </div>
          <div className="grid md:grid-cols-3 gap-3 mb-4">
            {GROUP_ORDER.map((g) => (
              <div key={g} className="border border-steel-200 rounded p-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-steel-600 mb-1.5">{GROUP_TITLE[g]}</div>
                <ul className="space-y-1">
                  {d.catalog
                    .filter((c: any) => c.group === g)
                    .map((c: any) => (
                      <li key={c.code} className="flex items-start gap-2 text-xs">
                        <span className={`shrink-0 px-1.5 py-0.5 rounded font-semibold ${IND_STATUS[c.status].cls}`}>{c.code}</span>
                        <span className="text-steel-700">
                          {IND_STATUS[c.status].label}
                          {c.status === 'incompleto' && `: ${c.missingMonths.map((m: number) => MES[m - 1]).join(', ')}`}
                          {c.status === 'obra_ausente' && <span className="text-steel-400"> (hoja {c.sheets.join(', ')})</span>}
                          {c.pct != null && c.status !== 'obra_ausente' && <span className="text-steel-400"> · {c.pct}%</span>}
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </div>
          <p className="text-xs text-steel-400 mb-3">
            <b className="text-rojo-600">Rojo</b>: el indicador está en tu Excel pero esta obra no lo está subiendo (no aparece en la hoja o le faltan meses). <b className="text-amarillo-600">Ámbar</b>: ninguna hoja del Excel corresponde a ese indicador, así que no se está considerando para ninguna obra. Si una hoja se clasificó mal, cámbiala en la columna "Indicador" de la tabla.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-steel-600 uppercase tracking-wide">
                <tr className="border-b border-steel-200">
                  <th className="text-left py-2 pr-2">Hoja / tabla del Excel</th>
                  {MES.map((m) => (
                    <th key={m} className="text-center py-2 px-0.5 w-14">
                      {m}
                    </th>
                  ))}
                  <th className="text-right py-2 pl-2">Reportado</th>
                  <th className="text-left py-2 pl-2">Indicador</th>
                </tr>
              </thead>
              {[...GROUP_ORDER, 'otros'].map((g) => {
                const rows = d.rows.filter((r: any) => (r.group || 'otros') === g);
                const absent = d.catalog.filter((c: any) => c.group === g && (c.status === 'obra_ausente' || c.status === 'no_considerado'));
                if (!rows.length && !absent.length) return null;
                return (
              <tbody key={g}>
                <tr>
                  <td colSpan={15} className="pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-safety-600">
                    {GROUP_TITLE[g]}
                  </td>
                </tr>
                {rows.map((r: any) => (
                  <tr key={r.metric + r.sourceName} className="border-b border-steel-100">
                    <td className="py-1.5 pr-2">
                      <div className="text-sm text-steel-900">
                        {r.metric}
                        {r.isReportMetric && <span className="ml-1 text-[10px] text-safety-600 font-semibold">(define el reporte del mes)</span>}
                      </div>
                    </td>
                    {r.cells.map((c: any, i: number) => (
                      <td key={i} className="py-1 px-0.5 text-center">
                        {c.status !== 'vacio' && (
                          <span className={`inline-block w-13 min-w-12 rounded py-1 font-semibold ${STYLE[c.status].cls}`} title={`${MES[i]}: ${STYLE[c.status].label}${c.value != null ? ` — valor ${c.value}` : ''}`}>
                            {c.status === 'falta' ? '✗' : c.status === 'pendiente' ? '…' : fmt(c.value)}
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="py-1.5 pl-2 text-right whitespace-nowrap">
                      {r.reported}/{r.due} <Pct value={r.pct} />
                    </td>
                    <td className="py-1.5 pl-2">
                      {canEdit ? (
                        <select className="text-xs border border-steel-200 rounded px-1 py-0.5 bg-white max-w-36" value={r.manual ? r.code || '' : 'auto'} onChange={(e) => classify(r.metric, e.target.value)} title="Indicador al que corresponde esta hoja">
                          <option value="auto">Automático{r.code && !r.manual ? ` (${r.code})` : ''}</option>
                          {d.catalog.map((c: any) => (
                            <option key={c.code} value={c.code}>
                              {c.code} — {GROUP_TITLE[c.group]}
                            </option>
                          ))}
                          <option value="">No es indicador</option>
                        </select>
                      ) : (
                        <span className="text-steel-600">{r.code || '—'}</span>
                      )}
                    </td>
                  </tr>
                ))}
                {absent.map((c: any) => (
                  <tr key={c.code} className="border-b border-steel-100">
                    <td className="py-1.5 pr-2 text-sm text-steel-700">{c.name}</td>
                    <td colSpan={14} className="py-1.5 px-1">
                      <span className={`inline-block rounded px-2 py-1 font-semibold ${IND_STATUS[c.status].cls}`}>
                        {c.status === 'obra_ausente' ? `La obra no aparece en la hoja ${c.sheets.join(', ')}: no lo está subiendo` : 'Ninguna hoja del consolidado corresponde a este indicador: no se está considerando'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
                );
              })}
            </table>
          </div>
          {st.sheets?.some((x: any) => !x.tables) && (
            <p className="text-xs text-steel-400 mt-3">
              Hojas del Excel que no tienen una tabla por proyecto y mes (no se evalúan): {st.sheets.filter((x: any) => !x.tables).map((x: any) => x.sheet).join(', ')}.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, Save } from 'lucide-react';
import { api } from '../../lib/api';
import { Card, btnPrimary, btnSecondary, errMsg, fmtDateTime, inputCls } from './shared';

const MES = ['E', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** Configuración del consolidado de indicadores (Excel en OneDrive). */
export default function IndicatorsSettings({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function load() {
    api.get('/internal/indicators').then((r) => {
      setD(r.data);
      setUrl(r.data.status.url || '');
    });
  }
  useEffect(load, []);

  async function save() {
    setBusy('save');
    setMsg(null);
    try {
      const { data } = await api.put('/internal/indicators', { url });
      setD(data.overview);
      setMsg({ ok: true, text: data.cleared ? '✓ Consolidado desvinculado' : `✓ Leído: ${data.file} — ${data.projects} proyectos (${(data.tables || []).join(', ')})` });
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) });
    } finally {
      setBusy('');
    }
  }
  async function readNow() {
    setBusy('read');
    setMsg(null);
    try {
      const { data } = await api.post('/internal/indicators/read');
      setD(data.overview);
      setMsg({ ok: true, text: `✓ Actualizado: ${data.projects} proyectos` });
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) });
    } finally {
      setBusy('');
    }
  }
  async function setMetric(metric: string) {
    const { data } = await api.put('/internal/indicators', { metric });
    setD(data.overview);
  }

  if (!d) return null;
  const st = d.status;
  return (
    <Card title="Consolidado de indicadores (Excel en OneDrive)">
      <p className="text-xs text-steel-600 mb-3">
        El sistema lee tu consolidado (ej. <b>MATRIZ INDICADORES ANUAL SSOMA 2026.xlsx</b>) sin modificarlo. Cada obra actualiza su archivo, tu Excel se actualiza por sus vínculos, y el sistema marca a cada obra como <b>cumplida</b> en el mes en que tiene su dato reportado (Consolidado horas/hombre e Indicadores), además de mostrar sus valores mes a mes.
      </p>
      <label className="block text-xs text-steel-600">
        Dirección del archivo. En Excel Online: <i>Archivo → Información → Copiar ruta</i>. Ejemplo: https://etinar-my.sharepoint.com/personal/usuario_etinar_com/Documents/CARPETA/archivo.xlsx
        <input className={inputCls} disabled={!canEdit} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://etinar-my.sharepoint.com/personal/…/Documents/…/MATRIZ INDICADORES ANUAL SSOMA 2026.xlsx" />
      </label>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <button className={btnPrimary} onClick={save} disabled={!!busy}>
            <Save size={15} /> {busy === 'save' ? 'Leyendo…' : 'Guardar y leer'}
          </button>
          {st.url && (
            <button className={btnSecondary} onClick={readNow} disabled={!!busy}>
              <RefreshCw size={14} className={busy === 'read' ? 'animate-spin' : ''} /> Leer ahora
            </button>
          )}
          {st.webUrl && (
            <a className={btnSecondary} href={st.webUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} /> Abrir Excel
            </a>
          )}
        </div>
      )}
      {msg && <p className={`text-sm mt-2 ${msg.ok ? 'text-verde-600' : 'text-rojo-600'}`}>{msg.text}</p>}
      {st.lastError && !msg && <p className="text-sm mt-2 text-rojo-600">Última lectura con error: {st.lastError}</p>}
      {st.lastRead && (
        <p className="text-xs text-steel-400 mt-2">
          {st.fileName} · año {st.year} · última lectura {fmtDateTime(st.lastRead)} (se vuelve a leer cada mañana con la sincronización diaria)
        </p>
      )}

      {st.sheets?.length > 0 && (
        <div className="mt-3 text-xs text-steel-600">
          <span className="font-semibold">Hojas del Excel:</span>{' '}
          {st.sheets.map((x: any) => (
            <span key={x.sheet} className={`inline-block mr-1.5 mb-1 px-1.5 py-0.5 rounded ${x.tables ? 'bg-verde-100 text-verde-600' : 'bg-steel-50 text-steel-400'}`} title={x.note || `${x.tables} tabla(s), ${x.projects} fila(s) de proyecto`}>
              {x.sheet}
              {x.tables ? ` ✓` : ''}
            </span>
          ))}
          <span className="block text-steel-400 mt-1">En verde, las hojas con una tabla de proyecto por mes que el sistema lee. En gris, las hojas sin ese formato (gráficos, dashboard, etc.).</span>
        </div>
      )}
      {d.metrics.length > 0 && (
        <div className="mt-4 space-y-3">
          <label className="block text-xs text-steel-600 max-w-md">
            Tabla que define si la obra reportó el mes
            <select className={inputCls} disabled={!canEdit} value={st.metric || ''} onChange={(e) => setMetric(e.target.value)}>
              {d.metrics.map((m: string) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-steel-600">
              <tr className="border-b border-steel-200">
                <th className="text-left py-2">Proyecto en el Excel</th>
                <th className="text-left py-2">Obra en el sistema</th>
                <th className="text-left py-2">Meses con dato</th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r: any) => (
                <tr key={r.name} className="border-b border-steel-100">
                  <td className="py-1.5">{r.name}</td>
                  <td className="py-1.5 text-xs">
                    {r.project ? (
                      <span className="text-verde-600 font-semibold">
                        {r.project.code} · {r.project.name}
                      </span>
                    ) : (
                      <span className="text-steel-400">Sin asociar (asígnalo en Perfil de la obra)</span>
                    )}
                  </td>
                  <td className="py-1.5">
                    <span className="inline-flex gap-0.5">
                      {MES.map((m, i) => (
                        <span key={i} className={`w-5 text-center text-[10px] rounded ${r.reported.includes(i + 1) ? 'bg-verde-100 text-verde-600 font-semibold' : 'bg-steel-50 text-steel-400'}`}>
                          {m}
                        </span>
                      ))}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

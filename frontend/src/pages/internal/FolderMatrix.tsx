import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { api } from '../../lib/api';
import { ActStatus, Card, Empty, Modal, Pct, btnSecondary, downloadBlob, fmtDate, FREQ_LABELS } from './shared';
import TargetDrawer from './TargetDrawer';

const MES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const CELL: Record<string, { cls: string; sym: string; label: string }> = {
  cumple: { cls: 'bg-verde-100 text-verde-600', sym: '✓', label: 'Cumple' },
  parcial: { cls: 'bg-amarillo-100 text-amarillo-600', sym: '½', label: 'Parcial' },
  incumple: { cls: 'bg-rojo-100 text-rojo-600', sym: '✗', label: 'No cumple' },
  pendiente: { cls: 'bg-steel-50 text-steel-400', sym: '…', label: 'Pendiente (en plazo)' },
  no_aplica: { cls: 'bg-steel-200 text-steel-600', sym: 'N/A', label: 'No aplica' },
  vacio: { cls: '', sym: '', label: '' },
};

/** Cuadro de cumplimiento por carpeta y mes, igual al programa de control de la obra. */
export default function FolderMatrix({ projectId }: { projectId: string }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [m, setM] = useState<any>(null);
  const [cell, setCell] = useState<{ row: any; month: number; insts: any[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  function load() {
    api.get(`/internal/projects/${projectId}/folder-matrix`, { params: { year } }).then((r) => setM(r.data));
  }
  useEffect(load, [projectId, year]);

  async function openCell(row: any, month: number) {
    const c = row.months[month];
    if (!c.ids.length) return;
    if (c.ids.length === 1) {
      setOpen(c.ids[0]);
      return;
    }
    const mm = String(month + 1).padStart(2, '0');
    const { data } = await api.get('/internal/activities', {
      params: { projectId, templateId: row.templateId, from: `${year}-${mm}-01`, to: `${year}-${mm}-31`, includeFuture: '1' },
    });
    setCell({ row, month, insts: data.filter((i: any) => c.ids.includes(i.id)) });
  }

  if (!m) return <p className="text-steel-400">Cargando cuadro…</p>;

  return (
    <div className="space-y-4">
      <Card
        title={
          <span>
            Cumplimiento por carpeta — {m.programLabel}
            <span className="block text-xs font-normal text-steel-600 mt-0.5">
              {m.controlPath ? <>Carpeta evaluada: <b>{m.controlPath}</b>. </> : <span className="text-amarillo-600">Sin subcarpeta de control definida (se busca en toda la carpeta; defínela en Perfil de la obra). </span>}
              Calculado con las evidencias reales de OneDrive. Haz clic en una celda para ver el detalle, las evidencias o cargar lo faltante.
            </span>
          </span>
        }
        actions={
          <>
            <select className="border border-steel-200 rounded px-2 py-1.5 text-sm bg-white" value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {[0, 1, 2].map((k) => {
                const y = new Date().getFullYear() - k;
                return (
                  <option key={y} value={y}>
                    {y}
                  </option>
                );
              })}
            </select>
            <button className={btnSecondary} onClick={() => downloadBlob(`/internal/projects/${projectId}/folder-matrix.xlsx`, { year: String(year) }, `cumplimiento-${year}.xlsx`)}>
              <Download size={14} /> Excel
            </button>
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-4 mb-3 text-xs text-steel-600">
          <span>
            Cumplimiento del año: <Pct value={m.totals.pct} />
          </span>
          <span>{m.totals.ejecutadas} ejecutadas</span>
          <span className="text-rojo-600">{m.totals.incumplidas} no cumplidas</span>
          <span>{m.totals.pendientes} en plazo</span>
          <span className="ml-auto flex flex-wrap gap-2">
            {['cumple', 'parcial', 'incumple', 'pendiente', 'no_aplica'].map((k) => (
              <span key={k} className={`px-1.5 py-0.5 rounded ${CELL[k].cls}`}>
                {CELL[k].sym} {CELL[k].label}
              </span>
            ))}
          </span>
        </div>
        {m.rows.length === 0 ? (
          <Empty>La obra no tiene carpeta SST vinculada ni asistente SST asignado todavía.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-steel-600 uppercase tracking-wide">
                <tr className="border-b border-steel-200">
                  <th className="text-left py-2 pr-2 w-8">N</th>
                  <th className="text-left py-2 pr-2">Carpeta</th>
                  <th className="text-left py-2 pr-2">Frecuencia</th>
                  {MES.map((x) => (
                    <th key={x} className="text-center py-2 px-0.5 w-11">
                      {x}
                    </th>
                  ))}
                  <th className="text-right py-2 pl-2">%</th>
                </tr>
              </thead>
              <tbody>
                {m.rows.map((r: any) => (
                  <tr key={r.templateId} className="border-b border-steel-100">
                    <td className="py-1.5 pr-2 text-steel-400">{r.n}</td>
                    <td className="py-1.5 pr-2 text-steel-900 text-sm" title={r.description || ''}>
                      {r.name}
                    </td>
                    <td className="py-1.5 pr-2 text-steel-600">{FREQ_LABELS[r.frequency]}</td>
                    {r.months.map((c: any, i: number) => (
                      <td key={i} className="py-1 px-0.5 text-center">
                        {c.status !== 'vacio' && (
                          <button
                            onClick={() => openCell(r, i)}
                            className={`w-10 rounded py-1 font-semibold ${CELL[c.status].cls} hover:ring-2 hover:ring-safety-400`}
                            title={`${CELL[c.status].label}: ${c.ejecutadas} de ${c.total} ejecutadas${c.noAplica ? ` · ${c.noAplica} no aplica` : ''}`}
                          >
                            {c.total > 1 ? `${c.ejecutadas}/${c.total}` : CELL[c.status].sym}
                          </button>
                        )}
                      </td>
                    ))}
                    <td className="py-1.5 pl-2 text-right">
                      <Pct value={r.pct} />
                    </td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td />
                  <td className="py-2 text-sm">Cumplimiento del mes</td>
                  <td />
                  {m.monthPct.map((v: number | null, i: number) => (
                    <td key={i} className="text-center py-2">
                      {v === null ? '' : `${Math.round(v)}%`}
                    </td>
                  ))}
                  <td className="text-right py-2">
                    <Pct value={m.totals.pct} />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {cell && (
        <Modal title={`${cell.row.name} — ${MES[cell.month]} ${year}`} onClose={() => setCell(null)}>
          <ul className="divide-y divide-steel-100">
            {cell.insts.map((i) => (
              <li key={i.id}>
                <button className="w-full flex items-center justify-between gap-3 py-2 text-sm hover:bg-steel-50 px-1" onClick={() => setOpen(i.id)}>
                  <span>
                    {fmtDate(i.periodStart)}
                    {i.periodStart !== i.periodEnd ? ` – ${fmtDate(i.periodEnd)}` : ''}
                  </span>
                  <ActStatus status={i.status} late={i.late} />
                </button>
              </li>
            ))}
          </ul>
        </Modal>
      )}
      {open && <TargetDrawer targetType="activity" id={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

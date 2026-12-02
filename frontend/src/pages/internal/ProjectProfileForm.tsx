import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { api } from '../../lib/api';
import { Card, btnPrimary, errMsg, inputCls } from './shared';

/**
 * Perfil de la obra: número de trabajadores, nivel de riesgo y características.
 * Con estos datos el sistema marca como NO APLICA los requisitos y actividades
 * que no corresponden a la obra, en lugar de dejarlos como faltantes.
 */
export default function ProjectProfileForm({ d, reload }: { d: any; reload: () => void }) {
  const p = d.profile || {};
  const [workers, setWorkers] = useState<string>(p.workers ?? '');
  const [risk, setRisk] = useState<string>(p.riskLevel || '');
  const [program, setProgram] = useState<string>(p.program || 'gestion2026');
  const [control, setControl] = useState<string>(p.controlPath ? `${p.controlLinkId || ''}|${p.controlPath}` : '');
  const [indName, setIndName] = useState<string>(p.indicatorsName || '');
  const [folders, setFolders] = useState<{ linkId: string; path: string }[]>([]);
  useEffect(() => {
    api.get(`/internal/projects/${d.project.id}/folders`).then((r) => setFolders(r.data.filter((f: any) => f.path.split('/').length <= 3)));
  }, [d.project.id]);
  const linkName = (id: string) => d.links.find((l: any) => l.id === id)?.label || d.links.find((l: any) => l.id === id)?.folderName || '';
  const [flags, setFlags] = useState<Record<string, boolean | undefined>>(p.flags || {});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const clean: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(flags)) if (v === true || v === false) clean[k] = v;
      const { data } = await api.put(`/internal/projects/${d.project.id}/profile`, { workers: workers === '' ? null : Number(workers), riskLevel: risk || null, flags: clean, program, controlLinkId: control.split('|')[0] || null, controlPath: control ? control.split('|').slice(1).join('|') : null, indicatorsName: indName || null });
      const na = data.evaluation?.am196?.no_aplica ?? 0;
      setMsg({ ok: true, text: `✓ Guardado. Matriz recalculada: ${na} requisito(s) AM 196 no aplican a esta obra.` });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  const tri = (k: string) => (flags[k] === true ? 'si' : flags[k] === false ? 'no' : '');

  return (
    <Card title="Perfil de la obra">
      <p className="text-xs text-steel-600 mb-4">
        Con estos datos el sistema decide qué requisitos del AM 196 y qué actividades corresponden a la obra. Lo que no corresponde se registra como <b>NO APLICA</b>: no genera pendientes ni alertas y no baja el porcentaje de cumplimiento. Mientras un dato esté "sin definir", el requisito se sigue exigiendo.
      </p>
      {!d.canEdit && <p className="text-xs text-amarillo-600 mb-3">Solo Administración o Coordinación SST pueden modificar el perfil.</p>}
      <label className="block text-xs text-steel-600 max-w-2xl mb-4">
        Programa de control documental (cuadro de carpetas que se exige en esta obra)
        <select className={inputCls} disabled={!d.canEdit} value={program} onChange={(e) => setProgram(e.target.value)}>
          {Object.entries(d.programs || {}).map(([k, v]: any) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-xs text-steel-600 max-w-2xl mb-4">
        Subcarpeta donde se lleva este programa (ej. "GESTION SST 2026")
        <select className={inputCls} disabled={!d.canEdit} value={control} onChange={(e) => setControl(e.target.value)}>
          <option value="">Toda la carpeta vinculada (buscar en todas las subcarpetas)</option>
          {folders.map((f) => (
            <option key={f.linkId + f.path} value={`${f.linkId}|${f.path}`}>
              {linkName(f.linkId)} / {f.path}
            </option>
          ))}
        </select>
        <span className="block text-steel-400 mt-1">
          El cuadro de cumplimiento se calcula solo con lo que está dentro de esta subcarpeta. El resto de la carpeta principal (horas hombre, AM 196, otros años) se sigue leyendo para trazabilidad y explorador.
        </span>
      </label>
      {(d.indicatorNames || []).length > 0 && (
        <label className="block text-xs text-steel-600 max-w-2xl mb-4">
          Nombre de la obra en el consolidado de indicadores
          <select className={inputCls} disabled={!d.canEdit} value={indName} onChange={(e) => setIndName(e.target.value)}>
            <option value="">Automático (por nombre o código de la obra)</option>
            {d.indicatorNames.map((n: string) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="grid md:grid-cols-2 gap-4 max-w-2xl">
        <label className="text-xs text-steel-600">
          Número de trabajadores de la obra
          <input type="number" min={0} className={inputCls} disabled={!d.canEdit} value={workers} onChange={(e) => setWorkers(e.target.value)} placeholder="Sin definir" />
        </label>
        <label className="text-xs text-steel-600">
          Nivel de riesgo (según actividad económica, Anexo 2)
          <select className={inputCls} disabled={!d.canEdit} value={risk} onChange={(e) => setRisk(e.target.value)}>
            <option value="">Sin definir</option>
            <option value="bajo">Bajo</option>
            <option value="medio">Medio</option>
            <option value="alto">Alto</option>
          </select>
        </label>
      </div>
      <div className="mt-5">
        <div className="text-sm font-semibold text-steel-900 mb-2">Características de la obra</div>
        <div className="grid md:grid-cols-2 gap-x-6 gap-y-2 max-w-3xl">
          {Object.entries(d.obraFlags || {}).map(([k, label]: any) => (
            <div key={k} className="flex items-center justify-between gap-3 border-b border-steel-100 py-1.5">
              <span className="text-sm text-steel-700">{label}</span>
              <select
                className="border border-steel-200 rounded px-2 py-1 text-sm bg-white"
                disabled={!d.canEdit}
                value={tri(k)}
                onChange={(e) => setFlags({ ...flags, [k]: e.target.value === 'si' ? true : e.target.value === 'no' ? false : undefined })}
              >
                <option value="">Sin definir</option>
                <option value="si">Sí</option>
                <option value="no">No</option>
              </select>
            </div>
          ))}
        </div>
      </div>
      {d.canEdit && (
        <div className="flex items-center gap-3 mt-5">
          <button className={btnPrimary} onClick={save} disabled={busy}>
            <Save size={15} /> {busy ? 'Guardando y recalculando…' : 'Guardar perfil'}
          </button>
          {msg && <span className={`text-sm font-semibold ${msg.ok ? 'text-verde-600' : 'text-rojo-600'}`}>{msg.text}</span>}
        </div>
      )}
    </Card>
  );
}

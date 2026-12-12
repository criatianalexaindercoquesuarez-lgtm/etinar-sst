import { useEffect, useState } from 'react';
import { X, Cloud, RefreshCw, FolderTree, ExternalLink, Link2, Unlink, EyeOff, Undo2 } from 'lucide-react';
import { api } from '../lib/api';

const ST: Record<string, { label: string; cls: string }> = {
  importado: { label: 'Registrado (a revisión SST)', cls: 'bg-verde-100 text-verde-600' },
  desde_app: { label: 'Copiado desde la app', cls: 'bg-steel-50 text-steel-600' },
  sin_clasificar: { label: 'Sin clasificar', cls: 'bg-amarillo-100 text-amarillo-600' },
  ignorado: { label: 'Ignorado', cls: 'bg-steel-50 text-steel-400' },
  eliminado: { label: 'Ya no está en OneDrive', cls: 'bg-rojo-100 text-rojo-600' },
};

function errMsg(e: any) {
  return e?.response?.data?.message || e?.message || 'Error';
}
function fmt(d?: string | null) {
  return d ? new Date(d).toLocaleString('es-EC', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

/** Carpeta de OneDrive del contratista en cada obra: vincular, crear estructura, leer y clasificar. */
export default function ContractorDriveModal({ contractor, canEdit, onClose }: { contractor: { id: string; legalName: string }; canEdit: boolean; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState<{ projectId: string; url: string; subPath: string } | null>(null);
  const [filesFor, setFilesFor] = useState<string | null>(null);

  function load() {
    api
      .get(`/contractor-drive/contractor/${contractor.id}`)
      .then((r) => setD(r.data))
      .catch((e) => setError(errMsg(e)));
  }
  useEffect(load, [contractor.id]);

  async function act(name: string, fn: () => Promise<any>, ok: (r: any) => string) {
    setBusy(name);
    setError('');
    setMsg('');
    try {
      const r = await fn();
      setMsg(ok(r?.data));
      load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="fixed inset-0 bg-steel-950/60 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-lg w-full max-w-4xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-steel-200">
          <div>
            <h2 className="font-semibold text-steel-900 flex items-center gap-2">
              <Cloud size={18} className="text-[#0364b8]" /> OneDrive del contratista
            </h2>
            <p className="text-xs text-steel-500">{contractor.legalName}</p>
          </div>
          <button onClick={onClose} className="text-steel-400 hover:text-steel-900">
            <X size={20} />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-xs text-steel-600">
            Control por los dos medios: lo que se sube en la carpeta de OneDrive del contratista se registra como una versión del documento (enlazada, sin copiarse) y pasa a <b>Revisión Documental</b>; lo que se sube por la aplicación se copia también en esa carpeta. Estructura:{' '}
            <b>carpeta del contratista / 02_SALUD_OCUPACIONAL / Exámenes Médicos / archivo</b>. La carpeta se lee cada mañana con la sincronización diaria, o con “Leer ahora”.
          </p>
          {error && <p className="text-rojo-600 bg-rojo-100 text-sm px-3 py-2 rounded">{error}</p>}
          {msg && <p className="text-verde-600 bg-verde-100 text-sm px-3 py-2 rounded">{msg}</p>}
          {d && !d.configured && <p className="text-amarillo-600 bg-amarillo-100 text-sm px-3 py-2 rounded">Microsoft 365 no está configurado en el servidor.</p>}
          {!d && !error && <p className="text-sm text-steel-400">Cargando…</p>}
          {d?.projects.length === 0 && <p className="text-sm text-steel-400">El contratista no está asignado a ninguna obra. Asígnalo primero con “Asignar proyecto”.</p>}

          {d?.projects.map((p: any) => (
            <div key={p.project.id} className="border border-steel-200 rounded-lg p-4">
              <div className="flex flex-wrap items-start gap-3">
                <div className="flex-1 min-w-48">
                  <div className="font-semibold text-steel-900">
                    {p.project.code} · {p.project.name}
                  </div>
                  {p.link ? (
                    <div className="text-xs text-steel-600 mt-1 space-y-0.5">
                      <div>
                        Carpeta: <b>{p.link.folderName}</b>
                        {p.link.status === 'error' && <span className="ml-2 text-rojo-600 font-semibold">Error: {p.link.lastError}</span>}
                      </div>
                      <div>Última lectura: {fmt(p.link.lastScanAt)}</div>
                      <div className="flex flex-wrap gap-1.5 mt-1">
                        {Object.entries(ST).map(([k, v]) =>
                          p.stats[k] ? (
                            <span key={k} className={`px-1.5 py-0.5 rounded font-semibold ${v.cls}`}>
                              {p.stats[k]} {v.label.toLowerCase()}
                            </span>
                          ) : null,
                        )}
                        {p.pendingReview > 0 && <span className="px-1.5 py-0.5 rounded font-semibold bg-safety-100 text-safety-600">{p.pendingReview} documento(s) por revisar</span>}
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-steel-400 mt-1">Sin carpeta de OneDrive vinculada: se controla solo por la aplicación.</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {p.link?.webUrl && (
                    <a href={p.link.webUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 border border-steel-200 hover:border-steel-400 text-steel-700 text-xs font-semibold px-3 py-2 rounded">
                      <ExternalLink size={13} /> Abrir en OneDrive
                    </a>
                  )}
                  {p.link && (
                    <button onClick={() => setFilesFor(filesFor === p.link.id ? null : p.link.id)} className="border border-steel-200 hover:border-steel-400 text-steel-700 text-xs font-semibold px-3 py-2 rounded">
                      {filesFor === p.link.id ? 'Ocultar archivos' : 'Ver archivos'}
                    </button>
                  )}
                  {canEdit && p.link && (
                    <>
                      <button
                        disabled={!!busy}
                        onClick={() => act(`scan-${p.link.id}`, () => api.post(`/contractor-drive/links/${p.link.id}/scan`), (r) => (r?.ok ? `✓ Leído: ${r.files} archivo(s), ${r.imported} nuevo(s) a revisión, ${r.unclassified} sin clasificar` : `No se pudo leer: ${r?.error}`))}
                        className="flex items-center gap-1.5 bg-safety-500 hover:bg-safety-600 text-white text-xs font-semibold px-3 py-2 rounded disabled:opacity-60"
                      >
                        <RefreshCw size={13} className={busy === `scan-${p.link.id}` ? 'animate-spin' : ''} /> Leer ahora
                      </button>
                      <button
                        disabled={!!busy}
                        onClick={() => act(`st-${p.link.id}`, () => api.post(`/contractor-drive/links/${p.link.id}/structure`), (r) => `✓ Estructura verificada en OneDrive (${r.folders} carpetas; no se tocó lo existente)`)}
                        className="flex items-center gap-1.5 border border-steel-200 hover:border-steel-400 text-steel-700 text-xs font-semibold px-3 py-2 rounded disabled:opacity-60"
                      >
                        <FolderTree size={13} /> {busy === `st-${p.link.id}` ? 'Creando…' : 'Crear estructura'}
                      </button>
                    </>
                  )}
                  {canEdit && (
                    <button onClick={() => setForm({ projectId: p.project.id, url: p.link?.sourceUrl || '', subPath: p.link?.subPath || '' })} className="flex items-center gap-1.5 border border-steel-200 hover:border-steel-400 text-steel-700 text-xs font-semibold px-3 py-2 rounded">
                      <Link2 size={13} /> {p.link ? 'Cambiar' : 'Vincular carpeta'}
                    </button>
                  )}
                  {canEdit && p.link && (
                    <button
                      onClick={() => confirm('¿Dejar de leer esta carpeta? Los documentos ya registrados se conservan y en OneDrive no se borra nada.') && act('rm', () => api.delete(`/contractor-drive/links/${p.link.id}`), () => '✓ Carpeta desvinculada')}
                      className="flex items-center gap-1.5 text-rojo-600 text-xs font-semibold px-2 py-2"
                    >
                      <Unlink size={13} />
                    </button>
                  )}
                </div>
              </div>

              {form && form.projectId === p.project.id && (
                <div className="mt-3 border-t border-steel-100 pt-3 space-y-2">
                  <label className="block text-xs text-steel-600">
                    Enlace de la carpeta de OneDrive del contratista para esta obra (o de una carpeta general y abajo la subcarpeta)
                    <input className="mt-1 w-full border border-steel-200 rounded px-3 py-2 text-sm" value={form.url} onChange={(e) => setForm({ ...form!, url: e.target.value })} placeholder="https://etinar-my.sharepoint.com/:f:/g/personal/…" />
                  </label>
                  <label className="block text-xs text-steel-600">
                    Subcarpeta dentro del enlace (opcional), ej. <i>CONTRATISTAS/{contractor.legalName}</i>
                    <input className="mt-1 w-full border border-steel-200 rounded px-3 py-2 text-sm" value={form.subPath} onChange={(e) => setForm({ ...form!, subPath: e.target.value })} />
                  </label>
                  <div className="flex gap-2">
                    <button
                      disabled={!!busy || !form.url.trim()}
                      onClick={() =>
                        act('link', () => api.put(`/contractor-drive/contractor/${contractor.id}/project/${form.projectId}`, { url: form.url, subPath: form.subPath }), (r) => {
                          setForm(null);
                          return `✓ Carpeta vinculada: ${r.folderName}. Ahora puedes pulsar “Crear estructura” y “Leer ahora”.`;
                        })
                      }
                      className="bg-safety-500 hover:bg-safety-600 text-white text-xs font-semibold px-4 py-2 rounded disabled:opacity-60"
                    >
                      {busy === 'link' ? 'Verificando…' : 'Guardar'}
                    </button>
                    <button onClick={() => setForm(null)} className="text-xs text-steel-600 px-3">
                      Cancelar
                    </button>
                  </div>
                </div>
              )}

              {p.link && filesFor === p.link.id && <DriveFiles linkId={p.link.id} canEdit={canEdit} onChanged={load} />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DriveFiles({ linkId, canEdit, onChanged }: { linkId: string; canEdit: boolean; onChanged: () => void }) {
  const [files, setFiles] = useState<any[] | null>(null);
  const [catalog, setCatalog] = useState<any[]>([]);
  const [filter, setFilter] = useState('sin_clasificar');
  const [pick, setPick] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');

  function load() {
    api.get(`/contractor-drive/links/${linkId}/files`, { params: { status: filter || undefined } }).then((r) => setFiles(r.data));
  }
  useEffect(load, [linkId, filter]);
  useEffect(() => {
    if (canEdit) api.get(`/contractor-drive/links/${linkId}/catalog`).then((r) => setCatalog(r.data));
  }, [linkId, canEdit]);

  async function classify(id: string) {
    setErr('');
    try {
      await api.put(`/contractor-drive/files/${id}/classify`, { documentTypeId: pick[id] });
      load();
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  async function ignore(id: string, undo = false) {
    await api.put(`/contractor-drive/files/${id}/ignore`, { undo });
    load();
    onChanged();
  }

  return (
    <div className="mt-3 border-t border-steel-100 pt-3">
      <div className="flex flex-wrap gap-1.5 mb-2 text-xs">
        {[
          ['sin_clasificar', 'Sin clasificar'],
          ['importado', 'Registrados por OneDrive'],
          ['desde_app', 'Copiados desde la app'],
          ['ignorado,eliminado', 'Ignorados / eliminados'],
          ['', 'Todos'],
        ].map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={`px-2 py-1 rounded border ${filter === k ? 'bg-steel-900 text-white border-steel-900' : 'border-steel-200 text-steel-600'}`}>
            {l}
          </button>
        ))}
      </div>
      {err && <p className="text-rojo-600 text-xs mb-2">{err}</p>}
      {filter === 'sin_clasificar' && files && files.length > 0 && (
        <p className="text-xs text-steel-600 mb-2">Estos archivos no están en una carpeta reconocible. Indica a qué tipo de documento corresponden para registrarlos (pasan a revisión), o ignóralos si no son documentos a controlar.</p>
      )}
      {!files ? (
        <p className="text-xs text-steel-400">Cargando…</p>
      ) : files.length === 0 ? (
        <p className="text-xs text-steel-400">No hay archivos en esta vista.</p>
      ) : (
        <table className="w-full text-xs">
          <tbody>
            {files.map((f) => (
              <tr key={f.id} className="border-t border-steel-100 align-top">
                <td className="py-1.5 pr-2">
                  <a href={f.webUrl || '#'} target="_blank" rel="noopener noreferrer" className="font-medium text-steel-900 hover:text-safety-600">
                    {f.name}
                  </a>
                  <div className="text-steel-400 break-all">{f.path}</div>
                  {f.documentTypeName && (
                    <div className="text-steel-600">
                      → {f.folderName} / {f.documentTypeName}
                      {f.documentStatus && <span className="ml-1 text-steel-400">({f.documentStatus.replace('_', ' ')})</span>}
                    </div>
                  )}
                </td>
                <td className="py-1.5 pr-2 whitespace-nowrap text-steel-600">
                  {fmt(f.modifiedAt)}
                  {f.modifiedBy && <div className="text-steel-400">{f.modifiedBy}</div>}
                </td>
                <td className="py-1.5 pr-2">
                  <span className={`px-1.5 py-0.5 rounded font-semibold whitespace-nowrap ${ST[f.status]?.cls}`}>{ST[f.status]?.label || f.status}</span>
                </td>
                <td className="py-1.5 text-right">
                  {canEdit && f.status === 'sin_clasificar' && (
                    <div className="flex gap-1 justify-end">
                      <select className="border border-steel-200 rounded px-1 py-1 max-w-56" value={pick[f.id] || ''} onChange={(e) => setPick({ ...pick, [f.id]: e.target.value })}>
                        <option value="">Tipo de documento…</option>
                        {catalog.map((c) => (
                          <optgroup key={c.id} label={c.name}>
                            {c.types.map((t: any) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      <button disabled={!pick[f.id]} onClick={() => classify(f.id)} className="bg-safety-500 text-white font-semibold px-2 py-1 rounded disabled:opacity-50">
                        Registrar
                      </button>
                      <button title="Ignorar" onClick={() => ignore(f.id)} className="text-steel-400 hover:text-steel-900 px-1">
                        <EyeOff size={14} />
                      </button>
                    </div>
                  )}
                  {canEdit && f.status === 'ignorado' && (
                    <button onClick={() => ignore(f.id, true)} className="inline-flex items-center gap-1 text-steel-600">
                      <Undo2 size={13} /> Volver a clasificar
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { IndicatorValue, InternalSetting, ProjectProfile } from './internal.entities';
import { Project } from '../entities/project.entity';
import { OneDriveService, GraphError } from './onedrive.service';
import { ecToday, norm } from './periods';
import { INDICATOR_CATALOG, GROUP_LABEL, catalogByCode, classifyMetric } from './indicators-catalog';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

interface ParsedTable {
  metric: string;
  rows: { name: string; months: (number | null)[] }[];
}

/**
 * Consolidado de indicadores SSOMA (Excel en OneDrive).
 *
 * El sistema NO modifica el Excel: lo descarga, lee las tablas
 * "PROYECTO × ENERO…DICIEMBRE" de cada hoja (valores ya calculados, incluidos
 * los que vienen de vínculos a los archivos de cada obra) y guarda los valores
 * por obra y mes. Con eso:
 *  - las obligaciones en modo "consolidado" (ej. Consolidado horas/hombre,
 *    Indicadores) se marcan cumplidas cuando la obra reportó su dato del mes;
 *  - el dashboard de cada obra muestra sus indicadores mes a mes.
 */
@Injectable()
export class IndicatorsService {
  private readonly logger = new Logger(IndicatorsService.name);
  private cacheMetric: string | null = null;
  /** Resumen de hojas leídas en la última lectura */
  lastSheets: { sheet: string; tables: number; projects: number; note?: string }[] = [];
  /** Título encontrado sobre cada tabla (ayuda a reconocer el indicador) */
  lastTitles: Record<string, string> = {};

  constructor(
    @InjectRepository(IndicatorValue) private valuesRepo: Repository<IndicatorValue>,
    @InjectRepository(InternalSetting) private settingsRepo: Repository<InternalSetting>,
    @InjectRepository(Project) private projectsRepo: Repository<Project>,
    @InjectRepository(ProjectProfile) private profileRepo: Repository<ProjectProfile>,
    private onedrive: OneDriveService,
  ) {}

  /* ---------------- configuración interna (no editable como ajuste general) ---------------- */

  /*
   * Caché en memoria: la base de datos está en otro servidor y cada consulta suma
   * demora. Los ajustes del consolidado solo los cambia este servicio, y los
   * resultados calculados se invalidan cada vez que se lee el Excel o se reclasifica.
   */
  private settingsCache: { at: number; map: Map<string, string> } | null = null;
  private metricsCache: { at: number; byYear: Map<number | 'all', string[]> } | null = null;
  private coverageCache = new Map<number, { at: number; data: any }>();
  private static TTL = 10 * 60 * 1000;

  private invalidate() {
    this.metricsCache = null;
    this.coverageCache.clear();
  }

  private async getVal(key: string): Promise<string | null> {
    if (!this.settingsCache || Date.now() - this.settingsCache.at > IndicatorsService.TTL) {
      const rows = await this.settingsRepo.createQueryBuilder('s').where('s.key LIKE :k', { k: 'indicators%' }).getMany();
      this.settingsCache = { at: Date.now(), map: new Map(rows.map((r) => [r.key, r.value])) };
    }
    return this.settingsCache.map.get(key) ?? null;
  }

  /** Hojas/tablas distintas leídas (por año o todas), en caché. */
  private async distinctMetrics(year?: number): Promise<string[]> {
    if (!this.metricsCache || Date.now() - this.metricsCache.at > IndicatorsService.TTL) this.metricsCache = { at: Date.now(), byYear: new Map() };
    const k = year ?? 'all';
    if (!this.metricsCache.byYear.has(k)) {
      const qb = this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.metric', 'metric');
      if (year) qb.where('v.year = :year', { year });
      this.metricsCache.byYear.set(k, (await qb.getRawMany()).map((m) => m.metric as string));
    }
    return this.metricsCache.byYear.get(k)!;
  }

  private async setVal(key: string, value: string) {
    if (this.settingsCache) this.settingsCache.map.set(key, value);
    this.invalidate();
    const r = await this.settingsRepo.findOne({ where: { key } });
    if (r) {
      r.value = value;
      await this.settingsRepo.save(r);
    } else await this.settingsRepo.save(this.settingsRepo.create({ key, value }));
  }

  async status() {
    await this.getVal('indicatorsYear'); // carga la caché de ajustes en una sola consulta
    return {
      url: (await this.getVal('indicatorsWorkbookUrl')) || '',
      fileName: await this.getVal('indicatorsFileName'),
      webUrl: await this.getVal('indicatorsWebUrl'),
      lastRead: await this.getVal('indicatorsLastRead'),
      lastError: await this.getVal('indicatorsLastError'),
      metric: await this.reportMetric(),
      year: Number(await this.getVal('indicatorsYear')) || null,
      sheets: JSON.parse((await this.getVal('indicatorsSheets')) || '[]'),
    };
  }

  async configure(url: string) {
    await this.setVal('indicatorsWorkbookUrl', (url || '').trim());
    if (!url?.trim()) return { ok: true, cleared: true };
    return this.read(true);
  }

  /** Métrica que define si la obra "reportó" el mes (por defecto: tabla de la hoja de gravedad = horas hombre). */
  async reportMetric(): Promise<string | null> {
    const v = await this.getVal('indicatorsReportMetric');
    if (v) return v;
    const list = await this.distinctMetrics();
    return list.find((m) => norm(m).includes('gravedad')) || list[0] || null;
  }

  metricLabel(): string {
    return this.cacheMetric || 'consolidado';
  }

  async setReportMetric(metric: string) {
    await this.setVal('indicatorsReportMetric', metric || '');
    return { metric: await this.reportMetric() };
  }

  /* ---------------- clasificación proactivo / reactivo ---------------- */

  async classOverrides(): Promise<Record<string, string>> {
    try {
      return JSON.parse((await this.getVal('indicatorsClassMap')) || '{}');
    } catch {
      return {};
    }
  }

  /** Clasifica manualmente una hoja/tabla del Excel ('' = "no es un indicador del catálogo", null = automático). */
  async classify(metric: string, code: string | null) {
    if (code && !catalogByCode(code)) throw new BadRequestException('Indicador desconocido');
    const map = await this.classOverrides();
    if (code === null) delete map[metric];
    else map[metric] = code;
    await this.setVal('indicatorsClassMap', JSON.stringify(map));
    return { ok: true };
  }

  /** Hojas/tablas del año con su indicador del catálogo. */
  private async classifiedMetrics(year: number) {
    const overrides = await this.classOverrides();
    let titles: Record<string, string> = {};
    try {
      titles = JSON.parse((await this.getVal('indicatorsTitles')) || '{}');
    } catch {}
    const metrics = (await this.distinctMetrics(year)).map((metric) => ({ metric }));
    return metrics.map(({ metric }) => ({ metric: metric as string, code: classifyMetric(metric, overrides, titles[metric]), title: titles[metric] || null, manual: metric in overrides }));
  }

  catalog() {
    return INDICATOR_CATALOG.map(({ code, name, group }) => ({ code, name, group, groupLabel: GROUP_LABEL[group] }));
  }

  /* ---------------- lectura del Excel ---------------- */

  async read(throwOnError = false) {
    const url = await this.getVal('indicatorsWorkbookUrl');
    if (!url) return { skipped: 'Consolidado de indicadores no configurado' };
    if (!this.onedrive.configured) return { skipped: 'Microsoft 365 no configurado' };
    try {
      const file = await this.onedrive.resolveFile(url);
      const buffer = await this.onedrive.download(file.driveId, file.id);
      const tables = await this.parse(buffer);
      if (!tables.length) {
        throw new Error('No se encontró ninguna tabla con la columna "PROYECTO" y los meses (ENERO…DICIEMBRE).');
      }
      const year = Number((file.name.match(/20\d\d/) || [])[0]) || Number(ecToday().slice(0, 4));
      const matcher = await this.matcher();
      let saved = 0;
      const names = new Set<string>();
      // Se cargan los valores del año una sola vez y se guardan solo los cambios, en lotes
      const existingAll = await this.valuesRepo.find({ where: { year } });
      const byKey = new Map(existingAll.map((v) => [`${v.sourceName}|${v.metric}|${v.month}`, v]));
      const toSave: IndicatorValue[] = [];
      for (const t of tables) {
        for (const r of t.rows) {
          names.add(r.name);
          const projectId = matcher(r.name);
          for (let m = 0; m < 12; m++) {
            const value = r.months[m];
            const k = `${r.name}|${t.metric}|${m + 1}`;
            const existing = byKey.get(k);
            if (existing) {
              const cur = existing.value == null ? null : Number(existing.value);
              if (cur !== value || existing.projectId !== projectId) {
                existing.value = value;
                existing.projectId = projectId;
                toSave.push(existing);
              }
            } else {
              const nv = this.valuesRepo.create({ sourceName: r.name, metric: t.metric, year, month: m + 1, value, projectId });
              byKey.set(k, nv);
              toSave.push(nv);
            }
          }
        }
      }
      for (let i = 0; i < toSave.length; i += 200) await this.valuesRepo.save(toSave.slice(i, i + 200));
      saved = toSave.length;
      // Tablas que ya no existen en el Excel: se quitan para no mostrar datos viejos
      const current = tables.map((t) => t.metric);
      const stale = await this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.metric', 'metric').where('v.year = :year', { year }).getRawMany();
      for (const { metric } of stale) if (!current.includes(metric)) await this.valuesRepo.delete({ year, metric });
      this.invalidate();
      await this.setVal('indicatorsFileName', file.name);
      await this.setVal('indicatorsWebUrl', file.webUrl || '');
      await this.setVal('indicatorsLastRead', new Date().toISOString());
      await this.setVal('indicatorsLastError', '');
      await this.setVal('indicatorsYear', String(year));
      await this.setVal('indicatorsSheets', JSON.stringify(this.lastSheets));
      await this.setVal('indicatorsTitles', JSON.stringify(this.lastTitles));
      this.cacheMetric = await this.reportMetric();
      return { ok: true, file: file.name, year, tables: tables.map((t) => `${t.metric} (${t.rows.length} proyectos)`), projects: names.size, changed: saved };
    } catch (err) {
      const msg = err instanceof GraphError ? err.message : String((err as any)?.message || err);
      await this.setVal('indicatorsLastError', msg.slice(0, 500));
      this.logger.warn(`Consolidado de indicadores: ${msg}`);
      if (throwOnError) throw new BadRequestException(`No se pudo leer el consolidado: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  /** Busca en todas las hojas tablas con encabezado "PROYECTO" seguido de los meses. */
  async parse(buffer: Buffer): Promise<ParsedTable[]> {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    const out: ParsedTable[] = [];
    const text = (v: any): string => {
      if (v == null) return '';
      if (typeof v === 'object') {
        if (v.richText) return v.richText.map((x: any) => x.text).join('');
        if ('result' in v) return text(v.result);
        if (v.text) return String(v.text);
        return '';
      }
      return String(v);
    };
    const num = (v: any): number | null => {
      if (v == null || v === '') return null;
      if (typeof v === 'number') return isFinite(v) ? v : null;
      if (typeof v === 'object') {
        if ('result' in v) return num(v.result);
        if (v.error) return null;
        return null;
      }
      const n = Number(String(v).replace(/,/g, ''));
      return isFinite(n) ? n : null;
    };

    const isProjHeader = (v: string) => /^(proyecto|proyectos|obra|obras|proyecto\s*\/\s*obra|nombre del proyecto)$/.test(v);
    const monthIdx = (h: string) => MONTHS.findIndex((m) => h.startsWith(m) || (m === 'sep' && h.startsWith('set')));
    const sheets: { sheet: string; tables: number; projects: number; note?: string }[] = [];
    const titles: Record<string, string> = {};

    wb.eachSheet((ws) => {
      let tableNo = 0;
      let projects = 0;
      const maxRow = Math.min(ws.rowCount, 2000);
      const maxCol = Math.min(ws.columnCount || 60, 80);
      const cellText = (r: number, c: number) => norm(text(ws.getRow(r).getCell(c).value)).trim();
      // Título de la tabla: texto más cercano por encima del encabezado (hasta 5 filas)
      const titleAbove = (r: number, c1: number, c2: number) => {
        for (let rr = r - 1; rr >= Math.max(1, r - 5); rr--) {
          for (let c = c1; c <= c2; c++) {
            const t = text(ws.getRow(rr).getCell(c).value).trim();
            if (t && isNaN(Number(t)) && t.length > 2) return t.replace(/\s+/g, ' ').slice(0, 60);
          }
        }
        return '';
      };
      const push = (rows: ParsedTable['rows'], title: string) => {
        if (!rows.length) return;
        tableNo++;
        projects += rows.length;
        const metric = tableNo > 1 ? `${ws.name.trim()} · ${title || `tabla ${tableNo}`}` : ws.name.trim();
        if (title) titles[metric] = title;
        out.push({ metric, rows });
      };

      for (let r = 1; r <= maxRow; r++) {
        const row = ws.getRow(r);
        let projCol = 0;
        row.eachCell({ includeEmpty: false }, (cell, c) => {
          if (!projCol && isProjHeader(norm(text(cell.value)).trim())) projCol = c;
        });

        // A) Proyectos en filas, meses en columnas
        if (projCol) {
          const monthCols: number[] = new Array(12).fill(0);
          for (let c = projCol + 1; c <= projCol + 30; c++) {
            const idx = monthIdx(cellText(r, c));
            if (idx >= 0 && !monthCols[idx]) monthCols[idx] = c;
          }
          if (monthCols.filter(Boolean).length >= 6) {
            const title = titleAbove(r, projCol, projCol + 13);
            const rows: ParsedTable['rows'] = [];
            let empty = 0;
            let rr = r + 1;
            for (; rr <= maxRow && empty < 3; rr++) {
              const nameRaw = text(ws.getRow(rr).getCell(projCol).value).trim();
              const n = norm(nameRaw);
              if (!nameRaw) {
                empty++;
                continue;
              }
              empty = 0;
              if (isProjHeader(n)) break; // empieza otra tabla
              if (/^(total|totales|suma|promedio)\b/.test(n)) continue;
              rows.push({ name: nameRaw.replace(/\s+/g, ' '), months: monthCols.map((c) => (c ? num(ws.getRow(rr).getCell(c).value) : null)) });
            }
            push(rows, title);
            r = Math.max(r, rr - 2);
            continue;
          }
        }

        // B) Meses en filas, proyectos en columnas (tabla "transpuesta")
        for (let c = 1; c <= maxCol; c++) {
          if (monthIdx(cellText(r, c)) !== 0) continue; // fila de ENERO
          const monthRows: number[] = [];
          for (let k = 0; k < 12; k++) if (monthIdx(cellText(r + k, c)) === k) monthRows[k] = r + k;
          if (monthRows.filter(Boolean).length < 6) continue;
          const headerRow = r - 1;
          const rows: ParsedTable['rows'] = [];
          for (let cc = c + 1; cc <= maxCol; cc++) {
            const nameRaw = text(ws.getRow(headerRow).getCell(cc).value).trim();
            const n = norm(nameRaw);
            if (!nameRaw || /^(total|totales|anual|promedio|mes|meses)\b/.test(n)) continue;
            rows.push({ name: nameRaw.replace(/\s+/g, ' '), months: Array.from({ length: 12 }, (_, k) => (monthRows[k] ? num(ws.getRow(monthRows[k]).getCell(cc).value) : null)) });
          }
          // Solo si hay nombres de proyectos reales (al menos 2 columnas con datos)
          if (rows.filter((x) => x.months.some((v) => v !== null)).length >= 2) {
            push(rows, titleAbove(headerRow, c, c + 10));
            r += 11;
          }
          break;
        }
      }
      sheets.push({ sheet: ws.name.trim(), tables: tableNo, projects, note: tableNo ? undefined : 'No se encontró una tabla de PROYECTO por mes' });
    });
    this.lastSheets = sheets;
    this.lastTitles = titles;
    return out;
  }

  /** Asocia cada nombre del Excel con una obra del sistema. */
  private async matcher() {
    const projects = await this.projectsRepo.find();
    const profiles = await this.profileRepo.find();
    const explicit = new Map(profiles.filter((p) => p.indicatorsName).map((p) => [norm(p.indicatorsName!).trim(), p.projectId]));
    const candidates = projects.map((p) => ({ id: p.id, keys: [norm(p.name).trim(), norm(p.code).trim()].filter((k) => k.length >= 3) }));
    return (name: string): string | null => {
      const n = norm(name).trim();
      if (explicit.has(n)) return explicit.get(n)!;
      // Si la obra tiene un nombre asignado explícitamente, no se asocia por aproximación con otro
      const hits = candidates.filter((c) => c.keys.some((k) => n === k || n.includes(k) || k.includes(n)));
      return hits.length === 1 ? hits[0].id : null;
    };
  }

  /** Re-asocia los valores ya leídos (tras cambiar el nombre en el perfil de una obra). */
  async rematch() {
    const m = await this.matcher();
    const names = await this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.sourceName', 'name').getRawMany();
    for (const { name } of names) {
      await this.valuesRepo.update({ sourceName: name }, { projectId: m(name) });
    }
    this.invalidate();
  }

  /* ---------------- consultas ---------------- */

  /** Valores del mes ("YYYY-MM" → valor) de la métrica de reporte para una obra. */
  async monthValues(projectId: string): Promise<Map<string, number | null>> {
    const metric = await this.reportMetric();
    this.cacheMetric = metric;
    const out = new Map<string, number | null>();
    if (!metric) return out;
    const rows = await this.valuesRepo.find({ where: { projectId, metric } });
    for (const r of rows) {
      const k = `${r.year}-${String(r.month).padStart(2, '0')}`;
      out.set(k, (out.get(k) || 0) + (r.value || 0));
    }
    return out;
  }

  async forProject(projectId: string) {
    const rows = await this.valuesRepo.find({ where: { projectId }, order: { metric: 'ASC', month: 'ASC' } });
    const byMetric = new Map<string, { metric: string; sourceName: string; year: number; months: (number | null)[] }>();
    for (const r of rows) {
      const k = `${r.metric}|${r.sourceName}|${r.year}`;
      if (!byMetric.has(k)) byMetric.set(k, { metric: r.metric, sourceName: r.sourceName, year: r.year, months: new Array(12).fill(null) });
      byMetric.get(k)!.months[r.month - 1] = r.value;
    }
    return { status: await this.status(), metrics: [...byMetric.values()] };
  }

  /** Resumen para la configuración: nombres del Excel, obra asociada y meses con dato. */
  async overview() {
    const metric = await this.reportMetric();
    const projects = new Map((await this.projectsRepo.find()).map((p) => [p.id, p]));
    const rows = metric ? await this.valuesRepo.find({ where: { metric } }) : [];
    const byName = new Map<string, { name: string; projectId: string | null; reported: number[] }>();
    for (const r of rows) {
      if (!byName.has(r.sourceName)) byName.set(r.sourceName, { name: r.sourceName, projectId: r.projectId, reported: [] });
      if (r.value && r.value > 0) byName.get(r.sourceName)!.reported.push(r.month);
    }
    const metrics = await this.distinctMetrics();
    return {
      status: await this.status(),
      metrics,
      rows: [...byName.values()]
        .map((x) => ({ ...x, project: x.projectId ? { id: x.projectId, code: projects.get(x.projectId)?.code, name: projects.get(x.projectId)?.name } : null, reported: x.reported.sort((a, b) => a - b) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /**
   * Cumplimiento de la obra en cada hoja/tabla del consolidado, mes a mes.
   *  - con_dato: la obra tiene valor en el mes
   *  - cero: valor 0 en un mes en que la obra sí reportó horas hombre (ej. 0 accidentes): cumple
   *  - falta: sin valor (o 0 sin reporte de horas hombre) en un mes ya exigible
   *  - pendiente: mes en curso aún sin dato
   */
  async projectMatrix(projectId: string, startDate: string | null, yearQ?: number) {
    const today = ecToday();
    const year = yearQ || Number(await this.getVal('indicatorsYear')) || Number(today.slice(0, 4));
    const curY = Number(today.slice(0, 4));
    const lastMonth = year < curY ? 12 : year > curY ? 0 : Number(today.slice(5, 7));
    const ps = startDate ? String(startDate).slice(0, 7) : null;
    const firstMonth = ps && ps.slice(0, 4) === String(year) ? Number(ps.slice(5, 7)) : ps && ps > `${year}-12` ? 13 : 1;
    const values = await this.valuesRepo.find({ where: { projectId, year } });
    const reportMetric = await this.reportMetric();
    const classified = await this.classifiedMetrics(year);
    const hht = new Array(12).fill(0);
    for (const v of values) if (v.metric === reportMetric && v.value) hht[v.month - 1] += v.value;

    const byMetric = new Map<string, { metric: string; sourceName: string; months: (number | null)[] }>();
    for (const v of values) {
      const k = `${v.metric}|${v.sourceName}`;
      if (!byMetric.has(k)) byMetric.set(k, { metric: v.metric, sourceName: v.sourceName, months: new Array(12).fill(null) });
      byMetric.get(k)!.months[v.month - 1] = v.value;
    }
    let ok = 0;
    let due = 0;
    const rows = [...byMetric.values()]
      .sort((a, b) => (a.metric === reportMetric ? -1 : b.metric === reportMetric ? 1 : a.metric.localeCompare(b.metric)))
      .map((m) => {
        let rOk = 0;
        let rDue = 0;
        const cells = m.months.map((value, i) => {
          const month = i + 1;
          if (month < firstMonth || month > lastMonth) return { value, status: 'vacio' };
          const current = month === lastMonth && year === curY;
          let status: string;
          if (value != null && value !== 0) status = 'con_dato';
          else if (value === 0 && hht[i] > 0 && m.metric !== reportMetric) status = 'cero';
          else status = current ? 'pendiente' : 'falta';
          if (!current) {
            rDue++;
            if (status === 'con_dato' || status === 'cero') rOk++;
          }
          return { value, status };
        });
        ok += rOk;
        due += rDue;
        const cls = classified.find((x) => x.metric === m.metric);
        const ind = catalogByCode(cls?.code || null);
        return { ...m, code: ind?.code || null, group: ind?.group || null, indicator: ind?.name || null, manual: !!cls?.manual, isReportMetric: m.metric === reportMetric, cells, reported: rOk, due: rDue, pct: rDue ? Math.round((rOk / rDue) * 1000) / 10 : null };
      });
    // Indicadores esperados (proactivos/reactivos/base) y su situación para esta obra
    const catalog = INDICATOR_CATALOG.map((ind) => {
      const inExcel = classified.filter((x) => x.code === ind.code).map((x) => x.metric);
      const mine = rows.filter((r) => r.code === ind.code);
      const rep = mine.reduce((a, r) => a + r.reported, 0);
      const d = mine.reduce((a, r) => a + r.due, 0);
      const missing = [...new Set(mine.flatMap((r) => r.cells.map((c, i) => (c.status === 'falta' ? i + 1 : 0)).filter(Boolean)))].sort((a, b) => a - b);
      const status = !inExcel.length ? 'no_considerado' : !mine.length ? 'obra_ausente' : missing.length ? 'incompleto' : 'al_dia';
      return { code: ind.code, name: ind.name, group: ind.group, status, sheets: inExcel, missingMonths: missing, pct: d ? Math.round((rep / d) * 1000) / 10 : null };
    });
    return {
      catalog,
      groups: GROUP_LABEL,
      year,
      status: await this.status(),
      reportMetric,
      rows,
      pct: due ? Math.round((ok / due) * 1000) / 10 : null,
      sourceNames: [...new Set(values.map((v) => v.sourceName))],
    };
  }

  /** Proactivos y reactivos de todas las obras asociadas: qué no están subiendo y qué no considera el consolidado. */
  async coverage(yearQ?: number) {
    const today = ecToday();
    const year = yearQ || Number(await this.getVal('indicatorsYear')) || Number(today.slice(0, 4));
    const hit = this.coverageCache.get(year);
    if (hit && Date.now() - hit.at < IndicatorsService.TTL && hit.data.today === today) return hit.data;
    const data = await this.computeCoverage(year, today);
    this.coverageCache.set(year, { at: Date.now(), data });
    return data;
  }

  private async computeCoverage(year: number, today: string) {
    const ids = (await this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.projectId', 'id').where('v.year = :year AND v.projectId IS NOT NULL', { year }).getRawMany()).map((x) => x.id as string);
    const projects = (await this.projectsRepo.find()).filter((p) => ids.includes(p.id)).sort((a, b) => String(a.code).localeCompare(String(b.code)));
    const out: { project: { id: string; code: string; name: string }; pct: number | null; catalog: Awaited<ReturnType<IndicatorsService['projectMatrix']>>['catalog'] }[] = [];
    const mats = await Promise.all(projects.map((p) => this.projectMatrix(p.id, p.startDate ? String(p.startDate) : null, year)));
    projects.forEach((p, i) => out.push({ project: { id: p.id, code: p.code, name: p.name }, pct: mats[i].pct, catalog: mats[i].catalog }));
    const classified = await this.classifiedMetrics(year);
    return {
      today,
      year,
      catalog: this.catalog(),
      notConsidered: INDICATOR_CATALOG.filter((i) => !classified.some((c) => c.code === i.code)).map((i) => ({ code: i.code, name: i.name, group: i.group })),
      unclassified: classified.filter((c) => !c.code).map((c) => c.metric),
      metrics: classified,
      projects: out,
    };
  }

  async sourceNames(): Promise<string[]> {
    const names = await this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.sourceName', 'name').getRawMany();
    return names.map((n) => n.name).sort();
  }
}

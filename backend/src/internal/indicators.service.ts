import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { IndicatorValue, InternalSetting, ProjectProfile } from './internal.entities';
import { Project } from '../entities/project.entity';
import { OneDriveService, GraphError } from './onedrive.service';
import { ecToday, norm } from './periods';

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

  constructor(
    @InjectRepository(IndicatorValue) private valuesRepo: Repository<IndicatorValue>,
    @InjectRepository(InternalSetting) private settingsRepo: Repository<InternalSetting>,
    @InjectRepository(Project) private projectsRepo: Repository<Project>,
    @InjectRepository(ProjectProfile) private profileRepo: Repository<ProjectProfile>,
    private onedrive: OneDriveService,
  ) {}

  /* ---------------- configuración interna (no editable como ajuste general) ---------------- */

  private async getVal(key: string): Promise<string | null> {
    const r = await this.settingsRepo.findOne({ where: { key } });
    return r ? r.value : null;
  }
  private async setVal(key: string, value: string) {
    const r = await this.settingsRepo.findOne({ where: { key } });
    if (r) {
      r.value = value;
      await this.settingsRepo.save(r);
    } else await this.settingsRepo.save(this.settingsRepo.create({ key, value }));
  }

  async status() {
    return {
      url: (await this.getVal('indicatorsWorkbookUrl')) || '',
      fileName: await this.getVal('indicatorsFileName'),
      webUrl: await this.getVal('indicatorsWebUrl'),
      lastRead: await this.getVal('indicatorsLastRead'),
      lastError: await this.getVal('indicatorsLastError'),
      metric: await this.reportMetric(),
      year: Number(await this.getVal('indicatorsYear')) || null,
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
    const metrics = await this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.metric', 'metric').getRawMany();
    const list = metrics.map((m) => m.metric as string);
    return list.find((m) => norm(m).includes('gravedad')) || list[0] || null;
  }

  metricLabel(): string {
    return this.cacheMetric || 'consolidado';
  }

  async setReportMetric(metric: string) {
    await this.setVal('indicatorsReportMetric', metric || '');
    return { metric: await this.reportMetric() };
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
      for (const t of tables) {
        for (const r of t.rows) {
          names.add(r.name);
          const projectId = matcher(r.name);
          for (let m = 0; m < 12; m++) {
            const value = r.months[m];
            const existing = await this.valuesRepo.findOne({ where: { sourceName: r.name, metric: t.metric, year, month: m + 1 } });
            if (existing) {
              if (existing.value !== value || existing.projectId !== projectId) {
                existing.value = value;
                existing.projectId = projectId;
                await this.valuesRepo.save(existing);
                saved++;
              }
            } else {
              await this.valuesRepo.save(this.valuesRepo.create({ sourceName: r.name, metric: t.metric, year, month: m + 1, value, projectId }));
              saved++;
            }
          }
        }
      }
      await this.setVal('indicatorsFileName', file.name);
      await this.setVal('indicatorsWebUrl', file.webUrl || '');
      await this.setVal('indicatorsLastRead', new Date().toISOString());
      await this.setVal('indicatorsLastError', '');
      await this.setVal('indicatorsYear', String(year));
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

    wb.eachSheet((ws) => {
      let tableNo = 0;
      const maxRow = Math.min(ws.rowCount, 2000);
      for (let r = 1; r <= maxRow; r++) {
        const row = ws.getRow(r);
        let projCol = 0;
        row.eachCell({ includeEmpty: false }, (cell, c) => {
          if (!projCol && norm(text(cell.value)).trim() === 'proyecto') projCol = c;
        });
        if (!projCol) continue;
        // columnas de meses a la derecha del encabezado
        const monthCols: number[] = new Array(12).fill(0);
        for (let c = projCol + 1; c <= projCol + 30; c++) {
          const h = norm(text(row.getCell(c).value)).trim();
          const idx = MONTHS.findIndex((m) => h.startsWith(m) || (m === 'sep' && h.startsWith('set')));
          if (idx >= 0 && !monthCols[idx]) monthCols[idx] = c;
        }
        if (monthCols.filter(Boolean).length < 6) continue;
        tableNo++;
        const metric = tableNo > 1 ? `${ws.name.trim()} (${tableNo})` : ws.name.trim();
        const rows: ParsedTable['rows'] = [];
        let empty = 0;
        for (let rr = r + 1; rr <= maxRow && empty < 3; rr++) {
          const nameRaw = text(ws.getRow(rr).getCell(projCol).value).trim();
          const n = norm(nameRaw);
          if (!nameRaw) {
            empty++;
            continue;
          }
          empty = 0;
          if (n.includes('proyecto')) break; // empieza otra tabla
          if (/^(total|totales|suma)\b/.test(n)) continue;
          rows.push({ name: nameRaw.replace(/\s+/g, ' '), months: monthCols.map((c) => (c ? num(ws.getRow(rr).getCell(c).value) : null)) });
        }
        if (rows.length) out.push({ metric, rows });
        r += rows.length;
      }
    });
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
    const metrics = await this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.metric', 'metric').getRawMany();
    return {
      status: await this.status(),
      metrics: metrics.map((m) => m.metric),
      rows: [...byName.values()]
        .map((x) => ({ ...x, project: x.projectId ? { id: x.projectId, code: projects.get(x.projectId)?.code, name: projects.get(x.projectId)?.name } : null, reported: x.reported.sort((a, b) => a - b) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async sourceNames(): Promise<string[]> {
    const names = await this.valuesRepo.createQueryBuilder('v').select('DISTINCT v.sourceName', 'name').getRawMany();
    return names.map((n) => n.name).sort();
  }
}

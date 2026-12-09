import { norm } from './periods';

export type IndicatorGroup = 'proactivo' | 'reactivo' | 'base';

export interface CatalogIndicator {
  code: string;
  name: string;
  group: IndicatorGroup;
  /** Palabras (normalizadas) que identifican la hoja/tabla del Excel */
  keywords: string[];
}

/**
 * Indicadores de gestión SST que se espera encontrar en el consolidado
 * (Reglamento del Seguro General de Riesgos del Trabajo, IESS):
 * proactivos, reactivos y los datos base con que se calculan.
 * El orden importa: se prueba de arriba hacia abajo y gana el primero.
 */
export const INDICATOR_CATALOG: CatalogIndicator[] = [
  { code: 'IART', name: 'Análisis de riesgos de tarea (IART)', group: 'proactivo', keywords: ['iart', 'analisis de riesgo'] },
  { code: 'OPAS', name: 'Observaciones planeadas de acciones subestándar (OPAS)', group: 'proactivo', keywords: ['opas', 'observaciones planeadas', 'acciones subestandar'] },
  { code: 'IDPS', name: 'Diálogo periódico de seguridad (IDPS)', group: 'proactivo', keywords: ['idps', 'dialogo'] },
  { code: 'IDSE', name: 'Demanda de seguridad (IDSE)', group: 'proactivo', keywords: ['idse', 'demanda de seguridad'] },
  { code: 'IENTS', name: 'Entrenamiento de seguridad (IENTS)', group: 'proactivo', keywords: ['ients', 'entrenamiento', 'capacitacion'] },
  { code: 'IOSI', name: 'Órdenes de servicio estandarizados y auditados (IOSEA)', group: 'proactivo', keywords: ['iosea', 'iosi', 'ordenes de servicio'] },
  { code: 'ICAI', name: 'Control de accidentes e incidentes (ICAI)', group: 'proactivo', keywords: ['icai', 'control de accidentes'] },
  { code: 'IF', name: 'Índice de frecuencia (IF)', group: 'reactivo', keywords: ['frecuencia', 'i.f', 'if'] },
  { code: 'IG', name: 'Índice de gravedad (IG)', group: 'reactivo', keywords: ['gravedad', 'i.g', 'ig'] },
  { code: 'TR', name: 'Tasa de riesgo (TR)', group: 'reactivo', keywords: ['tasa de riesgo', 'tasa riesgo', 't.r', 'tr'] },
  { code: 'HHT', name: 'Horas hombre trabajadas', group: 'base', keywords: ['horas hombre', 'hht', 'h.h.t', 'horas trabajadas'] },
  { code: 'TRAB', name: 'Número de trabajadores', group: 'base', keywords: ['trabajadores', 'personal', 'nomina'] },
  { code: 'ACC', name: 'Accidentes / lesiones', group: 'base', keywords: ['accidente', 'lesion'] },
  { code: 'DIAS', name: 'Días perdidos', group: 'base', keywords: ['dias perdidos', 'dias de cargo', 'dias cargados'] },
];

export const GROUP_LABEL: Record<IndicatorGroup, string> = {
  proactivo: 'Indicadores proactivos',
  reactivo: 'Indicadores reactivos',
  base: 'Datos base',
};

function matchText(text: string): string | null {
  const t = ` ${norm(text).replace(/[_\-/():]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  for (const ind of INDICATOR_CATALOG) {
    if (ind.keywords.some((k) => t.includes(k.length <= 5 && !/[ .]/.test(k) ? ` ${k} ` : k))) return ind.code;
  }
  return null;
}

/**
 * Indicador del catálogo al que corresponde una hoja/tabla del Excel.
 * Primero la clasificación manual; luego el título de la tabla (lo más específico);
 * luego el nombre de la hoja.
 */
export function classifyMetric(metric: string, overrides: Record<string, string>, tableTitle?: string): string | null {
  if (metric in overrides) return overrides[metric] || null;
  const [sheet, title] = metric.split(' · ');
  const t = title || tableTitle;
  return (t && matchText(t)) || matchText(sheet) || null;
}

export function catalogByCode(code: string | null) {
  return INDICATOR_CATALOG.find((i) => i.code === code) || null;
}

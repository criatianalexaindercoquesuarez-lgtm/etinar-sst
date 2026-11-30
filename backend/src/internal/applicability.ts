import { OBRA_FLAGS } from './internal.entities';

/**
 * Aplicabilidad de requisitos y actividades según el perfil de la obra.
 *
 * Estados resultantes:
 *  - CUMPLE:    aplica y tiene evidencia vigente.
 *  - NO APLICA: no corresponde por número de trabajadores, nivel de riesgo o
 *               características de la obra. No genera pendientes ni alertas
 *               y no cuenta en el porcentaje de cumplimiento.
 *  - FALTANTE:  aplica y no tiene evidencia.
 *
 * Si el perfil de la obra aún no tiene un dato (ej. número de trabajadores),
 * la condición se considera "sin definir" y el requisito APLICA (no se descarta
 * nada por suposición).
 */
export interface ProfileLike {
  workers: number | null;
  riskLevel: string | null;
  flags: Record<string, boolean> | null;
}

export interface RuleLike {
  minWorkers: number | null;
  maxWorkers: number | null;
  riskLevels: string | null;
  requiresFlag: string | null;
  ruleMode?: string | null;
}

export interface Applicability {
  applies: boolean;
  reason: string | null;
  /** true si la decisión depende de datos del perfil que aún faltan */
  undetermined: boolean;
}

const RISK_LABEL: Record<string, string> = { bajo: 'bajo', medio: 'medio', alto: 'alto' };

export function hasRule(r: RuleLike): boolean {
  return r.minWorkers != null || r.maxWorkers != null || Boolean(r.riskLevels) || Boolean(r.requiresFlag);
}

export function describeRule(r: RuleLike): string {
  const parts: string[] = [];
  if (r.minWorkers != null && r.maxWorkers != null) parts.push(`de ${r.minWorkers} a ${r.maxWorkers} trabajadores`);
  else if (r.minWorkers != null) parts.push(`${r.minWorkers} o más trabajadores`);
  else if (r.maxWorkers != null) parts.push(`hasta ${r.maxWorkers} trabajadores`);
  if (r.riskLevels) parts.push(`riesgo ${r.riskLevels.split(',').map((x) => x.trim()).join('/')}`);
  if (r.requiresFlag) parts.push(`obra con ${(OBRA_FLAGS[r.requiresFlag] || r.requiresFlag).toLowerCase()}`);
  if (!parts.length) return 'Aplica a todas las obras';
  return `Aplica a: ${parts.join(r.ruleMode === 'any' ? ' o ' : ' y ')}`;
}

export function evaluateRule(r: RuleLike, p: ProfileLike | null | undefined): Applicability {
  if (!hasRule(r)) return { applies: true, reason: null, undetermined: false };
  const conds: { ok: boolean | null; why: string }[] = [];
  const w = p?.workers ?? null;

  if (r.minWorkers != null || r.maxWorkers != null) {
    const ok = w == null ? null : (r.minWorkers == null || w >= r.minWorkers) && (r.maxWorkers == null || w <= r.maxWorkers);
    const range =
      r.minWorkers != null && r.maxWorkers != null
        ? `de ${r.minWorkers} a ${r.maxWorkers}`
        : r.minWorkers != null
          ? `desde ${r.minWorkers}`
          : `hasta ${r.maxWorkers}`;
    conds.push({ ok, why: `la obra tiene ${w} trabajador(es) y este requisito aplica ${range} trabajadores` });
  }
  if (r.riskLevels) {
    const levels = r.riskLevels.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    const risk = p?.riskLevel || null;
    conds.push({
      ok: risk == null ? null : levels.includes(risk),
      why: `la obra es de riesgo ${RISK_LABEL[risk || ''] || risk} y este requisito aplica a riesgo ${levels.join('/')}`,
    });
  }
  if (r.requiresFlag) {
    const v = p?.flags?.[r.requiresFlag];
    conds.push({
      ok: v === undefined || v === null ? null : Boolean(v),
      why: `la obra no tiene ${(OBRA_FLAGS[r.requiresFlag] || r.requiresFlag).toLowerCase()}`,
    });
  }

  const undetermined = conds.some((c) => c.ok === null);
  if (r.ruleMode === 'any') {
    if (conds.some((c) => c.ok === true)) return { applies: true, reason: null, undetermined: false };
    if (conds.every((c) => c.ok === false)) {
      return { applies: false, reason: `No aplica: ${conds.map((c) => c.why).join('; ')}.`, undetermined: false };
    }
    return { applies: true, reason: null, undetermined: true };
  }
  const failed = conds.filter((c) => c.ok === false);
  if (failed.length) return { applies: false, reason: `No aplica: ${failed.map((c) => c.why).join('; ')}.`, undetermined: false };
  return { applies: true, reason: null, undetermined };
}

/**
 * Reglas sugeridas para el Anexo 1 del AM MDT-2024-196 (versión 1).
 * Las de GA-01/GA-02 están en el propio texto del Anexo 1; las demás son
 * umbrales de referencia y se marcan para que la Coordinación SST los verifique.
 */
export const AM196_RULES: Record<string, Partial<RuleLike> & { applicabilityNote?: string }> = {
  'GA-01': { maxWorkers: 10, applicabilityNote: 'Anexo 1: plan mínimo de prevención para centros de 1 a 10 trabajadores.' },
  'GA-02': { minWorkers: 11, applicabilityNote: 'Anexo 1: reglamento de higiene y seguridad para más de 10 trabajadores.' },
  'GA-04': { maxWorkers: 49, riskLevels: 'bajo,medio', applicabilityNote: 'Monitor: hasta 49 trabajadores en riesgo bajo o medio (Art. 10). Verificar.' },
  'GA-05': { minWorkers: 50, riskLevels: 'alto', ruleMode: 'any', applicabilityNote: 'Técnico: según número de trabajadores y nivel de riesgo (Art. 11 y 13). Umbral sugerido, verificar.' },
  'GA-06': { requiresFlag: 'servicio_externo', applicabilityNote: 'Solo si la empresa contrata un servicio externo de seguridad e higiene.' },
  'GA-09': { maxWorkers: 14, applicabilityNote: 'Delegado de SST para centros con menos de 15 trabajadores. Umbral sugerido, verificar.' },
  'GA-10': { minWorkers: 15, applicabilityNote: 'Comité paritario para 15 o más trabajadores. Umbral sugerido, verificar.' },
  'GA-11': { minWorkers: 15, applicabilityNote: 'Informe del organismo paritario (comité). Umbral sugerido, verificar.' },
  'GA-12': { requiresFlag: 'subcontratistas', applicabilityNote: 'Solo con actividades simultáneas de contratistas o subcontratistas.' },
  'GT-12': { requiresFlag: 'sustancias' },
  'GT-13': { requiresFlag: 'sustancias' },
  'GT-14': { requiresFlag: 'sustancias' },
  'GT-15': { requiresFlag: 'sustancias' },
  'GT-16': { requiresFlag: 'sustancias' },
  'GT-17': { requiresFlag: 'sustancias' },
  'GT-24': { requiresFlag: 'maquinaria' },
  'GT-27': { requiresFlag: 'maquinaria' },
  'GT-28': { requiresFlag: 'maquinaria' },
  'TH-04': { requiresFlag: 'electrico', applicabilityNote: 'Solo si se ejecutan trabajos eléctricos.' },
  'TH-05': { requiresFlag: 'maquinaria', applicabilityNote: 'Solo si hay operadores de vehículos o maquinaria.' },
  'SP-02': { minWorkers: 50, requiresFlag: 'campamento_remoto', applicabilityNote: 'Anexo 1: comedor para 50 o más trabajadores a más de 2 km de la población.' },
  'SP-09': { requiresFlag: 'campamento_remoto', applicabilityNote: 'Solo si la obra tiene campamento.' },
};

/** Característica requerida por actividad SST (versión 1). */
export const ACTIVITY_FLAGS: Record<string, string> = {
  'SST-10': 'maquinaria',
  'SST-11': 'subcontratistas',
  'SST-17': 'grua',
  'SST-18': 'andamios',
  'SST-19': 'sustancias',
  'SST-30': 'sustancias',
};

/**
 * Carpetas de cada programa de control (versión 2).
 *  - gestion2026: documento "GESTIÓN SST 2026" (30 carpetas)
 *  - cumplimiento: cuadro "CUMPLIMIENTO" (31 carpetas)
 */
const GESTION_2026 = Array.from({ length: 30 }, (_, i) => `SST-${String(i + 1).padStart(2, '0')}`);
const CUMPLIMIENTO = [
  'SST-01', 'SST-02', 'SST-03', 'SST-04', 'SST-05', 'SST-06', 'SST-07', 'SST-31', 'SST-32', 'SST-08',
  'SST-10', 'SST-11', 'SST-12', 'SST-33', 'SST-13', 'SST-14', 'SST-34', 'SST-15', 'SST-16', 'SST-17',
  'SST-18', 'SST-35', 'SST-19', 'SST-20', 'SST-21', 'SST-22', 'SST-36', 'SST-23', 'SST-24', 'SST-25', 'SST-37',
];
/** Orden de cada carpeta dentro del cuadro CUMPLIMIENTO (para mostrarlo igual que el documento). */
export const CUMPLIMIENTO_ORDER: Record<string, number> = Object.fromEntries(CUMPLIMIENTO.map((c, i) => [c, i + 1]));

export function programsFor(code: string): string | null {
  if (!code.startsWith('SST-')) return null; // Ambiente, Médico, Social: todos los programas
  const p: string[] = [];
  if (GESTION_2026.includes(code)) p.push('gestion2026');
  if (CUMPLIMIENTO.includes(code)) p.push('cumplimiento');
  return p.join(',') || null;
}

export function inProgram(programs: string | null | undefined, program: string): boolean {
  if (!programs) return true;
  return programs.split(',').map((x) => x.trim()).includes(program);
}

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ActivityTemplate, Am196Requirement } from './internal.entities';
import { ACTIVITY_SEED, AM196_SEED } from './seed-data';
import { ACTIVITY_FLAGS, AM196_RULES, programsFor } from './applicability';

const RULES_VERSION = 1;
const TEMPLATE_VERSION = 3;
/** v3: archivos que se actualizan cada mes se evalúan por el consolidado / historial de versiones */
const EVIDENCE_MODES: Record<string, string> = { 'SST-32': 'consolidado', 'SST-34': 'consolidado' };

/**
 * Carga los catálogos base (actividades por rol y requisitos del AM 196) solo
 * si no existen. Nunca sobrescribe lo que la Coordinación SST haya editado.
 */
@Injectable()
export class InternalSeedService implements OnModuleInit {
  private readonly logger = new Logger(InternalSeedService.name);

  constructor(
    @InjectRepository(ActivityTemplate) private templatesRepo: Repository<ActivityTemplate>,
    @InjectRepository(Am196Requirement) private reqRepo: Repository<Am196Requirement>,
  ) {}

  async onModuleInit() {
    try {
      const existingT = new Set((await this.templatesRepo.find({ select: { code: true } })).map((t) => t.code));
      const newT = ACTIVITY_SEED.map((a, i) => ({ a, i }))
        .filter(({ a }) => !existingT.has(a.code))
        .map(({ a, i }) => this.templatesRepo.create({ ...a, sortOrder: i, active: true, programs: programsFor(a.code), requiresFlag: ACTIVITY_FLAGS[a.code] || null, evidenceMode: EVIDENCE_MODES[a.code] || 'nuevo', rulesVersion: TEMPLATE_VERSION }));
      if (newT.length) await this.templatesRepo.save(newT);

      const existingR = new Set((await this.reqRepo.find({ select: { code: true } })).map((r) => r.code));
      const newR: Am196Requirement[] = [];
      let order = 0;
      for (const sec of AM196_SEED) {
        for (const [code, description, legalRef, validityDays, evidenceType, discipline, keywords] of sec.items) {
          order++;
          if (existingR.has(code)) continue;
          newR.push(
            this.reqRepo.create({ code, section: sec.section, description, legalRef, validityDays, evidenceType, discipline, keywords, sortOrder: order, active: true }),
          );
        }
      }
      if (newR.length) await this.reqRepo.save(newR);
      // Reglas de aplicabilidad (versión 1): se aplican una sola vez por registro,
      // también en catálogos ya instalados, sin pisar lo que se edite después.
      const reqs = await this.reqRepo.find();
      const reqUpd = reqs.filter((r) => (r.rulesVersion || 0) < RULES_VERSION);
      for (const r of reqUpd) {
        const rule = AM196_RULES[r.code];
        if (rule) Object.assign(r, { ruleMode: 'all', ...rule });
        r.rulesVersion = RULES_VERSION;
      }
      if (reqUpd.length) await this.reqRepo.save(reqUpd);
      const temps = await this.templatesRepo.find();
      const tUpd = temps.filter((t) => (t.rulesVersion || 0) < TEMPLATE_VERSION);
      for (const t of tUpd) {
        if ((t.rulesVersion || 0) < 1 && ACTIVITY_FLAGS[t.code] && !t.requiresFlag) t.requiresFlag = ACTIVITY_FLAGS[t.code];
        // v2: programas de control (GESTIÓN SST 2026 / CUMPLIMIENTO)
        if (!t.programs) t.programs = programsFor(t.code);
        if ((t.rulesVersion || 0) < 3 && EVIDENCE_MODES[t.code] && (!t.evidenceMode || t.evidenceMode === 'nuevo')) t.evidenceMode = EVIDENCE_MODES[t.code];
        t.rulesVersion = TEMPLATE_VERSION;
      }
      if (tUpd.length) await this.templatesRepo.save(tUpd);

      if (newT.length || newR.length) {
        this.logger.log(`Documentación interna: catálogo inicial cargado (${newT.length} actividades, ${newR.length} requisitos AM 196).`);
      }
    } catch (err) {
      this.logger.error(`No se pudo cargar el catálogo de documentación interna: ${err}`);
    }
  }
}

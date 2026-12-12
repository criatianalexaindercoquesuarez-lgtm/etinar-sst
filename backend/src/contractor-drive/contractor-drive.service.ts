import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import * as mime from 'mime-types';
import { ContractorDriveFile, ContractorDriveLink } from './contractor-drive.entities';
import { Document, DocumentStatus } from '../entities/document.entity';
import { DocumentVersion } from '../entities/document-version.entity';
import { Folder } from '../entities/folder.entity';
import { DocumentType } from '../entities/document-type.entity';
import { Project } from '../entities/project.entity';
import { Contractor } from '../entities/contractor.entity';
import { ContractorProject } from '../entities/contractor-project.entity';
import { AuditService } from '../common/audit.service';
import { OneDriveService, GraphError, GraphItem } from '../internal/onedrive.service';
import { InternalEngineService } from '../internal/internal-engine.service';
import { norm } from '../internal/periods';

/** Clave para comparar nombres de carpetas: sin tildes, sin numeración inicial ni símbolos. */
function key(s: string): string {
  return norm(s || '')
    .replace(/^[\d\s._-]+/, '')
    .replace(/[^a-z0-9]/g, '');
}
/** Nombre válido para OneDrive (sin / \ : * ? " < > | # %). */
function driveName(s: string): string {
  return (s || '').replace(/[\\/:*?"<>|#%]/g, '-').replace(/\s+/g, ' ').trim();
}
const STOP = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'o', 'a', 'en', 'por', 'para', 'con']);
/** Palabras significativas en singular ("Certificados de Aptitud Médica" → certificado, aptitud, medica). */
function words(s: string): string[] {
  return norm(s || '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 4 && w.endsWith('es') && !w.endsWith('ces') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}
/** ¿Todas las palabras de "name" aparecen en "text"? */
function containsWords(text: string, name: string): boolean {
  const t = new Set(words(text));
  const n = words(name);
  return n.length > 0 && n.every((w) => t.has(w));
}
function sameName(a: string, b: string): boolean {
  const ka = key(a);
  const kb = key(b);
  if (!ka || !kb) return false;
  if (ka === kb || (Math.min(ka.length, kb.length) >= 5 && (ka.includes(kb) || kb.includes(ka)))) return true;
  const wa = words(a);
  const wb = words(b);
  return wa.length > 0 && wa.length === wb.length && wa.every((w) => wb.includes(w));
}

const EDITORS = ['admin', 'coordinador_sst'];

/**
 * Control doble del contratista: aplicación + OneDrive.
 *
 *  - Lo que el contratista (o ETINAR) sube en la carpeta de OneDrive del
 *    contratista se registra como una versión más del documento, enlazada
 *    al archivo de OneDrive (no se copia), y pasa a Revisión SST.
 *  - Lo que se sube por la aplicación se copia también en esa carpeta de
 *    OneDrive, en <carpeta documental>/<tipo de documento>, para que OneDrive
 *    tenga siempre el expediente completo. Nunca se duplica en la revisión.
 *  - Nunca se borra ni se sobrescribe nada en OneDrive.
 */
@Injectable()
export class ContractorDriveService implements OnModuleInit {
  private readonly logger = new Logger(ContractorDriveService.name);
  private scanning = new Set<string>();

  constructor(
    @InjectRepository(ContractorDriveLink) private linksRepo: Repository<ContractorDriveLink>,
    @InjectRepository(ContractorDriveFile) private filesRepo: Repository<ContractorDriveFile>,
    @InjectRepository(Document) private documentsRepo: Repository<Document>,
    @InjectRepository(DocumentVersion) private versionsRepo: Repository<DocumentVersion>,
    @InjectRepository(Folder) private foldersRepo: Repository<Folder>,
    @InjectRepository(DocumentType) private typesRepo: Repository<DocumentType>,
    @InjectRepository(Project) private projectsRepo: Repository<Project>,
    @InjectRepository(Contractor) private contractorsRepo: Repository<Contractor>,
    @InjectRepository(ContractorProject) private cpRepo: Repository<ContractorProject>,
    private audit: AuditService,
    private onedrive: OneDriveService,
    private engine: InternalEngineService,
  ) {}

  onModuleInit() {
    // Se lee junto con la sincronización diaria de OneDrive (06:30 y el disparador externo).
    this.engine.extraScans.push({ name: 'contratistasOneDrive', run: () => this.scanAll() });
  }

  /* ------------------------------------------------------------------ */
  /* Consulta                                                             */
  /* ------------------------------------------------------------------ */

  private assertView(user: any, contractorId: string) {
    if (user?.role === 'contratista' && user.contractorId !== contractorId) throw new ForbiddenException('No autorizado');
  }

  /** Obras asignadas al contratista con su carpeta de OneDrive y el resumen de lo encontrado. */
  async forContractor(contractorId: string, user: any) {
    this.assertView(user, contractorId);
    const contractor = await this.contractorsRepo.findOne({ where: { id: contractorId } });
    if (!contractor) throw new NotFoundException('Contratista no encontrado');
    const cps = await this.cpRepo.find({ where: { contractor: { id: contractorId } }, relations: { project: true } });
    const links = await this.linksRepo.find({ where: { contractorId } });
    const out: any[] = [];
    for (const cp of cps) {
      const link = links.find((l) => l.projectId === cp.project.id) || null;
      let stats: Record<string, number> = {};
      let pendingReview = 0;
      if (link) {
        const rows = await this.filesRepo.createQueryBuilder('f').select('f.status', 'status').addSelect('COUNT(*)', 'n').where('f.linkId = :id', { id: link.id }).groupBy('f.status').getRawMany();
        stats = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
        pendingReview = await this.documentsRepo.count({
          where: { project: { id: cp.project.id }, contractor: { id: contractorId }, status: In([DocumentStatus.PENDIENTE, DocumentStatus.EN_REVISION]) },
        });
      }
      out.push({
        project: { id: cp.project.id, code: cp.project.code, name: cp.project.name },
        link: link && {
          id: link.id,
          webUrl: link.webUrl,
          folderName: link.folderName,
          status: link.status,
          lastError: user?.role === 'contratista' ? null : link.lastError,
          lastScanAt: link.lastScanAt,
          sourceUrl: user?.role === 'contratista' ? null : link.sourceUrl,
          subPath: link.subPath,
        },
        stats,
        pendingReview,
      });
    }
    return { contractor: { id: contractor.id, legalName: contractor.legalName }, configured: this.onedrive.configured, projects: out };
  }

  async files(linkId: string, user: any, status?: string) {
    const link = await this.getLink(linkId);
    this.assertView(user, link.contractorId);
    const where: any = { linkId };
    if (status) where.status = In(status.split(','));
    const files = await this.filesRepo.find({ where, order: { modifiedAt: 'DESC' }, take: 500 });
    const folderIds = [...new Set(files.map((f) => f.folderId).filter(Boolean))] as string[];
    const typeIds = [...new Set(files.map((f) => f.documentTypeId).filter(Boolean))] as string[];
    const folders = folderIds.length ? await this.foldersRepo.find({ where: { id: In(folderIds) } }) : [];
    const types = typeIds.length ? await this.typesRepo.find({ where: { id: In(typeIds) } }) : [];
    const docIds = [...new Set(files.map((f) => f.documentId).filter(Boolean))] as string[];
    const docs = docIds.length ? await this.documentsRepo.find({ where: { id: In(docIds) } }) : [];
    return files.map((f) => ({
      ...f,
      folderName: folders.find((x) => x.id === f.folderId)?.name || null,
      documentTypeName: types.find((x) => x.id === f.documentTypeId)?.name || null,
      documentStatus: docs.find((x) => x.id === f.documentId)?.status || null,
    }));
  }

  /** Carpetas y tipos de la obra (para clasificar a mano). */
  async catalog(linkId: string) {
    const link = await this.getLink(linkId);
    const folders = await this.foldersRepo.find({ where: { project: { id: link.projectId } }, relations: { documentTypes: true }, order: { code: 'ASC' } });
    return folders.map((f) => ({ id: f.id, code: f.code, name: f.name, types: (f.documentTypes || []).map((t) => ({ id: t.id, name: t.name })).sort((a, b) => a.name.localeCompare(b.name)) }));
  }

  /* ------------------------------------------------------------------ */
  /* Vinculación                                                          */
  /* ------------------------------------------------------------------ */

  private async getLink(id: string) {
    const link = await this.linksRepo.findOne({ where: { id } });
    if (!link) throw new NotFoundException('Carpeta no vinculada');
    return link;
  }

  private assertEdit(user: any) {
    if (!EDITORS.includes(user?.role)) throw new ForbiddenException('Solo Administrador o Coordinación SST');
  }

  async setLink(contractorId: string, projectId: string, body: { url?: string; subPath?: string }, user: any) {
    this.assertEdit(user);
    if (!this.onedrive.configured) throw new BadRequestException('Microsoft 365 no está configurado');
    const url = (body.url || '').trim();
    if (!url) throw new BadRequestException('Pega el enlace de la carpeta de OneDrive del contratista');
    const assigned = await this.cpRepo.findOne({ where: { contractor: { id: contractorId }, project: { id: projectId } } });
    if (!assigned) throw new BadRequestException('El contratista no está asignado a esa obra');
    let target: GraphItem & { driveId: string };
    try {
      target = (await this.onedrive.resolveTarget({ url, subPath: body.subPath?.trim() || null })) as any;
    } catch (err: any) {
      throw new BadRequestException(`No se pudo abrir la carpeta: ${err?.message || err}`);
    }
    if (!target.folder) throw new BadRequestException('El enlace no es de una carpeta');
    let link = await this.linksRepo.findOne({ where: { contractorId, projectId } });
    if (!link) link = this.linksRepo.create({ contractorId, projectId });
    const changed = link.itemId && link.itemId !== target.id;
    Object.assign(link, {
      sourceUrl: url,
      subPath: body.subPath?.trim() || null,
      driveId: target.driveId,
      itemId: target.id,
      folderName: target.name,
      webUrl: target.webUrl || null,
      status: 'verificado',
      lastError: null,
    });
    link = await this.linksRepo.save(link);
    if (changed) await this.filesRepo.delete({ linkId: link.id, status: In(['sin_clasificar', 'ignorado']) });
    await this.audit.log({ userId: user.userId, userEmail: user.email, action: 'CONTRACTOR_ONEDRIVE_LINK', entityType: 'Contractor', entityId: contractorId, details: `${target.name} (obra ${projectId})` });
    return link;
  }

  async removeLink(linkId: string, user: any) {
    this.assertEdit(user);
    const link = await this.getLink(linkId);
    // Los documentos y versiones ya registrados se conservan; solo se deja de leer la carpeta.
    await this.filesRepo.delete({ linkId });
    await this.linksRepo.delete({ id: linkId });
    await this.audit.log({ userId: user.userId, userEmail: user.email, action: 'CONTRACTOR_ONEDRIVE_UNLINK', entityType: 'Contractor', entityId: link.contractorId, details: link.folderName || '' });
    return { ok: true };
  }

  /** Crea en OneDrive <carpeta documental>/<tipo de documento> igual que en la aplicación (sin tocar lo existente). */
  async createStructure(linkId: string, user: any) {
    this.assertEdit(user);
    const link = await this.getLink(linkId);
    const folders = await this.catalog(linkId);
    let created = 0;
    for (const f of folders) {
      const fid = await this.childFolder(link.driveId!, link.itemId!, f.name);
      created++;
      for (const t of f.types) {
        await this.childFolder(link.driveId!, fid, t.name);
        created++;
      }
    }
    await this.audit.log({ userId: user.userId, userEmail: user.email, action: 'CONTRACTOR_ONEDRIVE_STRUCTURE', entityType: 'Contractor', entityId: link.contractorId, details: `${created} carpetas verificadas en ${link.folderName}` });
    return { ok: true, folders: created };
  }

  /**
   * Subcarpeta equivalente a "name" dentro de parentId. Si el contratista ya tiene una
   * con nombre parecido ("02 Salud Ocupacional" ≈ "02_SALUD_OCUPACIONAL") se usa esa;
   * si no existe, se crea con el nombre de la aplicación.
   */
  private async childFolder(driveId: string, parentId: string, name: string): Promise<string> {
    const children = await this.onedrive.listChildren(driveId, parentId);
    const hit = children.find((c) => c.folder && sameName(c.name, name));
    if (hit) return hit.id;
    return this.onedrive.ensureFolder(driveId, parentId, driveName(name));
  }

  /* ------------------------------------------------------------------ */
  /* Lectura de la carpeta                                                */
  /* ------------------------------------------------------------------ */

  async scanAll() {
    const links = await this.linksRepo.find();
    let imported = 0;
    let errors = 0;
    for (const l of links) {
      const r = await this.scanLink(l.id);
      if (r.ok) imported += r.imported || 0;
      else errors++;
    }
    return { links: links.length, imported, errors };
  }

  async scanLinkAs(linkId: string, user: any) {
    this.assertEdit(user);
    return this.scanLink(linkId);
  }

  async scanLink(linkId: string): Promise<{ ok: boolean; files?: number; imported?: number; unclassified?: number; removed?: number; error?: string }> {
    if (this.scanning.has(linkId)) return { ok: false, error: 'Lectura en curso' };
    this.scanning.add(linkId);
    const link = await this.getLink(linkId);
    try {
      const { items, truncated } = await this.onedrive.walk(link.driveId!, link.itemId!, 20000);
      const folders = await this.foldersRepo.find({ where: { project: { id: link.projectId } }, relations: { documentTypes: true } });
      const known = new Map((await this.filesRepo.find({ where: { linkId } })).map((f) => [f.itemId, f]));
      const seen = new Set<string>();
      let imported = 0;
      let unclassified = 0;
      const files = items.filter((w) => w.item.file);
      for (const w of files) {
        const it = w.item;
        seen.add(it.id);
        const tag = it.cTag || it.eTag || null;
        let rec = known.get(it.id);
        const meta = {
          path: w.relPath,
          name: it.name,
          size: it.size ?? null,
          webUrl: it.webUrl || null,
          modifiedAt: it.lastModifiedDateTime ? new Date(it.lastModifiedDateTime) : null,
          modifiedBy: it.lastModifiedBy?.user?.displayName || it.createdBy?.user?.displayName || null,
        };
        if (rec) {
          // cTag ("c:{…}") solo cambia cuando cambia el contenido; se compara solo con etiquetas del mismo tipo
          const contentChanged = !!tag && !!rec.contentTag && tag !== rec.contentTag && tag.includes('c:') === rec.contentTag.includes('c:');
          Object.assign(rec, meta);
          if (rec.status === 'eliminado') rec.status = rec.versionId ? 'importado' : 'sin_clasificar';
          if (contentChanged && rec.folderId && rec.documentTypeId && ['importado', 'desde_app'].includes(rec.status)) {
            // El archivo fue reemplazado en OneDrive: nueva versión para revisión
            rec.contentTag = tag;
            await this.importFile(link, rec, link.driveId!);
            imported++;
            continue;
          }
          rec.contentTag = tag;
          if (rec.status === 'sin_clasificar') {
            const m = this.match(w.relPath, folders);
            if (m) {
              rec.folderId = m.folderId;
              rec.documentTypeId = m.typeId;
              await this.importFile(link, rec, link.driveId!);
              imported++;
              continue;
            }
            unclassified++;
          }
          await this.filesRepo.save(rec);
          continue;
        }
        rec = this.filesRepo.create({ linkId, itemId: it.id, contentTag: tag, ...meta, status: 'sin_clasificar' });
        const m = this.match(w.relPath, folders);
        if (m) {
          rec.folderId = m.folderId;
          rec.documentTypeId = m.typeId;
          await this.importFile(link, rec, link.driveId!);
          imported++;
        } else {
          await this.filesRepo.save(rec);
          unclassified++;
        }
      }
      let removed = 0;
      if (!truncated) {
        for (const [id, rec] of known) {
          if (!seen.has(id) && rec.status !== 'eliminado') {
            rec.status = 'eliminado';
            await this.filesRepo.save(rec);
            removed++;
          }
        }
      }
      link.lastScanAt = new Date();
      link.status = 'verificado';
      link.lastError = truncated ? 'La carpeta tiene demasiados archivos; se leyeron los primeros 20.000' : null;
      await this.linksRepo.save(link);
      return { ok: true, files: files.length, imported, unclassified, removed };
    } catch (err: any) {
      const msg = err instanceof GraphError ? err.message : String(err?.message || err);
      link.status = 'error';
      link.lastError = msg.slice(0, 500);
      link.lastScanAt = new Date();
      await this.linksRepo.save(link);
      this.logger.warn(`OneDrive contratista ${link.folderName}: ${msg}`);
      return { ok: false, error: msg };
    } finally {
      this.scanning.delete(linkId);
    }
  }

  /**
   * Ubica el archivo por su ruta: <carpeta documental>/<tipo de documento>/…
   * Si está suelto en la carpeta documental, se busca el tipo en el nombre del archivo.
   */
  match(relPath: string, folders: Folder[]): { folderId: string; typeId: string } | null {
    const segs = relPath.split('/');
    const fileName = segs.pop() || '';
    if (!segs.length) return null;
    const folder = folders.find((f) => sameName(segs[0], f.name));
    if (!folder) return null;
    const types = folder.documentTypes || [];
    const best = (cands: DocumentType[]) => cands.sort((a, b) => key(b.name).length - key(a.name).length)[0];
    if (segs[1]) {
      const t = best(types.filter((x) => sameName(segs[1], x.name)));
      if (t) return { folderId: folder.id, typeId: t.id };
    }
    const base = fileName.replace(/\.[^.]+$/, '');
    const fk = key(base);
    const t = best(types.filter((x) => (key(x.name).length >= 4 && fk.includes(key(x.name))) || containsWords(base, x.name)));
    return t ? { folderId: folder.id, typeId: t.id } : null;
  }

  /** Registra el archivo de OneDrive como nueva versión del documento (pasa a Revisión SST). */
  private async importFile(link: ContractorDriveLink, rec: ContractorDriveFile, driveId: string) {
    const [project, contractor, folder, type] = await Promise.all([
      this.projectsRepo.findOne({ where: { id: link.projectId } }),
      this.contractorsRepo.findOne({ where: { id: link.contractorId } }),
      this.foldersRepo.findOne({ where: { id: rec.folderId! } }),
      this.typesRepo.findOne({ where: { id: rec.documentTypeId! } }),
    ]);
    if (!project || !contractor || !folder || !type) throw new Error('Carpeta o tipo documental ya no existe');
    let doc = await this.documentsRepo.findOne({
      where: { project: { id: project.id }, contractor: { id: contractor.id }, folder: { id: folder.id }, documentType: { id: type.id } },
    });
    // Vigencia sugerida: fecha del archivo + vigencia típica del tipo (SST puede ajustarla)
    let dueDate: string | undefined;
    if (type.hasExpiration && type.validityDays && rec.modifiedAt) {
      dueDate = new Date(rec.modifiedAt.getTime() + type.validityDays * 86400000).toISOString().slice(0, 10);
    }
    if (!doc) {
      doc = await this.documentsRepo.save(this.documentsRepo.create({ project, contractor, folder, documentType: type, status: DocumentStatus.PENDIENTE, dueDate }));
    } else {
      doc.status = DocumentStatus.PENDIENTE;
      if (dueDate) doc.dueDate = dueDate;
      await this.documentsRepo.save(doc);
    }
    const versionNumber = (await this.versionsRepo.count({ where: { document: { id: doc.id } } })) + 1;
    const version = await this.versionsRepo.save(
      this.versionsRepo.create({
        document: doc,
        versionNumber,
        fileName: rec.name,
        filePath: '',
        fileSize: rec.size ?? undefined,
        contentType: (mime.lookup(rec.name) as string) || 'application/octet-stream',
        storageProvider: 'onedrive',
        source: 'onedrive',
        driveId,
        driveItemId: rec.itemId,
        driveWebUrl: rec.webUrl || undefined,
        uploadedByName: `OneDrive${rec.modifiedBy ? ` · ${rec.modifiedBy}` : ''}`,
        uploadedViaPublicLink: false,
      }),
    );
    rec.status = 'importado';
    rec.documentId = doc.id;
    rec.versionId = version.id;
    await this.filesRepo.save(rec);
    await this.audit.log({
      action: 'DOCUMENT_UPLOAD_ONEDRIVE',
      userEmail: `onedrive:${rec.modifiedBy || 'desconocido'}`,
      entityType: 'DocumentVersion',
      entityId: version.id,
      details: `Documento "${type.name}" v${versionNumber} — ${contractor.legalName} / ${project.code} (${rec.path})`,
    });
    return version;
  }

  /** SST asigna a mano la carpeta y el tipo de un archivo sin clasificar. */
  async classify(fileId: string, body: { folderId?: string; documentTypeId?: string }, user: any) {
    this.assertEdit(user);
    const rec = await this.filesRepo.findOne({ where: { id: fileId } });
    if (!rec) throw new NotFoundException('Archivo no encontrado');
    if (rec.status === 'importado' || rec.status === 'desde_app') throw new BadRequestException('Este archivo ya está registrado');
    const link = await this.getLink(rec.linkId);
    const type = await this.typesRepo.findOne({ where: { id: body.documentTypeId || '' }, relations: { folder: { project: true } } });
    if (!type || type.folder?.project?.id !== link.projectId) throw new BadRequestException('Tipo documental no válido para esta obra');
    rec.folderId = type.folder.id;
    rec.documentTypeId = type.id;
    await this.importFile(link, rec, link.driveId!);
    return { ok: true };
  }

  async ignore(fileId: string, user: any, undo = false) {
    this.assertEdit(user);
    const rec = await this.filesRepo.findOne({ where: { id: fileId } });
    if (!rec) throw new NotFoundException('Archivo no encontrado');
    if (rec.status === 'importado' || rec.status === 'desde_app') throw new BadRequestException('Este archivo ya está registrado');
    rec.status = undo ? 'sin_clasificar' : 'ignorado';
    await this.filesRepo.save(rec);
    return { ok: true };
  }

  /* ------------------------------------------------------------------ */
  /* Aplicación → OneDrive                                                */
  /* ------------------------------------------------------------------ */

  /**
   * Copia en la carpeta de OneDrive del contratista lo que se cargó por la aplicación.
   * No interrumpe la carga si falla: queda registrado en auditoría.
   */
  async pushAppUpload(p: { projectId: string; contractorId: string; folderName: string; documentTypeName: string; fileName: string; buffer: Buffer; versionId: string }) {
    if (!this.onedrive.configured) return;
    const link = await this.linksRepo.findOne({ where: { contractorId: p.contractorId, projectId: p.projectId } });
    if (!link?.driveId || !link.itemId) return;
    try {
      const folderId = await this.childFolder(link.driveId, link.itemId, p.folderName);
      const parentId = await this.childFolder(link.driveId, folderId, p.documentTypeName);
      const item = await this.onedrive.uploadFile(link.driveId, parentId, p.fileName, p.buffer);
      const rel = `${driveName(p.folderName)}/${driveName(p.documentTypeName)}`;
      await this.versionsRepo.update(p.versionId, { driveId: link.driveId, driveItemId: item.id, driveWebUrl: item.webUrl || undefined });
      const version = await this.versionsRepo.findOne({ where: { id: p.versionId }, relations: { document: { folder: true, documentType: true } } });
      await this.filesRepo.save(
        this.filesRepo.create({
          linkId: link.id,
          itemId: item.id,
          path: `${rel}/${item.name}`,
          name: item.name,
          size: item.size ?? p.buffer.length,
          webUrl: item.webUrl || null,
          contentTag: item.cTag || item.eTag || null,
          modifiedAt: new Date(),
          modifiedBy: 'Aplicación SST ETINAR',
          status: 'desde_app',
          folderId: version?.document?.folder?.id || null,
          documentTypeId: version?.document?.documentType?.id || null,
          documentId: version?.document?.id || null,
          versionId: p.versionId,
        }),
      );
    } catch (err: any) {
      await this.audit.log({ action: 'CONTRACTOR_ONEDRIVE_COPY_FAILED', entityType: 'DocumentVersion', entityId: p.versionId, details: `${p.fileName}: ${err?.message || err}`.slice(0, 500) });
    }
  }
}

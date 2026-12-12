import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

const TS = process.env.DATABASE_URL ? 'timestamptz' : 'datetime';

/**
 * Carpeta de OneDrive/SharePoint de un contratista en una obra.
 * Estructura esperada (igual que la aplicación):
 *   <carpeta vinculada>/<carpeta documental>/<tipo de documento>/archivo
 */
@Entity('contractor_drive_links')
@Index(['contractorId', 'projectId'], { unique: true })
export class ContractorDriveLink {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  contractorId: string;

  @Column()
  projectId: string;

  @Column({ type: 'text', nullable: true })
  sourceUrl: string | null;

  @Column({ type: 'text', nullable: true })
  subPath: string | null;

  @Column({ type: 'varchar', nullable: true })
  driveId: string | null;

  @Column({ type: 'varchar', nullable: true })
  itemId: string | null;

  @Column({ type: 'varchar', nullable: true })
  folderName: string | null;

  @Column({ type: 'text', nullable: true })
  webUrl: string | null;

  /** verificado | error */
  @Column({ type: 'varchar', default: 'verificado' })
  status: string;

  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @Column({ type: TS, nullable: true })
  lastScanAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}

/**
 * Archivo visto en la carpeta de OneDrive del contratista (solo metadatos).
 * status:
 *  - importado: registrado como versión del documento (pasa a Revisión SST)
 *  - desde_app: lo puso el sistema al cargarse por la aplicación (no se duplica)
 *  - sin_clasificar: no se pudo saber a qué carpeta/tipo corresponde
 *  - ignorado: SST indicó que no es un documento a controlar
 *  - eliminado: ya no está en OneDrive (la versión registrada se conserva)
 */
@Entity('contractor_drive_files')
@Index(['linkId', 'itemId'], { unique: true })
export class ContractorDriveFile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  linkId: string;

  @Column()
  itemId: string;

  @Column({ type: 'text' })
  path: string;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'bigint', nullable: true })
  size: number | null;

  @Column({ type: 'text', nullable: true })
  webUrl: string | null;

  /** Etiqueta de contenido (cTag/eTag): si cambia, el archivo fue reemplazado */
  @Column({ type: 'varchar', nullable: true })
  contentTag: string | null;

  @Column({ type: TS, nullable: true })
  modifiedAt: Date | null;

  @Column({ type: 'varchar', nullable: true })
  modifiedBy: string | null;

  @Column({ type: 'varchar', default: 'sin_clasificar' })
  status: string;

  @Column({ type: 'varchar', nullable: true })
  folderId: string | null;

  @Column({ type: 'varchar', nullable: true })
  documentTypeId: string | null;

  @Column({ type: 'varchar', nullable: true })
  documentId: string | null;

  @Column({ type: 'varchar', nullable: true })
  versionId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}

export const CONTRACTOR_DRIVE_ENTITIES = [ContractorDriveLink, ContractorDriveFile];

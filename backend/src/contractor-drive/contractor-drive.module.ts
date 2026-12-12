import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CONTRACTOR_DRIVE_ENTITIES } from './contractor-drive.entities';
import { Document } from '../entities/document.entity';
import { DocumentVersion } from '../entities/document-version.entity';
import { Folder } from '../entities/folder.entity';
import { DocumentType } from '../entities/document-type.entity';
import { Project } from '../entities/project.entity';
import { Contractor } from '../entities/contractor.entity';
import { ContractorProject } from '../entities/contractor-project.entity';
import { CommonModule } from '../common/common.module';
import { OneDriveModule } from '../internal/onedrive.module';
import { InternalModule } from '../internal/internal.module';
import { ContractorDriveService } from './contractor-drive.service';
import { ContractorDriveController } from './contractor-drive.controller';

/** Control del contratista por los dos medios: aplicación y su carpeta de OneDrive. */
@Module({
  imports: [
    TypeOrmModule.forFeature([...CONTRACTOR_DRIVE_ENTITIES, Document, DocumentVersion, Folder, DocumentType, Project, Contractor, ContractorProject]),
    CommonModule,
    OneDriveModule,
    InternalModule,
  ],
  providers: [ContractorDriveService],
  controllers: [ContractorDriveController],
  exports: [ContractorDriveService],
})
export class ContractorDriveModule {}

import { Module } from '@nestjs/common';
import { SharePointModule } from '../sharepoint/sharepoint.module';
import { OneDriveService } from './onedrive.service';

/** Acceso a OneDrive/SharePoint (Microsoft Graph), compartido por los módulos que lo usan. */
@Module({
  imports: [SharePointModule],
  providers: [OneDriveService],
  exports: [OneDriveService],
})
export class OneDriveModule {}

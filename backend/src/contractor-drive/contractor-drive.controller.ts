import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles, RolesGuard } from '../auth/roles.guard';
import { ContractorDriveService } from './contractor-drive.service';

const EDITORS = ['admin', 'coordinador_sst'];

@Controller('contractor-drive')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class ContractorDriveController {
  constructor(private svc: ContractorDriveService) {}

  @Get('contractor/:contractorId')
  forContractor(@Param('contractorId') id: string, @Req() req: any) {
    return this.svc.forContractor(id, req.user);
  }

  @Put('contractor/:contractorId/project/:projectId')
  @Roles(...EDITORS)
  setLink(@Param('contractorId') c: string, @Param('projectId') p: string, @Body() body: any, @Req() req: any) {
    return this.svc.setLink(c, p, body, req.user);
  }

  @Delete('links/:id')
  @Roles(...EDITORS)
  remove(@Param('id') id: string, @Req() req: any) {
    return this.svc.removeLink(id, req.user);
  }

  @Post('links/:id/structure')
  @Roles(...EDITORS)
  structure(@Param('id') id: string, @Req() req: any) {
    return this.svc.createStructure(id, req.user);
  }

  @Post('links/:id/scan')
  @Roles(...EDITORS)
  scan(@Param('id') id: string, @Req() req: any) {
    return this.svc.scanLinkAs(id, req.user);
  }

  @Get('links/:id/files')
  files(@Param('id') id: string, @Query('status') status: string, @Req() req: any) {
    return this.svc.files(id, req.user, status);
  }

  @Get('links/:id/catalog')
  @Roles(...EDITORS)
  catalog(@Param('id') id: string) {
    return this.svc.catalog(id);
  }

  @Put('files/:id/classify')
  @Roles(...EDITORS)
  classify(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.svc.classify(id, body, req.user);
  }

  @Put('files/:id/ignore')
  @Roles(...EDITORS)
  ignore(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.svc.ignore(id, req.user, !!body?.undo);
  }
}

import { Controller, Get } from '@nestjs/common';

/**
 * Comprobación rápida (sin base de datos ni autenticación).
 * Sirve para un "ping" externo cada 10 minutos que mantenga despierto el
 * servidor del plan gratuito de Render (se duerme tras 15 min sin uso).
 */
@Controller('health')
export class HealthController {
  @Get()
  ok() {
    return { ok: true, at: new Date().toISOString() };
  }
}

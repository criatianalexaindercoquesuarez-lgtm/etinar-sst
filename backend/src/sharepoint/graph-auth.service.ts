import { Injectable, Logger } from '@nestjs/common';
import { ConfidentialClientApplication } from '@azure/msal-node';

/**
 * Obtiene tokens de acceso para Microsoft Graph usando el flujo de
 * credenciales de cliente (aplicación, sin usuario interactivo) — el
 * adecuado para un backend que sincroniza documentos de forma automática.
 *
 * Requiere que un administrador de Azure AD haya:
 *  1. Registrado una aplicación en Azure AD (App Registrations)
 *  2. Generado un Client Secret para esa aplicación
 *  3. Concedido permisos de aplicación "Sites.ReadWrite.All" (Graph API)
 *     y otorgado el consentimiento de administrador (admin consent)
 *
 * Variables de entorno requeridas (backend/.env):
 *   AZURE_TENANT_ID
 *   AZURE_CLIENT_ID
 *   AZURE_CLIENT_SECRET
 */
@Injectable()
export class GraphAuthService {
  private readonly logger = new Logger(GraphAuthService.name);
  private msalApp: ConfidentialClientApplication | null = null;
  readonly configured: boolean;
  /** Último error al pedir el token, con explicación en español (para diagnóstico). */
  lastError: string | null = null;

  constructor() {
    // Se limpian espacios, saltos de línea y comillas que suelen colarse al copiar/pegar.
    const clean = (v?: string) => (v || '').trim().replace(/^["']|["']$/g, '').trim() || undefined;
    const AZURE_TENANT_ID = clean(process.env.AZURE_TENANT_ID);
    const AZURE_CLIENT_ID = clean(process.env.AZURE_CLIENT_ID);
    const AZURE_CLIENT_SECRET = clean(process.env.AZURE_CLIENT_SECRET);
    const testMode = Boolean(process.env.GRAPH_TEST_TOKEN && process.env.NODE_ENV !== 'production');
    this.configured = testMode || Boolean(AZURE_TENANT_ID && AZURE_CLIENT_ID && AZURE_CLIENT_SECRET);

    if (this.configured && !testMode) {
      this.msalApp = new ConfidentialClientApplication({
        auth: {
          clientId: AZURE_CLIENT_ID!,
          authority: `https://login.microsoftonline.com/${AZURE_TENANT_ID}`,
          clientSecret: AZURE_CLIENT_SECRET!,
        },
      });
      this.logger.log('Azure AD configurado — la sincronización con SharePoint está activa.');
    } else {
      this.logger.warn(
        'Azure AD no configurado (AZURE_TENANT_ID/AZURE_CLIENT_ID/AZURE_CLIENT_SECRET). ' +
          'La sincronización con SharePoint quedará deshabilitada; los documentos ' +
          'seguirán guardándose localmente sin problema.',
      );
    }
  }

  /**
   * URL base de Microsoft Graph. Solo se cambia para pruebas automatizadas
   * contra un servidor simulado (GRAPH_BASE_URL); en producción se usa la oficial.
   */
  get baseUrl(): string {
    return (process.env.GRAPH_BASE_URL || 'https://graph.microsoft.com/v1.0').replace(/\/$/, '');
  }

  /** forceRefresh: pide un token nuevo (ej. tras conceder permisos en Azure, el token en caché no los incluye). */
  async getAccessToken(forceRefresh = false): Promise<string | null> {
    // Solo para pruebas locales con un Graph simulado. Se ignora en producción.
    if (process.env.GRAPH_TEST_TOKEN && process.env.NODE_ENV !== 'production') {
      return process.env.GRAPH_TEST_TOKEN;
    }
    if (!this.configured || !this.msalApp) return null;
    try {
      const result = await this.msalApp.acquireTokenByClientCredential({
        scopes: ['https://graph.microsoft.com/.default'],
        skipCache: forceRefresh,
      });
      this.lastError = null;
      return result?.accessToken ?? null;
    } catch (err) {
      this.lastError = GraphAuthService.explain(String((err as any)?.errorMessage || (err as any)?.message || err));
      this.logger.error(`Error obteniendo token de Azure AD: ${err}`);
      return null;
    }
  }

  /** Traduce los códigos de error de Microsoft (AADSTS…) a una causa concreta. */
  static explain(raw: string): string {
    const codes: [string, string][] = [
      ['AADSTS7000215', 'El secreto (AZURE_CLIENT_SECRET) no es válido. Probablemente se copió el "Id. del secreto" en lugar del "Valor", o el secreto fue eliminado/reemplazado en Azure.'],
      ['AADSTS7000222', 'El secreto (AZURE_CLIENT_SECRET) expiró. Crea uno nuevo en Azure y actualízalo en Render.'],
      ['AADSTS700016', 'No existe una aplicación con ese AZURE_CLIENT_ID en el tenant. Usa el "Id. de aplicación (cliente)", no el "Id. de objeto".'],
      ['AADSTS90002', 'El AZURE_TENANT_ID no existe. Usa el "Id. de directorio (inquilino)" de la aplicación.'],
      ['AADSTS900023', 'El AZURE_TENANT_ID tiene un formato inválido.'],
      ['AADSTS50034', 'La cuenta o el tenant no existe.'],
      ['AADSTS7000112', 'La aplicación está deshabilitada en Azure.'],
    ];
    const hit = codes.find(([c]) => raw.includes(c));
    return hit ? `${hit[1]} (${hit[0]})` : raw.slice(0, 400);
  }

  /**
   * Diagnóstico completo de la conexión: formato de las variables, obtención del
   * token y permisos de aplicación que Azure realmente concedió (claim "roles").
   */
  async diagnose() {
    const clean = (v?: string) => (v || '').trim().replace(/^["']|["']$/g, '').trim();
    const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const tenant = clean(process.env.AZURE_TENANT_ID);
    const client = clean(process.env.AZURE_CLIENT_ID);
    const secret = clean(process.env.AZURE_CLIENT_SECRET);
    const checks = {
      tenantId: !tenant ? 'falta' : guid.test(tenant) ? 'ok' : 'formato inválido (debe ser un GUID)',
      clientId: !client ? 'falta' : guid.test(client) ? 'ok' : 'formato inválido (debe ser un GUID)',
      clientSecret: !secret
        ? 'falta'
        : guid.test(secret)
          ? 'parece el "Id. del secreto" (un GUID). Debe ser el "Valor" del secreto'
          : 'ok',
      rawHadSpacesOrQuotes:
        (process.env.AZURE_CLIENT_SECRET || '') !== secret ||
        (process.env.AZURE_CLIENT_ID || '') !== client ||
        (process.env.AZURE_TENANT_ID || '') !== tenant,
    };
    const token = await this.getAccessToken(true);
    let roles: string[] = [];
    if (token) {
      try {
        roles = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).roles || [];
      } catch {
        /* token opaco */
      }
    }
    const needed = ['Sites.ReadWrite.All', 'Files.ReadWrite.All', 'Mail.Send'];
    return {
      checks,
      tokenOk: Boolean(token),
      error: token ? null : this.lastError || (this.configured ? 'No se obtuvo token' : 'Faltan variables de Azure'),
      grantedPermissions: roles,
      missingPermissions: token ? needed.filter((n) => !roles.includes(n) && !(n === 'Files.ReadWrite.All' && roles.includes('Sites.FullControl.All'))) : needed,
    };
  }
}

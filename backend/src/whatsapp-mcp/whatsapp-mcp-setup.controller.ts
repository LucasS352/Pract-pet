import { moduleAllows, writeAllowed } from './mcp-messages';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { HeartPrismaService } from '../prisma/heart-prisma.service';
import { safeEqual } from '../common/security/security';
import { EvolutionApiService } from './evolution-api.service';
import { McpToolsService } from './mcp-tools.service';
import { WhatsappAiService } from './whatsapp-ai.service';
import { normalizeWhatsappPhone, sanitizeInstanceName, sanitizeOwnerPhones } from './phone.util';
import type { McpToolScope, WhatsappAiCredentials, WhatsappAiSettings } from './whatsapp-mcp.types';

function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

@Controller('tenants/setup/whatsapp-ai')
export class WhatsappMcpSetupController {
  constructor(
    private readonly heartPrisma: HeartPrismaService,
    private readonly evolutionApi: EvolutionApiService,
    private readonly mcpTools: McpToolsService,
    private readonly whatsappAi: WhatsappAiService,
  ) {}

  private readonly logger = new Logger(WhatsappMcpSetupController.name);

  private assertSetupPin(req: any) {
    const pin = req?.headers?.['x-setup-pin'];
    if (!process.env.SETUP_PIN || !safeEqual(pin, process.env.SETUP_PIN)) {
      throw new UnauthorizedException('PIN do Sys-Init inválido.');
    }
  }

  private async checkInstance(
    tenantId: string,
    instanceName: string,
    db: Pick<HeartPrismaService, 'tenantIntegration'> = this.heartPrisma,
  ) {
    const conflict = await db.tenantIntegration.findFirst({
      where: {
        provider: 'whatsapp',
        tenantId: { not: tenantId },
        credentials: { path: '$.instanceName', equals: instanceName },
      },
      select: { id: true },
    });
    if (conflict) throw new BadRequestException('Esta instância já está vinculada a outra empresa.');
  }

  private async getTenantAndIntegration(
    tenantId: string,
    db: Pick<HeartPrismaService, 'tenant' | 'tenantIntegration'> = this.heartPrisma,
  ) {
    const [tenant, integration] = await Promise.all([
      db.tenant.findUnique({
        where: { id: tenantId },
        select: { id: true, name: true, nomeFantasia: true, databaseName: true, status: true, modulos: true },
      }),
      db.tenantIntegration.findUnique({
        where: { tenantId_provider: { tenantId, provider: 'whatsapp' } },
      }),
    ]);

    if (!tenant) {
      throw new NotFoundException('Empresa não encontrada.');
    }
    return { tenant, integration };
  }

  @Get('status')
  @Header('Cache-Control', 'no-store')
  getServerStatus(@Req() req: any) {
    this.assertSetupPin(req);
    return this.evolutionApi.getServerStatus();
  }

  @Get(':tenantId')
  @Header('Cache-Control', 'no-store')
  async getTenantConfig(@Req() req: any, @Param('tenantId') tenantId: string) {
    this.assertSetupPin(req);
    const { tenant, integration } = await this.getTenantAndIntegration(tenantId);
    const creds = (integration?.credentials || {}) as Partial<WhatsappAiCredentials>;
    const settings = (integration?.settings || {}) as Partial<WhatsappAiSettings>;

    let modulos: Record<string, any> = {};
    try {
      modulos = typeof tenant.modulos === 'string' ? JSON.parse(tenant.modulos) : (tenant.modulos as any) || {};
    } catch {
      modulos = {};
    }

    const allowOwnerWriteTools = settings.allowOwnerWriteTools === true;

    return {
      tenantId: tenant.id,
      tenantName: tenant.nomeFantasia || tenant.name,
      moduleEnabled: modulos.whatsappAi === true,
      integrationStatus: integration?.status ?? 'disconnected',
      instanceName: sanitizeInstanceName(creds.instanceName, tenant.databaseName),
      hasMcpToken: Boolean(creds.mcpTokenHash),
      mcpTokenPrefix: creds.mcpTokenPrefix ?? null,
      mcpTokenExpiresAt: creds.mcpTokenExpiresAt ?? null,
      mcpTokenRevokedAt: creds.mcpTokenRevokedAt ?? null,
      allowCommissionWrites: settings.allowCommissionWrites === true,
      allowPortalWrites: settings.allowPortalWrites === true,
      mcpTokenUpdatedAt: creds.mcpTokenUpdatedAt ?? null,
      ownerPhones: Array.isArray(settings.ownerPhones) ? settings.ownerPhones : [],
      allowCustomerCatalog: settings.allowCustomerCatalog === true,
      allowOwnerWriteTools,
      storePromptContext: settings.storePromptContext ?? '',
      toolsAvailable: this.mcpTools
        .getToolsForScope('owner', { includeWriteTools: true })
        .filter((t) => moduleAllows(t.name, modulos) && (!t.isWrite || writeAllowed(t.name, settings)))
        .map((t) => ({
          name: t.name,
          scope: t.scope,
          isWrite: Boolean(t.isWrite),
          description: t.description,
        })),
    };
  }

  @Put(':tenantId')
  @Header('Cache-Control', 'no-store')
  async saveTenantConfig(
    @Req() req: any,
    @Param('tenantId') tenantId: string,
    @Body()
    body: {
      instanceName?: string;
      ownerPhones?: string[] | string;
      allowCustomerCatalog?: boolean;
      allowOwnerWriteTools?: boolean;
      allowPortalWrites?: boolean;
      allowCommissionWrites?: boolean;
      storePromptContext?: string;
      active?: boolean;
    },
  ) {
    this.assertSetupPin(req);
    const result = await this.heartPrisma.$transaction(
      async (db) => {
        const { tenant, integration } = await this.getTenantAndIntegration(tenantId, db);
        const existingCreds = (integration?.credentials || {}) as Partial<WhatsappAiCredentials>;
        const existingSettings = (integration?.settings || {}) as Partial<WhatsappAiSettings>;

        const instanceName = sanitizeInstanceName(body.instanceName ?? existingCreds.instanceName, tenant.databaseName);
        const ownerPhones = sanitizeOwnerPhones(body.ownerPhones);
        const allowCustomerCatalog = body.allowCustomerCatalog === true;
        const allowOwnerWriteTools =
          body.allowOwnerWriteTools === undefined
            ? existingSettings.allowOwnerWriteTools === true
            : body.allowOwnerWriteTools === true;
        const storePromptContext =
          typeof body.storePromptContext === 'string' ? body.storePromptContext.trim().slice(0, 600) : '';
        const status =
          body.active === true ? 'active' : body.active === false ? 'paused' : integration?.status || 'active';

        const nextCreds: WhatsappAiCredentials = {
          ...existingCreds,
          instanceName,
        };
        const nextSettings: WhatsappAiSettings = {
          allowPortalWrites: body.allowPortalWrites === true,
          allowCommissionWrites: body.allowCommissionWrites === true,
          ownerPhones,
          allowCustomerCatalog,
          allowOwnerWriteTools,
          storePromptContext,
        };

        await this.checkInstance(tenantId, nextCreds.instanceName, db);
        await db.tenantIntegration.upsert({
          where: { tenantId_provider: { tenantId, provider: 'whatsapp' } },
          update: {
            status,
            credentials: nextCreds as any,
            settings: nextSettings as any,
          },
          create: {
            tenantId,
            provider: 'whatsapp',
            status,
            credentials: nextCreds as any,
            settings: nextSettings as any,
          },
        });

        return {
          saved: true,
          instanceName,
          status,
          ownerPhones,
          allowCustomerCatalog,
          allowOwnerWriteTools,
          storePromptContext,
        };
      },
      { isolationLevel: 'Serializable' },
    );
    this.logger.log(JSON.stringify({ tenantId, action: 'saveTenantConfig' }));
    return result;
  }

  @Post(':tenantId/mcp-token')
  @Header('Cache-Control', 'no-store')
  async generateMcpToken(@Req() req: any, @Param('tenantId') tenantId: string) {
    this.assertSetupPin(req);
    const result = await this.heartPrisma.$transaction(
      async (db) => {
        const { tenant, integration } = await this.getTenantAndIntegration(tenantId, db);
        const existingCreds = (integration?.credentials || {}) as Partial<WhatsappAiCredentials>;
        const existingSettings = (integration?.settings || {}) as Partial<WhatsappAiSettings>;

        const rawToken = `pract_mcp_${randomBytes(24).toString('hex')}`;
        const mcpTokenHash = hashToken(rawToken);
        const mcpTokenPrefix = `${rawToken.slice(0, 16)}...`;
        const mcpTokenExpiresAt = new Date(Date.now() + 90 * 86400000).toISOString();
        const mcpTokenUpdatedAt = new Date().toISOString();

        const nextCreds: WhatsappAiCredentials = {
          instanceName: sanitizeInstanceName(existingCreds.instanceName, tenant.databaseName),
          mcpTokenHash,
          mcpTokenPrefix,
          mcpTokenUpdatedAt,
          mcpTokenExpiresAt,
        };

        const nextSettings: WhatsappAiSettings = {
          ...existingSettings,
          ownerPhones: Array.isArray(existingSettings.ownerPhones) ? existingSettings.ownerPhones : [],
          allowCustomerCatalog: Boolean(existingSettings.allowCustomerCatalog),
          allowOwnerWriteTools: existingSettings.allowOwnerWriteTools === true,
          storePromptContext: existingSettings.storePromptContext ?? '',
        };

        await this.checkInstance(tenantId, nextCreds.instanceName, db);
        await db.tenantIntegration.upsert({
          where: { tenantId_provider: { tenantId, provider: 'whatsapp' } },
          update: {
            status: integration?.status || 'active',
            credentials: nextCreds as any,
            settings: nextSettings as any,
          },
          create: {
            tenantId,
            provider: 'whatsapp',
            status: 'active',
            credentials: nextCreds as any,
            settings: nextSettings as any,
          },
        });

        const publicUrl = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
        const mcpUrl = /^https:\/\//i.test(publicUrl) ? `${publicUrl}/api/mcp` : '/api/mcp';

        return {
          token: rawToken,
          mcpTokenPrefix,
          mcpTokenUpdatedAt,
          mcpTokenExpiresAt,
          mcpEndpoint: mcpUrl,
        };
      },
      { isolationLevel: 'Serializable' },
    );
    this.logger.log(JSON.stringify({ tenantId, action: 'generateMcpToken' }));
    return result;
  }

  @Post(':tenantId/mcp-token/revoke')
  @Header('Cache-Control', 'no-store')
  async revoke(@Req() req: any, @Param('tenantId') tenantId: string) {
    this.assertSetupPin(req);
    const result = await this.heartPrisma.$transaction(
      async (db) => {
        const { integration } = await this.getTenantAndIntegration(tenantId, db);
        if (!integration) throw new NotFoundException('Integração não encontrada.');
        const creds = { ...(integration.credentials as any) };
        delete creds.mcpTokenHash;
        delete creds.mcpTokenPrefix;
        delete creds.mcpTokenExpiresAt;
        creds.mcpTokenRevokedAt = new Date().toISOString();
        await db.tenantIntegration.update({ where: { id: integration.id }, data: { credentials: creds } });
        return { revoked: true };
      },
      { isolationLevel: 'Serializable' },
    );
    this.logger.log(JSON.stringify({ tenantId, action: 'revoke' }));
    return result;
  }

  @Post(':tenantId/evolution/connect')
  @Header('Cache-Control', 'no-store')
  async connectEvolution(
    @Req() req: any,
    @Param('tenantId') tenantId: string,
    @Body() body?: { instanceName?: string; webhookUrl?: string },
  ) {
    this.assertSetupPin(req);
    const { tenant, integration } = await this.getTenantAndIntegration(tenantId);
    const existingCreds = (integration?.credentials || {}) as Partial<WhatsappAiCredentials>;
    const instanceName = sanitizeInstanceName(body?.instanceName ?? existingCreds.instanceName, tenant.databaseName);
    if (existingCreds.instanceName !== instanceName)
      throw new BadRequestException('Salve a instância antes de conectar.');
    await this.checkInstance(tenantId, instanceName);

    const serverStatus = this.evolutionApi.getServerStatus();
    let webhookUrl: string | null = serverStatus.suggestedWebhookUrl;
    if (typeof body?.webhookUrl === 'string' && /^https?:\/\//i.test(body.webhookUrl.trim())) {
      webhookUrl = body.webhookUrl.trim();
    }

    const result = await this.evolutionApi.connectOrCreateInstance(instanceName, webhookUrl);
    return {
      ...result,
      webhookConfigured: Boolean(webhookUrl),
      webhookUrl,
    };
  }

  @Get(':tenantId/evolution/status')
  @Header('Cache-Control', 'no-store')
  async getEvolutionStatus(@Req() req: any, @Param('tenantId') tenantId: string) {
    this.assertSetupPin(req);
    const { tenant, integration } = await this.getTenantAndIntegration(tenantId);
    const existingCreds = (integration?.credentials || {}) as Partial<WhatsappAiCredentials>;
    const instanceName = sanitizeInstanceName(existingCreds.instanceName, tenant.databaseName);
    if (existingCreds.instanceName !== instanceName)
      throw new BadRequestException('Salve a instância antes de conectar.');
    await this.checkInstance(tenantId, instanceName);
    return this.evolutionApi.getConnectionState(instanceName);
  }

  @Post(':tenantId/evolution/disconnect')
  @Header('Cache-Control', 'no-store')
  async disconnectEvolution(@Req() req: any, @Param('tenantId') tenantId: string) {
    this.assertSetupPin(req);
    const { tenant, integration } = await this.getTenantAndIntegration(tenantId);
    const existingCreds = (integration?.credentials || {}) as Partial<WhatsappAiCredentials>;
    const instanceName = sanitizeInstanceName(existingCreds.instanceName, tenant.databaseName);
    if (existingCreds.instanceName !== instanceName)
      throw new BadRequestException('Salve a instância antes de conectar.');
    await this.checkInstance(tenantId, instanceName);
    return this.evolutionApi.disconnectInstance(instanceName);
  }

  @Post(':tenantId/evolution/test-message')
  @Header('Cache-Control', 'no-store')
  async sendTestMessage(
    @Req() req: any,
    @Param('tenantId') tenantId: string,
    @Body() body: { phone?: string; message?: string },
  ) {
    this.assertSetupPin(req);
    const { tenant, integration } = await this.getTenantAndIntegration(tenantId);
    const existingCreds = (integration?.credentials || {}) as Partial<WhatsappAiCredentials>;
    const existingSettings = (integration?.settings || {}) as Partial<WhatsappAiSettings>;
    const instanceName = sanitizeInstanceName(existingCreds.instanceName, tenant.databaseName);
    if (existingCreds.instanceName !== instanceName)
      throw new BadRequestException('Salve a instância antes de conectar.');
    await this.checkInstance(tenantId, instanceName);

    const rawPhone = body?.phone || existingSettings.ownerPhones?.[0];
    const phone = normalizeWhatsappPhone(rawPhone);
    if (phone.length < 10) {
      throw new BadRequestException('Informe um telefone válido ou cadastre ao menos um telefone autorizado.');
    }

    const text =
      body?.message?.trim() ||
      `✅ Teste do Assistente Pract Pet (${tenant.nomeFantasia || tenant.name}). Comunicação funcionando!`;

    await this.evolutionApi.sendText(instanceName, phone, text);
    return { sent: true, to: phone, instanceName };
  }

  @Post(':tenantId/test-query')
  @Header('Cache-Control', 'no-store')
  async testQuery(
    @Req() req: any,
    @Param('tenantId') tenantId: string,
    @Body() body: { question: string; scope?: McpToolScope },
  ) {
    this.assertSetupPin(req);
    const { integration } = await this.getTenantAndIntegration(tenantId);
    const settings = (integration?.settings || {}) as Partial<WhatsappAiSettings>;
    const scope: McpToolScope = body?.scope === 'public_catalog' ? 'public_catalog' : 'owner';

    return this.whatsappAi.askStoreAssistant({
      tenantId,
      senderKey: 'sys-init-preview',
      scope,
      question: body?.question || '',
      storeContext: settings.storePromptContext,
      allowDisabledModule: false,
      allowWriteTools: false,
    });
  }
}

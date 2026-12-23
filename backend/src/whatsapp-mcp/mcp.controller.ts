import { HttpException, Logger } from '@nestjs/common';
import { conversation, ConsultationError, sanitized, moduleAllows, writeAllowed, unavailable } from './mcp-messages';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Post,
  Req,
  Res,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import type { Response } from 'express';
import { HeartPrismaService } from '../prisma/heart-prisma.service';
import { safeEqual } from '../common/security/security';
import { McpToolsService } from './mcp-tools.service';
import type { McpJsonRpcRequest, McpJsonRpcResponse, WhatsappAiCredentials } from './whatsapp-mcp.types';

function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function parseModulos(raw: unknown): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? (raw as Record<string, any>) : {};
}

@Controller('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);
  private readonly confirmations = new Map<string, { fingerprint: string; until: number }>();
  private readonly usage = new Map<string, { until: number; count: number }>();

  private async beforeDeadline<T>(work: Promise<T>, started: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new HttpException(unavailable, 504)),
            Math.max(0, started + 40000 - Date.now()),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private checkUsage(hash: string) {
    const now = Date.now();
    for (const [key, value] of this.usage) if (value.until <= now) this.usage.delete(key);
    const bucket = this.usage.get(hash) ?? { until: now + 60000, count: 0 };
    this.usage.set(hash, bucket);
    if (++bucket.count > 60) {
      throw new HttpException('Muitas consultas seguidas. Aguarde um minuto e tente novamente.', 429);
    }
  }

  constructor(
    private readonly heartPrisma: HeartPrismaService,
    private readonly mcpTools: McpToolsService,
  ) {}

  private async authenticateBearer(authHeader: string | undefined) {
    if (process.env.MCP_SERVER_ENABLED === 'false') {
      throw new ForbiddenException('As consultas estão desativadas.');
    }

    const match = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
    const rawToken = match?.[1]?.trim() || '';
    if (!rawToken || rawToken.length < 24) {
      throw new UnauthorizedException('Não foi possível confirmar o acesso à loja.');
    }

    const tokenHash = hashToken(rawToken);
    const integrations = await this.heartPrisma.tenantIntegration.findMany({
      where: { provider: 'whatsapp', status: 'active', credentials: { path: '$.mcpTokenHash', equals: tokenHash } },
      include: {
        tenant: {
          select: { id: true, name: true, nomeFantasia: true, status: true, modulos: true },
        },
      },
    });

    const matches = integrations.filter((item) => {
      const creds = (item.credentials || {}) as Partial<WhatsappAiCredentials>;
      return typeof creds.mcpTokenHash === 'string' && safeEqual(creds.mcpTokenHash, tokenHash);
    });

    const found = matches.length === 1 ? matches[0] : null;
    if (!found || !found.tenant) {
      throw new UnauthorizedException('Não foi possível confirmar o acesso à loja.');
    }
    if (found.tenant.status !== 'active') {
      throw new ForbiddenException('Empresa inativa ou suspensa.');
    }

    const modulos = parseModulos(found.tenant.modulos);
    if (modulos.whatsappAi !== true) {
      throw new ForbiddenException('As consultas estão desativadas para esta loja.');
    }

    const creds = found.credentials as unknown as WhatsappAiCredentials;
    if (creds.mcpTokenRevokedAt || !(Date.parse(creds.mcpTokenExpiresAt || '') > Date.now())) {
      throw new UnauthorizedException('O acesso expirou. Peça ao responsável pela loja para renová-lo.');
    }
    this.checkUsage(tokenHash);
    return {
      tokenHash,
      modulos,
      settings: found.settings || {},
      tenantId: found.tenant.id,
      store: found.tenant.nomeFantasia || found.tenant.name,
    };
  }

  @Get()
  handleGet() {
    throw new MethodNotAllowedException('Use POST /api/mcp com JSON-RPC 2.0 e Authorization: Bearer <token>.');
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  async handleRpc(
    @Req() req: any,
    @Res({ passthrough: true }) res: Response,
    @Body() body: McpJsonRpcRequest,
  ): Promise<McpJsonRpcResponse | undefined> {
    const started = Date.now();
    if ((process.env.NODE_ENV === 'production' || process.env.MCP_REQUIRE_HTTPS === 'true') && !req.secure)
      throw new ForbiddenException('Conexão segura necessária.');
    const origin = req.headers?.origin;
    if (
      origin &&
      ![process.env.PUBLIC_APP_URL, ...(process.env.CORS_ORIGINS || '').split(',')].some(
        (url) => url?.trim().replace(/\/$/, '') === origin,
      )
    )
      throw new ForbiddenException();
    const auth = await this.beforeDeadline(this.authenticateBearer(req.headers?.authorization), started).catch(
      (error) => {
        this.logger.warn(
          JSON.stringify({ action: 'authenticate', status: error instanceof HttpException ? error.getStatus() : 503 }),
        );
        if (error instanceof HttpException) throw error;
        throw new HttpException(unavailable, 503);
      },
    );
    const id = typeof body?.id === 'string' || typeof body?.id === 'number' ? body.id : null;
    const method = body?.method;

    if (
      body?.jsonrpc !== '2.0' ||
      typeof method !== 'string' ||
      (typeof id !== 'string' &&
        typeof id !== 'number' &&
        !(body.id === undefined && method.startsWith('notifications/'))) ||
      (body.params !== undefined && (!body.params || typeof body.params !== 'object' || Array.isArray(body.params)))
    ) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Não entendi o pedido. Tente perguntar de outra forma.' },
      };
    }

    const protocol = req.headers?.['mcp-protocol-version'];
    if (protocol && !['2024-11-05', '2025-03-26'].includes(protocol)) {
      res.status(HttpStatus.BAD_REQUEST);
      return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Versão não suportada.' } };
    }
    if (method.startsWith('notifications/') && id !== null) {
      return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Notificação inválida.' } };
    }
    if (id === null) {
      res.status(HttpStatus.ACCEPTED);
      return undefined;
    }
    const available = () =>
      this.mcpTools
        .getToolsForScope('owner', { includeWriteTools: true })
        .filter((t) => moduleAllows(t.name, auth.modulos) && (!t.isWrite || writeAllowed(t.name, auth.settings)));
    let action = 'unknown';
    let ok = false;
    let pending = false;
    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion:
              !body.params?.protocolVersion || body.params.protocolVersion === '2024-11-05'
                ? '2024-11-05'
                : '2025-03-26',
            instructions: conversation + ' Loja atual — ' + auth.store,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: {
              name: 'pract-pet-mcp',
              version: '1.0.0',
            },
          },
        };
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        const tools = available().map((t) => ({
          name: t.name,
          description: t.description + ' Responda em frases simples, sem tabelas nem detalhes técnicos.',
          annotations: { readOnlyHint: !t.isWrite, destructiveHint: !!t.isWrite },
          inputSchema: {
            ...t.inputSchema,
            additionalProperties: false,
            properties: {
              ...t.inputSchema.properties,
              ...(t.isWrite
                ? {
                    confirmation: {
                      type: 'string',
                      description:
                        'Somente após confirmação explícita do usuário, repita com o código recebido na primeira chamada.',
                    },
                  }
                : {}),
            },
          },
        }));
        return { jsonrpc: '2.0', id, result: { tools } };
      }

      if (method === 'tools/call') {
        const toolName = String(body?.params?.name || '').trim();
        const args = (body?.params?.arguments === undefined ? {} : body.params.arguments) as Record<string, any>;
        if (!toolName) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Informe o que deseja consultar.' },
          };
        }

        const tool = available().find((t) => t.name === toolName);
        if (!tool || !args || typeof args !== 'object' || Array.isArray(args)) {
          throw new ConsultationError('Essa consulta ainda não está disponível.');
        }
        action = toolName;
        const { confirmation, ...input } = args;
        if (tool.isWrite) {
          const now = Date.now();
          for (const [key, val] of this.confirmations) if (val.until <= now) this.confirmations.delete(key);
          const fingerprint = hashToken(
            JSON.stringify([
              auth.tokenHash,
              auth.tenantId,
              action,
              Object.entries(input).sort(([a], [b]) => a.localeCompare(b)),
            ]),
          );
          if (!confirmation) {
            pending = true;
            const code = randomUUID();
            this.confirmations.set(code, { fingerprint, until: now + 300000 });
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      store: auth.store,
                      confirmation: code,
                      message:
                        'Nada foi alterado. Resuma o pedido e aguarde confirmação explícita do cliente em até cinco minutos.',
                    }),
                  },
                ],
              },
            };
          }
          if (this.confirmations.get(confirmation)?.fingerprint !== fingerprint)
            throw new ConsultationError(
              'Confirmação inválida, expirada ou já utilizada. Confira a situação antes de tentar novamente.',
            );
          this.confirmations.delete(confirmation);
        }
        const data = await this.beforeDeadline(
          this.mcpTools.executeTool({
            tenantId: auth.tenantId,
            scope: 'owner',
            toolName,
            args: input,
            allowWriteTools: !!tool.isWrite,
          }),
          started,
        );

        const text = JSON.stringify(
          sanitized({ ...(Array.isArray(data) ? { items: data } : data), store: auth.store }),
        );
        ok = true;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text,
              },
            ],
            isError: false,
          },
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'Essa consulta ainda não está disponível.' },
      };
    } catch (err: any) {
      return {
        jsonrpc: '2.0',
        id,
        result:
          method === 'tools/call'
            ? {
                content: [
                  {
                    type: 'text',
                    text:
                      err instanceof ConsultationError
                        ? err.message
                        : action !== 'unknown' && available().some((t) => t.name === action && t.isWrite)
                          ? 'Não consegui confirmar a alteração. Verifique a situação antes de repetir.'
                          : unavailable,
                  },
                ],
                isError: true,
              }
            : undefined,
        ...(method !== 'tools/call' ? { error: { code: -32000, message: unavailable } } : {}),
      };
    } finally {
      if (method === 'tools/call') {
        this.logger.log(
          JSON.stringify({ tenantId: auth.tenantId, action, ok, pending, durationMs: Date.now() - started }),
        );
      }
    }
  }
}

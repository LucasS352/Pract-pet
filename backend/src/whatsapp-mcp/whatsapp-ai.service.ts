import { customerAnswer, sanitized, unavailable } from './mcp-messages';
import { BadRequestException, Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { GoogleGenAI, type Content } from '@google/genai';
import { HeartPrismaService } from '../prisma/heart-prisma.service';
import { safeEqual } from '../common/security/security';
import { EvolutionApiService } from './evolution-api.service';
import { McpToolsService } from './mcp-tools.service';
import { normalizeWhatsappPhone, parseWhatsappJid, whatsappPhonesMatch } from './phone.util';
import type { EvolutionWebhookPayload, McpToolScope, WhatsappAiCredentials, WhatsappAiSettings } from './whatsapp-mcp.types';

interface ConversationSession {
  updatedAt: number;
  turns: Array<{ role: 'user' | 'model'; text: string }>;
}

const SESSION_TTL_MS = 15 * 60_000;
const MAX_SESSIONS = 250;
const DEDUP_TTL_MS = 5 * 60_000;
const MAX_DEDUP = 1_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_MSGS = 12;

function brtNowLabel(): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(new Date());
}

function brtTodayIso(): string {
  return new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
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

@Injectable()
export class WhatsappAiService {
  private readonly logger = new Logger(WhatsappAiService.name);
  private readonly sessions = new Map<string, ConversationSession>();
  private readonly seenMessageIds = new Map<string, number>();
  private readonly senderRates = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly heartPrisma: HeartPrismaService,
    private readonly mcpTools: McpToolsService,
    private readonly evolutionApi: EvolutionApiService,
  ) {}

  private getGeminiModel(): string {
    return (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
  }

  private buildSystemPrompt(params: {
    scope: McpToolScope;
    storeName: string;
    storeAddress?: string;
    storeContext?: string;
    allowWriteTools?: boolean;
  }): string {
    const { scope, storeName, storeAddress, storeContext, allowWriteTools } = params;
    const todayIso = brtTodayIso();
    const nowLabel = brtNowLabel();

    if (scope === 'owner') {
      return [
        `Você é o Assistente Gerencial IA (Muse/MCP) do sistema Pract Pet da loja "${storeName}".`,
        `Data/hora atual (UTC-03:00 São Paulo): ${nowLabel} (hoje = ${todayIso}).`,
        allowWriteTools !== false
          ? 'Você possui acesso gerencial completo autorizado para o dono: consultas de agenda (distinguindo claramente PACOTE vs AVULSO), histórico de tutores/pets/vacinas/etapas, criação/edição de agendamentos, bloqueio de férias/agendamento online, relatórios/regras/ajustes de comissões e relatórios financeiros/estoque/caixa.'
          : 'Seu acesso está configurado em modo SOMENTE CONSULTA para o dono/gerente.',
        'Regras obrigatórias:',
        '1. Use SEMPRE as ferramentas disponíveis para buscar ou alterar dados reais no sistema antes de responder. NUNCA invente nomes, horários, saldos de pacotes ou valores.',
        '2. Ao listar a agenda, deixe sempre explícito quem é PACOTE (com saldo restante) vs AVULSO, horário BRT, pet, tutor, serviço, status e Táxi Dog.',
        '3. Antes de criar um agendamento ou alterar uma comissão, confira os IDs e detalhes reais com as ferramentas de consulta; em caso de ambiguidade (ex.: dois pets com mesmo nome), confirme os dados antes.',
        '4. Converta referências relativas ("hoje", "amanhã", "essa semana") para AAAA-MM-DD usando hoje = ' + todayIso + '.',
        '5. Formate valores em R$ (ex: R$ 1.234,56) e responda de forma organizada e objetiva.',
        storeContext ? `Contexto adicional configurado para esta loja: ${storeContext}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }

    return [
      `Você é o atendente virtual da loja "${storeName}".`,
      storeAddress ? `Endereço da loja: ${storeAddress}.` : '',
      'Regras obrigatórias:',
      '1. Você pode responder APENAS sobre produtos disponíveis e serviços/preços usando a ferramenta pdv_public_catalog_lookup.',
      '2. NUNCA informe ou deduza custos, lucros, margens, comissões, histórico de terceiros, agenda interna ou dados financeiros.',
      '3. Para confirmar horários personalizados ou dúvidas específicas, oriente aguardar o atendimento da loja ou usar o link oficial de agendamento online quando disponível.',
      '4. Seja breve, educado e responda em português do Brasil.',
      storeContext ? `Informações extras da loja: ${storeContext}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private getSessionHistory(sessionKey: string): Content[] {
    const now = Date.now();
    const session = this.sessions.get(sessionKey);
    if (!session || now - session.updatedAt > SESSION_TTL_MS) {
      this.sessions.delete(sessionKey);
      return [];
    }
    return session.turns.map(t => ({
      role: t.role,
      parts: [{ text: t.text }],
    }));
  }

  private appendSessionHistory(sessionKey: string, userText: string, modelText: string) {
    const now = Date.now();
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) this.sessions.delete(oldestKey);
    }
    const current = this.sessions.get(sessionKey);
    const turns = current && now - current.updatedAt <= SESSION_TTL_MS ? [...current.turns] : [];
    turns.push({ role: 'user', text: userText }, { role: 'model', text: modelText });
    this.sessions.set(sessionKey, {
      updatedAt: now,
      turns: turns.slice(-10),
    });
  }

  async askStoreAssistant(params: {
    tenantId: string;
    senderKey: string;
    scope: McpToolScope;
    question: string;
    storeContext?: string;
    allowDisabledModule?: boolean;
    allowWriteTools?: boolean;
  }): Promise<{ answer: string; toolsUsed: string[]; scope: McpToolScope }> {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'GEMINI_API_KEY não configurada no servidor. Defina a chave no .env para usar a IA.',
      );
    }

    const cleanQuestion = String(params.question || '').trim();
    if (!cleanQuestion) {
      throw new BadRequestException('Informe uma pergunta para consultar.');
    }

    const tenant = await this.mcpTools.resolveActiveTenant(params.tenantId, {
      allowDisabledModule: params.allowDisabledModule,
    });

    const addressParts = [
      tenant.logradouro,
      tenant.numero,
      tenant.bairro,
      tenant.municipio && tenant.uf ? `${tenant.municipio}-${tenant.uf}` : tenant.municipio,
    ].filter(Boolean);

    const includeWrite = false;
    const systemInstruction = this.buildSystemPrompt({
      scope: params.scope,
      storeName: tenant.displayName,
      storeAddress: addressParts.join(', '),
      storeContext: params.storeContext,
      allowWriteTools: includeWrite,
    });

    const declarations = this.mcpTools.toGeminiFunctionDeclarations(params.scope, {
      includeWriteTools: includeWrite, modules: tenant.modulos,
    });
    const sessionKey = `${tenant.id}:${params.scope}:${params.senderKey}`;
    const contents: Content[] = [
      ...this.getSessionHistory(sessionKey),
      { role: 'user', parts: [{ text: cleanQuestion }] },
    ];

    const ai = new GoogleGenAI({ apiKey });
    const model = this.getGeminiModel();
    const toolsUsed: string[] = [];

    let finalAnswer = '';
    for (let step = 0; step < 6; step++) {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction,
          temperature: 0.2,
          tools: [{ functionDeclarations: declarations }],
        },
      });

      const functionCalls = response.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        finalAnswer = (response.text || '').trim();
        break;
      }

      const modelContent = response.candidates?.[0]?.content ?? {
        role: 'model' as const,
        parts: functionCalls.map(fc => ({ functionCall: fc })),
      };
      contents.push(modelContent);

      const responseParts: any[] = [];
      for (const fc of functionCalls) {
        const toolName = fc.name || '';
        toolsUsed.push(toolName);
        try {
          const toolResult = await this.mcpTools.executeTool({
            tenantId: tenant.id,
            scope: params.scope,
            toolName,
            args: (fc.args as Record<string, any>) ?? {},
            allowDisabledModule: params.allowDisabledModule,
            allowWriteTools: includeWrite,
          });
          responseParts.push({
            functionResponse: {
              ...(fc.id ? { id: fc.id } : {}),
              name: toolName,
              response: { output: sanitized(toolResult) },
            },
          });
        } catch (err: any) {
          responseParts.push({
            functionResponse: {
              ...(fc.id ? { id: fc.id } : {}),
              name: toolName,
              response: { error: unavailable },
            },
          });
        }
      }

      contents.push({ role: 'user', parts: responseParts });
    }

    if (!finalAnswer) {
      finalAnswer = 'Não consegui concluir a consulta com os dados no momento. Tente reformular a pergunta.';
    }

    const trimmedAnswer = customerAnswer(finalAnswer.slice(0, 3500));
    this.appendSessionHistory(sessionKey, cleanQuestion, trimmedAnswer);

    return {
      answer: trimmedAnswer,
      toolsUsed,
      scope: params.scope,
    };
  }

  private extractTextFromWebhook(payload: EvolutionWebhookPayload): { text: string; isNonTextMedia: boolean } {
    const rawMsg = payload.data?.message;
    const msg =
      rawMsg?.ephemeralMessage?.message ||
      rawMsg?.viewOnceMessage?.message ||
      rawMsg;

    const text =
      msg?.conversation ||
      msg?.extendedTextMessage?.text ||
      msg?.imageMessage?.caption ||
      msg?.videoMessage?.caption ||
      msg?.documentMessage?.caption ||
      '';

    const trimmed = String(text || '').trim();
    const isNonTextMedia = !trimmed && Boolean(msg && (msg.audioMessage || msg.imageMessage || msg.videoMessage || msg.documentMessage));
    return { text: trimmed, isNonTextMedia };
  }

  private markAndCheckDuplicate(messageId: string): boolean {
    const now = Date.now();
    for (const [id, ts] of this.seenMessageIds.entries()) {
      if (now - ts > DEDUP_TTL_MS) this.seenMessageIds.delete(id);
    }
    if (this.seenMessageIds.has(messageId)) return true;
    if (this.seenMessageIds.size >= MAX_DEDUP) {
      const oldest = this.seenMessageIds.keys().next().value;
      if (oldest) this.seenMessageIds.delete(oldest);
    }
    this.seenMessageIds.set(messageId, now);
    return false;
  }

  private isRateLimited(senderKey: string): boolean {
    const now = Date.now();
    const entry = this.senderRates.get(senderKey);
    if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
      this.senderRates.set(senderKey, { windowStart: now, count: 1 });
      return false;
    }
    entry.count++;
    return entry.count > RATE_LIMIT_MAX_MSGS;
  }

  async handleEvolutionWebhook(payload: EvolutionWebhookPayload, providedSecret: string | undefined) {
    if (process.env.WHATSAPP_AI_ENABLED === 'false') {
      return { status: 'ignored', reason: 'disabled' };
    }

    const expectedSecret = (process.env.EVOLUTION_WEBHOOK_SECRET || '').trim();
    if (!expectedSecret || !safeEqual(providedSecret || payload?.apikey, expectedSecret)) {
      throw new UnauthorizedException('Segredo de webhook Evolution inválido.');
    }

    const event = String(payload?.event || '').toLowerCase();
    if (event && event !== 'messages.upsert' && event !== 'messages_upsert') {
      return { status: 'ignored', reason: 'unsupported_event' };
    }

    const key = payload?.data?.key;
    if (!key || key.fromMe) {
      return { status: 'ignored', reason: 'from_me_or_missing_key' };
    }

    const rawJid = key.remoteJid || '';
    const parsedJid = parseWhatsappJid(rawJid);
    if (parsedJid.isGroup || parsedJid.isBroadcast || key.participant) {
      return { status: 'ignored', reason: 'group_or_broadcast' };
    }

    if (parsedJid.isLid && !key.remoteJidAlt) return { status: 'ignored', reason: 'invalid_sender' };
    const senderDigits = parsedJid.isLid && key.remoteJidAlt
      ? parseWhatsappJid(key.remoteJidAlt).digits
      : parsedJid.digits;

    const normalizedSender = normalizeWhatsappPhone(senderDigits);
    if (normalizedSender.length < 10) {
      return { status: 'ignored', reason: 'invalid_sender' };
    }

    const instanceName = String(payload?.instance || '').trim();
    if (!instanceName) {
      return { status: 'ignored', reason: 'missing_instance' };
    }

    const msgId = key.id ? `${instanceName}:${key.id}` : '';
    if (msgId && this.markAndCheckDuplicate(msgId)) {
      return { status: 'ignored', reason: 'duplicate' };
    }

    const integrations = await this.heartPrisma.tenantIntegration.findMany({
      where: { provider: 'whatsapp', credentials: { path: '$.instanceName', equals: instanceName } },
      include: {
        tenant: {
          select: { id: true, status: true, modulos: true, name: true },
        },
      },
    });

    const matches = integrations.filter(item => {
      const creds = (item.credentials || {}) as Partial<WhatsappAiCredentials>;
      return creds.instanceName === instanceName;
    });

    const match = matches.length === 1 ? matches[0] : null;
    if (!match || match.status !== 'active' || !match.tenant || match.tenant.status !== 'active') {
      return { status: 'ignored', reason: 'instance_not_found' };
    }

    const modulos = parseModulos(match.tenant.modulos);
    if (modulos.whatsappAi !== true) {
      return { status: 'ignored', reason: 'module_disabled' };
    }

    const settings = (match.settings || {}) as Partial<WhatsappAiSettings>;
    const ownerPhones = Array.isArray(settings.ownerPhones) ? settings.ownerPhones : [];
    const isOwner = ownerPhones.some(p => whatsappPhonesMatch(p, normalizedSender));
    const scope: McpToolScope | null = isOwner
      ? 'owner'
      : settings.allowCustomerCatalog === true
        ? 'public_catalog'
        : null;

    if (!scope) {
      return { status: 'ignored', reason: 'unauthorized_sender' };
    }

    if (this.isRateLimited(`${match.tenant.id}:${normalizedSender}`)) {
      return { status: 'ignored', reason: 'rate_limited' };
    }

    const { text, isNonTextMedia } = this.extractTextFromWebhook(payload);
    if (!text && !isNonTextMedia) {
      return { status: 'ignored', reason: 'empty_message' };
    }

    const replyTarget = parsedJid.isLid && !key.remoteJidAlt ? rawJid : normalizedSender;

    void this.processAndReply({
      tenantId: match.tenant.id,
      instanceName,
      replyTarget,
      senderKey: normalizedSender,
      scope,
      text,
      isNonTextMedia,
      storeContext: settings.storePromptContext,
      allowWriteTools: false,
    });

    return { status: 'accepted', scope };
  }

  private async processAndReply(params: {
    tenantId: string;
    instanceName: string;
    replyTarget: string;
    senderKey: string;
    scope: McpToolScope;
    text: string;
    isNonTextMedia: boolean;
    storeContext?: string;
    allowWriteTools?: boolean;
  }) {
    try {
      if (params.isNonTextMedia && !params.text) {
        await this.evolutionApi.sendText(
          params.instanceName,
          params.replyTarget,
          'Por enquanto consigo responder apenas mensagens de texto. Me envie sua dúvida por escrito!',
        );
        return;
      }

      const result = await this.askStoreAssistant({
        tenantId: params.tenantId,
        senderKey: params.senderKey,
        scope: params.scope,
        question: params.text,
        storeContext: params.storeContext,
        allowWriteTools: params.allowWriteTools,
      });

      await this.evolutionApi.sendText(params.instanceName, params.replyTarget, result.answer);
    } catch (err: any) {
      this.logger.error(
        `Erro ao responder WhatsApp (tenant=${params.tenantId}, instance=${params.instanceName})`,
      );
      if (params.scope === 'owner') {
        await this.evolutionApi
          .sendText(
            params.instanceName,
            params.replyTarget,
            'Desculpe, não consegui processar sua consulta agora. Tente novamente em instantes.',
          )
          .catch(() => {});
      }
    }
  }
}

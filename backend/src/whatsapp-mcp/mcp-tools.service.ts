import { ConsultationError, moduleAllows } from './mcp-messages';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Type, type FunctionDeclaration, type Schema } from '@google/genai';
import { HeartPrismaService } from '../prisma/heart-prisma.service';
import { TenantConnectionManager } from '../prisma/tenant-prisma.service';
import { TenantContextService } from '../prisma/tenant-context.service';
import { ReportsService } from '../reports/reports.service';
import { ProductsService } from '../products/products.service';
import { PayablesService } from '../payables/payables.service';
import { CashRegistersService } from '../cash-registers/cash-registers.service';
import { PetshopService } from '../petshop/petshop.service';
import { PetshopPackagesService } from '../petshop/petshop-packages.service';
import { PetshopCommissionsService } from '../petshop/petshop-commissions.service';
import { parseAppointmentTransport } from '../petshop/petshop-transport';
import type { McpToolDefinition, McpToolPropertySchema, McpToolScope } from './whatsapp-mcp.types';

const BRT_OFFSET_MS = 3 * 3_600_000;

const STAGE_STATUS_PT: Record<string, string> = {
  requested: 'Solicitado (Portal / Aguardando confirmação)',
  scheduled: 'Agendado',
  confirmed: 'Confirmado',
  checked_in: 'Recebido (Check-in)',
  bathing: 'Em banho',
  grooming: 'Em tosa',
  finishing: 'Em finalização',
  ready: 'Pronto para buscar/entregar',
  delivered: 'Concluído / Entregue',
  cancelled: 'Cancelado',
  no_show: 'Faltou (No-show)',
};

function brtDateDaysAgo(daysAgo = 0): string {
  return new Date(Date.now() - BRT_OFFSET_MS - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

function formatBrtDateTime(dateInput: Date | string | null | undefined): string | null {
  if (!dateInput) return null;
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  const datePart = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
  const timePart = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
  return `${datePart} ${timePart}`;
}

function formatBrtTime(dateInput: Date | string | null | undefined): string | null {
  if (!dateInput) return null;
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

function normalizeLookup(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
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

function parseStringList(input: unknown): string[] {
  if (Array.isArray(input)) {
    return input.map((v) => String(v || '').trim()).filter(Boolean);
  }
  if (typeof input === 'string') {
    return input
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function resolveBrtDateRange(date?: string, from?: string, to?: string) {
  const today = brtDateDaysAgo(0);
  const cleanDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim()) ? date.trim() : null;
  const cleanFrom = typeof from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(from.trim()) ? from.trim() : null;
  const cleanTo = typeof to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(to.trim()) ? to.trim() : null;

  const startKey = cleanFrom || cleanDate || today;
  const endKey = cleanTo || cleanDate || startKey;
  return {
    startKey,
    endKey,
    fromIso: new Date(`${startKey}T00:00:00-03:00`).toISOString(),
    toIso: new Date(`${endKey}T23:59:59.999-03:00`).toISOString(),
  };
}

function checkDate(value: string) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new ConsultationError('Informe uma data válida.');
}

function resolveStartsAtIso(startsAt?: string, date?: string, time?: string) {
  if (!startsAt && !date && !time) return undefined;
  if (startsAt && (date || time)) throw new ConsultationError('Informe apenas um horário para o agendamento.');
  const raw = (startsAt || date + 'T' + time).trim().replace(' ', 'T');
  checkDate(raw.slice(0, 10));
  if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)?$/.test(raw))
    throw new ConsultationError('Informe a data e o horário válidos de Brasília.');
  const parsed = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(raw) ? raw : raw + '-03:00');
  if (!Number.isFinite(parsed)) throw new ConsultationError('Horário inválido.');
  return new Date(parsed).toISOString();
}

function uniqueMatch(rows: any[], query: string) {
  const q = normalizeLookup(query);
  const exact = rows.filter((row) => normalizeLookup(row.name) === q);
  const matches = exact.length ? exact : rows.filter((row) => normalizeLookup(row.name).includes(q));
  if (matches.length !== 1)
    throw new ConsultationError('Não encontrei uma correspondência única. Pode informar o nome completo?');
  return matches[0];
}

function validateInput(tool: McpToolDefinition, args: Record<string, any>) {
  const invalid = new ConsultationError('Confira os dados do pedido e tente novamente.');
  for (const key of tool.inputSchema.required || []) if (args[key] == null) throw invalid;
  for (const [key, value] of Object.entries(args)) {
    const prop = tool.inputSchema.properties[key];
    if (!prop || !Object.prototype.hasOwnProperty.call(tool.inputSchema.properties, key) || value == null)
      throw invalid;
    if (
      prop.type === 'integer'
        ? !Number.isSafeInteger(value)
        : prop.type === 'array'
          ? !Array.isArray(value) || value.some((v) => !v || typeof v !== prop.items?.type || Array.isArray(v))
          : typeof value !== prop.type || Array.isArray(value)
    )
      throw invalid;
    if (prop.enum && !prop.enum.includes(value)) throw invalid;
    if (
      typeof value === 'string' &&
      (value.length > 2000 ||
        (!value.trim() &&
          !(tool.name === 'petshop_update_appointment' && ['professionalId', 'notes'].includes(key) && value === '')))
    )
      throw invalid;
    if (typeof value === 'number' && !Number.isFinite(value)) throw invalid;
    if (['from', 'to', 'date', 'startDate', 'endDate'].includes(key)) checkDate(value);
    if (['page', 'limit'].includes(key) && (value < 1 || value > 1000000)) throw invalid;
  }
  if (args.date && (args.from || args.to)) throw invalid;
  if (args.addBlockedRange && args.blockedDates) throw invalid;
  for (const range of args.blockedDates || (args.addBlockedRange ? [args.addBlockedRange] : [])) {
    checkDate(range.startDate);
    checkDate(range.endDate || range.startDate);
    if (range.startDate > range.endDate) throw invalid;
  }
  if (
    args.size &&
    !['all', 'mini', 'small', 'medium', 'large', 'giant', 'pequeno', 'medio', 'grande', 'gigante'].includes(
      normalizeLookup(args.size),
    )
  )
    throw invalid;
  if (args.from > args.to || args.startDate > args.endDate || args.taxiFee < 0) throw invalid;
  if ((args.taxiFee != null || args.taxiMode || args.taxiAddress) && !args.taxiDog) throw invalid;
}

function pageSlice<T>(rows: T[], page = 1, limit = 25) {
  return rows.slice((page - 1) * limit, page * limit);
}

const ALL_MCP_TOOLS: readonly McpToolDefinition[] = [
  // ── PET SHOP: VISÃO GERAL, AGENDA, PACOTES & HISTÓRICO (OWNER READ) ──
  {
    name: 'petshop_overview_today',
    scope: 'owner',
    description:
      'Retorna o resumo operacional do Pet Shop em tempo real hoje: total de agendamentos, em atendimento, prontos, solicitações online pendentes (status requested), quantos são de pacote vs avulso, vacinas próximas do vencimento e coletas Táxi Dog atrasadas.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'petshop_agenda_list',
    scope: 'owner',
    description:
      'Consulta em páginas de 25 a agenda do Pet Shop de um dia ou período de até 92 dias (padrão: hoje), mostrando cada agendamento com horário BRT, pet, tutor, profissional, serviços, identificação explícita se é PACOTE ou AVULSO (nome do pacote e sessões restantes), status de pagamento, origem (client_portal ou internal) e Táxi Dog.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Página a partir de 1. Totais independem da página.' },
        date: { type: 'string', description: 'Data no formato AAAA-MM-DD (UTC-03:00). Opcional (padrão: hoje).' },
        from: { type: 'string', description: 'Data inicial AAAA-MM-DD para consultar vários dias.' },
        to: { type: 'string', description: 'Data final AAAA-MM-DD para consultar vários dias.' },
        status: {
          type: 'string',
          description:
            'Filtrar por status específico: requested, scheduled, checked_in, bathing, grooming, finishing, ready, delivered, cancelled, no_show.',
        },
        onlyPackages: {
          type: 'boolean',
          description: 'Se true retorna só agendamentos cobertos por pacote; se false retorna só avulsos.',
        },
        search: { type: 'string', description: 'Filtro textual por pet, tutor, serviço ou profissional.' },
      },
    },
  },
  {
    name: 'petshop_tutors_pets_lookup',
    scope: 'owner',
    description:
      'Busca tutores e pets cadastrados (por nome do tutor, telefone, nome do pet ou raça), retornando IDs, contatos, endereço, pets vinculados e pacotes ativos.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Página a partir de 1. Totais independem da página.' },
        search: { type: 'string', description: 'Termo de busca (nome do tutor, nome do pet, telefone ou CPF).' },
        limit: { type: 'integer', description: 'Máximo de tutores retornados (1 a 50, padrão 20).' },
      },
    },
  },
  {
    name: 'petshop_client_pet_history',
    scope: 'owner',
    description:
      'Consulta o histórico por página, incluindo atendimentos, profissionais, pacotes, últimos 20 movimentos por contrato e vacinas quando habilitadas.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Página a partir de 1. Totais independem da página.' },
        petId: { type: 'string', description: 'ID exato do pet (preferencial quando já conhecido).' },
        customerId: { type: 'string', description: 'ID exato do tutor.' },
        search: { type: 'string', description: 'Nome do pet, nome do tutor ou telefone caso não tenha o ID.' },
        limit: { type: 'integer', description: 'Máximo de atendimentos no histórico (1 a 50, padrão 25).' },
      },
    },
  },
  {
    name: 'petshop_services_list',
    scope: 'owner',
    description:
      'Lista os serviços ativos do Pet Shop (ID, nome, categoria, tipo INDIVIDUAL/COMBO, duração, preço base, regras por porte/pelagem e etapas configuradas), os colaboradores ativos e a taxa padrão do Táxi Dog.',
    inputSchema: {
      type: 'object',
      properties: {
        includeInactive: { type: 'boolean', description: 'Incluir serviços inativos (padrão false).' },
      },
    },
  },
  {
    name: 'petshop_packages_list',
    scope: 'owner',
    description:
      'Consulta contratos de pacotes dos clientes (quem tem pacote ativo, vencimento, status de pagamento, sessões totais, usadas, reservadas e disponíveis por serviço).',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Página a partir de 1. Totais independem da página.' },
        status: {
          type: 'string',
          enum: ['active', 'completed', 'expired', 'cancelled', 'all'],
          description: 'Filtro de status do pacote (padrão active).',
        },
        search: { type: 'string', description: 'Buscar por nome do pet, tutor ou nome do plano.' },
        limit: { type: 'integer', description: 'Máximo de pacotes retornados (1 a 100, padrão 40).' },
      },
    },
  },
  {
    name: 'petshop_portal_config_get',
    scope: 'owner',
    description:
      'Consulta a configuração atual de agendamento online dos clientes: se está ativo, link público (/agendar/...), expediente por dia da semana, capacidade por horário, auto-confirmação e períodos bloqueados/férias.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },

  // ── PET SHOP: AGENDAMENTO & ORGANIZAÇÃO (OWNER WRITE) ──
  {
    name: 'petshop_create_appointment',
    scope: 'owner',
    isWrite: true,
    description:
      'Cria um novo agendamento no Pet Shop para o dono via MCP. Aceita petId ou petName (+ tutorSearch opcional), serviceIds ou serviceNames, date (AAAA-MM-DD) + time (HH:mm BRT) ou startsAt ISO, profissional opcional, usePackage=true para abater de pacote ativo quando houver saldo, e Táxi Dog.',
    inputSchema: {
      type: 'object',
      properties: {
        petId: { type: 'string', description: 'ID do pet.' },
        petName: { type: 'string', description: 'Nome do pet (se não informar petId).' },
        tutorSearch: { type: 'string', description: 'Nome ou telefone do tutor para desambiguar petName.' },
        serviceIds: { type: 'array', items: { type: 'string' }, description: 'Lista de IDs dos serviços.' },
        serviceNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'Lista de nomes dos serviços (se não informar serviceIds).',
        },
        startsAt: { type: 'string', description: 'Data/hora ISO ou "AAAA-MM-DD HH:mm" em BRT.' },
        date: { type: 'string', description: 'Data AAAA-MM-DD (BRT), usada junto com time.' },
        time: { type: 'string', description: 'Horário HH:mm (BRT), ex: "14:00".' },
        professionalId: { type: 'string', description: 'ID do colaborador responsável (opcional).' },
        professionalName: { type: 'string', description: 'Nome do colaborador responsável (opcional).' },
        usePackage: {
          type: 'boolean',
          description: 'Se true, vincula automaticamente sessões de pacote ativo compatível com pet e serviço.',
        },
        taxiAddress: { type: 'string', description: 'Endereço do Táxi Dog. Padrão do tutor.' },
        taxiDog: { type: 'boolean', description: 'Se true inclui Táxi Dog no agendamento.' },
        taxiMode: {
          type: 'string',
          enum: ['round_trip', 'pickup_only', 'dropoff_only'],
          description: 'Modalidade do Táxi Dog.',
        },
        taxiFee: {
          type: 'number',
          description: 'Taxa customizada do Táxi Dog em R$ (opcional; padrão usa taxa da loja).',
        },
        notes: { type: 'string', description: 'Observações do atendimento.' },
        status: { type: 'string', enum: ['scheduled', 'requested'], description: 'Status inicial (padrão scheduled).' },
      },
    },
  },
  {
    name: 'petshop_update_appointment',
    scope: 'owner',
    isWrite: true,
    description:
      'Não combine edição com troca de status. Etapas que exigem PIN devem ser concluídas no sistema. Gerencia um agendamento existente: confirma solicitação online (status="scheduled"), muda etapa/status (checked_in, bathing, grooming, finishing, ready, delivered), reagenda horário, troca profissional, atualiza observações/Táxi Dog ou cancela (status="cancelled", liberando pacote reservado).',
    inputSchema: {
      type: 'object',
      required: ['appointmentId'],
      properties: {
        appointmentId: { type: 'string', description: 'ID do agendamento.' },
        status: {
          type: 'string',
          description:
            'Novo status/etapa: scheduled, checked_in, bathing, grooming, finishing, ready, delivered, cancelled, no_show.',
        },
        startsAt: { type: 'string', description: 'Novo início ISO ou "AAAA-MM-DD HH:mm" (BRT) para reagendar.' },
        date: { type: 'string', description: 'Nova data AAAA-MM-DD (BRT) para reagendar.' },
        time: { type: 'string', description: 'Novo horário HH:mm (BRT) para reagendar.' },
        professionalId: { type: 'string', description: 'ID do colaborador responsável (ou "" para remover).' },
        professionalName: { type: 'string', description: 'Nome do colaborador responsável.' },
        taxiAddress: { type: 'string', description: 'Endereço do Táxi Dog. Padrão do tutor.' },
        taxiDog: { type: 'boolean', description: 'Se true inclui Táxi Dog no agendamento.' },
        taxiMode: {
          type: 'string',
          enum: ['round_trip', 'pickup_only', 'dropoff_only'],
          description: 'Modalidade do Táxi Dog.',
        },
        taxiFee: {
          type: 'number',
          description: 'Taxa customizada do Táxi Dog em R$ (opcional; padrão usa taxa da loja).',
        },
        notes: { type: 'string', description: 'Atualiza observações.' },
        stageNotes: { type: 'string', description: 'Observação/recado da etapa atual.' },
        cancelReason: { type: 'string', description: 'Motivo ao cancelar ou registrar falta.' },
      },
    },
  },
  {
    name: 'petshop_portal_config_update',
    scope: 'owner',
    isWrite: true,
    description:
      'Atualiza as configurações de agendamento online pelos clientes: ativar/desativar, permitir novos clientes, auto-confirmação, capacidade máxima por horário, intervalo, e cadastrar ou limpar bloqueios de férias/recesso.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'Ativa ou desativa o agendamento online pelos clientes.' },
        allowNewCustomers: { type: 'boolean', description: 'Permite que clientes novos se cadastrem no link público.' },
        autoConfirm: {
          type: 'boolean',
          description: 'Se true confirma automaticamente; se false cria como Aguardando confirmação.',
        },
        allowTaxiDog: { type: 'boolean', description: 'Permite cliente solicitar Táxi Dog online.' },
        maxConcurrentPerSlot: { type: 'integer', description: 'Vagas simultâneas por horário (1 a 20).' },
        slotIntervalMinutes: { type: 'integer', description: 'Intervalo entre horários: 30 ou 60.' },
        minAdvanceMinutes: { type: 'integer', description: 'Antecedência mínima em minutos (ex: 60).' },
        maxAdvanceDays: { type: 'integer', description: 'Máximo de dias no futuro para agendar (ex: 60).' },
        welcomeMessage: { type: 'string', description: 'Mensagem de boas-vindas exibida na tela do cliente.' },
        closedNotice: { type: 'string', description: 'Aviso quando fechado ou pausado.' },
        addBlockedRange: {
          type: 'object',
          description:
            'Adiciona um período bloqueado/férias { startDate: "AAAA-MM-DD", endDate: "AAAA-MM-DD", reason: "Férias" }.',
        },
        blockedDates: {
          type: 'array',
          items: { type: 'object' },
          description: 'Substitui a lista completa de períodos bloqueados (passe [] para limpar).',
        },
      },
    },
  },

  // ── PET SHOP: COMISSÕES (OWNER READ & WRITE) ──
  {
    name: 'petshop_commissions_report',
    scope: 'owner',
    description:
      'Consulta relatório completo de comissões por período (AAAA-MM, all, last_30d, last_90d ou from/to), funcionário, serviço e status (PENDING, AWAITING_PAYMENT, APPROVED, PAID, REVERSED), incluindo totais por profissional e lançamentos.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Página a partir de 1. Totais independem da página.' },
        period: { type: 'string', description: 'Período: AAAA-MM (padrão mês atual), last_30d, last_90d ou all.' },
        from: { type: 'string', description: 'Data inicial AAAA-MM-DD.' },
        to: { type: 'string', description: 'Data final AAAA-MM-DD.' },
        operatorId: { type: 'string', description: 'ID do colaborador para filtrar.' },
        serviceId: { type: 'string', description: 'Filtrar pelo serviço.' },
        operatorName: { type: 'string', description: 'Nome do colaborador para filtrar.' },
        state: {
          type: 'string',
          enum: ['PENDING', 'AWAITING_PAYMENT', 'APPROVED', 'PAID', 'REVERSED'],
          description: 'Filtrar por estado.',
        },
      },
    },
  },
  {
    name: 'petshop_commissions_rules_list',
    scope: 'owner',
    description:
      'Lista todas as regras ativas de comissão configuradas por etapa, serviço, porte e colaborador, além das etapas rastreadas da loja.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'petshop_commission_rule_save',
    scope: 'owner',
    isWrite: true,
    description:
      'Cria ou atualiza uma regra de comissão (etapa, serviço opcional por ID/nome, porte opcional, colaborador opcional por ID/nome, tipo FIXED/PERCENT/NONE e valor). Só recalcula pendências se solicitado.',
    inputSchema: {
      type: 'object',
      required: ['stageKey', 'kind', 'value'],
      properties: {
        stageKey: {
          type: 'string',
          description: 'Chave da etapa rastreada (ex: bathing, grooming, finishing, service_added ou etapa custom_*).',
        },
        serviceId: { type: 'string', description: 'ID do serviço (opcional).' },
        serviceName: { type: 'string', description: 'Nome do serviço (se não informar serviceId).' },
        size: {
          type: 'string',
          description:
            'Porte opcional: all, mini, small, medium, large, giant (ou Mini, Pequeno, Médio, Grande, Gigante).',
        },
        operatorId: {
          type: 'string',
          description: 'ID do colaborador específico (opcional; vazio = regra para qualquer colaborador).',
        },
        operatorName: { type: 'string', description: 'Nome do colaborador específico (opcional).' },
        kind: {
          type: 'string',
          enum: ['FIXED', 'PERCENT', 'NONE'],
          description: 'FIXED (R$ fixo), PERCENT (% sobre serviço) ou NONE (sem comissão).',
        },
        value: { type: 'number', description: 'Valor em R$ (para FIXED) ou % (para PERCENT).' },
        recalculatePending: {
          type: 'boolean',
          description:
            'Se true (padrão desativado), recalcula comissões PENDING/AWAITING_PAYMENT em aberto atingidas pela regra.',
        },
      },
    },
  },
  {
    name: 'petshop_commission_rule_delete',
    scope: 'owner',
    isWrite: true,
    description: 'Desativa uma regra de comissão pelo ID e opcionalmente recalcula as comissões pendentes.',
    inputSchema: {
      type: 'object',
      required: ['ruleId'],
      properties: {
        ruleId: { type: 'string', description: 'ID da regra de comissão.' },
        recalculatePending: {
          type: 'boolean',
          description: 'Se true (padrão desativado), recalcula comissões pendentes afetadas.',
        },
      },
    },
  },
  {
    name: 'petshop_commissions_recalculate_pending',
    scope: 'owner',
    isWrite: true,
    description:
      'Recalcula comissões em aberto (PENDING e AWAITING_PAYMENT sem fechamento) conforme as regras vigentes.',
    inputSchema: {
      type: 'object',
      properties: {
        stageKey: { type: 'string', description: 'Filtrar etapa específica (opcional).' },
        serviceId: { type: 'string', description: 'Filtrar serviço específico (opcional).' },
        operatorId: { type: 'string', description: 'Filtrar colaborador específico (opcional).' },
      },
    },
  },
  {
    name: 'petshop_commission_adjust',
    scope: 'owner',
    isWrite: true,
    description:
      'Executa ação em lançamento ou fechamento mensal de comissão: "correct" (ajuste manual +/- R$ em comissão), "reverse" (estorno), "approve_period" (aprova fechamento mensal AAAA-MM) ou "pay_period" (registra pagamento do período).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['correct', 'reverse', 'approve_period', 'pay_period'],
          description: 'Ação desejada.',
        },
        commissionId: { type: 'string', description: 'ID da comissão (obrigatório para correct e reverse).' },
        amount: { type: 'number', description: 'Valor do ajuste em reais para action=correct (ex: 5.00 ou -2.50).' },
        reason: { type: 'string', description: 'Motivo obrigatório para correct e reverse.' },
        period: { type: 'string', description: 'Competência AAAA-MM para approve_period e pay_period.' },
        reference: {
          type: 'string',
          description: 'Comprovante/referência de pagamento para pay_period (ex: PIX 22/12).',
        },
      },
    },
  },

  // ── PDV / FINANCEIRO GERAL (MESMA BASE DO SYS-INIT DO PDV) ──
  {
    name: 'pdv_report_sales_profit',
    scope: 'owner',
    description:
      'Retorna lucro bruto quando há custos registrados, faturamento líquido, quantidade de vendas, ticket médio, descontos/acréscimos e produtos mais vendidos no fuso UTC-03:00 (padrão: hoje).',
    inputSchema: {
      type: 'object',
      properties: {
        startTime: { type: 'string', description: 'Início HH:mm em Brasília.' },
        endTime: {
          type: 'string',
          description: 'Fim exclusivo HH:mm em Brasília. Se atravessar meia-noite, informe a data final seguinte.',
        },
        cashRegisterId: { type: 'string', description: 'Filtra pelo caixa do turno, dentro do período informado.' },
        startDate: { type: 'string', description: 'Data inicial AAAA-MM-DD (UTC-03:00). Opcional (padrão: hoje).' },
        endDate: {
          type: 'string',
          description: 'Data final AAAA-MM-DD (até 92 dias após startDate). Opcional (padrão: hoje).',
        },
      },
    },
  },
  {
    name: 'pdv_stock_status',
    scope: 'owner',
    description:
      'Consulta estoque atual de produtos da loja (petiscos, rações, acessórios, medicamentos), itens abaixo do estoque mínimo, ou lotes próximos do vencimento / vencidos.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Página a partir de 1. Totais independem da página.' },
        mode: {
          type: 'string',
          enum: ['search', 'low_stock', 'expiring_lots', 'expired_lots'],
          description: 'Modo da consulta: search, low_stock, expiring_lots, expired_lots.',
        },
        search: { type: 'string', description: 'Nome ou código do produto (quando mode=search).' },
        days: { type: 'integer', description: 'Janela de dias para lotes a vencer (padrão 30).' },
        limit: { type: 'integer', description: 'Máximo de itens retornados (1 a 30, padrão 15).' },
      },
    },
  },
  {
    name: 'pdv_cash_register_status',
    scope: 'owner',
    description:
      'Consulta os caixas atualmente abertos (com totais por forma de pagamento, suprimentos, sangrias e dinheiro esperado) e os últimos fechamentos.',
    inputSchema: {
      type: 'object',
      properties: {
        recentClosedLimit: {
          type: 'integer',
          description: 'Quantidade de caixas fechados recentes para listar (0 a 10, padrão 3).',
        },
      },
    },
  },
  {
    name: 'pdv_payables_summary',
    scope: 'owner',
    description:
      'Consulta contas a pagar pendentes, contas vencidas e vencimentos dos próximos dias, além do resumo do mês.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Página a partir de 1. Totais independem da página.' },
        daysAhead: {
          type: 'integer',
          description: 'Quantos dias à frente listar de contas a vencer (1 a 60, padrão 7).',
        },
      },
    },
  },
  {
    name: 'pdv_public_catalog_lookup',
    scope: 'public_catalog',
    description:
      'Consulta pública do catálogo da loja (produtos e serviços do Pet Shop) para clientes finais: retorna nome, categoria, preço/faixa e disponibilidade. Nunca retorna custos, históricos de terceiros ou dados internos.',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Nome ou categoria do produto ou serviço.' },
        limit: { type: 'integer', description: 'Máximo de itens retornados (1 a 15, padrão 8).' },
      },
    },
  },
];

function mapType(type: McpToolPropertySchema['type']): Type {
  switch (type) {
    case 'integer':
      return Type.INTEGER;
    case 'number':
      return Type.NUMBER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    case 'object':
      return Type.OBJECT;
    default:
      return Type.STRING;
  }
}

@Injectable()
export class McpToolsService {
  constructor(
    private readonly heartPrisma: HeartPrismaService,
    private readonly tenantManager: TenantConnectionManager,
    private readonly tenantContext: TenantContextService,
    private readonly reportsService: ReportsService,
    private readonly productsService: ProductsService,
    private readonly payablesService: PayablesService,
    private readonly cashRegistersService: CashRegistersService,
    private readonly petshopService: PetshopService,
    private readonly packagesService: PetshopPackagesService,
    private readonly commissionsService: PetshopCommissionsService,
  ) {}

  getToolsForScope(
    scope: McpToolScope,
    options?: { includeWriteTools?: boolean; modules?: Record<string, any> },
  ): McpToolDefinition[] {
    if (scope === 'owner') {
      const allowWrite = options?.includeWriteTools === true;
      return ALL_MCP_TOOLS.filter((t) => (allowWrite || !t.isWrite) && moduleAllows(t.name, options?.modules || {}));
    }
    return ALL_MCP_TOOLS.filter((t) => t.scope === 'public_catalog');
  }

  toGeminiFunctionDeclarations(
    scope: McpToolScope,
    options?: { includeWriteTools?: boolean; modules?: Record<string, any> },
  ): FunctionDeclaration[] {
    return this.getToolsForScope(scope, options).map((tool) => {
      const properties: Record<string, Schema> = {};
      for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
        properties[key] = {
          type: mapType(prop.type),
          description: prop.description,
          ...(prop.enum ? { enum: [...prop.enum] } : {}),
          ...(prop.items ? { items: { type: mapType(prop.items.type) } } : {}),
        };
      }
      return {
        name: tool.name,
        description: tool.description,
        parameters: {
          type: Type.OBJECT,
          properties,
          ...(tool.inputSchema.required ? { required: [...tool.inputSchema.required] } : {}),
        },
      };
    });
  }

  async resolveActiveTenant(tenantId: string, options?: { allowDisabledModule?: boolean }) {
    const tenant = await this.heartPrisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        nomeFantasia: true,
        razaoSocial: true,
        databaseName: true,
        databaseUrl: true,
        status: true,
        modulos: true,
        tvPublicId: true,
        logradouro: true,
        numero: true,
        bairro: true,
        municipio: true,
        uf: true,
        telefone: true,
      },
    });

    if (!tenant) {
      throw new NotFoundException('Empresa não encontrada.');
    }
    if (tenant.status !== 'active') {
      throw new ForbiddenException('Empresa inativa ou suspensa.');
    }

    const modulos = parseModulos(tenant.modulos);
    if (!options?.allowDisabledModule && modulos.whatsappAi !== true) {
      throw new ForbiddenException('Módulo WhatsApp IA & MCP (Muse) não está ativado para esta empresa.');
    }

    return {
      ...tenant,
      modulos,
      displayName: tenant.nomeFantasia || tenant.razaoSocial || tenant.name,
    };
  }

  private ownerActorReq(tenantId: string) {
    return {
      user: {
        id: 'mcp-owner',
        sub: 'mcp-owner',
        role: 'admin',
        tenantId,
        name: 'Muse (Dono via MCP)',
      },
    };
  }

  async executeTool(params: {
    tenantId: string;
    scope: McpToolScope;
    toolName: string;
    args?: Record<string, any>;
    allowDisabledModule?: boolean;
    allowWriteTools?: boolean;
  }): Promise<any> {
    const { tenantId, scope, toolName, args = {}, allowDisabledModule, allowWriteTools } = params;
    const allowed = this.getToolsForScope(scope, { includeWriteTools: allowWriteTools });
    const tool = allowed.find((t) => t.name === toolName);
    if (!tool) {
      throw new ForbiddenException(`Ferramenta "${toolName}" não permitida para o escopo "${scope}".`);
    }

    const tenant = await this.resolveActiveTenant(tenantId, { allowDisabledModule });

    if (!moduleAllows(toolName, tenant.modulos)) throw new ForbiddenException();
    validateInput(tool, args);
    return this.tenantContext.run(
      {
        tenantId: tenant.id,
        databaseUrl: tenant.databaseUrl,
        userId: `mcp:${scope}`,
      },
      async () => {
        switch (toolName) {
          case 'petshop_overview_today':
            return this.execPetshopOverviewToday(tenant.id, tenant.databaseUrl, tenant.modulos);
          case 'petshop_agenda_list':
            return this.execPetshopAgendaList(args);
          case 'petshop_tutors_pets_lookup':
            return this.execPetshopTutorsPetsLookup(args);
          case 'petshop_client_pet_history':
            return this.execPetshopHistory(
              tenant.id,
              tenant.databaseUrl,
              args,
              tenant.modulos.petshopVacinas !== false,
            );
          case 'petshop_services_list':
            return this.execPetshopServicesList(tenant.id, tenant.databaseUrl, args);
          case 'petshop_packages_list':
            return this.execPetshopPackagesList(args);
          case 'petshop_portal_config_get':
            return this.petshopService.getPortalConfig(true);
          case 'petshop_create_appointment':
            return this.execPetshopCreateAppointment(tenant.id, tenant.databaseUrl, args);
          case 'petshop_update_appointment':
            return this.execPetshopUpdateAppointment(tenant.id, tenant.databaseUrl, args);
          case 'petshop_portal_config_update':
            return this.execPetshopPortalConfigUpdate(args);
          case 'petshop_commissions_report':
            return this.execPetshopCommissionsReport(tenant.id, tenant.databaseUrl, args);
          case 'petshop_commissions_rules_list':
            return this.execPetshopCommissionsRulesList(tenant.id);
          case 'petshop_commission_rule_save':
            return this.execPetshopCommissionRuleSave(tenant.id, tenant.databaseUrl, args);
          case 'petshop_commission_rule_delete':
            return this.commissionsService.deleteRule(this.ownerActorReq(tenant.id), String(args.ruleId || ''), {
              recalculatePending: args.recalculatePending === true,
            });
          case 'petshop_commissions_recalculate_pending':
            return this.commissionsService.recalculatePending(this.ownerActorReq(tenant.id), args);
          case 'petshop_commission_adjust':
            return this.execPetshopCommissionAdjust(tenant.id, args);
          case 'pdv_report_sales_profit':
            return this.execSalesProfit(args);
          case 'pdv_stock_status':
            return this.execStockStatus(tenant.id, tenant.databaseUrl, args);
          case 'pdv_cash_register_status':
            return this.execCashRegisterStatus(tenant.id, tenant.databaseUrl, args);
          case 'pdv_payables_summary':
            return this.execPayablesSummary(tenant.id, tenant.databaseUrl, args);
          case 'pdv_public_catalog_lookup':
            return this.execPublicCatalogLookup(tenant.id, tenant.databaseUrl, args, tenant.modulos);
          default:
            throw new BadRequestException(`Ferramenta desconhecida: ${toolName}`);
        }
      },
    );
  }

  private serializeAgendaItem(apt: any) {
    const topServices = (Array.isArray(apt.services) ? apt.services : []).filter((s: any) => !s.comboParentId);
    const packageServicesCount = topServices.filter(
      (s: any) => s.coverageStatus === 'reserved' || s.coverageStatus === 'consumed' || Boolean(s.customerPackageId),
    ).length;
    const totalServicesCount = topServices.length;
    const billingKind =
      totalServicesCount === 0
        ? 'AVULSO'
        : packageServicesCount === 0
          ? 'AVULSO'
          : packageServicesCount === totalServicesCount
            ? 'PACOTE'
            : 'MISTO';

    const transport = apt.transport ?? parseAppointmentTransport(apt.checkInNotes);

    return {
      id: apt.id,
      startsAtBrt: formatBrtDateTime(apt.startsAt),
      endsAtBrt: formatBrtDateTime(apt.endsAt),
      time: formatBrtTime(apt.startsAt),
      endTime: formatBrtTime(apt.endsAt),
      status: apt.status,
      statusLabel: STAGE_STATUS_PT[apt.status] || apt.status,
      source: apt.source || 'internal',
      isOnlinePortalBooking: apt.source === 'client_portal',
      billingKind,
      isPackage: packageServicesCount > 0,
      pet: apt.pet
        ? {
            id: apt.pet.id,
            name: apt.pet.name,
            species: apt.pet.species,
            breed: apt.pet.breed,
            size: apt.pet.size,
            coatType: apt.pet.coatType,
          }
        : null,
      tutor: apt.customer
        ? {
            id: apt.customer.id,
            name: apt.customer.name,
            phone: apt.customer.phone,
            address: apt.customer.address,
          }
        : null,
      professional: apt.professional ? { id: apt.professional.id, name: apt.professional.name } : null,
      services: topServices.map((s: any) => ({
        appointmentServiceId: s.id,
        serviceId: s.serviceId,
        name: s.nameSnapshot,
        price: Number(s.priceSnapshot ?? 0).toFixed(2),
        durationMinutes: s.durationMinutes,
        coverageStatus: s.coverageStatus,
        isPackageCovered:
          s.coverageStatus === 'reserved' || s.coverageStatus === 'consumed' || Boolean(s.customerPackageId),
        packageName: s.customerPackage?.planNameSnapshot ?? null,
        packagePaymentStatus: s.customerPackage?.paymentStatus ?? null,
        packageExpiresAt: s.customerPackage?.expiresAt ? formatBrtDateTime(s.customerPackage.expiresAt) : null,
        packageSessions: s.customerPackageItem
          ? {
              total: s.customerPackageItem.totalQuantity,
              used: s.customerPackageItem.usedQuantity,
              reserved: s.customerPackageItem.reservedQuantity,
              available: s.customerPackageItem.availableQuantity,
            }
          : null,
      })),
      paymentStatus: apt.paymentStatus ?? (apt.isPaid === true ? 'paid' : apt.isPaid === false ? 'unpaid' : null),
      pendingAmount: apt.isPaid ? '0.00' : apt.pendingAmount != null ? Number(apt.pendingAmount).toFixed(2) : null,
      paidAmount: apt.paidAmount != null ? Number(apt.paidAmount).toFixed(2) : null,
      taxiDog: transport
        ? {
            enabled: Boolean(transport.enabled),
            mode: transport.mode,
            address: transport.address,
            fee: Number(transport.fee ?? 0).toFixed(2),
            coveredByPackage: Boolean(transport.coveredByPackage),
          }
        : null,
      notes: apt.notes ?? null,
      stageNotes: apt.stageNotes ?? null,
    };
  }

  private async execPetshopOverviewToday(tenantId: string, databaseUrl: string, modules: Record<string, any>) {
    const today = brtDateDaysAgo(0);
    const { fromIso, toIso } = resolveBrtDateRange(today);
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const [overview, todayAppointments, overduePickups, operators, activePackagesCount] = await Promise.all([
      this.petshopService.overview(),
      this.petshopService.listAppointments(fromIso, toIso, true),
      this.petshopService.listOverduePickups(),
      prisma.operator.findMany({ where: { active: true }, select: { id: true, name: true, isManager: true } }),
      prisma.customerPetPackage.count({ where: { status: 'active', expiresAt: { gte: new Date() } } }),
    ]);

    const activeToday = todayAppointments.filter((a: any) => !['cancelled', 'no_show'].includes(a.status));
    const serialized = activeToday.map((a: any) => this.serializeAgendaItem(a));

    return {
      referenceDate: today,
      metrics: {
        ...overview.metrics,
        ...(modules.petshopVacinas === false ? { vaccinesDue: undefined } : {}),
        ...(modules.pdv === false || modules.estoque === false ? { products: undefined } : {}),
      },
      todayBreakdown: {
        totalActive: serialized.length,
        requestedPendingConfirmation: serialized.filter((s: any) => s.status === 'requested').length,
        packagesCount: serialized.filter((s: any) => s.billingKind === 'PACOTE' || s.billingKind === 'MISTO').length,
        avulsosCount: serialized.filter((s: any) => s.billingKind === 'AVULSO').length,
        onlinePortalCount: serialized.filter((s: any) => s.isOnlinePortalBooking).length,
        taxiDogCount: serialized.filter((s: any) => s.taxiDog?.enabled).length,
      },
      activePackagesContractsCount: activePackagesCount,
      overdueTaxiPickupsCount: Array.isArray(overduePickups) ? overduePickups.length : 0,
      activeOperators: operators,
      nextAppointments: activeToday
        .filter((a: any) => a.status !== 'delivered' && new Date(a.startsAt).getTime() >= Date.now())
        .slice(0, 15)
        .map((a: any) => this.serializeAgendaItem(a)),
    };
  }

  private async execPetshopAgendaList(args: Record<string, any>) {
    const { startKey, endKey, fromIso, toIso } = resolveBrtDateRange(args.date, args.from, args.to);
    if (Date.parse(toIso) - Date.parse(fromIso) > 92 * 86400000)
      throw new ConsultationError('Consulte até 92 dias de agenda por vez.');
    const rows = await this.petshopService.listAppointments(fromIso, toIso, true);

    const statusFilter =
      typeof args.status === 'string' && args.status.trim() ? args.status.trim().toLowerCase() : null;
    const searchFilter = normalizeLookup(args.search);
    const onlyPackages = typeof args.onlyPackages === 'boolean' ? args.onlyPackages : null;

    let items = rows.map((a: any) => this.serializeAgendaItem(a));
    if (statusFilter) {
      items = items.filter((i: any) => String(i.status || '').toLowerCase() === statusFilter);
    } else {
      items = items.filter((i: any) => i.status !== 'cancelled' && i.status !== 'no_show');
    }
    if (onlyPackages === true) {
      items = items.filter((i: any) => i.isPackage);
    } else if (onlyPackages === false) {
      items = items.filter((i: any) => !i.isPackage);
    }
    if (searchFilter) {
      items = items.filter((i: any) => {
        const hay = normalizeLookup(
          [
            i.pet?.name,
            i.tutor?.name,
            i.tutor?.phone,
            i.professional?.name,
            ...(i.services || []).map((s: any) => s.name),
          ].join(' '),
        );
        return hay.includes(searchFilter);
      });
    }

    return {
      period: { from: startKey, to: endKey },
      summary: {
        totalAppointments: items.length,
        packagesCount: items.filter((i: any) => i.billingKind === 'PACOTE' || i.billingKind === 'MISTO').length,
        avulsosCount: items.filter((i: any) => i.billingKind === 'AVULSO').length,
        requestedPendingCount: items.filter((i: any) => i.status === 'requested').length,
        taxiDogCount: items.filter((i: any) => i.taxiDog?.enabled).length,
      },
      appointments: pageSlice(items, args.page),
      hasMore: (args.page || 1) * 25 < items.length,
    };
  }

  private async execPetshopTutorsPetsLookup(args: Record<string, any>) {
    const search = typeof args.search === 'string' ? args.search.trim() : undefined;
    const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
    const [tutors, pets] = await Promise.all([
      this.petshopService.listTutors(search, true),
      search ? this.petshopService.listPets(search, undefined, true) : Promise.resolve([]),
    ]);

    const seenTutors = new Map<string, any>();
    for (const t of tutors) {
      seenTutors.set(t.id, t);
    }
    if (Array.isArray(pets) && pets.length > 0) {
      for (const p of pets) {
        if (p.customer && seenTutors.has(p.customer.id)) {
          const tutor = seenTutors.get(p.customer.id);
          if (!tutor.pets.some((pet: any) => pet.id === p.id)) tutor.pets.push(p);
        } else if (p.customer) {
          seenTutors.set(p.customer.id, {
            ...p.customer,
            pets: [p],
            petPackages: p.petPackages || [],
          });
        }
      }
    }

    const list = pageSlice([...seenTutors.values()], args.page, limit).map((t: any) => ({
      tutorId: t.id,
      name: t.name,
      phone: t.phone,
      address: t.address,
      reference: t.reference,
      notes: t.notes,
      whatsappOptIn: t.whatsappOptIn !== false,
      pets: (t.pets || []).map((p: any) => ({
        petId: p.id,
        name: p.name,
        species: p.species,
        breed: p.breed,
        size: p.size,
        coatType: p.coatType,
      })),
      activePackagesCount: (t.petPackages || []).length,
    }));

    return {
      totalFound: seenTutors.size,
      tutors: list,
    };
  }

  private async execPetshopHistory(
    tenantId: string,
    databaseUrl: string,
    args: Record<string, any>,
    vaccines: boolean,
  ) {
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const limit = Math.max(1, Math.min(50, Number(args.limit) || 25));
    const petIdArg = typeof args.petId === 'string' && args.petId.trim() ? args.petId.trim() : null;
    const customerIdArg = typeof args.customerId === 'string' && args.customerId.trim() ? args.customerId.trim() : null;
    const searchArg = typeof args.search === 'string' && args.search.trim() ? args.search.trim() : null;

    let customerId = customerIdArg;
    let petId = petIdArg;

    if (!customerId && !petId && searchArg) {
      const petMatches = await prisma.pet.findMany({
        where: {
          active: true,
          OR: [
            { name: { contains: searchArg } },
            { customer: { name: { contains: searchArg } } },
            { customer: { phone: { contains: searchArg.replace(/\D/g, '') || searchArg } } },
          ],
        },
        include: { customer: { select: { id: true, name: true, phone: true } } },
        take: 10,
      });
      if (petMatches.length === 1) {
        petId = petMatches[0].id;
        customerId = petMatches[0].customerId;
      } else if (petMatches.length > 1) {
        const distinctCustomers = new Set(petMatches.map((p: any) => p.customerId));
        if (distinctCustomers.size === 1 && petMatches.length < 10) {
          customerId = petMatches[0].customerId;
        } else {
          return {
            ambiguous: true,
            message: 'Encontrei mais de um pet/tutor para esse termo. Especifique o petId ou customerId.',
            candidates: petMatches.map((p: any) => ({
              petId: p.id,
              petName: p.name,
              customerId: p.customerId,
              tutorName: p.customer?.name,
              tutorPhone: p.customer?.phone,
            })),
          };
        }
      } else {
        const custMatches = await prisma.customer.findMany({
          where: {
            OR: [{ name: { contains: searchArg } }, { phone: { contains: searchArg.replace(/\D/g, '') || searchArg } }],
          },
          take: 5,
        });
        if (custMatches.length === 1) customerId = custMatches[0].id;
        else if (custMatches.length > 1) {
          return {
            ambiguous: true,
            candidates: custMatches.map((c: any) => ({ customerId: c.id, name: c.name, phone: c.phone })),
          };
        }
      }
    }

    if (!customerId && !petId) {
      throw new NotFoundException('Nenhum tutor ou pet encontrado para o histórico solicitado.');
    }

    if (petId) {
      const petRow = await prisma.pet.findUnique({ where: { id: petId }, select: { customerId: true } });
      if (!petRow) throw new NotFoundException('Pet não encontrado.');
      if (customerId && customerId !== petRow.customerId)
        throw new ConsultationError('Esse pet não pertence ao tutor informado.');
      customerId = petRow.customerId;
    }

    const skip = ((args.page || 1) - 1) * limit;
    const [customer, appointments, packages, vaccinations] = await Promise.all([
      prisma.customer.findUnique({
        where: { id: customerId! },
        include: { pets: { where: { active: true }, orderBy: { name: 'asc' } } },
      }),
      prisma.petAppointment.findMany({
        where: petId ? { petId } : { customerId: customerId! },
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit + 1,
        include: {
          pet: true,
          professional: { select: { id: true, name: true } },
          services: {
            include: {
              customerPackage: { select: { id: true, planNameSnapshot: true, paymentStatus: true, expiresAt: true } },
              customerPackageItem: {
                select: { totalQuantity: true, usedQuantity: true, reservedQuantity: true, availableQuantity: true },
              },
            },
          },
          commissions: {
            where: { state: { not: 'REVERSED' } },
            include: { operator: { select: { id: true, name: true } } },
          },
        },
      }),
      prisma.customerPetPackage.findMany({
        where: petId ? { OR: [{ petId }, { customerId: customerId!, isShared: true }] } : { customerId: customerId! },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: {
          pet: { select: { id: true, name: true } },
          items: true,
          ledgerEvents: { orderBy: { createdAt: 'desc' }, take: 20 },
        },
        skip,
        take: limit + 1,
      }),
      !vaccines
        ? []
        : prisma.petVaccination.findMany({
            where: petId ? { petId } : { pet: { customerId: customerId! } },
            orderBy: [{ nextDueAt: 'asc' }, { appliedAt: 'desc' }, { id: 'asc' }],
            skip,
            take: limit + 1,
          }),
    ]);

    if (!customer) throw new NotFoundException('Tutor não encontrado.');

    return {
      tutor: {
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        address: customer.address,
        reference: customer.reference,
        notes: customer.notes,
        pets: (customer.pets || []).map((p: any) => ({
          id: p.id,
          name: p.name,
          species: p.species,
          breed: p.breed,
          size: p.size,
          coatType: p.coatType,
          allergies: p.allergies,
          behavior: p.behavior,
          notes: p.notes,
        })),
      },
      hasMore: [appointments, packages, vaccinations].some((rows) => rows.length > limit),
      appointmentsHistory: appointments.slice(0, limit).map((apt: any) => ({
        ...this.serializeAgendaItem(apt),
        commissions: (apt.commissions || []).map((c: any) => ({
          stageKey: c.stageKey,
          operatorName: c.operator?.name ?? null,
          amount: Number(c.amount).toFixed(2),
          state: c.state,
        })),
      })),
      packages: packages.slice(0, limit).map((pkg: any) => ({
        id: pkg.id,
        planName: pkg.planNameSnapshot,
        petName: pkg.pet?.name ?? (pkg.isShared ? 'Compartilhado' : null),
        isShared: pkg.isShared,
        status:
          pkg.status === 'active' && pkg.expiresAt && new Date(pkg.expiresAt) < new Date() ? 'expired' : pkg.status,
        paymentStatus: pkg.paymentStatus,
        finalPrice: Number(pkg.finalPrice).toFixed(2),
        expiresAt: formatBrtDateTime(pkg.expiresAt),
        items: (pkg.items || []).map((i: any) => ({
          serviceId: i.serviceId,
          serviceName: i.serviceNameSnapshot,
          total: i.totalQuantity,
          used: i.usedQuantity,
          reserved: i.reservedQuantity,
          available: i.availableQuantity,
        })),
        recentLedger: (pkg.ledgerEvents || []).map((l: any) => ({
          eventType: l.eventType,
          delta: l.quantityDelta,
          at: formatBrtDateTime(l.createdAt),
          operatorName: l.operatorName,
          reason: l.reason,
        })),
      })),
      vaccinations: vaccinations.slice(0, limit).map((v: any) => ({
        id: v.id,
        petId: v.petId,
        vaccineName: v.vaccineName,
        status: v.status,
        appliedAt: v.appliedAt ? v.appliedAt.toISOString().slice(0, 10) : null,
        nextDueAt: v.nextDueAt ? v.nextDueAt.toISOString().slice(0, 10) : null,
        clinic: v.clinic,
        notes: v.notes,
      })),
    };
  }

  private async execPetshopServicesList(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const [services, stages, taxiFee, operators] = await Promise.all([
      this.petshopService.listServices(Boolean(args.includeInactive)),
      this.petshopService.getTenantStages(),
      this.petshopService.getTaxiDefaultFee(),
      prisma.operator.findMany({
        where: { active: true },
        select: { id: true, name: true, isManager: true },
        orderBy: { name: 'asc' },
      }),
    ]);

    return {
      taxiDefaultFee: taxiFee.fee,
      storeStages: stages,
      operators,
      services: services.map((s: any) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        serviceType: s.serviceType,
        targetSpecies: s.targetSpecies,
        durationMinutes: s.durationMinutes,
        basePrice: Number(s.price).toFixed(2),
        priceRange: s.priceRange,
        pricingRules: s.pricingRules,
        active: s.active,
        stages: Array.isArray(s.customStages)
          ? s.customStages.map((st: any) => (typeof st === 'string' ? st : st?.key)).filter(Boolean)
          : [],
      })),
    };
  }

  private async execPetshopPackagesList(args: Record<string, any>) {
    const status = typeof args.status === 'string' && args.status.trim() ? args.status.trim() : 'active';
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 40));
    const search = normalizeLookup(args.search);
    const contracts = (await this.packagesService.listContracts({}, true)).filter(
      (c) => status === 'all' || c.status === status,
    );

    const filtered = search
      ? contracts.filter((c: any) => {
          const hay = normalizeLookup([c.planNameSnapshot, c.pet?.name, c.customer?.name, c.customer?.phone].join(' '));
          return hay.includes(search);
        })
      : contracts;

    return {
      totalFound: filtered.length,
      contracts: pageSlice(filtered, args.page, limit).map((c: any) => ({
        id: c.id,
        planName: c.planNameSnapshot,
        status: c.status,
        paymentStatus: c.paymentStatus,
        finalPrice: Number(c.finalPrice).toFixed(2),
        expiresAt: formatBrtDateTime(c.expiresAt),
        tutor: c.customer ? { id: c.customer.id, name: c.customer.name, phone: c.customer.phone } : null,
        pet: c.pet ? { id: c.pet.id, name: c.pet.name } : null,
        isShared: Boolean(c.isShared),
        items: (c.items || []).map((i: any) => ({
          itemId: i.id,
          serviceId: i.serviceId,
          serviceName: i.serviceNameSnapshot,
          total: i.totalQuantity,
          used: i.usedQuantity,
          reserved: i.reservedQuantity,
          available: i.availableQuantity,
        })),
      })),
    };
  }

  private async taxiTransport(prisma: any, args: Record<string, any>, petId?: string, appointmentId?: string) {
    const select = { customer: { select: { address: true } } };
    const record = petId
      ? await prisma.pet.findUnique({ where: { id: petId }, select })
      : await prisma.petAppointment.findUnique({
          where: { id: appointmentId },
          select: { ...select, checkInNotes: true },
        });
    const previous = parseAppointmentTransport(record?.checkInNotes);
    const address = args.taxiAddress?.trim() || previous?.address || record?.customer?.address;
    if (!address) throw new ConsultationError('Informe o endereço para o Táxi Dog.');
    return {
      enabled: true,
      address,
      mode: args.taxiMode || previous?.mode || 'round_trip',
      fee: args.taxiFee ?? previous?.fee ?? (await this.petshopService.getTaxiDefaultFee()).fee,
    };
  }

  private async execPetshopCreateAppointment(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const startsAtIso = resolveStartsAtIso(args.startsAt, args.date, args.time);
    if (!startsAtIso) {
      throw new BadRequestException('Informe startsAt ou date + time para agendar.');
    }

    // 1. Resolver pet
    let petId = typeof args.petId === 'string' && args.petId.trim() ? args.petId.trim() : '';
    if (!petId) {
      const petName = String(args.petName || '').trim();
      if (!petName) throw new BadRequestException('Informe petId ou petName.');
      const tutorQuery = String(args.tutorSearch || '').trim();
      const petCandidates = await prisma.pet.findMany({
        where: {
          active: true,
          name: { contains: petName },
          ...(tutorQuery
            ? {
                customer: {
                  OR: [
                    { name: { contains: tutorQuery } },
                    { phone: { contains: tutorQuery.replace(/\D/g, '') || tutorQuery } },
                  ],
                },
              }
            : {}),
        },
        include: { customer: { select: { id: true, name: true, phone: true } } },
        take: 10,
      });
      if (petCandidates.length === 0) {
        throw new NotFoundException(`Pet "${petName}" não encontrado.`);
      }
      if (petCandidates.length > 1) {
        const exact = petCandidates.filter((p: any) => normalizeLookup(p.name) === normalizeLookup(petName));
        if (exact.length === 1 && petCandidates.length < 10) {
          petId = exact[0].id;
        } else {
          throw new BadRequestException(
            `Mais de um pet encontrado para "${petName}": ${petCandidates
              .map((p: any) => `${p.name} (petId=${p.id}, tutor=${p.customer?.name})`)
              .join('; ')}`,
          );
        }
      } else {
        petId = petCandidates[0].id;
      }
    }

    // 2. Resolver serviços
    let serviceIds = parseStringList(args.serviceIds);
    if (serviceIds.length === 0) {
      const serviceNames = parseStringList(args.serviceNames);
      if (serviceNames.length === 0) {
        throw new BadRequestException('Informe serviceIds ou serviceNames.');
      }
      const catalog = await prisma.petService.findMany({
        where: { active: true },
        select: { id: true, name: true },
      });
      for (const reqName of serviceNames) {
        const q = normalizeLookup(reqName);
        const partial = uniqueMatch(catalog, q);
        if (!partial) {
          throw new NotFoundException(`Serviço "${reqName}" não encontrado.`);
        }
        if (!serviceIds.includes(partial.id)) serviceIds.push(partial.id);
      }
    }

    // 3. Resolver colaborador opcional
    let professionalId =
      typeof args.professionalId === 'string' && args.professionalId.trim() ? args.professionalId.trim() : undefined;
    if (!professionalId && typeof args.professionalName === 'string' && args.professionalName.trim()) {
      const op = uniqueMatch(
        await prisma.operator.findMany({
          where: { active: true, name: { contains: args.professionalName.trim() } },
          select: { id: true, name: true },
        }),
        args.professionalName,
      );
      if (!op) throw new NotFoundException(`Colaborador "${args.professionalName}" não encontrado.`);
      professionalId = op.id;
    }

    // 4. Vincular pacote automaticamente se usePackage=true
    const packageSelections: Record<string, string> = {};
    if (args.usePackage === true) {
      const brtDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(startsAtIso));
      const availablePkgs = await this.packagesService.getAvailablePackagesForPet(petId, brtDay);
      for (const sid of serviceIds) {
        for (const pkg of availablePkgs) {
          const matchedItem = (pkg.items || []).find((i: any) => i.serviceId === sid && i.availableQuantity > 0);
          if (matchedItem) {
            packageSelections[sid] = pkg.id;
            break;
          }
        }
      }
    }

    if (args.usePackage === true && !Object.keys(packageSelections).length) {
      throw new ConsultationError('Não encontrei saldo disponível no pacote. Deseja agendar como avulso?');
    }
    const transport = args.taxiDog ? await this.taxiTransport(prisma, args, petId) : undefined;

    const created = await this.petshopService.createAppointment({
      petId,
      serviceIds,
      startsAt: startsAtIso,
      professionalId,
      packageSelections,
      transport,
      notes: typeof args.notes === 'string' ? args.notes.trim() : undefined,
      status: args.status === 'requested' ? 'requested' : 'scheduled',
      source: 'whatsapp',
    });

    return {
      created: true,
      appointment: this.serializeAgendaItem(created),
    };
  }

  private async execPetshopUpdateAppointment(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const appointmentId = String(args.appointmentId || '').trim();
    if (!appointmentId) throw new BadRequestException('Informe appointmentId.');
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const actorReq = this.ownerActorReq(tenantId);

    const nextStartsAt = resolveStartsAtIso(args.startsAt, args.date, args.time);
    let nextProfessionalId = args.professionalId;
    if (nextProfessionalId === undefined && typeof args.professionalName === 'string' && args.professionalName.trim()) {
      const op = uniqueMatch(
        await prisma.operator.findMany({
          where: { active: true, name: { contains: args.professionalName.trim() } },
          select: { id: true, name: true },
        }),
        args.professionalName,
      );
      if (!op) throw new NotFoundException(`Colaborador "${args.professionalName}" não encontrado.`);
      nextProfessionalId = op.id;
    }

    const editing =
      nextStartsAt || nextProfessionalId !== undefined || args.notes !== undefined || args.taxiDog !== undefined;
    if (editing && args.status) throw new ConsultationError('Altere os dados e a etapa em pedidos separados.');
    if (!args.status && (args.stageNotes || args.cancelReason))
      throw new ConsultationError('Informe a etapa desejada.');
    let lastResult: any = null;
    if (editing) {
      const transport =
        args.taxiDog === undefined
          ? undefined
          : args.taxiDog === false
            ? null
            : await this.taxiTransport(prisma, args, undefined, appointmentId);
      let endsAt: string | undefined;
      if (nextStartsAt) {
        const current = await prisma.petAppointment.findUnique({
          where: { id: appointmentId },
          select: { startsAt: true, endsAt: true },
        });
        if (!current) throw new NotFoundException('Agendamento não encontrado.');
        const durationMs = Math.max(15 * 60_000, current.endsAt.getTime() - current.startsAt.getTime());
        endsAt = new Date(new Date(nextStartsAt).getTime() + durationMs).toISOString();
      }
      lastResult = await this.petshopService.updateAppointment(
        appointmentId,
        {
          ...(transport !== undefined ? { transport } : {}),
          ...(nextStartsAt ? { startsAt: nextStartsAt, endsAt } : {}),
          ...(nextProfessionalId !== undefined ? { professionalId: nextProfessionalId } : {}),
          ...(args.notes !== undefined ? { notes: args.notes } : {}),
        },
        actorReq,
      );
    }

    if (typeof args.status === 'string' && args.status.trim()) {
      const stages = await this.petshopService.getTenantStages();
      if (stages.some((stage) => stage.key === args.status.trim() && stage.trackProfessional)) {
        throw new ConsultationError('Essa etapa precisa da identificação do profissional no Petshop.');
      }
      lastResult = await this.petshopService.updateAppointmentStatus(
        appointmentId,
        {
          status: args.status.trim(),

          ...(args.stageNotes !== undefined ? { stageNotes: args.stageNotes } : {}),
          ...(args.cancelReason !== undefined ? { cancelReason: args.cancelReason } : {}),
        },
        actorReq,
      );
    }

    if (!lastResult) {
      throw new BadRequestException(
        'Informe ao menos um campo para atualizar (status, horário, profissional ou observações).',
      );
    }

    return {
      updated: true,
      appointment: this.serializeAgendaItem(lastResult),
    };
  }

  private async execPetshopPortalConfigUpdate(args: Record<string, any>) {
    const current = await this.petshopService.getPortalConfig(true);
    const payload: any = { ...args };
    if (args.addBlockedRange && typeof args.addBlockedRange === 'object' && !Array.isArray(args.blockedDates)) {
      const startDate = String(args.addBlockedRange.startDate || '').trim();
      const endDate = String(args.addBlockedRange.endDate || startDate).trim();
      const reason = typeof args.addBlockedRange.reason === 'string' ? args.addBlockedRange.reason.trim() : null;
      payload.blockedDates = [
        ...(Array.isArray(current.blockedDates) ? current.blockedDates : []),
        { id: `mcp_${Date.now()}`, startDate, endDate, reason },
      ];
      delete payload.addBlockedRange;
    }
    return this.petshopService.updatePortalConfig(payload);
  }

  private async execPetshopCommissionsReport(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    let operatorId = typeof args.operatorId === 'string' && args.operatorId.trim() ? args.operatorId.trim() : undefined;
    if (!operatorId && typeof args.operatorName === 'string' && args.operatorName.trim()) {
      const op = uniqueMatch(
        await prisma.operator.findMany({
          where: { name: { contains: args.operatorName.trim() } },
          select: { id: true, name: true },
        }),
        args.operatorName,
      );
      if (!op) throw new NotFoundException(`Colaborador "${args.operatorName}" não encontrado.`);
      operatorId = op.id;
    }

    const report: any = await this.commissionsService.report(this.ownerActorReq(tenantId), {
      ...(args.period ? { period: args.period } : {}),
      ...(args.from ? { from: args.from } : {}),
      ...(args.to ? { to: args.to } : {}),
      ...(operatorId ? { operatorId } : {}),
      ...(args.serviceId ? { serviceId: args.serviceId } : {}),
      ...(args.state ? { state: args.state } : {}),
    });

    const formatTotals = (obj: any) =>
      Object.fromEntries(
        Object.entries(obj || {}).map(([k, v]: [string, any]) => [k, Number(v?.toString?.() ?? v ?? 0).toFixed(2)]),
      );

    return {
      period: report.period,
      totals: formatTotals(report.totals),
      procedures: report.procedures,
      commissionableProcedures: report.commissionableProcedures,
      byOperator: (report.byOperator || []).map((o: any) => ({
        operatorId: o.id,
        name: o.name,
        procedures: o.procedures,
        amount: Number(o.amount).toFixed(2),
      })),
      byService: (report.byService || []).map((s: any) => ({
        serviceId: s.serviceId,
        name: s.name,
        procedures: s.procedures,
        amount: Number(s.amount?.toString?.() ?? s.amount ?? 0).toFixed(2),
      })),
      totalAdjustments: report.adjustments?.length || 0,
      adjustments: pageSlice<any>(report.adjustments || [], args.page, 30).map((row) => ({
        id: row.id,
        commissionId: row.commissionId,
        state: row.state,
        amount: Number(row.amount).toFixed(2),
        at: formatBrtDateTime(row.createdAt),
      })),
      totalRows: report.rows?.length || 0,
      recentRows: pageSlice<any>(report.rows || [], args.page, 30).map((r: any) => ({
        id: r.id,
        executedAt: formatBrtDateTime(r.executedAt),
        operatorName: r.operator?.name ?? null,
        petName: r.appointment?.pet?.name ?? null,
        serviceName: r.appointmentService?.nameSnapshot ?? null,
        stageKey: r.stageKey,
        ruleKind: r.ruleKind,
        amount: Number(r.amount?.toString?.() ?? r.amount ?? 0).toFixed(2),
        state: r.state,
      })),
    };
  }

  private async execPetshopCommissionsRulesList(tenantId: string) {
    const [rules, stages, services] = await Promise.all([
      this.commissionsService.listRules(this.ownerActorReq(tenantId)),
      this.petshopService.getTenantStages(),
      this.petshopService.listServices(true),
    ]);
    return {
      trackedStages: stages.filter((s) => s.trackProfessional),
      rules: rules.map((r: any) => ({
        id: r.id,
        scopeKey: r.scopeKey,
        stageKey: r.stageKey,
        serviceId: r.serviceId,
        size: r.size,
        serviceName: services.find((s) => s.id === r.serviceId)?.name ?? null,
        operatorId: r.operatorId,
        kind: r.kind,
        value: Number(r.value?.toString?.() ?? r.value ?? 0),
        version: r.version,
      })),
    };
  }

  private async execPetshopCommissionRuleSave(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    let serviceId = typeof args.serviceId === 'string' && args.serviceId.trim() ? args.serviceId.trim() : null;
    if (!serviceId && typeof args.serviceName === 'string' && args.serviceName.trim()) {
      const services = await prisma.petService.findMany({ where: { active: true }, select: { id: true, name: true } });
      const q = normalizeLookup(args.serviceName);
      const match = uniqueMatch(services, q);
      if (!match) throw new NotFoundException(`Serviço "${args.serviceName}" não encontrado.`);
      serviceId = match.id;
    }

    let operatorId = typeof args.operatorId === 'string' && args.operatorId.trim() ? args.operatorId.trim() : null;
    if (!operatorId && typeof args.operatorName === 'string' && args.operatorName.trim()) {
      const op = uniqueMatch(
        await prisma.operator.findMany({
          where: { name: { contains: args.operatorName.trim() } },
          select: { id: true, name: true },
        }),
        args.operatorName,
      );
      if (!op) throw new NotFoundException(`Colaborador "${args.operatorName}" não encontrado.`);
      operatorId = op.id;
    }

    const saved = await this.commissionsService.saveRule(this.ownerActorReq(tenantId), {
      stageKey: args.stageKey,
      serviceId,
      operatorId,
      size: args.size || 'all',
      kind: args.kind,
      value: args.value,
      recalculatePending: args.recalculatePending === true,
    });

    return {
      saved: true,
      ruleId: saved.id,
      scopeKey: saved.scopeKey,
      stageKey: saved.stageKey,
      serviceId: saved.serviceId,
      operatorId: saved.operatorId,
      kind: saved.kind,
      value: Number(saved.value?.toString?.() ?? saved.value ?? 0),
      version: saved.version,
      recalculatedPendingCount: Number((saved as any).recalculatedPendingCount ?? 0),
    };
  }

  private async execPetshopCommissionAdjust(tenantId: string, args: Record<string, any>) {
    const req = this.ownerActorReq(tenantId);
    const action = String(args.action || '');
    if (action === 'correct') {
      return this.commissionsService.correct(req, String(args.commissionId || ''), {
        amount: args.amount,
        reason: args.reason,
      });
    }
    if (action === 'reverse') {
      return this.commissionsService.reverse(req, String(args.commissionId || ''), String(args.reason || ''));
    }
    if (action === 'approve_period') {
      return this.commissionsService.approve(req, String(args.period || ''));
    }
    if (action === 'pay_period') {
      return this.commissionsService.pay(req, String(args.period || ''), String(args.reference || ''));
    }
    throw new BadRequestException('Ação de comissão inválida.');
  }

  private async execSalesProfit(args: Record<string, any>) {
    const today = brtDateDaysAgo(0);
    const startDate = typeof args.startDate === 'string' && args.startDate.trim() ? args.startDate.trim() : today;
    const endDate = typeof args.endDate === 'string' && args.endDate.trim() ? args.endDate.trim() : startDate;

    return this.reportsService.salesWindow(startDate, endDate, args.startTime, args.endTime, args.cashRegisterId);
  }

  private async execStockStatus(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const mode = typeof args.mode === 'string' ? args.mode : args.search ? 'search' : 'low_stock';
    const limit = Math.max(1, Math.min(30, Number(args.limit) || 15));

    if (mode === 'expiring_lots') {
      const days = Math.max(1, Math.min(180, Number(args.days) || 30));
      const lots = await this.productsService.getExpiringLots(days);
      return { mode, days, total: lots.length, items: pageSlice(lots, args.page, limit) };
    }

    if (mode === 'expired_lots') {
      const lots = await this.productsService.getExpiredLots();
      return { mode, total: lots.length, items: pageSlice(lots, args.page, limit) };
    }

    if (mode === 'search') {
      const search = typeof args.search === 'string' ? args.search.trim() : '';
      const res = await this.productsService.findAll(args.page || 1, limit, search || undefined, false, 'active');
      return {
        mode,
        total: res.meta.total,
        items: res.data.map((p: any) => ({
          id: p.id,
          name: p.name,
          category: p.category?.name ?? null,
          unit: p.unit,
          stock: Number(p.stock),
          minStock: p.minStock != null ? Number(p.minStock) : null,
          priceCost: Number(p.priceCost),
          priceSell: Number(p.priceSell),
          isComposite: Boolean(p.isComposite),
        })),
      };
    }

    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const products = await prisma.product.findMany({
      where: {
        active: true,
        isComposite: false,
        NOT: { category: { name: { in: ['Serviço', 'Serviços', 'Pacotes Pet'] } } },
      },
      select: {
        id: true,
        name: true,
        unit: true,
        stock: true,
        minStock: true,
        priceSell: true,
        priceCost: true,
        category: { select: { name: true } },
      },
      orderBy: { stock: 'asc' },
    });

    const low = products
      .filter((p: any) => {
        const stock = Number(p.stock);
        const threshold = p.minStock != null ? Number(p.minStock) : 5;
        return stock <= threshold;
      })
      .map((p: any) => ({
        id: p.id,
        name: p.name,
        category: p.category?.name ?? null,
        unit: p.unit,
        stock: Number(p.stock),
        minStock: p.minStock != null ? Number(p.minStock) : 5,
        priceCost: Number(p.priceCost),
        priceSell: Number(p.priceSell),
      }));

    return {
      mode: 'low_stock',
      totalLowStock: low.length,
      items: pageSlice(low, args.page, limit),
    };
  }

  private async execCashRegisterStatus(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const closedLimit = Math.max(
      0,
      Math.min(10, args.recentClosedLimit !== undefined ? Number(args.recentClosedLimit) : 3),
    );

    const [openRegisters, closedRegisters] = await Promise.all([
      prisma.cashRegister.findMany({
        where: { status: 'open' },
        include: { operator: { select: { id: true, name: true } } },
        orderBy: { openingTime: 'desc' },
      }),
      closedLimit > 0
        ? prisma.cashRegister.findMany({
            where: { status: 'closed' },
            include: { operator: { select: { id: true, name: true } } },
            orderBy: { closingTime: 'desc' },
            take: closedLimit,
          })
        : Promise.resolve([]),
    ]);

    const summarizeRegister = async (reg: any) => {
      try {
        const res = await this.cashRegistersService.getReport(reg.id);
        const r = res.register;
        const s = res.report;
        return {
          id: r.id,
          code: r.code,
          status: r.status,
          operatorName: r.operator?.name ?? null,
          openingTime: r.openingTime,
          closingTime: r.closingTime,
          openingValue: Number(r.openingValue ?? 0),
          countSales: s.countSales,
          totalVendas: s.totalVendas,
          totalDinheiro: s.totalDinheiro,
          totalPix: s.totalPix,
          totalCredito: s.totalCredito,
          totalDebito: s.totalDebito,
          totalSuprimentos: s.totalSuprimentos,
          totalSangrias: s.totalSangrias,
          expectedDinheiro: s.expectedDinheiro,
          closingValue: r.closingValue != null ? Number(r.closingValue) : null,
          customMethods: s.customMethods ?? [],
        };
      } catch {
        return {
          incomplete: true,
          id: reg.id,
          code: reg.code,
          status: reg.status,
          operatorName: reg.operator?.name ?? null,
          openingTime: reg.openingTime,
          closingTime: reg.closingTime,
          openingValue: Number(reg.openingValue),
        };
      }
    };

    const [openSummaries, closedSummaries] = await Promise.all([
      Promise.all(openRegisters.map(summarizeRegister)),
      Promise.all(closedRegisters.map(summarizeRegister)),
    ]);

    return {
      openCount: openSummaries.length,
      openRegisters: openSummaries,
      recentClosedRegisters: closedSummaries,
    };
  }

  private async execPayablesSummary(tenantId: string, databaseUrl: string, args: Record<string, any>) {
    const daysAhead = Math.max(1, Math.min(60, Number(args.daysAhead) || 7));
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);

    const todayStr = brtDateDaysAgo(0);
    const todayStart = new Date(`${todayStr}T00:00:00.000Z`);
    const todayEnd = new Date(`${todayStr}T23:59:59.999Z`);
    const horizonEnd = new Date(todayEnd.getTime() + daysAhead * 86_400_000);

    const [dashboard, pending] = await Promise.all([
      this.payablesService.getPayablesDashboard(todayStr.slice(5, 7), todayStr.slice(0, 4)),
      prisma.payable.findMany({
        where: { status: 'PENDING', dueDate: { lte: horizonEnd } },
        include: { supplier: { select: { name: true } } },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      }),
    ]);

    const overdue = pending.filter((p: any) => p.dueDate < todayStart);
    const dueToday = pending.filter((p: any) => p.dueDate >= todayStart && p.dueDate <= todayEnd);
    const dueUpcoming = pending.filter((p: any) => p.dueDate > todayEnd && p.dueDate <= horizonEnd);

    const mapPayable = (p: any) => ({
      id: p.id,
      description: p.description,
      amount: Number(p.amount).toFixed(2),
      dueDate: p.dueDate.toISOString().slice(0, 10),
      type: p.type,
      category: p.category,
      supplierName: p.supplier?.name ?? null,
    });

    const sumAmount = (list: any[]) =>
      (list.reduce((acc, item) => acc + Math.round(Number(item.amount) * 100), 0) / 100).toFixed(2);

    return {
      referenceDate: todayStr,
      monthDashboard: dashboard,
      monthNotice: 'O saldo do painel é vendas menos contas do mês. Não equivale ao lucro bruto das vendas.',
      overdueCount: overdue.length,
      overdueTotal: sumAmount(overdue),
      overdueItems: pageSlice(overdue, args.page, 15).map(mapPayable),
      dueTodayCount: dueToday.length,
      dueTodayTotal: sumAmount(dueToday),
      dueTodayItems: pageSlice(dueToday, args.page, 15).map(mapPayable),
      dueNextDays: daysAhead,
      dueUpcomingCount: dueUpcoming.length,
      dueUpcomingTotal: sumAmount(dueUpcoming),
      dueUpcomingItems: pageSlice(dueUpcoming, args.page, 15).map(mapPayable),
    };
  }

  private async execPublicCatalogLookup(
    tenantId: string,
    databaseUrl: string,
    args: Record<string, any>,
    modules: Record<string, any>,
  ) {
    const prisma = await this.tenantManager.getTenantClient(tenantId, databaseUrl);
    const search = typeof args.search === 'string' ? args.search.trim() : '';
    const limit = Math.max(1, Math.min(15, Number(args.limit) || 8));

    const [products, petServices] = await Promise.all([
      modules.pdv === false
        ? []
        : prisma.product.findMany({
            where: {
              active: true,
              priceSell: { gt: 0 },
              NOT: { category: { name: { in: ['Serviço', 'Serviços', 'Pacotes Pet'] } } },
              ...(search
                ? {
                    OR: [{ name: { contains: search } }, { category: { name: { contains: search } } }],
                  }
                : {}),
            },
            select: {
              name: true,
              unit: true,
              priceSell: true,
              stock: true,
              isComposite: true,
              category: { select: { name: true } },
            },
            orderBy: [{ salesCount: 'desc' }, { name: 'asc' }],
            take: limit,
          }),
      modules.petshop === false ? [] : this.petshopService.listServices(false),
    ]);

    return {
      products: products.map((p: any) => ({
        name: p.name,
        category: p.category?.name ?? null,
        unit: p.unit,
        priceSell: Number(p.priceSell).toFixed(2),
        available: p.isComposite || modules.estoque === false ? null : Number(p.stock) > 0,
      })),
      services: petServices
        .filter((s: any) => normalizeLookup([s.name, s.category].join(' ')).includes(normalizeLookup(search)))
        .slice(0, limit)
        .map((s: any) => ({
          name: s.name,
          category: s.category,
          durationMinutes: s.durationMinutes,
          priceRange: s.priceRange,
          basePrice: Number(s.price).toFixed(2),
        })),
    };
  }
}

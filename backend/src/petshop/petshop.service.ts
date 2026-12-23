import { contractMetadata, moneyCents, packageReceivedAmount, packageReceiptWindow, receivedInPeriod } from './package-receipts';
import { SalesService } from '../sales/sales.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { Prisma } from '@prisma/client';
import { TenantConnectionManager } from '../prisma/tenant-prisma.service';
import { TenantContextService } from '../prisma/tenant-context.service';
import { HeartPrismaService } from '../prisma/heart-prisma.service';
import { productImageOptimizer } from '../images/product-image.optimizer';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { PACKAGE_UPGRADE_SERVICE_ID, PetshopPackagesService } from './petshop-packages.service';
import { PetshopWhatsappService } from './petshop-whatsapp.service';
import { PetshopPricingService, DEFAULT_STAGE_DEFINITIONS, PetshopStageItem } from './petshop-pricing.service';
import { PetshopCommissionsService } from './petshop-commissions.service';
import { StationAccessService } from '../auth/station-access.service';
import { normalizeTransport, parseAppointmentTransport, serializeAppointmentTransport } from './petshop-transport';
import {
  lockOpenRecordsForCustomerInTx,
  lockOpenRecordsForPetInTx,
  syncPetUpdatesToOpenRecordsInTx,
  syncTutorUpdatesToOpenRecordsInTx,
} from './petshop-record-sync.helper';
import { parseTaxiDefaultFee, readTaxiDefaultFee, TAXI_DEFAULT_FEE_SETTINGS_ID } from './taxi-default-fee';
import {
  PORTAL_CONFIG_SETTINGS_ID,
  hydratePortalConfig,
  sanitizePortalConfig,
  serializePortalConfig,
} from './petshop-portal-config.helper';
import { addonSettingsId, parseAddonSettings, validateAddonSettings } from './service-addon-settings';
import { recordAddedServiceCommissions } from '../sales/petshop-checkout';
import {
  buildPastSessionStageHistory,
  enrichAppointmentHistory,
  hasExecutedServiceStage,
  preserveActiveIntermediateStage,
  resolveChosenServicesStages,
  resolvePrimaryStageOperatorId,
  STAGE_LABELS_PT,
} from './appointment-history.helper';

const PET_SIZE_PT_LABELS: Record<string, string> = {
  mini: 'Mini',
  small: 'Pequeno',
  medium: 'Médio',
  large: 'Grande',
  giant: 'Gigante',
};

const STANDARD_PAYMENT_MIX_METHODS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'pix', label: 'Pix' },
  { key: 'credito', label: 'Cartão de Crédito' },
  { key: 'debito', label: 'Cartão de Débito' },
  { key: 'dinheiro', label: 'Dinheiro' },
];

const PAYMENT_MIX_ALIASES: Record<string, { key: string; label: string }> = {
  pix: { key: 'pix', label: 'Pix' },
  '17': { key: 'pix', label: 'Pix' },
  credito: { key: 'credito', label: 'Cartão de Crédito' },
  credit: { key: 'credito', label: 'Cartão de Crédito' },
  crédito: { key: 'credito', label: 'Cartão de Crédito' },
  cartao_credito: { key: 'credito', label: 'Cartão de Crédito' },
  'cartao de credito': { key: 'credito', label: 'Cartão de Crédito' },
  'cartão de crédito': { key: 'credito', label: 'Cartão de Crédito' },
  credit_card: { key: 'credito', label: 'Cartão de Crédito' },
  debito: { key: 'debito', label: 'Cartão de Débito' },
  debit: { key: 'debito', label: 'Cartão de Débito' },
  débito: { key: 'debito', label: 'Cartão de Débito' },
  cartao_debito: { key: 'debito', label: 'Cartão de Débito' },
  'cartao de debito': { key: 'debito', label: 'Cartão de Débito' },
  'cartão de débito': { key: 'debito', label: 'Cartão de Débito' },
  debit_card: { key: 'debito', label: 'Cartão de Débito' },
  dinheiro: { key: 'dinheiro', label: 'Dinheiro' },
  cash: { key: 'dinheiro', label: 'Dinheiro' },
  especie: { key: 'dinheiro', label: 'Dinheiro' },
  espécie: { key: 'dinheiro', label: 'Dinheiro' },
  consumo_funcionario: { key: 'consumo_funcionario', label: 'Consumo Equipe' },
  'consumo equipe': { key: 'consumo_funcionario', label: 'Consumo Equipe' },
  'consumo funcionário': { key: 'consumo_funcionario', label: 'Consumo Equipe' },
};

const APPOINTMENT_STATUSES = new Set([
  'requested', 'scheduled', 'checked_in', 'bathing', 'grooming',
  'finishing', 'ready', 'delivered', 'cancelled', 'no_show',
]);

function requiredText(value: unknown, field: string): string {
  const text = String(value ?? '').trim();
  if (!text) throw new BadRequestException(`${field} é obrigatório.`);
  return text;
}

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  const text = String(value ?? '').trim();
  return text || null;
}

function optionalDate(value: unknown, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`${field} inválido.`);
  return date;
}

@Injectable()
export class PetshopService {
  constructor(
    private readonly tenantManager: TenantConnectionManager,
    private readonly tenantContext: TenantContextService,
    private readonly heart: HeartPrismaService,
    private readonly packages: PetshopPackagesService,
    private readonly whatsapp: PetshopWhatsappService,
    private readonly pricing: PetshopPricingService,
    private readonly commissions: PetshopCommissionsService,
    private readonly sales: SalesService,
    @Optional() private readonly stationAccess?: StationAccessService,
  ) {}

  private async prisma() {
    const { tenantId, databaseUrl } = this.tenantContext.get();
    return this.tenantManager.getTenantClient(tenantId, databaseUrl);
  }

  private async resolveUserDisplayName(prisma: any, userId?: string | null, req?: any): Promise<string | null> {
    if (userId && prisma?.operator?.findUnique) {
      try {
        const op = await prisma.operator.findUnique({ where: { id: userId }, select: { name: true } });
        if (op?.name) return op.name;
      } catch {}
    }
    if (userId && this.heart?.user?.findUnique) {
      try {
        const user = await this.heart.user.findUnique({ where: { id: userId }, select: { name: true } });
        if (user?.name) return user.name;
      } catch {}
    }
    return req?.user?.name || req?.user?.email || null;
  }

  private async syncAddonCommissionRule(tx: Prisma.TransactionClient, serviceId: string, settings: ReturnType<typeof parseAddonSettings>, actorId?: string | null) {
    const scopeKey = `service_added:${serviceId}:*`;
    const latest = await tx.petCommissionRule.findFirst({ where: { scopeKey }, orderBy: { version: 'desc' } });
    if (latest?.active && settings.commissionOnAdd && latest.kind === 'FIXED' && Number(latest.value) === settings.commissionAmount) return;
    if (!latest?.active && !settings.commissionOnAdd) return;
    if (latest?.active) await tx.petCommissionRule.update({ where: { id: latest.id }, data: { active: false } });
    if (settings.commissionOnAdd) {
      const created = await tx.petCommissionRule.create({
        data: {
          scopeKey,
          stageKey: 'service_added',
          serviceId,
          operatorId: null,
          kind: 'FIXED',
          value: new Prisma.Decimal(settings.commissionAmount),
          version: (latest?.version || 0) + 1,
          createdById: actorId || null,
        },
      });
    }
    // Lançamentos de bônus já gerados mantêm a versão da regra vigente na execução; recálculo só pelo
    // fluxo explícito de comissões (recalculatePending / Recalcular pendentes).
  }

  async uploadPhoto(file: Express.Multer.File) {
    const optimized = await productImageOptimizer.optimize(file.buffer);
    const image = await this.heart.image.create({
      data: { data: Buffer.from(optimized.data), mimeType: optimized.mimeType },
    });
    return {
      imageUrl: `/api/products/uploads/images/${image.id}`,
      bytes: optimized.data.length,
      width: optimized.width,
      height: optimized.height,
      optimized: true,
    };
  }

  async getTaxiDefaultFee() {
    return { fee: await readTaxiDefaultFee(await this.prisma()) };
  }

  async updateTaxiDefaultFee(value: unknown, req?: any) {
    if (req?.user?.type || !['admin', 'superadmin'].includes(req?.user?.role)) {
      throw new ForbiddenException('Apenas administradores podem alterar o preço padrão do Táxi Dog.');
    }
    const fee = parseTaxiDefaultFee(value);
    const prisma = await this.prisma();
    await prisma.tenantSettings.upsert({
      where: { id: TAXI_DEFAULT_FEE_SETTINGS_ID },
      update: { paymentMethodsConfig: { fee } },
      create: { id: TAXI_DEFAULT_FEE_SETTINGS_ID, paymentMethodsConfig: { fee } },
    });
    return { fee };
  }

  async overview() {
    const prisma = await this.prisma();
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const start = new Date(`${day}T00:00:00-03:00`);
    const end = new Date(`${day}T23:59:59.999-03:00`);
    const vaccineLimit = new Date(Date.now() + 30 * 86_400_000);
    const activeStatuses = ['requested', 'scheduled', 'checked_in', 'bathing', 'grooming', 'finishing', 'ready'];

    const [pets, tutors, products, servicesCount, today, inProgress, vaccinesDue, nextAppointments] = await Promise.all([
      prisma.pet.count({ where: { active: true } }),
      prisma.customer.count({ where: { pets: { some: { active: true } } } }),
      prisma.product.count({ where: { active: true } }),
      prisma.petService.count({ where: { active: true } }),
      prisma.petAppointment.count({ where: { startsAt: { gte: start, lte: end }, status: { notIn: ['cancelled', 'no_show'] } } }),
      prisma.petAppointment.count({ where: { status: { in: ['checked_in', 'bathing', 'grooming', 'finishing', 'ready'] } } }),
      prisma.petVaccination.count({ where: { nextDueAt: { lte: vaccineLimit }, status: { not: 'waived' } } }),
      prisma.petAppointment.findMany({
        where: { startsAt: { gte: start, lte: end }, status: { in: activeStatuses } },
        include: {
          pet: true,
          customer: true,
          professional: { select: { id: true, name: true } },
          services: {
            include: {
              customerPackage: {
                select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
              },
            },
          },
        },
        orderBy: { startsAt: 'asc' },
        take: 12,
      }),
    ]);
    const appointmentsWithPayment = await this.attachPaymentStatus(prisma, nextAppointments);
    return {
      metrics: { pets, tutors, products, services: servicesCount, today, inProgress, vaccinesDue },
      nextAppointments: appointmentsWithPayment,
    };
  }

  private async attachPaymentStatus(prisma: any, appointments: any[]) {
    if (!Array.isArray(appointments) || appointments.length === 0) {
      return appointments;
    }

    const paymentByAppId = new Map<string, { id: string; total: number; createdAt: Date }>();
    const ids = appointments.map((apt: any) => apt.id).filter(Boolean);

    if (prisma?.comanda?.findMany && ids.length > 0) {
      try {
        for (let i = 0; i < ids.length; i += 50) {
          const chunk = ids.slice(i, i + 50);
          const closedComandas = await prisma.comanda.findMany({
            where: {
              status: 'closed',
              sale: { is: { status: 'completed' } },
              OR: chunk.map((id: string) => ({ notes: { contains: id } })),
            },
            select: {
              notes: true,
              sale: { select: { id: true, total: true, createdAt: true } },
            },
          });

          for (const cmd of closedComandas) {
            if (!cmd?.sale || !cmd.notes) continue;
            for (const id of chunk) {
              if (cmd.notes.includes(id) && (!paymentByAppId.has(id) || cmd.sale.createdAt > paymentByAppId.get(id)!.createdAt)) {
                paymentByAppId.set(id, {
                  id: cmd.sale.id,
                  total: Number(cmd.sale.total || 0),
                  createdAt: cmd.sale.createdAt,
                });
              }
            }
          }
        }
      } catch {
        // Falha silenciosa para manter listagem resiliente caso consulta auxiliar falhe
      }
    }

    return appointments.map((apt: any) => {
      const paidSale = paymentByAppId.get(apt.id) || null;
      const topServices = Array.isArray(apt.services)
        ? apt.services.filter((s: any) => !s?.comboParentId)
        : [];
      const hasPaidPackageCoverage =
        topServices.length > 0 &&
        topServices.some(
          (s: any) =>
            ['reserved', 'consumed'].includes(s?.coverageStatus) &&
            s?.customerPackage?.paymentStatus !== 'pending' &&
            s?.customerPackage?.paymentStatus !== 'cancelled',
        );
      const hasUncoveredService = topServices.some(
        (s: any) =>
          !['reserved', 'consumed'].includes(s?.coverageStatus) &&
          Number(s?.priceSnapshot || 0) > Number(s?.coveredAmount || 0),
      );
      const transport = apt.transport ?? parseAppointmentTransport(apt.checkInNotes);
      const hasUncoveredTaxi = Boolean(
        transport?.enabled && !transport?.coveredByPackage && Number(transport?.fee || 0) > 0,
      );
      const isPaidByPackage = hasPaidPackageCoverage && !hasUncoveredService && !hasUncoveredTaxi;

      return {
        ...apt,
        isPaid: Boolean(paidSale) || isPaidByPackage,
        paidAmount: paidSale ? paidSale.total : null,
        paidAt: paidSale ? paidSale.createdAt : null,
      };
    });
  }

  private resolvePaymentMixBucket(
    rawMethod: unknown,
    rawLabel: unknown,
    rawTPag: unknown,
    customMethods: Map<string, { id: string; name: string }>,
  ): { key: string; label: string } {
    const methodText = String(rawMethod ?? '').trim();
    const labelText = String(rawLabel ?? '').trim();
    const tPagText = String(rawTPag ?? '').trim();
    const normalizedMethod = methodText.toLowerCase();
    const normalizedLabel = labelText.toLowerCase();

    // Match explicit custom payment method IDs before generic code aliases.
    const cleanCustomId = normalizedMethod.startsWith('custom:') ? methodText.slice(7).trim() : methodText;
    const customMatch = customMethods.get(cleanCustomId) || customMethods.get(cleanCustomId.toLowerCase());
    if (customMatch) {
      return { key: `custom:${customMatch.id}`, label: customMatch.name };
    }

    if (PAYMENT_MIX_ALIASES[normalizedMethod]) {
      return PAYMENT_MIX_ALIASES[normalizedMethod];
    }
    if (normalizedLabel && PAYMENT_MIX_ALIASES[normalizedLabel]) {
      return PAYMENT_MIX_ALIASES[normalizedLabel];
    }

    if (!normalizedMethod || normalizedMethod === 'outros' || normalizedMethod === 'other' || normalizedMethod === 'outro') {
      if (tPagText === '01') return { key: 'dinheiro', label: 'Dinheiro' };
      if (tPagText === '03') return { key: 'credito', label: 'Cartão de Crédito' };
      if (tPagText === '04') return { key: 'debito', label: 'Cartão de Débito' };
      if (tPagText === '17') return { key: 'pix', label: 'Pix' };
    }

    if (labelText && normalizedLabel !== 'outros' && normalizedLabel !== 'outro' && normalizedLabel !== 'other') {
      const fallbackKey =
        normalizedMethod && normalizedMethod !== 'outros' && normalizedMethod !== 'other' && normalizedMethod !== 'outro'
          ? normalizedMethod
          : `label:${normalizedLabel}`;
      return { key: fallbackKey, label: labelText };
    }

    if (methodText && normalizedMethod !== 'outros' && normalizedMethod !== 'other' && normalizedMethod !== 'outro') {
      return { key: `method:${normalizedMethod}`, label: methodText };
    }

    return { key: 'outros', label: 'Outros' };
  }

  async getMetrics(period: string = 'today', customFrom?: string, customTo?: string) {
    const prisma = await this.prisma();
    const now = new Date();
    let start: Date;
    let end: Date = new Date();
    let prevStart: Date;
    let prevEnd: Date;

    if (customFrom || customTo || period === 'custom') {
      const validDay = (value?: string) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        Number.isFinite(new Date(`${value}T12:00:00Z`).getTime()) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value);
      if (!validDay(customFrom) || !validDay(customTo) || customFrom! > customTo!) {
        throw new BadRequestException('Informe datas válidas, com a data inicial anterior ou igual à final.');
      }
      start = new Date(`${customFrom}T00:00:00.000-03:00`);
      end = new Date(`${customTo}T23:59:59.999-03:00`);
      const durationMs = end.getTime() - start.getTime();
      prevEnd = new Date(start.getTime() - 1);
      prevStart = new Date(prevEnd.getTime() - durationMs);
    } else if (period === 'yesterday') {
      const todayBr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
      const todayStart = new Date(`${todayBr}T00:00:00.000-03:00`);
      const yDate = new Date(todayStart.getTime() - 12 * 3_600_000);
      const yBr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(yDate);
      start = new Date(`${yBr}T00:00:00.000-03:00`);
      end = new Date(`${yBr}T23:59:59.999-03:00`);

      const beforeYDate = new Date(start.getTime() - 12 * 3_600_000);
      const beforeYBr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(beforeYDate);
      prevStart = new Date(`${beforeYBr}T00:00:00.000-03:00`);
      prevEnd = new Date(`${beforeYBr}T23:59:59.999-03:00`);
    } else if (period === 'last_month') {
      start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);

      prevStart = new Date(now.getFullYear(), now.getMonth() - 2, 1, 0, 0, 0, 0);
      prevEnd = new Date(now.getFullYear(), now.getMonth() - 1, 0, 23, 59, 59, 999);
    } else if (period === 'month') {
      start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      end = new Date(now);
      end.setHours(23, 59, 59, 999);

      prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      prevEnd = new Date(now.getFullYear(), now.getMonth() - 1, now.getDate(), 23, 59, 59, 999);
    } else if (period === 'year') {
      start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
      end = new Date(now);
      end.setHours(23, 59, 59, 999);

      prevStart = new Date(now.getFullYear() - 1, 0, 1, 0, 0, 0, 0);
      prevEnd = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate(), 23, 59, 59, 999);
    } else if (period === 'week') {
      start = new Date(now.getTime() - 6 * 86_400_000);
      start.setHours(0, 0, 0, 0);
      end = new Date(now);
      end.setHours(23, 59, 59, 999);

      prevStart = new Date(now.getTime() - 13 * 86_400_000);
      prevStart.setHours(0, 0, 0, 0);
      prevEnd = new Date(now.getTime() - 7 * 86_400_000);
      prevEnd.setHours(23, 59, 59, 999);
    } else {
      // today (reseta exatamente às 00:00 no fuso America/Sao_Paulo)
      const todayBr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
      start = new Date(`${todayBr}T00:00:00.000-03:00`);
      end = new Date(`${todayBr}T23:59:59.999-03:00`);

      const yDate = new Date(start.getTime() - 12 * 3_600_000);
      const yBr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(yDate);
      prevStart = new Date(`${yBr}T00:00:00.000-03:00`);
      prevEnd = new Date(`${yBr}T23:59:59.999-03:00`);
    }

    const isTodayPeriod = (!period || period === 'today') && !customFrom && !customTo;

    // 1. Busca transações do período selecionado (movimentações de gaveta restritas ao caixa de Hoje)
    const [sales, appointments, soldPackagesRaw, customPaymentMethods, cashMovements] = await Promise.all([
      prisma.sale.findMany({
        where: { createdAt: { gte: start, lte: end }, status: { not: 'cancelled' }, NOT: { source: 'ajuste_fiscal' } },
        include: {
          items: { include: { product: { select: { id: true, name: true } } } },
          payments: { select: { method: true, label: true, tPag: true, value: true, troco: true } },
        },
      }),
      prisma.petAppointment.findMany({
        where: { startsAt: { gte: start, lte: end }, status: { notIn: ['cancelled', 'no_show'] } },
        include: { services: true, professional: { select: { id: true, name: true } } },
      }),
      prisma.customerPetPackage.findMany({
        where: {
          ...packageReceiptWindow(start, end),
          paymentStatus: 'paid',
        },
        select: { finalPrice: true, paymentMethod: true, saleId: true, notes: true, createdAt: true, status: true },
      }).catch(() => []),
      prisma.tenantPaymentMethod?.findMany
        ? prisma.tenantPaymentMethod.findMany({ select: { id: true, name: true } }).catch(() => [])
        : Promise.resolve([]),
      isTodayPeriod && prisma.cashMovement?.findMany
        ? prisma.cashMovement
            .findMany({
              where: { cashRegisterId: 'petshop_cash_box', createdAt: { gte: start, lte: end } },
              orderBy: { createdAt: 'desc' },
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    // 2. Busca totais do período anterior para o comparativo
    const [prevSales, prevPackagesRaw] = await Promise.all([
      prisma.sale.findMany({
        where: { createdAt: { gte: prevStart, lte: prevEnd }, status: { not: 'cancelled' }, NOT: { source: 'ajuste_fiscal' } },
        select: { total: true },
      }),
      prisma.customerPetPackage.findMany({
        where: {
          ...packageReceiptWindow(prevStart, prevEnd),
          paymentStatus: 'paid',
          saleId: null,
        },
        select: { finalPrice: true, notes: true, createdAt: true, status: true },
      }).catch(() => []),
    ]);

    const hasReceipt = (p: any) => p.status !== 'cancelled' || Boolean(contractMetadata(p.notes).receipt);
    const soldPackages = soldPackagesRaw.filter(p => hasReceipt(p) && receivedInPeriod(p, start, end));
    const prevPackages = prevPackagesRaw.filter(p => hasReceipt(p) && receivedInPeriod(p, prevStart, prevEnd));
    let prevRevenue = 0;
    for (const s of prevSales) prevRevenue += Number(s.total || 0);
    for (const p of prevPackages) prevRevenue += packageReceivedAmount(p);
    // Appointments describe work, not cash received. Their receipts are already Sales.

    // Sale is the cash source of truth. Split its origin only for display.
    let productRevenue = 0;
    let serviceRevenue = 0;
    const productMap = new Map<string, { name: string; quantity: number; revenue: number }>();

    const customMethodMap = new Map<string, { id: string; name: string }>();
    for (const cm of Array.isArray(customPaymentMethods) ? customPaymentMethods : []) {
      if (cm?.id && cm?.name) {
        customMethodMap.set(cm.id, cm);
        customMethodMap.set(cm.id.toLowerCase(), cm);
      }
    }

    const paymentMixMap = new Map<string, { key: string; label: string; amount: number; count: number }>();
    for (const std of STANDARD_PAYMENT_MIX_METHODS) {
      paymentMixMap.set(std.key, { key: std.key, label: std.label, amount: 0, count: 0 });
    }
    const addPaymentMixEntry = (key: string, label: string, amount: number) => {
      if (amount <= 0) return;
      const current = paymentMixMap.get(key) || { key, label, amount: 0, count: 0 };
      current.amount += amount;
      current.count += 1;
      paymentMixMap.set(key, current);
    };

    let taxiPdvRevenue = 0;
    let taxiPdvCount = 0;
    const paidTaxiSaleIds = new Set<string>();

    for (const sale of sales) {
      const saleTotal = Number(sale.total || 0);
      const payments = Array.isArray((sale as any).payments) ? (sale as any).payments : [];
      if (payments.length === 0) {
        if (saleTotal > 0) {
          addPaymentMixEntry('outros', 'Outros', saleTotal);
        }
      } else {
        const rawPaymentsSum = payments.reduce((sum: number, p: any) => sum + Number(p?.value || 0), 0);
        // Demo seeds stored tendered cash (total + troco) inside Payment.value, while PDV stores net applied value.
        const deductTroco = rawPaymentsSum > saleTotal + 0.01;
        for (const p of payments) {
          const rawVal = Number(p?.value || 0);
          const trocoVal = deductTroco ? Number(p?.troco || 0) : 0;
          const netAmount = Math.max(0, rawVal - trocoVal);
          if (netAmount <= 0) continue;
          const bucket = this.resolvePaymentMixBucket(p?.method, p?.label, p?.tPag, customMethodMap);
          addPaymentMixEntry(bucket.key, bucket.label, netAmount);
        }
      }

      const saleItems = Array.isArray(sale.items) ? sale.items : [];
      for (const item of saleItems) {
        const isTaxiItem =
          item?.productId === 'petshop-taxi-dog-fee' ||
          String(item?.product?.name || (item as any)?.productName || '').trim().toLowerCase() === 'táxi dog';
        if (isTaxiItem) {
          const qty = Number(item.quantity || 1);
          const lineRev = Number(item.subtotal ?? (qty * Number(item.priceUnit || 0)));
          if (lineRev > 0) {
            taxiPdvRevenue += lineRev;
            taxiPdvCount += qty;
            paidTaxiSaleIds.add(sale.id);
          }
        }
      }

      if (sale.source === 'petshop') {
        serviceRevenue += saleTotal;
        continue;
      }
      productRevenue += saleTotal;
      for (const item of saleItems) {
        const pName = item.product?.name || (item as any).productName || 'Produto';
        const current = productMap.get(pName) || { name: pName, quantity: 0, revenue: 0 };
        current.quantity += Number(item.quantity || 1);
        current.revenue += Number(item.subtotal || (Number(item.quantity || 1) * Number(item.priceUnit || 0)));
        productMap.set(pName, current);
      }
    }

    // Métricas de serviços / Atendimentos (desconta valor já coberto por pacote para evitar duplicidade de faturamento)
    let packageCoveredSessionsCount = 0;
    const serviceMap = new Map<string, { name: string; count: number; revenue: number }>();
    const proMap = new Map<string, { name: string; count: number; revenue: number }>();
    type TaxiModeKey = 'round_trip' | 'pickup_only' | 'dropoff_only';
    const taxiByMode: Record<TaxiModeKey, { mode: TaxiModeKey; label: string; count: number; revenue: number }> = {
      round_trip: { mode: 'round_trip', label: 'Buscar e Levar (Ida e Volta)', count: 0, revenue: 0 },
      pickup_only: { mode: 'pickup_only', label: 'Somente Buscar (Ida)', count: 0, revenue: 0 },
      dropoff_only: { mode: 'dropoff_only', label: 'Somente Levar (Volta)', count: 0, revenue: 0 },
    };
    let taxiCoveredRidesCount = 0;
    const standaloneTaxiAppointments: Array<{ id: string; status: string; fee: number; mode: TaxiModeKey }> = [];

    for (const app of appointments) {
      let appServiceTotal = 0;
      for (const svc of app.services) {
        const isCoveredByPkg = svc.coverageStatus === 'reserved' || svc.coverageStatus === 'consumed';
        if (isCoveredByPkg) {
          packageCoveredSessionsCount += 1;
        }
        const rawVal = Number(svc.priceSnapshot || 0);
        // Keep service volume for operational rankings; do not add scheduled work to cash revenue.
        appServiceTotal += rawVal;

        const current = serviceMap.get(svc.nameSnapshot) || { name: svc.nameSnapshot, count: 0, revenue: 0 };
        current.count += 1;
        current.revenue += rawVal;
        serviceMap.set(svc.nameSnapshot, current);
      }

      const appTransport = parseAppointmentTransport((app as any).checkInNotes);
      if (appTransport?.enabled) {
        const modeKey: TaxiModeKey =
          appTransport.mode === 'pickup_only' || appTransport.mode === 'dropoff_only'
            ? appTransport.mode
            : 'round_trip';
        if (appTransport.coveredByPackage) {
          taxiCoveredRidesCount += 1;
        } else {
          const fee = Math.max(0, Number(appTransport.fee || 0));
          if (fee > 0) {
            standaloneTaxiAppointments.push({ id: app.id, status: app.status, fee, mode: modeKey });
          }
        }
      }

      const proName = app.professional?.name || 'Não atribuído';
      const proCurrent = proMap.get(proName) || { name: proName, count: 0, revenue: 0 };
      proCurrent.count += 1;
      proCurrent.revenue += appServiceTotal;
      proMap.set(proName, proCurrent);
    }

    // Verifica quais corridas avulsas da agenda já foram quitadas em comandas fechadas para evitar duplicidade com taxiPdvRevenue
    const paidStandaloneAppSaleMap = new Map<string, string>();
    if (standaloneTaxiAppointments.length > 0 && prisma?.comanda?.findMany) {
      try {
        const sIds = standaloneTaxiAppointments.map((a) => a.id);
        for (let i = 0; i < sIds.length; i += 50) {
          const chunk = sIds.slice(i, i + 50);
          const closedCmds = await prisma.comanda.findMany({
            where: {
              status: 'closed',
              sale: { is: { status: 'completed' } },
              OR: chunk.map((id) => ({ notes: { contains: id } })),
            },
            select: {
              notes: true,
              saleId: true,
              items: { select: { productId: true, notes: true } },
            },
          });
          for (const cmd of closedCmds) {
            if (!cmd?.notes || !cmd?.saleId) continue;
            const hasTaxiLineInCmd =
              !Array.isArray((cmd as any).items) ||
              (cmd as any).items.some(
                (ci: any) => ci?.productId === 'petshop-taxi-dog-fee' || ci?.notes === 'Táxi Dog Pet Shop',
              );
            if (!hasTaxiLineInCmd) continue;
            for (const id of chunk) {
              if (cmd.notes.includes(id) && !paidStandaloneAppSaleMap.has(id)) {
                paidStandaloneAppSaleMap.set(id, cmd.saleId);
              }
            }
          }
        }
      } catch {
        // Mantém resiliência caso consulta auxiliar de comandas falhe
      }
    }

    let taxiAgendaDeliveredRevenue = 0;
    let taxiAgendaDeliveredCount = 0;
    let taxiAgendaPendingRevenue = 0;
    let taxiAgendaPendingCount = 0;
    let accountedPdvRevenue = 0;
    let accountedPdvCount = 0;

    for (const aptTaxi of standaloneTaxiAppointments) {
      const paidSaleId = paidStandaloneAppSaleMap.get(aptTaxi.id);
      if (paidSaleId) {
        if (paidTaxiSaleIds.has(paidSaleId)) {
          taxiByMode[aptTaxi.mode].count += 1;
          taxiByMode[aptTaxi.mode].revenue += aptTaxi.fee;
          accountedPdvRevenue += aptTaxi.fee;
          accountedPdvCount += 1;
        }
        continue;
      }
      if (aptTaxi.status === 'delivered') {
        taxiAgendaDeliveredRevenue += aptTaxi.fee;
        taxiAgendaDeliveredCount += 1;
      } else {
        taxiAgendaPendingRevenue += aptTaxi.fee;
        taxiAgendaPendingCount += 1;
      }
      taxiByMode[aptTaxi.mode].count += 1;
      taxiByMode[aptTaxi.mode].revenue += aptTaxi.fee;
    }

    if (taxiPdvRevenue > accountedPdvRevenue + 0.009) {
      const remainderRev = taxiPdvRevenue - accountedPdvRevenue;
      const remainderCount = Math.max(0, taxiPdvCount - accountedPdvCount);
      taxiByMode.round_trip.revenue += remainderRev;
      taxiByMode.round_trip.count += remainderCount > 0 ? remainderCount : 1;
    }

    // Receita de pacotes contratados e pagos no período
    let packageRevenue = 0;
    let directPaidPackagesCount = 0;
    let taxiPackageRevenue = 0;
    let taxiPackageCount = 0;
    for (const p of soldPackages) {
      const pkgVal = packageReceivedAmount(p);
      if (!(p as any).saleId) {
        directPaidPackagesCount += 1;
        packageRevenue += pkgVal;
        if (pkgVal > 0) {
          const receipt = contractMetadata((p as any).notes).receipt;
          const payments = Array.isArray(receipt?.payments) ? receipt.payments : [{ method: (p as any).paymentMethod, amount: pkgVal }];
          for (const payment of payments) {
            const bucket = this.resolvePaymentMixBucket(payment.method, undefined, undefined, customMethodMap);
            addPaymentMixEntry(bucket.key, bucket.label, Number(payment.amount));
          }
        }
      }

      const rawNotes = (p as any).notes;
      if (typeof rawNotes === 'string' && rawNotes.trim().startsWith('{')) {
        try {
          const parsedNotes = JSON.parse(rawNotes);
          const pkgTransport = parsedNotes?.transport;
          if (pkgTransport?.enabled) {
            const modeKey: TaxiModeKey =
              pkgTransport.mode === 'pickup_only' || pkgTransport.mode === 'dropoff_only'
                ? pkgTransport.mode
                : 'round_trip';
            const rawFee = Math.max(0, Number(pkgTransport.fee || 0));
            const effectiveFee = Math.min(pkgVal, rawFee);
            if (effectiveFee > 0) {
              taxiPackageRevenue += effectiveFee;
              taxiPackageCount += 1;
              taxiByMode[modeKey].count += 1;
              taxiByMode[modeKey].revenue += effectiveFee;
            }
          }
        } catch {}
      }
    }

    const totalRevenue = productRevenue + serviceRevenue + packageRevenue;
    const totalTransactions = sales.length + directPaidPackagesCount;
    const averageTicket = totalTransactions > 0 ? totalRevenue / totalTransactions : 0;

    const vsPreviousPeriod = prevRevenue > 0
      ? Number((((totalRevenue - prevRevenue) / prevRevenue) * 100).toFixed(1))
      : null;

    // Horários e Dias Mais Movimentados
    const byHour: Record<number, number> = {};
    for (let h = 0; h < 24; h++) byHour[h] = 0;

    const byDayOfWeek: Record<number, { day: string; count: number; revenue: number }> = {
      0: { day: 'Dom', count: 0, revenue: 0 },
      1: { day: 'Seg', count: 0, revenue: 0 },
      2: { day: 'Ter', count: 0, revenue: 0 },
      3: { day: 'Qua', count: 0, revenue: 0 },
      4: { day: 'Qui', count: 0, revenue: 0 },
      5: { day: 'Sex', count: 0, revenue: 0 },
      6: { day: 'Sáb', count: 0, revenue: 0 },
    };

    for (const sale of sales) {
      const saleDate = new Date(sale.createdAt);
      const brDate = new Date(saleDate.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
      const val = Number(sale.total || 0);

      const hour = brDate.getHours();
      byHour[hour] = (byHour[hour] || 0) + val;

      const dow = brDate.getDay();
      byDayOfWeek[dow].count += 1;
      byDayOfWeek[dow].revenue += val;
    }

    for (const app of appointments) {
      const appDate = new Date(app.startsAt);
      const brDate = new Date(appDate.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
      let appVal = 0;
      for (const svc of app.services) {
        const rawVal = Number(svc.priceSnapshot || 0);
        appVal += rawVal;
      }

      const hour = brDate.getHours();
      byHour[hour] = (byHour[hour] || 0) + appVal;

      const dow = brDate.getDay();
      byDayOfWeek[dow].count += 1;
      byDayOfWeek[dow].revenue += appVal;
    }

    const topServices = Array.from(serviceMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 8);

    const topProducts = Array.from(productMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 8);

    const professionals = Array.from(proMap.values())
      .sort((a, b) => b.count - a.count);

    const standardKeys = new Set(STANDARD_PAYMENT_MIX_METHODS.map((m) => m.key));
    const mixTotalRaw = Array.from(paymentMixMap.values()).reduce((sum, entry) => sum + entry.amount, 0);
    const paymentMix = Array.from(paymentMixMap.values())
      .filter((entry) => entry.amount > 0 || entry.count > 0 || standardKeys.has(entry.key))
      .map((entry) => ({
        key: entry.key,
        label: entry.label,
        amount: Number(entry.amount.toFixed(2)),
        count: entry.count,
        percentage: mixTotalRaw > 0 ? Number(((entry.amount / mixTotalRaw) * 100).toFixed(1)) : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    const cashSalesAmount = Number((paymentMixMap.get('dinheiro')?.amount || 0).toFixed(2));
    let totalCashIn = 0;
    let totalCashOut = 0;
    const formattedMovements = (Array.isArray(cashMovements) ? cashMovements : []).map((m: any) => {
      const val = Number(m?.value || 0);
      const movType = m?.type === 'OUT' ? 'OUT' : 'IN';
      if (movType === 'IN') totalCashIn += val;
      else totalCashOut += val;
      return {
        id: m.id,
        type: movType as 'IN' | 'OUT',
        value: Number(val.toFixed(2)),
        reason: m.reason || '',
        createdAt: m.createdAt,
      };
    });
    totalCashIn = Number(totalCashIn.toFixed(2));
    totalCashOut = Number(totalCashOut.toFixed(2));
    const netCashBalance = Number((cashSalesAmount + totalCashIn - totalCashOut).toFixed(2));

    return {
      period,
      start: start.toISOString(),
      end: end.toISOString(),
      previousPeriod: {
        start: prevStart.toISOString(),
        end: prevEnd.toISOString(),
        revenue: prevRevenue,
        vsPreviousPeriod,
      },
      totals: {
        totalRevenue,
        productRevenue,
        serviceRevenue,
        packageSalesRevenue: packageRevenue,
        packageCoveredSessionsCount,
        salesCount: sales.length,
        appointmentsCount: appointments.length,
        totalTransactions,
        averageTicket,
      },
      paymentMix,
      cashDrawer: isTodayPeriod
        ? {
            cashSalesAmount,
            totalIn: totalCashIn,
            totalOut: totalCashOut,
            netCashBalance,
            movements: formattedMovements,
          }
        : undefined,
      byHour,
      byDayOfWeek: Object.values(byDayOfWeek),
      topServices,
      topProducts,
      professionals,
      taxiDog: {
        totalRevenue: Number(
          (taxiPackageRevenue + taxiPdvRevenue + taxiAgendaDeliveredRevenue + taxiAgendaPendingRevenue).toFixed(2),
        ),
        confirmedRevenue: Number((taxiPackageRevenue + taxiPdvRevenue).toFixed(2)),
        packageRevenue: Number(taxiPackageRevenue.toFixed(2)),
        packageCount: taxiPackageCount,
        pdvRevenue: Number(taxiPdvRevenue.toFixed(2)),
        pdvCount: taxiPdvCount,
        agendaDeliveredRevenue: Number(taxiAgendaDeliveredRevenue.toFixed(2)),
        agendaDeliveredCount: taxiAgendaDeliveredCount,
        agendaPendingRevenue: Number(taxiAgendaPendingRevenue.toFixed(2)),
        agendaPendingCount: taxiAgendaPendingCount,
        coveredByPackageRidesCount: taxiCoveredRidesCount,
        standaloneRidesCount: taxiPdvCount + taxiAgendaDeliveredCount + taxiAgendaPendingCount,
        byMode: Object.values(taxiByMode).map((entry) => ({
          mode: entry.mode,
          label: entry.label,
          count: entry.count,
          revenue: Number(entry.revenue.toFixed(2)),
        })),
      },
    };
  }

  async addCashMovement(body: any, req?: any) {
    const prisma = await this.prisma();
    const rawType = String(body?.type ?? '').trim().toUpperCase();
    if (rawType !== 'IN' && rawType !== 'OUT') {
      throw new BadRequestException('Tipo de movimentação inválido. Use IN (entrada/abertura) ou OUT (sangria/retirada).');
    }
    const val = Number(body?.value);
    if (!Number.isFinite(val) || val <= 0) {
      throw new BadRequestException('Informe um valor maior que zero.');
    }
    const cleanReason = requiredText(body?.reason, 'Observação');

    let actorName: string | null = null;
    try {
      const actor = req?.headers?.['x-operator-token'] ? await this.commissions.sessionOperator(req) : null;
      actorName = actor?.name || req?.user?.name || null;
    } catch {
      actorName = req?.user?.name || null;
    }

    const finalReason = actorName && !cleanReason.includes(`(${actorName})`)
      ? `${cleanReason} · ${actorName}`
      : cleanReason;

    const registerId = 'petshop_cash_box';
    await prisma.cashRegister.upsert({
      where: { id: registerId },
      update: {},
      create: {
        id: registerId,
        status: 'closed',
        openingValue: new Prisma.Decimal(0),
      },
    });

    const created = await prisma.cashMovement.create({
      data: {
        cashRegisterId: registerId,
        type: rawType,
        value: new Prisma.Decimal(val.toFixed(2)),
        reason: finalReason,
      },
    });

    return {
      id: created.id,
      type: created.type as 'IN' | 'OUT',
      value: Number(created.value),
      reason: created.reason || '',
      createdAt: created.createdAt,
    };
  }

  async removeCashMovement(id: string) {
    const prisma = await this.prisma();
    const movement = await prisma.cashMovement.findUnique({ where: { id } });
    if (!movement) {
      throw new NotFoundException('Movimentação de caixa não encontrada.');
    }
    if (movement.cashRegisterId !== 'petshop_cash_box') {
      throw new ForbiddenException('Só é permitido remover movimentações do caixa do Pet Shop.');
    }
    const todayBr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const todayStart = new Date(`${todayBr}T00:00:00.000-03:00`);
    const todayEnd = new Date(`${todayBr}T23:59:59.999-03:00`);
    const createdAt = new Date(movement.createdAt);
    if (createdAt < todayStart || createdAt > todayEnd) {
      throw new BadRequestException('Só é permitido remover movimentações do caixa de hoje.');
    }
    await prisma.cashMovement.delete({ where: { id } });
    return { success: true };
  }

  async listTutors(search?: string, complete = false) {
    const prisma = await this.prisma();
    const query = String(search ?? '').trim();
    return prisma.customer.findMany({
      where: query ? { OR: [{ name: { contains: query } }, { phone: { contains: query } }, { cpfCnpj: { contains: query } }] } : undefined,
      include: {
        pets: { where: { active: true }, orderBy: { name: 'asc' } },
        petPackages: {
          where: { status: 'active' },
          include: { items: true, pet: { select: { id: true, name: true } } },
          orderBy: { expiresAt: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
      take: complete ? undefined : 200,
    });
  }

  async searchTutorsForBooking(search?: string) {
    const query = String(search ?? '').trim();
    if (query.length < 2) return [];
    const prisma = await this.prisma();
    return prisma.customer.findMany({
      where: { OR: [{ name: { contains: query } }, { phone: { contains: query.replace(/\D/g, '') || query } }] },
      select: { id: true, name: true, phone: true },
      orderBy: { name: 'asc' },
      take: 20,
    });
  }

  async listFrequentTutorsForBooking() {
    const prisma = await this.prisma();
    const visitFilter = {
      startsAt: { lte: new Date() },
      status: { in: ['checked_in', 'bathing', 'grooming', 'finishing', 'ready', 'delivered'] },
      pet: { is: { active: true } },
    };
    const ranked = await prisma.petAppointment.groupBy({
      by: ['customerId'],
      where: visitFilter,
      _count: { id: true },
      _max: { startsAt: true },
      orderBy: [{ _count: { id: 'desc' } }, { _max: { startsAt: 'desc' } }],
      take: 8,
    });
    if (!ranked.length) return [];

    const customers = await prisma.customer.findMany({
      where: { id: { in: ranked.map(row => row.customerId) } },
      select: { id: true, name: true, phone: true, photoUrl: true },
    });
    const byId = new Map(customers.map(customer => [customer.id, customer]));
    return Promise.all(ranked.flatMap(row => {
      const customer = byId.get(row.customerId);
      if (!customer || !row._max.startsAt) return [];
      return [{ customer, row }];
    }).map(async ({ customer, row }) => {
      const lastAppointment = await prisma.petAppointment.findFirst({
        where: { ...visitFilter, customerId: customer.id },
        orderBy: { startsAt: 'desc' },
        select: { pet: { select: { id: true, name: true, species: true, photoUrl: true } } },
      });
      return {
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        photoUrl: customer.photoUrl,
        pet: lastAppointment?.pet ?? null,
        appointmentsCount: row._count.id,
        lastVisitAt: row._max.startsAt,
      };
    }));
  }

  async listBookingTutorDirectory(pageInput?: string) {
    const page = Number(pageInput ?? '1');
    if (!Number.isInteger(page) || page < 1 || page > 1000) throw new BadRequestException('Página inválida.');
    const prisma = await this.prisma();
    const rows = await prisma.customer.findMany({
      select: { id: true, name: true, phone: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * 20,
      take: 21,
    });
    return { items: rows.slice(0, 20), page, hasMore: rows.length > 20 };
  }

  private tutorData(data: any) {
    const phone = requiredText(data?.phone, 'Telefone').replace(/\D/g, '');
    if (phone.length < 10 || phone.length > 15) throw new BadRequestException('Informe um telefone válido com DDD.');
    return {
      name: requiredText(data?.name, 'Nome'), phone,
      cpfCnpj: optionalText(data?.cpfCnpj), address: optionalText(data?.address),
      reference: optionalText(data?.reference), email: optionalText(data?.email), notes: optionalText(data?.notes), photoUrl: optionalText(data?.photoUrl),
      whatsappOptIn: data?.whatsappOptIn === undefined ? true : Boolean(data.whatsappOptIn),
    };
  }

  async createTutor(data: any) {
    const prisma = await this.prisma();
    return prisma.customer.create({ data: this.tutorData(data) }).catch(error => {
      if (error?.code === 'P2002') throw new ConflictException('Já existe um tutor com este telefone ou documento. Localize o cadastro existente.');
      throw error;
    });
  }

  async findReceptionTutor(phoneInput: string) {
    const phone = requiredText(phoneInput, 'Telefone').replace(/\D/g, '');
    if (phone.length < 10 || phone.length > 15) throw new BadRequestException('Informe o telefone completo com DDD.');
    const prisma = await this.prisma();
    return prisma.customer.findUnique({ where: { phone }, select: { id: true, name: true, phone: true } });
  }

  async registerReception(body: any) {
    const prisma = await this.prisma();
    const customerId = body?.customerId ? requiredText(body.customerId, 'Tutor') : null;
    const tutorData = customerId ? null : this.tutorData(body?.tutor);
    if (customerId && !body?.pet) throw new BadRequestException('Informe o pet a cadastrar para este tutor.');
    const petData = body?.pet ? this.petData({ ...body.pet, name: requiredText(body.pet.name, 'Nome do pet'), species: requiredText(body.pet.species, 'Espécie') }) : null;
    if (petData && !['dog', 'cat', 'bird', 'other'].includes(petData.species)) throw new BadRequestException('Espécie inválida.');
    try {
      return await prisma.$transaction(async tx => {
        const tutor = customerId ? await tx.customer.findUnique({ where: { id: customerId } }) : await tx.customer.create({ data: tutorData! });
        if (!tutor) throw new BadRequestException('Tutor não encontrado.');
        const pet = petData ? await tx.pet.create({ data: { ...petData, customerId: tutor.id }, include: { customer: true } }) : null;
        return {
          tutor: {
            id: tutor.id,
            name: tutor.name,
            phone: tutor.phone,
            address: tutor.address ?? null,
            reference: tutor.reference ?? null,
          },
          pet,
        };
      });
    } catch (error: any) {
      if (error?.code === 'P2002') throw new ConflictException('Já existe um tutor com este telefone ou documento. Use Buscar por telefone para aproveitar o cadastro.');
      throw error;
    }
  }

  async updateTutor(id: string, data: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const exists = await prisma.customer.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Tutor não encontrado.');
    const phone = data.phone === undefined ? undefined : requiredText(data.phone, 'Telefone').replace(/\D/g, '');
    const nextAddressOpt = optionalText(data.address);
    const nextRefOpt = optionalText(data.reference);
    const runInTx = async (fn: (tx: any) => Promise<any>) =>
      typeof prisma.$transaction === 'function'
        ? prisma.$transaction(fn, { timeout: 60_000, maxWait: 10_000 })
        : fn(prisma);

    return runInTx(async tx => {
      // Trava tutor, agendamentos e pacotes abertos antes de qualquer leitura da transação (MySQL REPEATABLE READ).
      if (data.syncOpenBookings !== false) await lockOpenRecordsForCustomerInTx(tx, id);
      const lockedTutor =
        typeof tx.customer?.findUnique === 'function'
          ? await tx.customer.findUnique({ where: { id }, select: { address: true, reference: true } })
          : null;
      const previousTutor = lockedTutor || exists;
      const updated = await tx.customer.update({
        where: { id },
        data: {
          name: data.name === undefined ? undefined : requiredText(data.name, 'Nome'),
          phone,
          cpfCnpj: optionalText(data.cpfCnpj),
          address: nextAddressOpt,
          reference: nextRefOpt,
          email: optionalText(data.email),
          notes: optionalText(data.notes),
          photoUrl: optionalText(data.photoUrl),
          whatsappOptIn: data.whatsappOptIn === undefined ? undefined : Boolean(data.whatsappOptIn),
        },
      });

      const syncSummary =
        data.syncOpenBookings === false
          ? { updatedAppointmentsCount: 0, updatedPackagesCount: 0 }
          : await syncTutorUpdatesToOpenRecordsInTx(tx, {
              customerId: id,
              previousAddress: String(previousTutor.address || '').trim(),
              previousReference: String(previousTutor.reference || '').trim(),
              nextAddress: String(updated.address || '').trim(),
              nextReference: String(updated.reference || '').trim(),
              addressSubmitted: data.address !== undefined,
              referenceSubmitted: data.reference !== undefined,
              actorId: userId || null,
            });

      return { ...updated, syncSummary };
    });
  }

  async createPortalLink(customerId: string, rotate = false) {
    const prisma = await this.prisma();
    const { tenantId } = this.tenantContext.get();
    const [customer, tenant] = await Promise.all([
      prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, phone: true } }),
      this.ensureTenantPublicId(tenantId),
    ]);
    if (!customer) throw new NotFoundException('Tutor não encontrado.');

    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 30 * 86_400_000);
    await prisma.$transaction([
      ...(rotate ? [prisma.petPortalAccessToken.updateMany({ where: { customerId, revokedAt: null }, data: { revokedAt: new Date() } })] : []),
      prisma.petPortalAccessToken.create({ data: { customerId, tokenHash, expiresAt } }),
    ]);
    return {
      path: `/cliente-pet/${tenant.tvPublicId}#token=${token}`,
      expiresAt,
      customer: { id: customer.id, name: customer.name, phone: customer.phone },
      shopName: tenant.nomeFantasia || tenant.name,
    };
  }

  private async ensureTenantPublicId(tenantId: string, readOnly = false) {
    const tenant = await this.heart.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, tvPublicId: true, nomeFantasia: true, name: true },
    });
    if (!tenant) throw new NotFoundException('Empresa não encontrada.');
    if (readOnly || tenant.tvPublicId) return tenant;

    const generated = randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
    return this.heart.tenant.update({
      where: { id: tenantId },
      data: { tvPublicId: generated },
      select: { id: true, tvPublicId: true, nomeFantasia: true, name: true },
    });
  }

  async getPortalConfig(readOnly = false) {
    const prisma = await this.prisma();
    const { tenantId } = this.tenantContext.get();
    const [tenant, row] = await Promise.all([
      this.ensureTenantPublicId(tenantId, readOnly),
      prisma.tenantSettings.findUnique({ where: { id: PORTAL_CONFIG_SETTINGS_ID } }),
    ]);
    const { configured, config } = hydratePortalConfig(row);
    const appUrl = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
    const publicBookingPath = tenant.tvPublicId ? `/agendar/${tenant.tvPublicId}` : null;
    return {
      configured,
      ...config,
      tvPublicId: tenant.tvPublicId,
      shopName: tenant.nomeFantasia || tenant.name,
      publicBookingPath,
      publicBookingUrl: appUrl && publicBookingPath ? `${appUrl}${publicBookingPath}` : null,
    };
  }

  async updatePortalConfig(body: any) {
    const prisma = await this.prisma();
    const { tenantId } = this.tenantContext.get();
    const currentRow = await prisma.tenantSettings.findUnique({ where: { id: PORTAL_CONFIG_SETTINGS_ID } });
    const { config: currentConfig } = hydratePortalConfig(currentRow);
    const merged = sanitizePortalConfig({ ...currentConfig, ...(body || {}) });
    await prisma.tenantSettings.upsert({
      where: { id: PORTAL_CONFIG_SETTINGS_ID },
      update: { paymentMethodsConfig: serializePortalConfig(merged) as any },
      create: { id: PORTAL_CONFIG_SETTINGS_ID, paymentMethodsConfig: serializePortalConfig(merged) as any },
    });
    const tenant = await this.ensureTenantPublicId(tenantId);
    const appUrl = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
    const publicBookingPath = `/agendar/${tenant.tvPublicId}`;
    return {
      configured: true,
      ...merged,
      tvPublicId: tenant.tvPublicId,
      shopName: tenant.nomeFantasia || tenant.name,
      publicBookingPath,
      publicBookingUrl: appUrl ? `${appUrl}${publicBookingPath}` : null,
    };
  }

  async listPets(search?: string, customerId?: string, complete = false) {
    const prisma = await this.prisma();
    const query = String(search ?? '').trim();
    return prisma.pet.findMany({
      where: {
        active: true,
        ...(customerId ? { customerId } : {}),
        ...(query ? { OR: [{ name: { contains: query } }, { breed: { contains: query } }, { customer: { name: { contains: query } } }] } : {}),
      },
      include: {
        customer: true,
        vaccinations: { orderBy: [{ nextDueAt: 'asc' }, { appliedAt: 'desc' }], take: 5 },
        petPackages: {
          where: { status: 'active' },
          include: { items: true },
          orderBy: { expiresAt: 'asc' },
        },
        _count: { select: { appointments: true } },
      },
      orderBy: { name: 'asc' },
      take: complete ? undefined : 300,
    });
  }

  async getPet(id: string) {
    const prisma = await this.prisma();
    const pet = await prisma.pet.findUnique({
      where: { id },
      include: {
        customer: true,
        vaccinations: { orderBy: [{ nextDueAt: 'asc' }, { appliedAt: 'desc' }] },
        petPackages: {
          include: { items: true },
          orderBy: { createdAt: 'desc' },
        },
        appointments: {
          include: {
            services: {
              include: {
                service: true,
                customerPackage: { select: { id: true, planNameSnapshot: true } },
              },
            },
            professional: { select: { id: true, name: true } },
            commissions: {
              where: { state: { not: 'REVERSED' } },
              select: { stageKey: true, executedAt: true, operator: { select: { id: true, name: true } } },
              orderBy: { executedAt: 'asc' },
            },
            packageLedgerEvents: {
              select: { eventType: true, createdAt: true, operatorId: true, operatorName: true, reason: true },
              orderBy: { createdAt: 'asc' },
            },
          },
          orderBy: { startsAt: 'desc' },
          take: 30,
        },
      },
    });
    if (!pet) throw new NotFoundException('Pet não encontrado.');
    return {
      ...pet,
      appointments: Array.isArray(pet.appointments)
        ? pet.appointments.map((apt: any) => enrichAppointmentHistory(apt, this.pricing))
        : pet.appointments,
    };
  }

  async createPet(data: any) {
    const prisma = await this.prisma();
    const customerId = requiredText(data.customerId, 'Tutor');
    const tutor = await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!tutor) throw new BadRequestException('Tutor inválido.');
    return prisma.pet.create({ data: this.petData(data, customerId), include: { customer: true } });
  }

  async updatePet(id: string, data: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const pet = await prisma.pet.findUnique({
      where: { id },
      select: { id: true, customerId: true, name: true, species: true, size: true, coatType: true },
    });
    if (!pet) throw new NotFoundException('Pet não encontrado.');
    const runInTx = async (fn: (tx: any) => Promise<any>) =>
      typeof prisma.$transaction === 'function'
        ? prisma.$transaction(fn, { timeout: 60_000, maxWait: 10_000 })
        : fn(prisma);

    return runInTx(async tx => {
      // Trava pet, agendamentos e pacotes abertos antes de qualquer leitura da transação (MySQL REPEATABLE READ).
      if (data.syncOpenBookings !== false) await lockOpenRecordsForPetInTx(tx, id);
      // Relê o estado anterior já com a trava: outra edição simultânea pode ter mudado o pet.
      const lockedPrevious =
        typeof tx.pet?.findUnique === 'function'
          ? await tx.pet.findUnique({
              where: { id },
              select: { id: true, customerId: true, name: true, species: true, size: true, coatType: true },
            })
          : null;
      const previousPet = lockedPrevious || pet;
      const updated = await tx.pet.update({
        where: { id },
        data: this.petData(data),
        include: { customer: true },
      });

      const syncSummary =
        data.syncOpenBookings === false
          ? { updatedAppointmentsCount: 0, updatedPackagesCount: 0, recalculatedCommissionsCount: 0 }
          : await syncPetUpdatesToOpenRecordsInTx(tx, {
              pet: updated,
              previousPet,
              pricing: this.pricing,
              commissions: this.commissions,
              petSizeLabels: PET_SIZE_PT_LABELS,
              upgradeServiceId: PACKAGE_UPGRADE_SERVICE_ID,
              ensureComandaForAppointment: (txClient, appId, forceAddon, hasPaid) =>
                this.ensureComandaForAppointment(txClient, appId, forceAddon, hasPaid),
              actorId: userId || null,
            });

      return { ...updated, syncSummary };
    });
  }

  private petData(data: any, forcedCustomerId?: string): any {
    const weight = data.weight === undefined || data.weight === '' ? (data.weight === undefined ? undefined : null) : Number(data.weight);
    if (weight !== undefined && weight !== null && (!Number.isFinite(weight) || weight <= 0)) throw new BadRequestException('Peso inválido.');
    return {
      customerId: forcedCustomerId ?? data.customerId ?? undefined,
      name: data.name === undefined ? undefined : requiredText(data.name, 'Nome do pet'),
      species: data.species === undefined ? undefined : requiredText(data.species, 'Espécie'),
      breed: optionalText(data.breed), sex: optionalText(data.sex), birthDate: optionalDate(data.birthDate, 'Nascimento'),
      size: optionalText(data.size), coatType: optionalText(data.coatType), weight, color: optionalText(data.color), neutered: data.neutered === undefined ? undefined : Boolean(data.neutered),
      microchip: optionalText(data.microchip), photoUrl: optionalText(data.photoUrl), allergies: optionalText(data.allergies),
      behavior: optionalText(data.behavior), notes: optionalText(data.notes), active: data.active === undefined ? undefined : Boolean(data.active),
    };
  }

  async addVaccination(petId: string, data: any) {
    const prisma = await this.prisma();
    const pet = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true } });
    if (!pet) throw new NotFoundException('Pet não encontrado.');
    return prisma.petVaccination.create({ data: {
      petId, vaccineName: requiredText(data.vaccineName, 'Vacina'), status: data.status || 'applied',
      appliedAt: optionalDate(data.appliedAt, 'Data da aplicação'), nextDueAt: optionalDate(data.nextDueAt, 'Próxima dose'),
      batchNumber: optionalText(data.batchNumber), manufacturer: optionalText(data.manufacturer), clinic: optionalText(data.clinic),
      professional: optionalText(data.professional), notes: optionalText(data.notes), proofUrl: optionalText(data.proofUrl),
    } });
  }

  async updateVaccination(id: string, data: any) {
    const prisma = await this.prisma();
    const found = await prisma.petVaccination.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new NotFoundException('Vacina não encontrada.');
    return prisma.petVaccination.update({
      where: { id },
      data: {
        vaccineName: data.vaccineName === undefined ? undefined : requiredText(data.vaccineName, 'Vacina'),
        status: data.status === undefined ? undefined : data.status,
        appliedAt: data.appliedAt === undefined ? undefined : optionalDate(data.appliedAt, 'Data da aplicação'),
        nextDueAt: data.nextDueAt === undefined ? undefined : optionalDate(data.nextDueAt, 'Próxima dose'),
        batchNumber: data.batchNumber === undefined ? undefined : optionalText(data.batchNumber),
        manufacturer: data.manufacturer === undefined ? undefined : optionalText(data.manufacturer),
        clinic: data.clinic === undefined ? undefined : optionalText(data.clinic),
        professional: data.professional === undefined ? undefined : optionalText(data.professional),
        notes: data.notes === undefined ? undefined : optionalText(data.notes),
        proofUrl: data.proofUrl === undefined ? undefined : optionalText(data.proofUrl),
      },
    });
  }

  async removeVaccination(id: string) {
    const prisma = await this.prisma();
    const found = await prisma.petVaccination.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new NotFoundException('Vacina não encontrada.');
    await prisma.petVaccination.delete({ where: { id } });
    return { success: true };
  }

  private stageKeysSignature(list: any): string {
    if (!Array.isArray(list) || list.length === 0) return '';
    return JSON.stringify(
      list.map((st: any) =>
        typeof st === 'string'
          ? { key: st.trim().toLowerCase(), label: '' }
          : {
              key: String(st?.key || '').trim().toLowerCase(),
              label: String(st?.label || '').trim(),
            },
      ),
    );
  }

  private async collectOpenDriftedAppointments(client: any, filterServiceId?: string) {
    if (typeof client?.petAppointment?.findMany !== 'function') {
      return {
        pendingAppointments: [] as Array<{
          appointment: any;
          resolvedStages: any[];
          serviceIds: string[];
          serviceNames: string[];
        }>,
        driftedCountByServiceId: new Map<string, number>(),
        byService: [] as Array<{ serviceId: string; serviceName: string; pendingCount: number; currentStages: string[] }>,
      };
    }

    const openStatuses = ['requested', 'scheduled', 'confirmed', 'checked_in'];
    const appointments = await client.petAppointment.findMany({
      where: {
        status: { in: openStatuses },
        ...(filterServiceId ? { services: { some: { serviceId: filterServiceId, comboParentId: null } } } : {}),
      },
      include: {
        services: {
          include: {
            service: {
              select: { id: true, name: true, category: true, customStages: true },
            },
          },
        },
        commissions: {
          select: { id: true, stageKey: true },
        },
      },
      orderBy: { startsAt: 'asc' },
    });

    const pendingAppointments: Array<{
      appointment: any;
      resolvedStages: any[];
      serviceIds: string[];
      serviceNames: string[];
    }> = [];
    const driftedCountByServiceId = new Map<string, number>();
    const serviceMetaMap = new Map<string, { serviceName: string; currentStages: string[] }>();

    for (const apt of appointments) {
      if (!openStatuses.includes(apt.status)) continue;
      const hasExecutedTrackedStage = hasExecutedServiceStage(apt);
      if (hasExecutedTrackedStage) continue;

      const topLevelEntries = (apt.services || []).filter(
        (s: any) => !s.comboParentId && s.serviceId !== PACKAGE_UPGRADE_SERVICE_ID,
      );
      if (topLevelEntries.length === 0) continue;

      const topLevelServices = topLevelEntries.map((s: any) => s.service || { name: s.nameSnapshot });
      const resolvedStages = resolveChosenServicesStages(topLevelServices, this.pricing);
      if (this.stageKeysSignature(apt.customStages) === this.stageKeysSignature(resolvedStages)) {
        continue;
      }

      const uniqueServiceIds: string[] = [];
      const uniqueServiceNames: string[] = [];
      for (const entry of topLevelEntries) {
        const sid = entry.serviceId;
        const sname = entry.service?.name || entry.nameSnapshot || 'Serviço';
        if (sid && !uniqueServiceIds.includes(sid)) {
          uniqueServiceIds.push(sid);
          uniqueServiceNames.push(sname);
          driftedCountByServiceId.set(sid, (driftedCountByServiceId.get(sid) || 0) + 1);
          if (!serviceMetaMap.has(sid)) {
            const rawCatalog = Array.isArray(entry.service?.customStages) && entry.service.customStages.length
              ? entry.service.customStages
              : this.pricing.suggestStages(sname, entry.service?.category);
            serviceMetaMap.set(sid, {
              serviceName: sname,
              currentStages: rawCatalog.map((st: any) => (typeof st === 'string' ? st : st?.key)).filter(Boolean),
            });
          }
        }
      }

      pendingAppointments.push({
        appointment: apt,
        resolvedStages,
        serviceIds: uniqueServiceIds,
        serviceNames: uniqueServiceNames,
      });
    }

    const byService = [...driftedCountByServiceId.entries()]
      .map(([serviceId, pendingCount]) => {
        const meta = serviceMetaMap.get(serviceId);
        return {
          serviceId,
          serviceName: meta?.serviceName || 'Serviço',
          pendingCount,
          currentStages: meta?.currentStages || [],
        };
      })
      .sort((a, b) => b.pendingCount - a.pendingCount || a.serviceName.localeCompare(b.serviceName));

    return { pendingAppointments, driftedCountByServiceId, byService };
  }

  async listServices(includeInactive = false) {
    const prisma = await this.prisma();
    const services = await prisma.petService.findMany({
      where: includeInactive ? undefined : { active: true },
      include: {
        pricingRules: {
          orderBy: [{ size: 'asc' }, { coatType: 'asc' }],
        },
        comboItems: {
          include: {
            componentService: {
              include: {
                pricingRules: true,
              },
            },
          },
          orderBy: { order: 'asc' },
        },
        _count: {
          select: {
            appointmentItems: true,
            includedInCombos: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    const componentsMap = new Map<string, any>(services.map(s => [s.id, s]));
    const addonRows = await prisma.tenantSettings.findMany({ where: { id: { startsWith: 'petshop_addon:' } }, select: { id: true, paymentMethodsConfig: true } });
    const addonByService = new Map(addonRows.map(row => [row.id, parseAddonSettings(row.paymentMethodsConfig)]));
    const { driftedCountByServiceId } = await this.collectOpenDriftedAppointments(prisma);

    return services.map(svc => {
      const range = this.pricing.calculatePriceRange(svc, componentsMap);
      return {
        ...svc,
        ...addonByService.get(addonSettingsId(svc.id)),
        customStages: (svc as any).customStages || this.pricing.suggestStages(svc.name, svc.category),
        priceRange: range,
        driftedOpenAppointmentsCount: driftedCountByServiceId.get(svc.id) || 0,
      };
    });
  }

  async getService(id: string) {
    const prisma = await this.prisma();
    const svc = await prisma.petService.findUnique({
      where: { id },
      include: {
        pricingRules: {
          orderBy: [{ size: 'asc' }, { coatType: 'asc' }],
        },
        comboItems: {
          include: {
            componentService: {
              include: {
                pricingRules: true,
              },
            },
          },
          orderBy: { order: 'asc' },
        },
        _count: {
          select: {
            appointmentItems: true,
            includedInCombos: true,
          },
        },
      },
    });
    if (!svc) throw new NotFoundException('Serviço não encontrado.');

    const range = this.pricing.calculatePriceRange(svc);
    const addonRow = await prisma.tenantSettings.findUnique({ where: { id: addonSettingsId(id) }, select: { paymentMethodsConfig: true } });
    const scheduledOpenAppointmentsCount = prisma.petAppointment?.count
      ? await prisma.petAppointment.count({
          where: {
            status: { in: ['requested', 'scheduled', 'confirmed', 'checked_in'] },
            services: { some: { serviceId: id, comboParentId: null } },
          },
        })
      : 0;
    const protectedAppointmentsCount = prisma.petAppointment?.count
      ? await prisma.petAppointment.count({
          where: {
            status: { in: ['bathing', 'grooming', 'finishing', 'ready', 'delivered'] },
            services: { some: { serviceId: id, comboParentId: null } },
          },
        })
      : 0;
    const { pendingAppointments } = await this.collectOpenDriftedAppointments(prisma, id);
    return {
      ...svc,
      ...parseAddonSettings(addonRow?.paymentMethodsConfig),
      customStages: (svc as any).customStages || this.pricing.suggestStages(svc.name, svc.category),
      priceRange: range,
      scheduledOpenAppointmentsCount,
      protectedAppointmentsCount,
      driftedOpenAppointmentsCount: pendingAppointments.length,
    };
  }

  async getPendingStagesSync() {
    const prisma = await this.prisma();
    const { pendingAppointments, byService } = await this.collectOpenDriftedAppointments(prisma);
    return {
      totalPendingCount: pendingAppointments.length,
      byService,
    };
  }

  async syncAllPendingServiceStages(body?: any, req?: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const displayName =
      (await this.resolveUserDisplayName(prisma, userId, req)) ||
      req?.user?.name ||
      req?.user?.email ||
      'Administrador';
    const filterServiceId = optionalText(body?.serviceId) || undefined;
    const nowIso = new Date().toISOString();

    return prisma.$transaction(async tx => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM pet_appointments WHERE status IN ('requested', 'scheduled', 'confirmed', 'checked_in') ORDER BY id FOR UPDATE`,
        );
      }

      const { pendingAppointments, byService } = await this.collectOpenDriftedAppointments(tx, filterServiceId);
      const updatedServiceIds = new Set<string>();
      let updatedCount = 0;

      for (const item of pendingAppointments) {
        const apt = item.appointment;
        const existingHistory = Array.isArray(apt.stageHistory) ? [...(apt.stageHistory as any[])] : [];
        existingHistory.push({
          kind: 'service_stages_synced',
          status: apt.status,
          label: `Etapas atualizadas: ${item.serviceNames.join(' + ')}`,
          notes: 'Etapas sincronizadas em lote com o cadastro atual do serviço.',
          at: nowIso,
          userId: userId || null,
          userName: displayName,
        });

        await tx.petAppointment.update({
          where: { id: apt.id },
          data: {
            customStages: item.resolvedStages,
            stageHistory: existingHistory,
          },
        });
        updatedCount += 1;
        for (const sid of item.serviceIds) updatedServiceIds.add(sid);
      }

      return {
        updatedCount,
        updatedServicesCount: updatedServiceIds.size,
        byService,
      };
    }, { timeout: 60_000, maxWait: 10_000 });
  }

  async calculateServicePrice(id: string, criteria: any) {
    const prisma = await this.prisma();
    const svc = await prisma.petService.findUnique({
      where: { id },
      include: {
        pricingRules: true,
        comboItems: {
          include: {
            componentService: {
              include: {
                pricingRules: true,
              },
            },
          },
        },
      },
    });
    if (!svc) throw new NotFoundException('Serviço não encontrado.');

    let species = criteria?.species;
    let size = criteria?.size;
    let coatType = criteria?.coatType;

    if (criteria?.petId) {
      const pet = await prisma.pet.findUnique({
        where: { id: String(criteria.petId) },
        select: { id: true, name: true, species: true, size: true, coatType: true },
      });
      if (pet) {
        if (!species) species = pet.species;
        if (!size) size = pet.size;
        if (!coatType) coatType = pet.coatType;
      }
    }

    const resolution = this.pricing.resolvePriceAndDuration(svc, { species, size, coatType });
    return {
      serviceId: svc.id,
      serviceName: svc.name,
      serviceType: svc.serviceType,
      criteria: { species, size, coatType },
      ...resolution,
    };
  }

  async ensureServiceProductBacking(prisma: any, service: { id: string; name: string; price: number | any; active?: boolean }) {
    let servicosCat = await prisma.category.findFirst({
      where: { name: 'Serviços' },
    });
    if (!servicosCat) {
      servicosCat = await prisma.category.create({
        data: { name: 'Serviços' },
      });
    }

    return prisma.product.upsert({
      where: { id: service.id },
      update: {
        name: service.name,
        priceSell: new Prisma.Decimal(service.price),
        active: service.active !== false,
        categoryId: servicosCat.id,
      },
      create: {
        id: service.id,
        name: service.name,
        priceSell: new Prisma.Decimal(service.price),
        priceCost: new Prisma.Decimal(0),
        stock: new Prisma.Decimal(99999),
        unit: 'SV',
        active: service.active !== false,
        categoryId: servicosCat.id,
        emiteNfce: false,
      },
    });
  }

  async ensureComandaForAppointment(prisma: any, appointmentId: string, forceAddonFlag = false, hasPaidSale = false) {
    const appointment = await prisma.petAppointment.findUnique({
      where: { id: appointmentId },
      include: {
        pet: true,
        customer: true,
        professional: { select: { id: true, name: true } },
        services: true,
      },
    });

    if (!appointment) return null;
    const lastPaidSale = hasPaidSale ? await prisma.comanda.findFirst({
      where: { notes: { contains: appointmentId }, status: 'closed', sale: { is: { status: 'completed' } } },
      orderBy: { sale: { createdAt: 'desc' } },
      select: { sale: { select: { createdAt: true } } },
    }) : null;
    const history = Array.isArray(appointment.stageHistory) ? appointment.stageHistory : [];

    // Filtra apenas os serviços com saldo avulso, sem componentes de combo.
    const payableServices = (appointment.services || []).filter(
      (svc: any) =>
        svc.coverageStatus !== 'reserved' &&
        svc.coverageStatus !== 'consumed' &&
        svc.comboParentId === null &&
        (!forceAddonFlag || (!svc.chargedSaleId && (!hasPaidSale || history.some((entry: any) =>
          entry?.kind === 'service_added' && entry.appointmentServiceId === svc.id &&
          new Date(entry.at).getTime() > (lastPaidSale?.sale?.createdAt?.getTime() || 0))))) &&
        Number(svc.priceSnapshot) > Number(svc.coveredAmount || 0),
    );

    const transport = parseAppointmentTransport(appointment.checkInNotes);
    const taxiAddedAfterLastPayment = history.some((entry: any) => entry?.kind === 'taxi_added' &&
      new Date(entry.at).getTime() > (lastPaidSale?.sale?.createdAt?.getTime() || 0));
    const transportFee = (!forceAddonFlag || !hasPaidSale || taxiAddedAfterLastPayment) && transport && !transport.coveredByPackage ? Number(transport.fee) : 0;
    const taxiProductId = 'petshop-taxi-dog-fee';
    const serviceNote = 'Serviço Pet Shop';
    const taxiNote = 'Táxi Dog Pet Shop';
    const payableLines = payableServices.map((svc: any) => ({
      productId: svc.serviceId,
      name: svc.nameSnapshot,
      price: new Prisma.Decimal(svc.priceSnapshot).sub(new Prisma.Decimal(svc.coveredAmount || 0)).toDecimalPlaces(2),
      notes: `${serviceNote}:${svc.id}`,
    }));
    if (transportFee > 0) {
      payableLines.push({ productId: taxiProductId, name: 'Táxi Dog', price: new Prisma.Decimal(transportFee).toDecimalPlaces(2), notes: taxiNote });
    }

    // Um atendimento coberto por pacote ainda pode ter Táxi Dog avulso.
    if (payableLines.length === 0) {
      return null;
    }

    const expectedTotal = payableLines.reduce((sum, line) => sum.add(line.price), new Prisma.Decimal(0));
    const itemData = (line: typeof payableLines[number]) => ({
      productId: line.productId,
      quantity: new Prisma.Decimal(1),
      unitPrice: line.price,
      totalPrice: line.price,
      notes: line.notes,
      stockDeducted: true,
      kdsStatus: 'READY',
    });

    // Se já existe comanda aberta ou aguardando pagamento para este agendamento, promove para waiting_payment se necessário
    const existing = await prisma.comanda.findFirst({
      where: {
        status: { in: ['open', 'waiting_payment'] },
        notes: { contains: appointment.id },
      },
      include: { items: true },
    });

    if (existing) {
      const activeItems = existing.items.filter((item: any) => item.status === 'active');
      const isAuto = (item: any) => item.notes === serviceNote || String(item.notes || '').startsWith(`${serviceNote}:`) || item.notes === taxiNote;
      const autoItems = activeItems.filter(isAuto);
      const manualItems = activeItems.filter((item: any) => !isAuto(item));
      const itemKey = (productId: string, price: any, quantity: any, notes: string) =>
        `${productId}:${new Prisma.Decimal(price).toFixed(2)}:${new Prisma.Decimal(quantity).toFixed(3)}:${notes}`;
      const currentKeys = autoItems.map((item: any) => itemKey(item.productId, item.totalPrice, item.quantity, item.notes)).sort();
      const expectedKeys = payableLines.map(line => itemKey(line.productId, line.price, 1, line.notes)).sort();
      const changed = currentKeys.length !== expectedKeys.length || currentKeys.some((key: string, index: number) => key !== expectedKeys[index]);

      if (changed) {
        for (const line of payableLines) {
          await this.ensureServiceProductBacking(prisma, {
            id: line.productId,
            name: line.productId === PACKAGE_UPGRADE_SERVICE_ID ? 'Diferença / Adicional de Pacote' : line.name,
            price: line.price,
            active: true,
          });
        }
        if (autoItems.length) {
          await prisma.comandaItem.updateMany({
            where: { id: { in: autoItems.map((item: any) => item.id) } },
            data: { status: 'removed', removedAt: new Date(), removalReason: 'Atendimento atualizado antes do pagamento' },
          });
        }
        await prisma.comandaItem.createMany({ data: payableLines.map(line => ({ comandaId: existing.id, ...itemData(line) })) });
      }
      const total = manualItems.reduce((sum: Prisma.Decimal, item: any) => sum.add(new Prisma.Decimal(item.totalPrice)), expectedTotal);
      let nextNotes: string | undefined;
      if (forceAddonFlag && typeof existing.notes === 'string' && existing.notes.startsWith('PET2:')) {
        try {
          const parsed = JSON.parse(existing.notes.slice(5));
          if (!parsed?.addon) {
            const updatedStr = `PET2:${JSON.stringify({ ...parsed, addon: 1 })}`;
            nextNotes = updatedStr.length <= 180 ? updatedStr : `PET2:${JSON.stringify({ v: 2, a: appointment.id, addon: 1 })}`;
          }
        } catch {}
      }
      return prisma.comanda.update({
        where: { id: existing.id },
        data: { status: 'waiting_payment', total, ...(nextNotes ? { notes: nextNotes } : {}) },
        include: { items: true },
      });
    }

    // Garante que todos os serviços cobráveis do agendamento existam como produto no PDV
    for (const line of payableLines) {
      await this.ensureServiceProductBacking(prisma, {
        id: line.productId,
        name: line.productId === PACKAGE_UPGRADE_SERVICE_ID ? 'Diferença / Adicional de Pacote' : line.name,
        price: line.price,
        active: true,
      });
    }

    const total = expectedTotal;

    const petName = (appointment.pet?.name || 'Pet').trim();
    let baseNumber = `Atendimento: ${petName}`;
    if (baseNumber.length > 40) baseNumber = baseNumber.slice(0, 40);

    const conflicting = await prisma.comanda.findFirst({
      where: {
        number: baseNumber,
        status: { in: ['open', 'waiting_payment'] },
      },
    });

    let finalNumber = baseNumber;
    if (conflicting) {
      const shortId = appointment.id.slice(0, 4).toUpperCase();
      finalNumber = `${baseNumber} #${shortId}`;
    }

    // Protocolo compacto PET2 que NUNCA excede os 191 caracteres da coluna notes do MySQL
    const serviceName = payableServices.map((s: any) => s.nameSnapshot).join(', ').slice(0, 24);
    const compactPayload: Record<string, any> = {
      v: 2,
      a: appointment.id,
      ...(forceAddonFlag ? { addon: 1 } : {}),
      s: serviceName || undefined,
      pr: appointment.professional?.name ? appointment.professional.name.slice(0, 18) : undefined,
      at: appointment.startsAt ? new Date(appointment.startsAt).toISOString().slice(0, 16) : undefined,
    };
    const notesStr = `PET2:${JSON.stringify(compactPayload)}`;
    const safeNotes = notesStr.length <= 180
      ? notesStr
      : `PET2:${JSON.stringify({ v: 2, a: appointment.id, ...(forceAddonFlag ? { addon: 1 } : {}) })}`;

    const itemsData = payableLines.map(itemData);

    const customerName = `${appointment.customer?.name || 'Tutor'} · ${appointment.pet?.name || 'Pet'}`;

    try {
      return await prisma.comanda.create({
        data: {
          number: finalNumber,
          customerName: customerName.slice(0, 100),
          notes: safeNotes,
          status: 'waiting_payment',
          total: new Prisma.Decimal(total),
          items: itemsData.length > 0 ? { create: itemsData } : undefined,
        },
        include: { items: true },
      });
    } catch (err: any) {
      if (err?.code === 'P2000' || String(err?.message || '').includes('notes')) {
        return await prisma.comanda.create({
          data: {
            number: finalNumber,
            customerName: customerName.slice(0, 100),
            notes: `PET2:{"v":2,"a":"${appointment.id}"}`,
            status: 'waiting_payment',
            total: new Prisma.Decimal(total),
            items: itemsData.length > 0 ? { create: itemsData } : undefined,
          },
          include: { items: true },
        });
      }
      throw err;
    }
  }

  async getTenantStages(): Promise<PetshopStageItem[]> {
    const prisma = await this.prisma();
    try {
      const row = await prisma.tenantSettings.findUnique({
        where: { id: 'petshop_stages' },
      });
      const config = (row?.paymentMethodsConfig as any) || {};
      if (Array.isArray(config.stages) && config.stages.length > 0) {
        return this.pricing.normalizeStages(config.stages);
      }
    } catch {}
    return this.pricing.getDefaultStageDefinitions();
  }

  async updateTenantStages(body: any, req?: any): Promise<PetshopStageItem[]> {
    const prisma = await this.prisma();
    const userRole = req?.user?.role;
    if (req?.user?.type || !['admin', 'superadmin'].includes(userRole)) {
      throw new ForbiddenException('Apenas administradores podem configurar as etapas do Pet Shop.');
    }

    const rawList = Array.isArray(body) ? body : body?.stages;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      throw new BadRequestException('A lista de etapas deve ser um array não vazio.');
    }

    const validated = this.pricing.validateStages(rawList);
    const normalized = this.pricing.normalizeStages(validated);
    if (normalized.some(stage => stage.key === 'checked_in' && stage.trackProfessional)) throw new BadRequestException('Check-in não é uma execução comissionável.');
    const requestedRules = Array.isArray(body?.commissionRules) ? body.commissionRules : [];
    const generalRules = new Map<string, { kind: string; value: Prisma.Decimal }>();
    for (const row of requestedRules) {
      const stageKey = String(row?.stageKey || '');
      const kind = String(row?.kind || 'NONE').toUpperCase();
      const rawValue = String(row?.value ?? '0').trim();
      if (!normalized.some(stage => stage.key === stageKey && stage.trackProfessional)) throw new BadRequestException('Regra de etapa não rastreada.');
      if (!['NONE', 'PERCENT', 'FIXED'].includes(kind) || !/^\d+(\.\d{1,4})?$/.test(rawValue)) throw new BadRequestException('Regra de comissão inválida.');
      const value = new Prisma.Decimal(rawValue);
      if ((kind === 'NONE' && !value.isZero()) || (kind === 'PERCENT' && value.gt(100)) || (kind === 'FIXED' && value.decimalPlaces() > 2)) throw new BadRequestException('Valor de comissão inválido.');
      if (generalRules.has(stageKey)) throw new BadRequestException('Etapa duplicada nas regras.');
      generalRules.set(stageKey, { kind, value });
    }

    await prisma.$transaction(async tx => {
      await tx.tenantSettings.upsert({
        where: { id: 'petshop_stages' },
        update: { paymentMethodsConfig: { stages: normalized } as any },
        create: { id: 'petshop_stages', paymentMethodsConfig: { stages: normalized } as any },
      });
      const changedStageKeys: string[] = [];
      for (const stage of normalized.filter(s => s.trackProfessional)) {
        const defaultScopeKey = `${stage.key}:*:*`;
        const existing = await tx.petCommissionRule.findFirst({ where: { scopeKey: defaultScopeKey, active: true } });
        const hasRequested = generalRules.has(stage.key);
        const requested = generalRules.get(stage.key);
        if (!hasRequested) {
          continue;
        }
        const changed = existing
          ? existing.kind !== requested!.kind || !existing.value.eq(requested!.value)
          : requested!.kind !== 'NONE' ||
            !(await tx.petCommissionRule.findFirst({
              where: { stageKey: stage.key, active: true },
              select: { id: true },
            }));
        if (!changed) {
          continue;
        }
        if (existing) {
          await tx.petCommissionRule.update({ where: { id: existing.id }, data: { active: false } });
        }
        const latest = await tx.petCommissionRule.findFirst({ where: { scopeKey: defaultScopeKey }, orderBy: { version: 'desc' } });
        await tx.petCommissionRule.create({
          data: {
            scopeKey: defaultScopeKey,
            stageKey: stage.key,
            kind: requested!.kind,
            value: requested!.value,
            version: (latest?.version || 0) + 1,
            createdById: req.user.id,
          },
        });
        changedStageKeys.push(stage.key);
      }

      // Lançamentos pendentes mantêm a regra da execução; recálculo só quando pedido explicitamente.
      const recalculatePending = body?.recalculatePending === true || body?.recalculatePending === 'true';
      if (recalculatePending) {
        for (const changedStageKey of changedStageKeys) {
          await this.commissions?.recalculatePendingForScopeInTx?.(tx, { stageKey: changedStageKey });
        }
      }
    }, { timeout: 60_000, maxWait: 10_000 });

    return normalized;
  }

  async createService(data: any) {
    const prisma = await this.prisma();
    const name = requiredText(data.name, 'Nome do serviço');
    const serviceType = data.serviceType === 'COMBO' ? 'COMBO' : 'INDIVIDUAL';
    const category = optionalText(data.category) || 'Higiene e Estética';
    const targetSpecies = optionalText(data.targetSpecies) || 'all';
    const color = optionalText(data.color) || '#0d9488';
    const active = data.active === undefined ? true : Boolean(data.active);
    const description = optionalText(data.description);
    const addonSettings = validateAddonSettings(data);
    if (serviceType === 'COMBO' && (addonSettings.trackAddedBy || addonSettings.commissionOnAdd)) {
      throw new BadRequestException('Rastreamento de inclusão se aplica apenas a serviços individuais.');
    }

    let price = Number(data.price || 0);
    let durationMinutes = Number(data.durationMinutes || 60);

    let comboPricingType: string | null = null;
    let comboDiscountValue: number | null = null;
    let comboItemsData: any[] = [];

    let customStages: any = undefined;
    if (data.customStages !== undefined && data.customStages !== null) {
      if (Array.isArray(data.customStages) && data.customStages.length > 0) {
        customStages = this.pricing.validateStages(data.customStages);
      }
    } else {
      customStages = this.pricing.suggestStages(name, category);
    }

    if (serviceType === 'COMBO') {
      comboPricingType = data.comboPricingType || 'FIXED_PRICE';
      comboDiscountValue = data.comboDiscountValue !== undefined ? Number(data.comboDiscountValue) : 0;
      if (!Array.isArray(data.comboItems) || data.comboItems.length === 0) {
        throw new BadRequestException('Um combo deve conter pelo menos um serviço individual.');
      }

      const componentIds = data.comboItems.map((ci: any) => String(ci.componentServiceId || ci.serviceId));
      const components = await prisma.petService.findMany({
        where: { id: { in: componentIds } },
      });
      const compMap = new Map<string, any>(components.map(c => [c.id, c]));

      this.pricing.validateComboComposition(data.comboItems, compMap);

      comboItemsData = data.comboItems.map((ci: any, idx: number) => ({
        componentServiceId: String(ci.componentServiceId || ci.serviceId),
        quantity: Math.max(1, Number(ci.quantity || 1)),
        order: Number(ci.order ?? idx),
      }));

      // Se durationMinutes não foi especificado explicitamente, calcula da soma dos componentes
      if (!Number.isInteger(durationMinutes) || durationMinutes < 5) {
        const sumDuration = data.comboItems.reduce((acc: number, ci: any) => {
          const comp = compMap.get(String(ci.componentServiceId || ci.serviceId));
          return acc + (Number(comp?.durationMinutes || 30) * Math.max(1, Number(ci.quantity || 1)));
        }, 0);
        durationMinutes = Math.max(15, sumDuration);
      }
    } else {
      if (!Number.isFinite(price) || price < 0) throw new BadRequestException('Preço inválido.');
      if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 720) {
        throw new BadRequestException('Duração deve ficar entre 5 e 720 minutos.');
      }
    }

    const pricingRulesData = Array.isArray(data.pricingRules)
      ? data.pricingRules.map((r: any) => ({
          species: optionalText(r.species) || 'all',
          size: optionalText(r.size) || 'all',
          coatType: optionalText(r.coatType) || 'all',
          price: new Prisma.Decimal(Math.max(0, Number(r.price || 0))),
          durationMinutes: Number(r.durationMinutes) > 0 ? Number(r.durationMinutes) : null,
          label: optionalText(r.label),
        }))
      : [];

    const svc = await prisma.$transaction(async tx => {
      const created = await tx.petService.create({
        data: {
          name,
          description,
          serviceType,
          category,
          targetSpecies,
          durationMinutes,
          price: new Prisma.Decimal(price),
          color,
          active,
          comboPricingType,
          comboDiscountValue: comboDiscountValue !== null ? new Prisma.Decimal(comboDiscountValue) : null,
          customStages: customStages || undefined,
          pricingRules: pricingRulesData.length > 0 ? { create: pricingRulesData } : undefined,
          comboItems: comboItemsData.length > 0 ? { create: comboItemsData } : undefined,
        },
        include: {
          pricingRules: true,
          comboItems: {
            include: { componentService: true },
          },
        },
      });

      await tx.tenantSettings.create({ data: { id: addonSettingsId(created.id), paymentMethodsConfig: addonSettings } });
      await this.syncAddonCommissionRule(tx, created.id, addonSettings);

      return created;
    });

    await this.ensureServiceProductBacking(prisma, svc);
    return { ...svc, ...addonSettings };
  }

  async updateService(id: string, data: any) {
    const prisma = await this.prisma();
    const current = await prisma.petService.findUnique({
      where: { id },
      include: { comboItems: true, pricingRules: true },
    });
    if (!current) throw new NotFoundException('Serviço não encontrado.');
    const currentAddonRow = await prisma.tenantSettings.findUnique({ where: { id: addonSettingsId(id) }, select: { paymentMethodsConfig: true } });
    const addonSettings = validateAddonSettings(data, parseAddonSettings(currentAddonRow?.paymentMethodsConfig));

    const name = data.name !== undefined ? requiredText(data.name, 'Nome do serviço') : current.name;
    const category = data.category !== undefined ? optionalText(data.category) || 'Higiene e Estética' : current.category;
    const targetSpecies = data.targetSpecies !== undefined ? optionalText(data.targetSpecies) || 'all' : current.targetSpecies;
    const color = data.color !== undefined ? optionalText(data.color) || '#0d9488' : current.color;
    const active = data.active !== undefined ? Boolean(data.active) : current.active;
    const description = data.description !== undefined ? optionalText(data.description) : current.description;
    const serviceType = data.serviceType !== undefined ? (data.serviceType === 'COMBO' ? 'COMBO' : 'INDIVIDUAL') : current.serviceType;
    if (serviceType === 'COMBO' && (addonSettings.trackAddedBy || addonSettings.commissionOnAdd)) {
      throw new BadRequestException('Rastreamento de inclusão se aplica apenas a serviços individuais.');
    }

    let price = data.price !== undefined ? Number(data.price) : Number(current.price);
    let durationMinutes = data.durationMinutes !== undefined ? Number(data.durationMinutes) : current.durationMinutes;

    let comboPricingType = current.comboPricingType;
    let comboDiscountValue = current.comboDiscountValue ? Number(current.comboDiscountValue) : null;
    let comboItemsData: any[] | null = null;

    let customStages = (current as any).customStages;
    if (data.customStages !== undefined) {
      if (Array.isArray(data.customStages) && data.customStages.length > 0) {
        customStages = this.pricing.validateStages(data.customStages);
      } else if (data.customStages === null) {
        customStages = this.pricing.suggestStages(name, category);
      }
    }

    if (serviceType === 'COMBO') {
      if (data.comboPricingType !== undefined) comboPricingType = data.comboPricingType;
      if (data.comboDiscountValue !== undefined) comboDiscountValue = Number(data.comboDiscountValue);

      if (Array.isArray(data.comboItems)) {
        const componentIds = data.comboItems.map((ci: any) => String(ci.componentServiceId || ci.serviceId));
        const components = await prisma.petService.findMany({
          where: { id: { in: componentIds } },
        });
        const compMap = new Map<string, any>(components.map(c => [c.id, c]));

        this.pricing.validateComboComposition(data.comboItems, compMap);

        comboItemsData = data.comboItems.map((ci: any, idx: number) => ({
          componentServiceId: String(ci.componentServiceId || ci.serviceId),
          quantity: Math.max(1, Number(ci.quantity || 1)),
          order: Number(ci.order ?? idx),
        }));
      }
    }

    const updated = await prisma.$transaction(async tx => {
      await tx.tenantSettings.upsert({ where: { id: addonSettingsId(id) }, update: { paymentMethodsConfig: addonSettings }, create: { id: addonSettingsId(id), paymentMethodsConfig: addonSettings } });
      await this.syncAddonCommissionRule(tx, id, addonSettings);
      await tx.petService.update({
        where: { id },
        data: {
          name,
          category,
          targetSpecies,
          color,
          active,
          description,
          serviceType,
          price: new Prisma.Decimal(price),
          durationMinutes,
          comboPricingType,
          comboDiscountValue: comboDiscountValue !== null ? new Prisma.Decimal(comboDiscountValue) : null,
          customStages: customStages !== undefined ? customStages : undefined,
        },
      });

      if (Array.isArray(data.pricingRules)) {
        await tx.petServicePricingRule.deleteMany({ where: { serviceId: id } });
        if (data.pricingRules.length > 0) {
          await tx.petServicePricingRule.createMany({
            data: data.pricingRules.map((r: any) => ({
              serviceId: id,
              species: optionalText(r.species) || 'all',
              size: optionalText(r.size) || 'all',
              coatType: optionalText(r.coatType) || 'all',
              price: new Prisma.Decimal(Math.max(0, Number(r.price || 0))),
              durationMinutes: Number(r.durationMinutes) > 0 ? Number(r.durationMinutes) : null,
              label: optionalText(r.label),
            })),
          });
        }
      }

      if (comboItemsData !== null) {
        await tx.petServiceComboItem.deleteMany({ where: { comboServiceId: id } });
        if (comboItemsData.length > 0) {
          await tx.petServiceComboItem.createMany({
            data: comboItemsData.map(ci => ({
              comboServiceId: id,
              componentServiceId: ci.componentServiceId,
              quantity: ci.quantity,
              order: ci.order,
            })),
          });
        }
      }

      return tx.petService.findUniqueOrThrow({
        where: { id },
        include: {
          pricingRules: true,
          comboItems: { include: { componentService: true } },
        },
      });
    });

    await this.ensureServiceProductBacking(prisma, updated);
    return { ...updated, ...addonSettings };
  }

  /**
   * Propaga as etapas configuradas de um serviço para os atendimentos em aberto ainda não
   * iniciados nas etapas intermediárias (requested, scheduled, confirmed, checked_in),
   * mantendo intactos atendimentos em execução avançada, prontos, concluídos ou cancelados,
   * e consolidando etapas de outros serviços no mesmo agendamento.
   */
  async syncServiceStagesToScheduledAppointments(id: string, body?: any, req?: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const displayName =
      (await this.resolveUserDisplayName(prisma, userId, req)) ||
      req?.user?.name ||
      req?.user?.email ||
      'Administrador';

    const OPEN_ELIGIBLE_STATUSES = new Set(['requested', 'scheduled', 'confirmed', 'checked_in']);
    const stageKeysSignature = (list: any) => {
      if (!Array.isArray(list) || list.length === 0) return '';
      return JSON.stringify(
        list.map((st: any) =>
          typeof st === 'string'
            ? { key: st.trim().toLowerCase(), label: '' }
            : {
                key: String(st?.key || '').trim().toLowerCase(),
                label: String(st?.label || '').trim(),
              },
        ),
      );
    };

    return prisma.$transaction(async tx => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM pet_services WHERE id = ${id} FOR UPDATE`);
        // Trava os agendamentos elegíveis ANTES da primeira leitura comum: no MySQL (REPEATABLE READ) a foto da
        // transação nasce na primeira leitura; ler antes de travar faria o update gravar um stageHistory velho.
        await tx.$queryRaw(
          Prisma.sql`SELECT pa.id FROM pet_appointments pa WHERE pa.status IN ('requested', 'scheduled', 'confirmed', 'checked_in') AND EXISTS (SELECT 1 FROM pet_appointment_services s WHERE s.appointmentId = pa.id AND s.serviceId = ${id} AND s.comboParentId IS NULL) ORDER BY pa.id FOR UPDATE`,
        );
      }
      const service = await tx.petService.findUnique({
        where: { id },
        select: { id: true, name: true, category: true, customStages: true },
      });
      if (!service) throw new NotFoundException('Serviço não encontrado.');

      let nextServiceStages: any[];
      if (Array.isArray(body?.customStages) && body.customStages.length > 0) {
        nextServiceStages = this.pricing.validateStages(body.customStages);
        await tx.petService.update({
          where: { id },
          data: { customStages: nextServiceStages },
        });
      } else if (Array.isArray((service as any).customStages) && (service as any).customStages.length > 0) {
        nextServiceStages = this.pricing.validateStages((service as any).customStages);
      } else {
        nextServiceStages = this.pricing.suggestStages(service.name, service.category);
      }

      const appointments = await tx.petAppointment.findMany({
        where: {
          status: { notIn: ['cancelled', 'no_show'] },
          services: { some: { serviceId: id, comboParentId: null } },
        },
        include: {
          services: {
            include: {
              service: {
                select: { id: true, name: true, category: true, customStages: true },
              },
            },
          },
          commissions: {
            select: { id: true, stageKey: true },
          },
        },
      });

      const candidateIds = appointments
        .filter((apt: any) => OPEN_ELIGIBLE_STATUSES.has(apt.status))
        .map((apt: any) => apt.id)
        .filter(Boolean)
        .sort();

      if (candidateIds.length > 0 && typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM pet_appointments WHERE id IN (${Prisma.join(candidateIds)}) FOR UPDATE`,
        );
      }

      let updatedCount = 0;
      let alreadySyncedCount = 0;
      let skippedActiveOrCompletedCount = 0;
      const nowIso = new Date().toISOString();
      const updatedServiceObj = { ...service, customStages: nextServiceStages };

      for (const apt of appointments) {
        const hasExecutedTrackedStage = hasExecutedServiceStage(apt);

        if (!OPEN_ELIGIBLE_STATUSES.has(apt.status) || hasExecutedTrackedStage) {
          skippedActiveOrCompletedCount += 1;
          continue;
        }

        const topLevelServices = (apt.services || [])
          .filter((s: any) => !s.comboParentId && s.serviceId !== PACKAGE_UPGRADE_SERVICE_ID)
          .map((s: any) =>
            s.serviceId === id
              ? updatedServiceObj
              : s.service || { name: s.nameSnapshot },
          );

        if (topLevelServices.length === 0) {
          skippedActiveOrCompletedCount += 1;
          continue;
        }

        const resolvedStages = resolveChosenServicesStages(topLevelServices, this.pricing);
        if (stageKeysSignature(apt.customStages) === stageKeysSignature(resolvedStages)) {
          alreadySyncedCount += 1;
          continue;
        }

        const existingHistory = Array.isArray(apt.stageHistory) ? [...(apt.stageHistory as any[])] : [];
        existingHistory.push({
          kind: 'service_stages_synced',
          status: apt.status,
          label: `Etapas atualizadas: ${service.name}`,
          notes: 'Etapas sincronizadas com o cadastro atual do serviço.',
          at: nowIso,
          userId: userId || null,
          userName: displayName,
        });

        await tx.petAppointment.update({
          where: { id: apt.id },
          data: {
            customStages: resolvedStages,
            stageHistory: existingHistory,
          },
        });
        updatedCount += 1;
      }

      return {
        serviceId: id,
        serviceName: service.name,
        customStages: nextServiceStages,
        updatedCount,
        alreadySyncedCount,
        skippedActiveOrCompletedCount,
      };
    });
  }

  async removeService(id: string) {
    const prisma = await this.prisma();
    const found = await prisma.petService.findUnique({
      where: { id },
      include: {
        _count: { select: { appointmentItems: true } },
        includedInCombos: {
          include: {
            comboService: { select: { id: true, name: true, active: true } },
          },
        },
      },
    });
    if (!found) throw new NotFoundException('Serviço não encontrado.');

    if (found._count.appointmentItems > 0) {
      throw new BadRequestException(
        'Este serviço já possui atendimentos vinculados na agenda. Você pode inativá-lo para mantê-lo fora de novos agendamentos sem perder o histórico.',
      );
    }

    const activeCombosUsingThis = found.includedInCombos.filter(c => c.comboService?.active);
    if (activeCombosUsingThis.length > 0) {
      const comboNames = activeCombosUsingThis.map(c => `"${c.comboService.name}"`).join(', ');
      throw new BadRequestException(
        `Este serviço faz parte da composição dos combos ativos: ${comboNames}. Remova-o dos combos ou inative o serviço antes de excluí-lo.`,
      );
    }

    await prisma.$transaction(async tx => {
      await tx.petCommissionRule.deleteMany({ where: { serviceId: id, stageKey: 'service_added' } });
      await tx.petService.delete({ where: { id } });
      await tx.tenantSettings.deleteMany({ where: { id: addonSettingsId(id) } });
    });
    await prisma.product.updateMany({ where: { id }, data: { active: false } });
    return { success: true };
  }

  async listAppointments(from?: string, to?: string, complete = false) {
    const prisma = await this.prisma();
    const now = new Date();
    const start = from ? optionalDate(from, 'Data inicial')! : new Date(now.getTime() - 7 * 86_400_000);
    const end = to ? optionalDate(to, 'Data final')! : new Date(now.getTime() + 31 * 86_400_000);
    if (!start || !end || start >= end) throw new BadRequestException('Período da agenda inválido.');
    const appointments = await prisma.petAppointment.findMany({
      where: { startsAt: { gte: start, lte: end } },
      include: {
        pet: true,
        customer: true,
        professional: { select: { id: true, name: true } },
        commissions: {
          where: { state: { not: 'REVERSED' } },
          select: { stageKey: true, executedAt: true, operator: { select: { id: true, name: true } } },
          orderBy: { executedAt: 'asc' },
        },
        packageLedgerEvents: {
          select: { eventType: true, createdAt: true, operatorId: true, operatorName: true, reason: true },
          orderBy: { createdAt: 'asc' },
        },
        services: {
          include: {
            service: true,
            customerPackage: {
              select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
            },
            customerPackageItem: {
              select: {
                id: true,
                unitValueSnapshot: true,
                totalQuantity: true,
                usedQuantity: true,
                reservedQuantity: true,
                availableQuantity: true,
              },
            },
            comboParent: true,
            comboComponents: true,
          },
        },
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: complete ? undefined : 1000,
    });

    const enriched = await this.attachPaymentStatus(
      prisma,
      appointments.map((apt: any) =>
        enrichAppointmentHistory(
          {
            ...apt,
            transport: parseAppointmentTransport(apt.checkInNotes),
            resolvedStages: this.pricing.resolveAppointmentStages(apt),
          },
          this.pricing,
        ),
      ),
    );
    return enriched;
  }

  async listOverduePickups(before?: string) {
    const prisma = await this.prisma();
    const cutoff = optionalDate(before, 'Data limite') || new Date();
    const appointments = await prisma.petAppointment.findMany({
      where: {
        startsAt: { lt: cutoff },
        status: { in: ['requested', 'scheduled', 'confirmed'] },
        checkInNotes: { contains: '"transport"' },
      },
      include: {
        pet: true,
        customer: true,
        professional: { select: { id: true, name: true } },
        services: { include: { service: true, customerPackage: true, customerPackageItem: true, comboParent: true, comboComponents: true } },
      },
      orderBy: { startsAt: 'asc' },
    });
    return appointments.flatMap((apt: any) => {
      const transport = parseAppointmentTransport(apt.checkInNotes);
      if (!transport || !['round_trip', 'pickup_only'].includes(transport.mode)) return [];
      return [{ ...apt, transport, resolvedStages: this.pricing.resolveAppointmentStages(apt) }];
    });
  }

  private async prepareAppointmentCreation(prisma: any, userId: string | undefined, operatorName: string | null, data: any, itemLabel?: string) {
    const labelPrefix = itemLabel ? `${itemLabel}: ` : '';
    const petId = requiredText(data.petId, 'Pet');
    const serviceIds: string[] = Array.from(new Set<string>(Array.isArray(data.serviceIds) ? data.serviceIds.map(String) : []));
    if (!serviceIds.length) throw new BadRequestException(`${labelPrefix}Selecione pelo menos um serviço.`);
    const startsAt = optionalDate(data.startsAt, 'Início');
    if (!startsAt) throw new BadRequestException(`${labelPrefix}Data e hora são obrigatórias.`);
    const [pet, services] = await Promise.all([
      prisma.pet.findUnique({ where: { id: petId }, include: { customer: true } }),
      prisma.petService.findMany({
        where: { id: { in: serviceIds }, active: true },
        include: {
          pricingRules: true,
          comboItems: {
            include: {
              componentService: {
                include: { pricingRules: true },
              },
            },
            orderBy: { order: 'asc' },
          },
        },
      }),
    ]);
    if (!pet || !pet.active) throw new BadRequestException(`${labelPrefix}Pet inválido.`);
    const petLabelPrefix = itemLabel ? `${pet.name}: ` : '';
    if (services.length !== serviceIds.length) throw new BadRequestException(`${petLabelPrefix}Um ou mais serviços são inválidos.`);

    const petChar = { species: pet.species, size: pet.size, coatType: pet.coatType };
    let totalMinutes = 0;

    interface PlannedAppService {
      serviceId: string;
      nameSnapshot: string;
      priceSnapshot: Prisma.Decimal;
      commissionWeightSnapshot: Prisma.Decimal;
      durationMinutes: number;
      isCombo: boolean;
      comboParentIdx?: number;
    }

    const plannedServices: PlannedAppService[] = [];

    for (const service of services) {
      const resolved = this.pricing.resolvePriceAndDuration(service, petChar);
      totalMinutes += resolved.durationMinutes;

      if (service.serviceType === 'COMBO') {
        const comboIdx = plannedServices.length;
        plannedServices.push({
          serviceId: service.id,
          nameSnapshot: service.name,
          priceSnapshot: new Prisma.Decimal(resolved.price),
          commissionWeightSnapshot: new Prisma.Decimal(resolved.price),
          durationMinutes: resolved.durationMinutes,
          isCombo: true,
        });

        // Adiciona os serviços componentes do combo para controle operacional e relatórios
        const items = Array.isArray(service.comboItems) ? service.comboItems : [];
        for (const ci of items) {
          const comp = ci.componentService;
          const qty = Math.max(1, Number(ci.quantity || 1));
          const compResolved = this.pricing.resolvePriceAndDuration(comp, petChar);

          for (let q = 0; q < qty; q++) {
            plannedServices.push({
              serviceId: comp.id,
              nameSnapshot: `${comp.name} (Combo: ${service.name})`,
              priceSnapshot: new Prisma.Decimal(0),
              commissionWeightSnapshot: new Prisma.Decimal(compResolved.price),
              durationMinutes: compResolved.durationMinutes,
              isCombo: false,
              comboParentIdx: comboIdx,
            });
          }
        }
      } else {
        const sizeLabel = resolved.matchedRule?.label || (resolved.matchedRule?.size && resolved.matchedRule.size !== 'all' ? `Porte ${PET_SIZE_PT_LABELS[resolved.matchedRule.size] || resolved.matchedRule.size}` : null);
        const nameWithVariant = sizeLabel ? `${service.name} (${sizeLabel})` : service.name;
        plannedServices.push({
          serviceId: service.id,
          nameSnapshot: nameWithVariant,
          priceSnapshot: new Prisma.Decimal(resolved.price),
          commissionWeightSnapshot: new Prisma.Decimal(resolved.price),
          durationMinutes: resolved.durationMinutes,
          isCombo: false,
        });
      }
    }

    const endsAt = new Date(startsAt.getTime() + totalMinutes * 60_000);
    const transportInput = data.transport?.enabled && data.transport.fee == null
      ? { ...data.transport, fee: await readTaxiDefaultFee(prisma) }
      : data.transport;
    const transport = normalizeTransport(transportInput);
    const customerAddressInput = data?.customerAddress !== undefined ? String(data.customerAddress || '').trim() : undefined;
    const customerReferenceInput = data?.customerReference !== undefined ? String(data.customerReference || '').trim() : undefined;
    const effectiveAddress = customerAddressInput || transport?.address || pet.customer?.address || '';
    const customerHadNoAddress = !pet.customer?.address || pet.customer.address.trim().length === 0;
    const shouldSaveToCustomer =
      data?.saveAddressToCustomer === true ||
      (customerHadNoAddress && data?.saveAddressToCustomer !== false && Boolean(effectiveAddress));
    const nextCustomerAddress = customerAddressInput || transport?.address || undefined;
    const nextCustomerReference = customerReferenceInput || transport?.reference || undefined;
    const professionalId = optionalText(data.professionalId) ?? null;

    const packageSelections: Record<string, string> =
      data.packageSelections && typeof data.packageSelections === 'object'
        ? data.packageSelections
        : {};

    const stagesLists: any[][] = [];
    for (const service of services) {
      if ((service as any).customStages && Array.isArray((service as any).customStages) && (service as any).customStages.length > 0) {
        try {
          stagesLists.push(this.pricing.validateStages((service as any).customStages));
          continue;
        } catch {}
      }
      stagesLists.push(this.pricing.suggestStages(service.name, service.category));
    }
    const resolvedStages = this.pricing.consolidateStages(stagesLists);

    const isCompletedCreate = Boolean(data.completed);
    const initialStatus = isCompletedCreate ? 'delivered' : (data.status === 'requested' ? 'requested' : 'scheduled');
    let effectiveProfessionalId = professionalId;
    let initialHistory: Array<Record<string, any>> = [
      {
        status: initialStatus,
        label: STAGE_LABELS_PT[initialStatus] || initialStatus,
        at: (isCompletedCreate ? startsAt : new Date()).toISOString(),
        userId: userId || null,
        userName: operatorName || null,
        skipped: false,
      },
    ];
    if (isCompletedCreate) {
      const stageOpIds = new Set<string>();
      if (professionalId) stageOpIds.add(professionalId);
      if (data.stageOperators && typeof data.stageOperators === 'object') {
        for (const opId of Object.values(data.stageOperators)) {
          if (opId && opId !== 'none') stageOpIds.add(String(opId));
        }
      }
      const opMap = new Map<string, { id: string; name: string }>();
      if (stageOpIds.size > 0 && prisma?.operator?.findMany) {
        const opRows: Array<{ id: string; name: string }> = await prisma.operator.findMany({
          where: { id: { in: [...stageOpIds] } },
          select: { id: true, name: true },
        });
        for (const op of opRows) opMap.set(op.id, op);
      }
      effectiveProfessionalId = resolvePrimaryStageOperatorId(professionalId, data.stageOperators);
      initialHistory = buildPastSessionStageHistory({
        resolvedStages,
        startsAt,
        endsAt,
        stageOperators: data.stageOperators,
        operatorMap: opMap,
        fallbackOperatorId: professionalId,
        actor: { userId, operatorId: data.operatorId, name: data.operatorName || operatorName },
      });
    }

    return {
      data,
      petId,
      pet,
      startsAt,
      endsAt,
      plannedServices,
      transport,
      shouldSaveToCustomer,
      nextCustomerAddress,
      nextCustomerReference,
      professionalId,
      effectiveProfessionalId,
      packageSelections,
      resolvedStages,
      isCompletedCreate,
      initialStatus,
      initialHistory,
    };
  }

  private async executeAppointmentCreationInTx(
    tx: any,
    userId: string | undefined,
    plan: Awaited<ReturnType<PetshopService['prepareAppointmentCreation']>>,
    options?: { updatedCustomerIds?: Set<string>; batchErrorPrefix?: string },
  ) {
    const {
      data,
      petId,
      pet,
      startsAt,
      endsAt,
      plannedServices,
      transport,
      shouldSaveToCustomer,
      nextCustomerAddress,
      nextCustomerReference,
      professionalId,
      effectiveProfessionalId,
      packageSelections,
      resolvedStages,
      isCompletedCreate,
      initialStatus,
      initialHistory,
    } = plan;
    const prefix = options?.batchErrorPrefix ? `${options.batchErrorPrefix} ` : '';

    if (!isCompletedCreate) {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM pets WHERE id = ${petId} FOR UPDATE`;
      }
      const petConflict = await tx.petAppointment.findFirst({
        where: {
          petId,
          status: { notIn: ['cancelled', 'no_show'] },
          startsAt: { lt: endsAt },
          endsAt: { gt: startsAt },
        },
      });
      if (petConflict) {
        throw new ConflictException(`${prefix}Este pet já possui um atendimento nesse horário.`);
      }
    }
    if (effectiveProfessionalId && !isCompletedCreate) {
      const professional = (await tx.$queryRaw(
        Prisma.sql`SELECT id FROM operators WHERE id = ${effectiveProfessionalId} AND active = 1 FOR UPDATE`,
      )) as Array<{ id: string }>;
      if (!professional.length) throw new BadRequestException(`${prefix}Profissional inválido.`);
      const conflict = await tx.petAppointment.findFirst({
        where: {
          professionalId: effectiveProfessionalId,
          status: { notIn: ['cancelled', 'no_show'] },
          startsAt: { lt: endsAt },
          endsAt: { gt: startsAt },
        },
      });
      if (conflict) throw new ConflictException(`${prefix}Este profissional já possui um atendimento nesse horário.`);
    }
    if (
      shouldSaveToCustomer &&
      (nextCustomerAddress || nextCustomerReference) &&
      !options?.updatedCustomerIds?.has(pet.customerId) &&
      typeof tx?.customer?.update === 'function'
    ) {
      await tx.customer.update({
        where: { id: pet.customerId },
        data: {
          ...(nextCustomerAddress ? { address: nextCustomerAddress } : {}),
          ...(nextCustomerReference ? { reference: nextCustomerReference } : {}),
        },
      });
      options?.updatedCustomerIds?.add(pet.customerId);
    }

    const app = await tx.petAppointment.create({
      data: {
        customerId: pet.customerId,
        petId,
        professionalId: effectiveProfessionalId,
        startsAt,
        endsAt,
        status: initialStatus,
        checkedInAt: isCompletedCreate ? startsAt : null,
        readyAt: isCompletedCreate ? endsAt : null,
        completedAt: isCompletedCreate ? endsAt : null,
        source: data.source || 'internal',
        notes: optionalText(data.notes),
        checkInNotes: serializeAppointmentTransport(transport),
        customStages: resolvedStages,
        stageHistory: initialHistory,
      },
    });

    const insertedServices: any[] = [];
    for (const planned of plannedServices) {
      const comboParentId = planned.comboParentIdx !== undefined ? insertedServices[planned.comboParentIdx]?.id : null;
      const inserted = await tx.petAppointmentService.create({
        data: {
          appointmentId: app.id,
          serviceId: planned.serviceId,
          nameSnapshot: planned.nameSnapshot,
          priceSnapshot: planned.priceSnapshot,
          commissionWeightSnapshot: planned.commissionWeightSnapshot,
          durationMinutes: planned.durationMinutes,
          isCombo: planned.isCombo,
          comboParentId: comboParentId || null,
        },
      });
      insertedServices.push(inserted);
    }

    let reservations: Array<{ customerPackageId: string }> = [];
    if (Object.keys(packageSelections).length > 0) {
      reservations = await this.packages.reserveSessionsForAppointmentInTx(tx, {
        appointmentId: app.id,
        petId,
        customerId: pet.customerId,
        startsAt,
        packageSelections,
        actor: { userId, operatorId: data.operatorId, name: data.operatorName },
      });
    }
    if (transport?.coveredByPackage) {
      await this.packages.assertTransportCoverageForReservationsInTx(tx, reservations, transport.mode);
    }

    if (isCompletedCreate) {
      if (Object.keys(packageSelections).length > 0) {
        await this.packages.consumeReservedSessionsForAppointmentInTx(tx, app.id, {
          userId,
          operatorId: data.operatorId,
          name: data.operatorName,
        });
      }
      const stageOps =
        data.stageOperators && typeof data.stageOperators === 'object'
          ? data.stageOperators
          : professionalId
            ? { bathing: professionalId, grooming: professionalId, finishing: professionalId }
            : {};
      if (Object.keys(stageOps).length > 0) {
        const execution = await tx.petAppointment.findUnique({
          where: { id: app.id },
          include: {
            pet: { select: { size: true } },
            services: { include: { service: true, customerPackageItem: true } },
          },
        });
        if (execution) {
          for (const [stgKey, opId] of Object.entries(stageOps)) {
            if (opId && opId !== 'none') {
              await this.commissions.recordExecution(tx, execution, stgKey, String(opId), startsAt);
            }
          }
        }
      }
    }

    return tx.petAppointment.findUnique({
      where: { id: app.id },
      include: {
        pet: true,
        customer: true,
        professional: { select: { id: true, name: true } },
        services: {
          include: {
            customerPackage: {
              select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
            },
            customerPackageItem: {
              select: {
                id: true,
                unitValueSnapshot: true,
                totalQuantity: true,
                usedQuantity: true,
                reservedQuantity: true,
                availableQuantity: true,
              },
            },
          },
        },
      },
    });
  }

  async createAppointment(data: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const operatorName = await this.resolveUserDisplayName(prisma, userId);
    const plan = await this.prepareAppointmentCreation(prisma, userId, operatorName, data);

    const created = await prisma.$transaction(tx =>
      this.executeAppointmentCreationInTx(tx, userId, plan),
    );

    if (created && created.status === 'scheduled') {
      this.whatsapp.enqueueAppointmentEvent('APPOINTMENT_CONFIRMED', created.id).catch(() => {});
    }

    return {
      ...created,
      transport: plan.transport,
      resolvedStages: plan.resolvedStages,
    };
  }

  async createAppointmentsBatch(body: any) {
    const rawItems = Array.isArray(body?.items) ? body.items : null;
    if (!rawItems || rawItems.length === 0) {
      throw new BadRequestException('Informe pelo menos um agendamento para criar.');
    }
    if (rawItems.length > 20) {
      throw new BadRequestException('Limite máximo de 20 agendamentos por lote.');
    }

    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const operatorName = await this.resolveUserDisplayName(prisma, userId);

    const plans: Array<Awaited<ReturnType<PetshopService['prepareAppointmentCreation']>>> = [];
    for (const [index, item] of rawItems.entries()) {
      plans.push(
        await this.prepareAppointmentCreation(prisma, userId, operatorName, item, `Agendamento ${index + 1}`),
      );
    }

    const createdList: any[] = await prisma.$transaction(async tx => {
      // Locks determinísticos por petId/operatorId reduzem risco de deadlock entre múltiplos pets concorrentes
      const sortedPetIds = [...new Set(plans.map(p => p.petId))].sort();
      const sortedProfIds = [...new Set(plans.map(p => p.effectiveProfessionalId).filter((id): id is string => Boolean(id)))].sort();
      if (typeof tx.$queryRaw === 'function') {
        for (const pid of sortedPetIds) {
          await tx.$queryRaw`SELECT id FROM pets WHERE id = ${pid} FOR UPDATE`;
        }
        for (const profId of sortedProfIds) {
          await tx.$queryRaw(Prisma.sql`SELECT id FROM operators WHERE id = ${profId} AND active = 1 FOR UPDATE`);
        }
      }

      const updatedCustomerIds = new Set<string>();
      const rows: any[] = [];
      for (const plan of plans) {
        const created = await this.executeAppointmentCreationInTx(tx, userId, plan, {
          updatedCustomerIds,
          batchErrorPrefix: `[${plan.pet.name}]`,
        });
        rows.push({
          ...created,
          transport: plan.transport,
          resolvedStages: plan.resolvedStages,
        });
      }
      return rows;
    });

    for (const created of createdList) {
      if (created && created.status === 'scheduled') {
        this.whatsapp.enqueueAppointmentEvent('APPOINTMENT_CONFIRMED', created.id).catch(() => {});
      }
    }

    return {
      count: createdList.length,
      appointments: createdList,
    };
  }

  async updateAppointment(id: string, data: any, req?: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const current = await prisma.petAppointment.findUnique({
      where: { id },
      include: {
        pet: true,
        customer: true,
        services: {
          include: {
            service: true,
            customerPackage: true,
            customerPackageItem: true,
          },
        },
      },
    });
    if (!current) throw new NotFoundException('Agendamento não encontrado.');

    if (data.transport?.enabled && ['cancelled', 'no_show'].includes(current.status)) {
      throw new BadRequestException('Não é possível incluir Táxi Dog em atendimento cancelado.');
    }

    if (data.packageContractId) {
      const linkedReservation = current.services.some(service =>
        service.customerPackageId === String(data.packageContractId) && service.coverageStatus === 'reserved');
      if (!linkedReservation || !['scheduled', 'requested'].includes(current.status)) {
        throw new ConflictException('Esta sessão do pacote não está mais disponível para reagendamento.');
      }
      if (data.expectedUpdatedAt !== current.updatedAt.toISOString()) {
        throw new ConflictException('A sessão foi alterada na agenda. Reabra o contrato antes de reagendar.');
      }
    }

    let startsAt = current.startsAt;
    const paidComanda = (data.addServices?.length || data.removeAppointmentServiceId || data.transport !== undefined)
      ? await prisma.comanda.findFirst({ where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } },
        orderBy: { sale: { createdAt: 'desc' } }, select: { sale: { select: { id: true, createdAt: true } } } }) : null;
    const existingTransport = parseAppointmentTransport(current.checkInNotes);
    const addingTaxiAfterPayment = Boolean(paidComanda && data.transport?.enabled && !existingTransport?.enabled);
    if (paidComanda && (data.removeAppointmentServiceId || (data.transport !== undefined && !addingTaxiAfterPayment))) {
      throw new BadRequestException('Atendimento pago. Estorne o pagamento antes de alterar serviços ou transporte.');
    }
    if (addingTaxiAfterPayment) await this.stationAccess?.assertPetshopCommissionAdmin(req);
    if (data.addServices?.length && (paidComanda || current.status === 'delivered' || current.completedAt ||
        data.addServices.some((item: any) => item.commissionRecipientId))) {
      await this.stationAccess?.assertPetshopCommissionAdmin(req);
    }
    let endsAt = current.endsAt;
    let rescheduled = false;

    if (data.startsAt !== undefined && data.startsAt !== null) {
      const nextStartsAt = new Date(data.startsAt);
      if (isNaN(nextStartsAt.getTime())) throw new BadRequestException('Data e horário de início inválidos.');

      let nextEndsAt: Date;
      if (data.endsAt !== undefined && data.endsAt !== null) {
        nextEndsAt = new Date(data.endsAt);
        if (isNaN(nextEndsAt.getTime())) throw new BadRequestException('Data e horário de término inválidos.');
      } else {
        const totalDurationMinutes = current.services
          .filter(s => !s.comboParentId)
          .reduce((acc, s) => acc + (s.durationMinutes || 0), 0);
        const originalDurationMs = current.endsAt.getTime() - current.startsAt.getTime();
        const durationMs = totalDurationMinutes > 0 ? totalDurationMinutes * 60_000 : (originalDurationMs > 0 ? originalDurationMs : 60 * 60_000);
        nextEndsAt = new Date(nextStartsAt.getTime() + durationMs);
      }

      if (nextEndsAt <= nextStartsAt) {
        throw new BadRequestException('O horário de término deve ser posterior ao horário de início.');
      }

      if (nextStartsAt.getTime() !== current.startsAt.getTime() || nextEndsAt.getTime() !== current.endsAt.getTime()) {
        rescheduled = true;
        startsAt = nextStartsAt;
        endsAt = nextEndsAt;
      }
    }

    if (rescheduled && current.status === 'delivered') {
      if (data.allowCompletedReschedule !== true) {
        throw new BadRequestException('Este atendimento já está concluído. Confirme que deseja alterar a data mesmo assim.');
      }
      await this.stationAccess?.assertPetshopCommissionAdmin(req);
    }

    if (rescheduled) {
      const reservedPackages = current.services
        .filter(service => service.coverageStatus === 'reserved' && service.customerPackage)
        .map(service => service.customerPackage!);
      for (const contract of reservedPackages) {
        if (startsAt < contract.startDate || startsAt > contract.expiresAt) {
          throw new BadRequestException(
            `A nova data deve estar dentro da validade do pacote "${contract.planNameSnapshot}".`,
          );
        }
      }
    }

    let professionalId = current.professionalId;
    if (data.professionalId !== undefined) {
      if (!data.professionalId || data.professionalId === 'none' || data.professionalId === '') {
        professionalId = null;
      } else {
        const professional = await prisma.operator.findFirst({
          where: { id: String(data.professionalId), active: true },
          select: { id: true, name: true },
        });
        if (!professional) throw new BadRequestException('Profissional inválido.');

        professionalId = professional.id;
      }
    }

    // A autoria de adicionais é vinculada à sessão de colaborador, nunca ao nome enviado pelo cliente.
    const addedServiceHistory: any[] = [];
    const additions: Array<{ id: string; appointmentId: string; serviceId: string; nameSnapshot: string; priceSnapshot: number; durationMinutes: number; coverageStatus: string; customerPackageId?: string | null; coveredAmount?: number }> = [];
    const pendingPackageCharges: Array<{ contractId: string; amountCents: number; description: string }> = [];
    const pendingCommissions: Array<{ appointmentServiceId: string; operatorId: string; rule: any; base: number }> = [];
    const addedStageServices: any[] = [];
    let addonActor: { id: string; name: string } | null = null;
    if (Array.isArray(data.addServices) && data.addServices.length && req?.headers?.['x-operator-token']) {
      addonActor = await this.commissions.sessionOperator(req);
    }

    let addToPackageContractPre: { id: string; customerId: string; comandaId: string | null } | null = null;

    // Adição de serviços extras
    if (Array.isArray(data.addServices) && data.addServices.length > 0) {
      for (const item of data.addServices) {
        const svcId = String(item.serviceId);
        const svc = await prisma.petService.findUnique({ where: { id: svcId } });
        if (svc) {
          const addonRow = await prisma.tenantSettings.findUnique({ where: { id: addonSettingsId(svc.id) }, select: { paymentMethodsConfig: true } });
          const addon = parseAddonSettings(addonRow?.paymentMethodsConfig);
          if (addon.commissionOnAdd && addon.commissionAmount <= 0) throw new BadRequestException('Atualize o serviço com o novo valor fixo de comissão antes de incluí-lo.');
          const recipientId = item.commissionRecipientId ? String(item.commissionRecipientId) : addonActor?.id;
          if (addon.commissionOnAdd && !recipientId) throw new BadRequestException('Selecione o funcionário que receberá a comissão.');
          const recipient = recipientId ? await prisma.operator.findFirst({ where: { id: recipientId, active: true }, select: { id: true, name: true } }) : null;
          if (recipientId && !recipient) throw new BadRequestException('Funcionário da comissão inválido ou inativo.');
          const addonRule = addon.commissionOnAdd ? await prisma.petCommissionRule.findFirst({ where: { scopeKey: `service_added:${svc.id}:*`, active: true }, orderBy: { version: 'desc' } }) : null;
          if (addon.commissionOnAdd && !addonRule) throw new BadRequestException('Regra de comissão do serviço não encontrada. Salve o serviço novamente.');
          const petChar = {
            species: current.pet?.species,
            size: current.pet?.size,
            coatType: current.pet?.coatType,
          };
          const resolved = this.pricing.resolvePriceAndDuration(svc, petChar);
          const price = item.priceSnapshot !== undefined ? Number(item.priceSnapshot) : resolved.price;
          if (!Number.isFinite(price) || price < 0) throw new BadRequestException('Valor do serviço adicional inválido.');
          const itemChargeMode = String(item.chargeMode || 'charge_at_checkout');
          let addedPackageId: string | null = null;
          let addedCoveredAmount = 0;

          if (itemChargeMode === 'add_to_package' && price > 0) {
            const linkedPkgId = item.customerPackageId
              ? String(item.customerPackageId)
              : current.services.find((s: any) => s.customerPackageId && ['reserved', 'consumed'].includes(s.coverageStatus))?.customerPackageId || '';
            if (!linkedPkgId) {
              throw new BadRequestException('Nenhum pacote vinculado ao atendimento para somar este valor.');
            }
            const preContract = await prisma.customerPetPackage.findUnique({
              where: { id: linkedPkgId },
              select: { id: true, customerId: true, comandaId: true, status: true, paymentStatus: true },
            });
            if (!preContract || preContract.status !== 'active' || preContract.paymentStatus !== 'pending') {
              throw new BadRequestException('Somente pacotes ativos com pagamento pendente permitem somar adicionais no pacote.');
            }
            addToPackageContractPre = { id: preContract.id, customerId: preContract.customerId, comandaId: preContract.comandaId };
            addedPackageId = preContract.id;
            addedCoveredAmount = price;
            pendingPackageCharges.push({
              contractId: preContract.id,
              amountCents: moneyCents(price, 'Valor adicional'),
              description: `Adicional: ${svc.name}`,
            });
          }

          const added = {
            id: randomUUID(),
            appointmentId: id,
            serviceId: svc.id,
            nameSnapshot: svc.name,
            priceSnapshot: price,
            durationMinutes: resolved.durationMinutes,
            coverageStatus: 'none',
            ...(addedPackageId ? { customerPackageId: addedPackageId, coveredAmount: addedCoveredAmount } : {}),
          };
          additions.push(added);
          addedStageServices.push(svc);
          if (addon.commissionOnAdd && addonRule && recipient) pendingCommissions.push({ appointmentServiceId: added.id, operatorId: recipient.id, rule: addonRule, base: price });
          if (addon.trackAddedBy || recipient || addedPackageId || current.status === 'delivered' || paidComanda) {
            addedServiceHistory.push({
              kind: 'service_added', status: current.status, label: `Serviço adicionado: ${svc.name}`,
              appointmentServiceId: added.id, serviceId: svc.id, at: new Date().toISOString(),
              userId: addonActor?.id || req?.user?.id || userId || null,
              userName: addonActor?.name || req?.user?.name || req?.user?.email || 'Administrador',
              operatorId: recipient?.id || null,
              commissionRecipientName: recipient?.name || null,
              commissionState: addon.commissionOnAdd ? (price > 0 && !addedPackageId ? 'AWAITING_PAYMENT' : 'PENDING') : null,
              commissionAmount: addon.commissionOnAdd ? addon.commissionAmount : 0,
              commissionRuleId: addonRule?.id || null,
              addedToPackage: Boolean(addedPackageId),
            });
          }
        }
      }
    }

    // Atualiza status se foi reagendado a partir de cancelado ou se enviado explicitamente
    let newStatus = current.status;
    if (data.status && APPOINTMENT_STATUSES.has(data.status)) {
      newStatus = data.status;
    } else if (rescheduled && (current.status === 'cancelled' || current.status === 'no_show')) {
      newStatus = 'scheduled';
    }

    // Histórico de alterações
    let updatedHistory = Array.isArray(current.stageHistory) ? [...(current.stageHistory as any[])] : [];
    updatedHistory.push(...addedServiceHistory);
    if (addingTaxiAfterPayment) {
      const actor = await this.commissions.sessionOperator(req);
      updatedHistory.push({
        kind: 'taxi_added', status: current.status, label: 'Táxi Dog adicionado após pagamento',
        at: new Date().toISOString(), notes: `Taxa adicional: R$ ${Number(data.transport.fee || 0).toFixed(2)}`,
        userId: actor?.id || userId || null, userName: actor?.name || req?.user?.name || req?.user?.email || 'Administrador',
      });
    }
    if (rescheduled) {
      const operatorName = await this.resolveUserDisplayName(prisma, userId, req);

      const prevStr = current.startsAt.toLocaleDateString('pt-BR') + ' às ' + current.startsAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const nextStr = startsAt.toLocaleDateString('pt-BR') + ' às ' + startsAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const isCompletedAdjust = current.status === 'delivered';
      const reasonNotes = data.rescheduleReason || data.notes || (
        isCompletedAdjust
          ? `Data de atendimento concluído ajustada de ${prevStr} para ${nextStr}`
          : `Reagendado de ${prevStr} para ${nextStr}`
      );

      updatedHistory.push({
        ...(isCompletedAdjust ? { kind: 'completed_rescheduled' } : {}),
        status: newStatus,
        label: isCompletedAdjust ? `Data ajustada para ${nextStr}` : `Reagendado para ${nextStr}`,
        at: new Date().toISOString(),
        notes: reasonNotes,
        userId: userId || null,
        userName: operatorName || null,
        rescheduledFrom: current.startsAt.toISOString(),
        rescheduledTo: startsAt.toISOString(),
      });
    }

    // Tratar atualização de transporte se fornecido
    let checkInNotes = current.checkInNotes;
    if (data.transport !== undefined) {
      const existingTransport = parseAppointmentTransport(current.checkInNotes);
      const mergedTransport = data.transport ? { ...(existingTransport || {}), ...data.transport } : null;
      const transport = normalizeTransport(mergedTransport);
      if (transport?.coveredByPackage) {
        const reservations = current.services
          .filter(service => service.customerPackageId && ['reserved', 'consumed'].includes(service.coverageStatus))
          .map(service => ({ customerPackageId: service.customerPackageId! }));
        await this.packages.assertTransportCoverageForReservationsInTx(prisma, reservations, transport.mode);
      }
      checkInNotes = serializeAppointmentTransport(transport);
    }

    const removedServiceId = data.removeAppointmentServiceId ? String(data.removeAppointmentServiceId) : null;
    const removedService = removedServiceId ? current.services.find(s => s.id === removedServiceId) : null;
    if (removedServiceId && !removedService) throw new NotFoundException('Serviço não encontrado neste atendimento.');
    const servicesChanged = Boolean(removedService || additions.length);
    const remainingStageServices = current.services
      .filter(s => !s.comboParentId && s.id !== removedServiceId)
      .map(s => s.service || { name: s.nameSnapshot });
    const nextStages = servicesChanged
      ? resolveChosenServicesStages([...remainingStageServices, ...addedStageServices], this.pricing)
      : undefined;
    if (servicesChanged && !data.endsAt && current.status !== 'delivered') {
      const durationDelta = additions.reduce((sum, s) => sum + s.durationMinutes, 0) - Number(removedService?.durationMinutes || 0);
      endsAt = new Date(Math.max(startsAt.getTime() + 15 * 60_000, endsAt.getTime() + durationDelta * 60_000));
    }

    const updated = await prisma.$transaction(async tx => {
      if (addToPackageContractPre && typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM customers WHERE id = ${addToPackageContractPre.customerId} FOR UPDATE`;
        if (addToPackageContractPre.comandaId) {
          await tx.$queryRaw`SELECT id FROM comandas WHERE id = ${addToPackageContractPre.comandaId} FOR UPDATE`;
        }
        await tx.$queryRaw`SELECT id FROM customer_pet_packages WHERE id = ${addToPackageContractPre.id} FOR UPDATE`;
      }
      await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${id} FOR UPDATE`;
      if (professionalId && !['cancelled', 'no_show'].includes(newStatus)) {
        const rows = await tx.$queryRaw<Array<{ id: string; active: number }>>(
          Prisma.sql`SELECT id, active FROM operators WHERE id = ${professionalId} FOR UPDATE`,
        );
        if (!rows.length || (data.professionalId && !rows[0].active)) throw new BadRequestException('Profissional inválido.');
      }
      const latest = await tx.petAppointment.findUnique({ where: { id }, select: { status: true, updatedAt: true } });
      if (!latest || latest.updatedAt.getTime() !== current.updatedAt.getTime()) {
        throw new ConflictException('O atendimento foi alterado por outra pessoa. Recarregue antes de editar.');
      }
      if (professionalId && !['delivered', 'cancelled', 'no_show'].includes(newStatus)) {
        const conflict = await tx.petAppointment.findFirst({ where: {
          id: { not: id }, professionalId,
          status: { notIn: ['cancelled', 'no_show'] },
          startsAt: { lt: endsAt }, endsAt: { gt: startsAt },
        } });
        if (conflict) throw new ConflictException('O profissional já possui outro atendimento nesse horário.');
      }
      if (data.removeAppointmentServiceId) {
        const removedId = String(data.removeAppointmentServiceId);
        const childRows = await tx.petAppointmentService.findMany({ where: { appointmentId: id, comboParentId: removedId }, select: { id: true } });
        const serviceRowIds = [removedId, ...childRows.map(row => row.id)];
        const settledCommission = await tx.petCommission.findFirst({ where: { appointmentServiceId: { in: serviceRowIds }, state: { in: ['APPROVED', 'PAID', 'REVERSED'] } }, select: { id: true } });
        if (settledCommission) throw new BadRequestException('Este serviço possui comissão aprovada, paga ou estornada no histórico. Não é possível excluí-lo sem perder a auditoria.');
        const svcToRemove =
          (await tx.petAppointmentService.findFirst?.({ where: { id: removedId, appointmentId: id } })) ||
          current.services.find(s => s.id === removedId);
        if (svcToRemove?.coverageStatus === 'reserved' && svcToRemove.customerPackageItemId && svcToRemove.customerPackageId) {
          await this.packages.releaseSingleReservedServiceInTx(
            tx,
            id,
            current.petId,
            svcToRemove,
            'Serviço removido do agendamento',
            { userId: userId || undefined },
          );
        }
        await tx.petCommission.deleteMany({ where: { appointmentServiceId: { in: serviceRowIds }, state: { in: ['AWAITING_PAYMENT', 'PENDING'] } } });
        if (childRows.length) await tx.petAppointmentService.deleteMany({ where: { id: { in: childRows.map(row => row.id) }, appointmentId: id } });
        await tx.petAppointmentService.deleteMany({ where: { id: removedId, appointmentId: id } });
      }
      if (paidComanda?.sale) {
        const history = Array.isArray(current.stageHistory) ? current.stageHistory as any[] : [];
        const previouslyPaidIds = current.services.filter(service => {
          if (service.chargedSaleId || service.comboParentId) return false;
          if (['reserved', 'consumed'].includes(service.coverageStatus)) return false;
          if (Number(service.coveredAmount || 0) >= Number(service.priceSnapshot || 0)) return false;
          const addition = history.find(entry => entry?.kind === 'service_added' && entry.appointmentServiceId === service.id);
          return !addition || new Date(addition.at).getTime() <= paidComanda.sale!.createdAt.getTime();
        }).map(service => service.id);
        if (previouslyPaidIds.length) {
          await tx.petAppointmentService.updateMany({
            where: {
              id: { in: previouslyPaidIds },
              appointmentId: id,
              chargedSaleId: null,
              coverageStatus: { notIn: ['reserved', 'consumed'] },
            },
            data: { chargedSaleId: paidComanda.sale.id },
          });
        }
      }
      for (const pkgCharge of pendingPackageCharges) {
        const lockedContract = await tx.customerPetPackage.findUnique({ where: { id: pkgCharge.contractId }, include: { items: true } });
        if (!lockedContract) throw new NotFoundException('Contrato de pacote não encontrado.');
        await this.packages.appendPendingContractValueInTx(tx, {
          contract: lockedContract,
          amountCents: pkgCharge.amountCents,
          description: pkgCharge.description,
          appointmentId: id,
          petId: current.petId,
          actor: {
            userId: userId || undefined,
            operatorId: addonActor?.id,
            name: addonActor?.name || req?.user?.name || req?.user?.email,
          },
        });
      }
      for (const addition of additions) await tx.petAppointmentService.create({ data: addition });
      for (const entry of pendingCommissions) await tx.petCommission.create({ data: {
        tenantId: this.tenantContext.get().tenantId, appointmentId: id, appointmentServiceId: entry.appointmentServiceId,
        operatorId: entry.operatorId, stageKey: 'service_added', executedAt: new Date(),
        baseAmount: new Prisma.Decimal(entry.base), ruleId: entry.rule.id, ruleVersion: entry.rule.version,
        ruleKind: entry.rule.kind, ruleValue: entry.rule.value, amount: entry.rule.value,
        state: entry.base > 0 && !additions.find(a => a.id === entry.appointmentServiceId)?.customerPackageId ? 'AWAITING_PAYMENT' : 'PENDING',
      } });
      if (rescheduled && current.status === 'delivered' && data.syncCommissionDate === true && tx.petCommission?.updateMany) {
        await tx.petCommission.updateMany({
          where: {
            appointmentId: id,
            state: { in: ['PENDING', 'AWAITING_PAYMENT'] },
          },
          data: { executedAt: startsAt },
        });
      }
      return tx.petAppointment.update({
      where: { id },
      data: {
        startsAt,
        endsAt,
        customStages: nextStages,
        status: newStatus,
        professionalId,
        notes: data.notes !== undefined ? optionalText(data.notes) : undefined,
        checkInNotes,
        stageHistory: updatedHistory,
      },
      include: {
        pet: true,
        customer: true,
        professional: { select: { id: true, name: true } },
        services: {
          include: {
            service: true,
            customerPackage: {
              select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
            },
            customerPackageItem: {
              select: {
                id: true,
                unitValueSnapshot: true,
                totalQuantity: true,
                usedQuantity: true,
                reservedQuantity: true,
                availableQuantity: true,
              },
            },
            comboParent: true,
            comboComponents: true,
          },
        },
      },
      });
    });

    return {
      ...updated,
      transport: parseAppointmentTransport(updated.checkInNotes),
      resolvedStages: this.pricing.resolveAppointmentStages(updated),
    };
  }

  /**
   * Ajusta o valor de um serviço adicional/diferença (avulso em aberto ou somado ao pacote pendente),
   * mantendo em sincronia o contrato de pacote, comanda aberta, ledger e histórico do atendimento.
   */
  async updateAppointmentServicePrice(id: string, serviceRowId: string, body: any, req?: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const rawAmount = body?.price ?? body?.priceSnapshot ?? body?.amount;
    if (rawAmount === undefined || rawAmount === null || String(rawAmount).trim() === '') {
      throw new BadRequestException('Informe o novo valor do item.');
    }
    const nextCents = moneyCents(rawAmount, 'Valor');
    const nextDec = new Prisma.Decimal(nextCents).div(100).toDecimalPlaces(2);
    const reason = optionalText(body?.reason) || undefined;

    let actorOp: { id: string; name: string } | null = null;
    if (req?.headers?.['x-operator-token']) {
      try {
        actorOp = await this.commissions.sessionOperator(req);
      } catch {}
    }
    const displayName = actorOp?.name || (await this.resolveUserDisplayName(prisma, userId, req)) || req?.user?.name || req?.user?.email || 'Administrador';

    const updated = await prisma.$transaction(async tx => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${id} FOR UPDATE`;
      }
      const current = await tx.petAppointment.findUnique({
        where: { id },
        include: {
          pet: true,
          customer: true,
          professional: { select: { id: true, name: true } },
          services: {
            include: {
              service: true,
              customerPackage: true,
              customerPackageItem: true,
            },
          },
        },
      });
      if (!current) throw new NotFoundException('Agendamento não encontrado.');
      if (['cancelled', 'no_show'].includes(current.status)) {
        throw new BadRequestException('Não é possível alterar valores em atendimento cancelado ou marcado como falta.');
      }

      const svc = (current.services || []).find((s: any) => s.id === serviceRowId);
      if (!svc) throw new NotFoundException('Serviço não encontrado neste atendimento.');
      if (svc.isCombo || svc.comboParentId) {
        throw new BadRequestException('Não é possível alterar o valor diretamente em itens de combo.');
      }
      if (['reserved', 'consumed'].includes(svc.coverageStatus)) {
        throw new BadRequestException('Sessão coberta pelo pacote não pode ter valor editado diretamente. Use "Trocar serviço" se desejar alterar.');
      }
      if (svc.chargedSaleId) {
        throw new BadRequestException('Este item já foi pago no caixa. Estorne o pagamento antes de alterar o valor.');
      }

      const prevCents = moneyCents(Number(svc.priceSnapshot || 0), 'Valor atual');
      const coveredCents = moneyCents(Number(svc.coveredAmount || 0), 'Valor coberto');
      const isBundledIntoPackage = Boolean(svc.customerPackageId) && coveredCents > 0 && coveredCents >= prevCents - 1;

      if (nextCents === prevCents) {
        return current;
      }

      const prevDec = new Prisma.Decimal(prevCents).div(100).toDecimalPlaces(2);
      const prevFmt = prevDec.toFixed(2).replace('.', ',');
      const nextFmt = nextDec.toFixed(2).replace('.', ',');

      if (isBundledIntoPackage && svc.customerPackageId) {
        const bundledContractId = svc.customerPackageId;
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw(Prisma.sql`SELECT id FROM customer_pet_packages WHERE id = ${bundledContractId} FOR UPDATE`);
        }
        const lockedContract = await tx.customerPetPackage.findUnique({
          where: { id: bundledContractId },
          include: { items: true },
        });
        if (!lockedContract) throw new NotFoundException('Contrato de pacote vinculado não encontrado.');

        await this.packages.adjustPendingContractValueInTx(tx, {
          contract: lockedContract,
          previousCents: prevCents,
          nextCents,
          description: svc.nameSnapshot,
          appointmentId: id,
          petId: current.petId,
          actor: {
            userId: userId || undefined,
            operatorId: actorOp?.id,
            name: displayName,
          },
          reason,
        });

        await tx.petAppointmentService.update({
          where: { id: svc.id },
          data: {
            priceSnapshot: nextDec,
            coveredAmount: nextDec,
            customerPackageId: nextCents === 0 ? null : svc.customerPackageId,
          },
        });
      } else {
        if (coveredCents > 0) {
          throw new BadRequestException('Item com cobertura parcial não suporta ajuste direto de valor.');
        }

        const paidComanda = await tx.comanda.findFirst({
          where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } },
          orderBy: { sale: { createdAt: 'desc' } },
          select: { sale: { select: { id: true, createdAt: true } } },
        });
        const existingHistory = Array.isArray(current.stageHistory) ? (current.stageHistory as any[]) : [];
        const isPostPaymentExtra = paidComanda?.sale
          ? existingHistory.some(
              (entry: any) =>
                entry?.kind === 'service_added' &&
                entry.appointmentServiceId === svc.id &&
                new Date(entry.at).getTime() > paidComanda.sale!.createdAt.getTime(),
            )
          : false;

        if (paidComanda?.sale && !isPostPaymentExtra) {
          throw new BadRequestException('Atendimento já pago. Estorne o pagamento antes de alterar o valor deste item.');
        }
        if (current.status === 'delivered' && !isPostPaymentExtra) {
          throw new BadRequestException('Atendimento concluído não permite alterar o valor de serviços encerrados.');
        }

        if (tx.petCommission?.findMany) {
          const comms = await tx.petCommission.findMany({
            where: { appointmentServiceId: svc.id },
          });
          if (comms.some((row: any) => row.closingId || ['APPROVED', 'PAID', 'REVERSED'].includes(row.state))) {
            throw new BadRequestException(
              'Este item possui comissão aprovada, paga ou estornada. Não é possível alterar o valor sem perder a auditoria.',
            );
          }
          for (const row of comms) {
            if (!['PENDING', 'AWAITING_PAYMENT'].includes(row.state)) continue;
            const nextCommissionAmt =
              row.ruleKind === 'PERCENT'
                ? nextDec.mul(new Prisma.Decimal(row.ruleValue)).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
                : row.ruleKind === 'FIXED'
                  ? new Prisma.Decimal(row.ruleValue).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
                  : new Prisma.Decimal(0);
            const changed = await tx.petCommission.updateMany({
              where: { id: row.id, state: { in: ['PENDING', 'AWAITING_PAYMENT'] }, closingId: null },
              data: {
                baseAmount: nextDec,
                amount: nextCommissionAmt,
              },
            });
            if (changed.count !== 1) throw new ConflictException('Comissão alterada simultaneamente. Atualize o atendimento.');
          }
        }

        await tx.petAppointmentService.update({
          where: { id: svc.id },
          data: { priceSnapshot: nextDec },
        });
      }

      const existingHistory = Array.isArray(current.stageHistory) ? (current.stageHistory as any[]) : [];
      const nextHistory = [
        ...existingHistory,
        {
          kind: 'service_value_updated',
          status: current.status,
          label: `Valor ajustado: ${svc.nameSnapshot}`,
          notes: `De R$ ${prevFmt} para R$ ${nextFmt}${isBundledIntoPackage ? ' (atualizado no pacote)' : ''}${reason ? ` · ${reason}` : ''}`,
          appointmentServiceId: svc.id,
          serviceId: svc.serviceId,
          previousAmount: Number(prevDec),
          nextAmount: Number(nextDec),
          addedToPackage: isBundledIntoPackage,
          at: new Date().toISOString(),
          userId: actorOp?.id || userId || null,
          userName: displayName,
        },
      ];

      const saved = await tx.petAppointment.update({
        where: { id },
        data: { stageHistory: nextHistory },
        include: {
          pet: true,
          customer: true,
          professional: { select: { id: true, name: true } },
          services: {
            include: {
              service: true,
              customerPackage: {
                select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
              },
              customerPackageItem: {
                select: {
                  id: true,
                  unitValueSnapshot: true,
                  totalQuantity: true,
                  usedQuantity: true,
                  reservedQuantity: true,
                  availableQuantity: true,
                },
              },
              comboParent: true,
              comboComponents: true,
            },
          },
        },
      });

      if (!isBundledIntoPackage && typeof tx.comanda?.findFirst === 'function') {
        const openComanda = await tx.comanda.findFirst({
          where: { status: { in: ['open', 'waiting_payment'] }, saleId: null, notes: { contains: id } },
          select: { id: true },
        });
        if (openComanda) {
          const paidComanda = await tx.comanda.findFirst({
            where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } },
            select: { id: true },
          });
          const refreshedCmd = await this.ensureComandaForAppointment(tx, id, Boolean(paidComanda), Boolean(paidComanda));
          if (!refreshedCmd) {
            await tx.comanda.update({
              where: { id: openComanda.id },
              data: {
                status: 'cancelled',
                notes: `Comanda zerada após ajuste de valor em ${id}`,
              },
            });
          }
        }
      }

      return saved;
    });

    const baseResult = {
      ...updated,
      transport: parseAppointmentTransport(updated.checkInNotes),
      resolvedStages: this.pricing.resolveAppointmentStages(updated),
    };
    const [withPayment] = await this.attachPaymentStatus(prisma, [baseResult]);
    return withPayment || baseResult;
  }

  /**
   * Troca um serviço avulso (ou adicional não pago) dentro de um agendamento ainda não entregue,
   * recalculando valor, duração prevista, etapas na agenda, comissões pendentes e comanda aberta.
   */
  async swapAppointmentService(id: string, serviceRowId: string, body: any, req?: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const newServiceId = requiredText(body?.newServiceId, 'Novo serviço desejado');
    const reason = optionalText(body?.reason) || 'Troca solicitada pelo tutor';
    if (reason.length > 500) {
      throw new BadRequestException('Motivo muito longo (máximo 500 caracteres).');
    }

    const newService = await prisma.petService.findUnique({
      where: { id: newServiceId },
      include: {
        pricingRules: true,
        comboItems: {
          include: { componentService: { include: { pricingRules: true } } },
          orderBy: { order: 'asc' },
        },
      },
    });
    if (!newService || !newService.active) {
      throw new BadRequestException('Novo serviço inválido ou inativo.');
    }

    const hasCustomPrice =
      body?.price !== undefined && body?.price !== null && String(body.price).trim() !== '';
    const customPriceCents = hasCustomPrice ? moneyCents(body.price, 'Valor do novo serviço') : null;

    let actorOp: { id: string; name: string } | null = null;
    if (req?.headers?.['x-operator-token']) {
      try {
        actorOp = await this.commissions.sessionOperator(req);
      } catch {
        actorOp = null;
      }
    }
    const displayName =
      actorOp?.name ||
      (await this.resolveUserDisplayName(prisma, userId, req)) ||
      req?.user?.name ||
      req?.user?.email ||
      'Administrador';

    const nextProfessionalInput = optionalText(body?.professionalId);

    const result = await prisma.$transaction(async tx => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${id} FOR UPDATE`;
      }

      const current = await tx.petAppointment.findUnique({
        where: { id },
        include: {
          pet: true,
          customer: true,
          professional: { select: { id: true, name: true } },
          services: {
            include: {
              service: {
                include: { comboItems: { include: { componentService: true } } },
              },
              customerPackage: {
                select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
              },
              customerPackageItem: {
                select: {
                  id: true,
                  unitValueSnapshot: true,
                  totalQuantity: true,
                  usedQuantity: true,
                  reservedQuantity: true,
                  availableQuantity: true,
                },
              },
              comboParent: true,
              comboComponents: true,
            },
          },
        },
      });

      if (!current) throw new NotFoundException('Agendamento não encontrado.');
      if (['delivered', 'cancelled', 'no_show'].includes(current.status)) {
        throw new BadRequestException(
          'Não é possível trocar o serviço em atendimento concluído, cancelado ou marcado como falta.',
        );
      }

      const oldSvc = (current.services || []).find((s: any) => s.id === serviceRowId);
      if (!oldSvc) throw new NotFoundException('Serviço não encontrado neste atendimento.');
      if (oldSvc.comboParentId) {
        throw new BadRequestException('Para trocar um item de combo, selecione a troca no combo principal.');
      }
      if (['reserved', 'consumed'].includes(oldSvc.coverageStatus)) {
        throw new BadRequestException(
          'Para sessões cobertas pelo pacote, utilize a troca vinculada ao pacote.',
        );
      }
      if (
        oldSvc.serviceId === PACKAGE_UPGRADE_SERVICE_ID ||
        (Number(oldSvc.coveredAmount || 0) > 0 &&
          Number(oldSvc.coveredAmount || 0) >= Number(oldSvc.priceSnapshot || 0) - 0.009)
      ) {
        throw new BadRequestException(
          'Diferenças ou adicionais somados ao pacote não podem ser trocados por aqui.',
        );
      }
      if (oldSvc.chargedSaleId) {
        throw new BadRequestException('Este item já foi pago no caixa. Estorne o pagamento antes de trocar.');
      }
      if (oldSvc.serviceId === newService.id) {
        throw new BadRequestException('Escolha um serviço diferente do atual.');
      }

      const existingHistory = Array.isArray(current.stageHistory) ? [...(current.stageHistory as any[])] : [];
      const paidComanda =
        typeof tx.comanda?.findFirst === 'function'
          ? await tx.comanda.findFirst({
              where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } },
              orderBy: { sale: { createdAt: 'desc' } },
              select: { id: true, sale: { select: { id: true, createdAt: true } } },
            })
          : null;

      const isPostPaymentExtra = paidComanda?.sale?.createdAt
        ? existingHistory.some(
            (entry: any) =>
              entry?.kind === 'service_added' &&
              entry.appointmentServiceId === oldSvc.id &&
              new Date(entry.at).getTime() > paidComanda.sale!.createdAt.getTime(),
          )
        : false;

      if (paidComanda?.sale && !isPostPaymentExtra) {
        throw new BadRequestException(
          'Atendimento já pago no caixa. Estorne o pagamento antes de trocar este serviço.',
        );
      }

      let professionalOp: { id: string; name: string } | null = null;
      if (nextProfessionalInput && nextProfessionalInput !== 'none') {
        const opRows =
          typeof tx.$queryRaw === 'function'
            ? await tx.$queryRaw<Array<{ id: string; name: string; active: any }>>(
                Prisma.sql`SELECT id, name, active FROM operators WHERE id = ${nextProfessionalInput} FOR UPDATE`,
              )
            : await tx.operator.findMany({
                where: { id: nextProfessionalInput },
                select: { id: true, name: true, active: true },
              });
        const foundOp = opRows?.[0];
        if (!foundOp || !foundOp.active) {
          throw new BadRequestException('Profissional selecionado inválido ou inativo.');
        }
        professionalOp = { id: foundOp.id, name: foundOp.name };
      }

      const oldChildIds = (current.services || [])
        .filter((s: any) => s.comboParentId === oldSvc.id)
        .map((s: any) => s.id);
      const oldRowIds = [oldSvc.id, ...oldChildIds];

      if (tx.petCommission?.findFirst) {
        const settledCommission = await tx.petCommission.findFirst({
          where: {
            appointmentServiceId: { in: oldRowIds },
            state: { in: ['APPROVED', 'PAID', 'REVERSED'] },
          },
          select: { id: true },
        });
        if (settledCommission) {
          throw new ConflictException(
            'Este serviço possui comissão aprovada, paga ou estornada. A troca foi bloqueada para preservar o histórico financeiro.',
          );
        }
      }
      if (tx.petCommission?.deleteMany) {
        await tx.petCommission.deleteMany({
          where: {
            appointmentServiceId: { in: oldRowIds },
            state: { in: ['PENDING', 'AWAITING_PAYMENT'] },
          },
        });
      }

      const petChar = {
        species: current.pet?.species,
        size: current.pet?.size,
        coatType: current.pet?.coatType,
      };
      const resolved = this.pricing.resolvePriceAndDuration(newService, petChar);
      const nextPriceCents =
        customPriceCents !== null ? customPriceCents : moneyCents(resolved.price, 'Valor do novo serviço');
      const nextPriceDec = new Prisma.Decimal(nextPriceCents).div(100).toDecimalPlaces(2);
      const newDuration = Math.max(15, Number(resolved.durationMinutes || 60));

      const sizeLabel =
        newService.serviceType !== 'COMBO' &&
        (resolved.matchedRule?.label ||
          (resolved.matchedRule?.size && resolved.matchedRule.size !== 'all'
            ? `Porte ${PET_SIZE_PT_LABELS[resolved.matchedRule.size] || resolved.matchedRule.size}`
            : null));
      const nextNameSnapshot = sizeLabel ? `${newService.name} (${sizeLabel})` : newService.name;

      if (oldChildIds.length > 0) {
        await tx.petAppointmentService.deleteMany({
          where: { id: { in: oldChildIds }, appointmentId: id },
        });
      }
      await tx.petAppointmentService.delete({ where: { id: oldSvc.id } });

      const newAppSvc = await tx.petAppointmentService.create({
        data: {
          appointmentId: id,
          serviceId: newService.id,
          nameSnapshot: nextNameSnapshot,
          priceSnapshot: nextPriceDec,
          commissionWeightSnapshot: nextPriceDec,
          durationMinutes: newDuration,
          coverageStatus: 'none',
          coveredAmount: new Prisma.Decimal(0),
          isCombo: newService.serviceType === 'COMBO',
        },
      });

      if (newService.serviceType === 'COMBO' && Array.isArray(newService.comboItems)) {
        for (const ci of newService.comboItems) {
          const comp = ci.componentService;
          const qty = Math.max(1, Number(ci.quantity || 1));
          const compResolved = this.pricing.resolvePriceAndDuration(comp, petChar);
          for (let q = 0; q < qty; q++) {
            await tx.petAppointmentService.create({
              data: {
                appointmentId: id,
                serviceId: comp.id,
                nameSnapshot: `${comp.name} (Combo: ${newService.name})`,
                priceSnapshot: new Prisma.Decimal(0),
                commissionWeightSnapshot: new Prisma.Decimal(compResolved.price),
                durationMinutes: compResolved.durationMinutes,
                isCombo: false,
                comboParentId: newAppSvc.id,
              },
            });
          }
        }
      }

      const remainingServicesForStages = (current.services || [])
        .filter(
          (s: any) =>
            !oldRowIds.includes(s.id) && !s.comboParentId && s.serviceId !== PACKAGE_UPGRADE_SERVICE_ID,
        )
        .map((s: any) => s.service || { name: s.nameSnapshot });

      const nextStages = preserveActiveIntermediateStage(
        resolveChosenServicesStages([newService, ...remainingServicesForStages], this.pricing),
        current.status,
        this.pricing,
      );

      const remainingDuration = (current.services || [])
        .filter((s: any) => !oldRowIds.includes(s.id) && !s.comboParentId)
        .reduce((acc: number, s: any) => acc + Math.max(0, Number(s.durationMinutes || 0)), 0);
      const totalDuration = Math.max(15, remainingDuration + newDuration);
      const nextEndsAt =
        current.status === 'ready'
          ? current.endsAt
          : new Date(new Date(current.startsAt).getTime() + totalDuration * 60_000);

      const nextProfessionalId =
        nextProfessionalInput === 'none' ? null : professionalOp?.id || current.professionalId;

      if (
        nextProfessionalId &&
        current.status !== 'ready' &&
        (nextEndsAt.getTime() > new Date(current.endsAt).getTime() ||
          nextProfessionalId !== current.professionalId)
      ) {
        const conflict = await tx.petAppointment.findFirst({
          where: {
            id: { not: id },
            professionalId: nextProfessionalId,
            status: { notIn: ['cancelled', 'no_show'] },
            startsAt: { lt: nextEndsAt },
            endsAt: { gt: current.startsAt },
          },
          select: { id: true },
        });
        if (conflict) {
          throw new ConflictException(
            'O profissional selecionado já possui outro atendimento neste novo intervalo de horário.',
          );
        }
      }

      const prevFmt = Number(oldSvc.priceSnapshot || 0).toFixed(2).replace('.', ',');
      const nextFmt = nextPriceDec.toFixed(2).replace('.', ',');
      const nowIso = new Date().toISOString();

      // Mantém referência de inclusão pós-pagamento quando aplicável. A regra de bônus é por serviço:
      // manter o commissionRuleId do serviço antigo faria a cobrança recusar o atendimento no caixa.
      const swappedAddedEntry = existingHistory.some(
        (entry: any) => entry?.kind === 'service_added' && entry.appointmentServiceId === oldSvc.id,
      );
      const newAddonRule =
        swappedAddedEntry && typeof tx.petCommissionRule?.findFirst === 'function'
          ? await tx.petCommissionRule.findFirst({
              where: { stageKey: 'service_added', serviceId: newService.id, active: true, kind: 'FIXED' },
              orderBy: { version: 'desc' },
              select: { id: true },
            })
          : null;
      const patchedHistory = existingHistory.map((entry: any) => {
        if (entry?.kind === 'service_added' && entry.appointmentServiceId === oldSvc.id) {
          return {
            ...entry,
            appointmentServiceId: newAppSvc.id,
            serviceId: newService.id,
            commissionRuleId: newAddonRule?.id ?? null,
            label: `Serviço adicionado (trocado): ${nextNameSnapshot}`,
          };
        }
        return entry;
      });

      patchedHistory.push({
        kind: 'service_swapped',
        status: current.status,
        label: `Serviço trocado: ${oldSvc.nameSnapshot} por ${nextNameSnapshot}`,
        notes: `${reason} · De R$ ${prevFmt} para R$ ${nextFmt}`,
        appointmentServiceId: newAppSvc.id,
        previousServiceId: oldSvc.serviceId,
        serviceId: newService.id,
        previousAmount: Number(oldSvc.priceSnapshot || 0),
        nextAmount: Number(nextPriceDec),
        at: nowIso,
        userId: actorOp?.id || userId || null,
        userName: displayName,
        operatorId: professionalOp?.id || null,
        operatorName: professionalOp?.name || null,
        skipped: false,
      });

      const saved = await tx.petAppointment.update({
        where: { id },
        data: {
          customStages: nextStages,
          endsAt: nextEndsAt,
          professionalId: nextProfessionalId,
          stageHistory: patchedHistory,
        },
        include: {
          pet: true,
          customer: true,
          professional: { select: { id: true, name: true } },
          services: {
            include: {
              service: true,
              customerPackage: {
                select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
              },
              customerPackageItem: {
                select: {
                  id: true,
                  unitValueSnapshot: true,
                  totalQuantity: true,
                  usedQuantity: true,
                  reservedQuantity: true,
                  availableQuantity: true,
                },
              },
              comboParent: true,
              comboComponents: true,
            },
          },
        },
      });

      if (this.commissions?.recordExecution) {
        const systemStageKeys = new Set([
          'requested',
          'scheduled',
          'checked_in',
          'ready',
          'delivered',
          'cancelled',
          'no_show',
        ]);
        const nonStageKinds = new Set([
          'service_added',
          'service_swapped',
          'service_value_updated',
          'service_stages_synced',
          'pet_profile_synced',
          'tutor_address_synced',
          'taxi_added',
          'prepayment',
          'additional_charge',
          'additional_charge_reversed',
        ]);
        const stageSettingsRow = tx.tenantSettings?.findUnique
          ? await tx.tenantSettings.findUnique({
              where: { id: 'petshop_stages' },
              select: { paymentMethodsConfig: true },
            })
          : null;
        const configuredStages = (stageSettingsRow?.paymentMethodsConfig as any)?.stages;
        const trackedKeys = Array.isArray(configuredStages)
          ? new Set<string>(
              configuredStages.filter((st: any) => st?.trackProfessional).map((st: any) => String(st.key)),
            )
          : new Set<string>(['bathing', 'grooming', 'finishing']);

        const executedStages = new Map<string, { operatorId: string; at: string }>();
        for (const entry of patchedHistory) {
          if (
            !entry ||
            entry.skipped ||
            entry.rescheduledFrom ||
            nonStageKinds.has(entry.kind || '') ||
            systemStageKeys.has(entry.status) ||
            !entry.operatorId
          ) {
            continue;
          }
          if (trackedKeys.has(entry.status)) {
            executedStages.set(entry.status, {
              operatorId: String(entry.operatorId),
              at: entry.at || nowIso,
            });
          }
        }
        for (const [stKey, execInfo] of executedStages.entries()) {
          await this.commissions.recordExecution(tx, saved, stKey, execInfo.operatorId, new Date(execInfo.at));
        }
      }

      if (typeof tx.comanda?.findFirst === 'function') {
        const openComanda = await tx.comanda.findFirst({
          where: { status: { in: ['open', 'waiting_payment'] }, saleId: null, notes: { contains: id } },
          select: { id: true },
        });
        if (openComanda) {
          const refreshedCmd = await this.ensureComandaForAppointment(
            tx,
            id,
            Boolean(paidComanda),
            Boolean(paidComanda),
          );
          if (!refreshedCmd) {
            await tx.comanda.update({
              where: { id: openComanda.id },
              data: {
                status: 'cancelled',
                notes: `Comanda zerada após troca de serviço em ${id}`,
              },
            });
          }
        }
      }

      return saved;
    });

    const baseResult = {
      ...result,
      transport: parseAppointmentTransport(result.checkInNotes),
      resolvedStages: this.pricing.resolveAppointmentStages(result),
    };
    const [withPayment] = await this.attachPaymentStatus(prisma, [baseResult]);
    return { appointment: withPayment || baseResult };
  }

  async receivePayment(id: string, body: any, req: any) {
    const actor = req.headers?.['x-operator-token'] ? await this.commissions.sessionOperator(req) : null;
    if (req.user.role === 'operator' && !actor) throw new ForbiddenException('Identifique o colaborador com PIN.');
    const payments = Array.isArray(body.payments) ? body.payments : [{ method: body.method }];
    if (!payments.length || payments.some(p => !['dinheiro', 'pix', 'credito', 'debito'].includes(p.method))) throw new BadRequestException('Forma de pagamento inválida.');
    const discountCents = moneyCents(body?.discount ?? 0, 'Desconto');
    if (discountCents) {
      if (!body?.discountPin) throw new ForbiddenException('Informe o PIN para autorizar o desconto.');
      const prisma = await this.prisma();
      const settings = await prisma.tenantSettings.findUnique({ where: { id: 'singleton' }, select: { discountPin: true } });
      if (!settings?.discountPin || !await bcrypt.compare(body.discountPin, settings.discountPin)) {
        throw new ForbiddenException('PIN de desconto inválido.');
      }
    }
    const prepay = body?.prepay === true;
    const addonOnly = body?.addonOnly === true;
    const comanda = await this.prepareCheckout(id, prepay, addonOnly);
    if (!comanda || 'prepaid' in comanda) throw new BadRequestException('Atendimento sem valor avulso ou já pago.');
    const grossCents = moneyCents(Number(comanda.total), 'Total');
    if (discountCents && discountCents >= grossCents) throw new BadRequestException('O desconto deve ser menor que o total do atendimento.');
    const netTotal = (grossCents - discountCents) / 100;
    const resolvedPayments = payments.map(p => ({ method: p.method, value: body.payments ? Number(p.value) : netTotal }));
    if (resolvedPayments.some(p => !Number.isFinite(p.value) || p.value <= 0) || !new Prisma.Decimal(netTotal).eq(resolvedPayments.reduce((sum, p) => sum.plus(p.value), new Prisma.Decimal(0)))) throw new BadRequestException('A soma dos pagamentos deve ser igual ao total com desconto.');
    return this.sales.checkout({
      idempotencyKey: `petshop-receipt:${id}:${comanda.id}`, source: 'petshop', comandaId: comanda.id,
      petshopAppointmentId: id, petshopPrepayment: prepay, operatorId: actor?.id, items: [], extraItems: [],
      payments: resolvedPayments, discount: discountCents / 100, emitirNfce: false,
    }, true);
  }

  async pendingReservations() {
    const prisma = await this.prisma();
    return prisma.petAppointment.findMany({ where: { status: 'requested' }, include: {
      pet: true, customer: true, services: true, professional: { select: { id: true, name: true } },
    }, orderBy: { startsAt: 'asc' } });
  }

  async prepareCheckout(id: string, prepay = false, addonOnly = false) {
    const prisma = await this.prisma();
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${id} FOR UPDATE`;
      const appointment = await tx.petAppointment.findUnique({ where: { id } });
      if (!appointment) throw new NotFoundException('Atendimento não encontrado.');
      const paid = await tx.comanda.findFirst({ where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } }, select: { id: true } });
      if (appointment.status === 'delivered' || appointment.completedAt) {
        if (!prepay) {
          const addonComanda = await this.ensureComandaForAppointment(tx, id, true, Boolean(paid));
          if (addonComanda) return addonComanda;
        }
        throw new ConflictException('Atendimento já cobrado e concluído.');
      }
      if (paid) {
        if (prepay) throw new ConflictException('Agendamento já pago. Cobrança em duplicidade bloqueada.');
        const addonComanda = await this.ensureComandaForAppointment(tx, id, true, true);
        if (addonComanda) return addonComanda;
        return { prepaid: true, total: 0 };
      }
      if (prepay) {
        if (!['requested', 'scheduled'].includes(appointment.status)) throw new BadRequestException('Pagamento antecipado permitido somente antes do atendimento.');
        return this.ensureComandaForAppointment(tx, id);
      }
      if (addonOnly) {
        if (['cancelled', 'no_show'].includes(appointment.status)) {
          throw new BadRequestException('Atendimento cancelado não pode ser cobrado.');
        }
        const fullApp = await tx.petAppointment.findUnique({ where: { id }, include: { services: true } });
        const history = Array.isArray(fullApp?.stageHistory) ? (fullApp.stageHistory as any[]) : [];
        const addedIds = new Set(
          history.filter(e => e?.kind === 'service_added' && e?.appointmentServiceId).map(e => String(e.appointmentServiceId)),
        );
        const hasUnpaidBaseService = (fullApp?.services || []).some(
          (svc: any) =>
            !svc.comboParentId &&
            !addedIds.has(svc.id) &&
            svc.serviceId !== PACKAGE_UPGRADE_SERVICE_ID &&
            !['reserved', 'consumed'].includes(svc.coverageStatus) &&
            !svc.chargedSaleId &&
            Number(svc.priceSnapshot || 0) > Number(svc.coveredAmount || 0),
        );
        if (hasUnpaidBaseService) {
          throw new BadRequestException(
            'Este atendimento avulso ainda possui serviço principal em aberto. Conclua os cuidados para cobrar tudo junto no caixa ou use o pagamento antecipado antes do início.',
          );
        }
        const addonComanda = await this.ensureComandaForAppointment(tx, id, true, false);
        if (!addonComanda) throw new BadRequestException('Nenhum serviço adicional ou taxa pendente para cobrar agora.');
        return addonComanda;
      }
      if (appointment.status !== 'ready') throw new BadRequestException('Conclua os cuidados antes de cobrar.');
      return this.ensureComandaForAppointment(tx, id);
    });
  }

  async appointmentPayment(id: string) {
    const prisma = await this.prisma();
    const appointment = await prisma.petAppointment.findUnique({ where: { id }, select: { id: true } });
    if (!appointment) throw new NotFoundException('Atendimento não encontrado.');
    const comanda = await prisma.comanda.findFirst({
      where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } },
      orderBy: { sale: { createdAt: 'desc' } },
      select: { sale: { select: { id: true, total: true, createdAt: true, nfceStatus: true } } },
    });
    return comanda?.sale ? { saleId: comanda.sale.id, total: comanda.sale.total, paidAt: comanda.sale.createdAt, nfceStatus: comanda.sale.nfceStatus } : null;
  }

  async reverseAppointmentPayment(id: string, reasonInput: unknown) {
    const reason = requiredText(reasonInput, 'Motivo do estorno');
    if (reason.length < 15) throw new BadRequestException('Informe um motivo com pelo menos 15 caracteres.');
    const payment = await this.appointmentPayment(id);
    if (!payment) throw new NotFoundException('Pagamento ativo não encontrado para este atendimento.');
    if (payment.nfceStatus === 'autorizada') throw new BadRequestException('A NFC-e autorizada precisa ser cancelada na Gestão Fiscal antes do estorno da venda.');
    return this.sales.cancel(payment.saleId, reason);
  }

  async assignAppointmentStage(id: string, stageKey: string, data: any, req?: any) {
    await this.stationAccess?.assertPetshopCommissionAdmin(req);
    const prisma = await this.prisma();
    const current = await prisma.petAppointment.findUnique({
      where: { id },
      include: { pet: { select: { size: true } }, services: { include: { service: true, customerPackageItem: true } } },
    });
    if (!current) throw new NotFoundException('Agendamento não encontrado.');
    if (['cancelled', 'no_show'].includes(current.status)) throw new ConflictException('Atendimento cancelado não permite apontamento de etapas.');
    const stages = this.pricing.resolveAppointmentStages(current);
    const recipientId = String(data?.operatorId || '');
    const recipient = await prisma.operator.findFirst({ where: { id: recipientId, active: true }, select: { id: true, name: true } });
    if (!recipient) throw new BadRequestException('Selecione um funcionário ativo.');
    const history = Array.isArray(current.stageHistory) ? (current.stageHistory as any[]) : [];
    const actor = req?.headers?.['x-operator-token'] ? await this.commissions.sessionOperator(req) : null;
    const actorId = actor?.id || req?.user?.id || this.tenantContext.get().userId || null;
    const actorName = actor?.name || req?.user?.name || req?.user?.email || 'Administrador';

    if (stageKey === 'service_added') {
      const requestedServiceId = data?.appointmentServiceId ? String(data.appointmentServiceId) : null;
      const targetEntry = [...history].reverse().find(
        entry => entry?.kind === 'service_added' && (!requestedServiceId || entry.appointmentServiceId === requestedServiceId),
      );
      if (!targetEntry) {
        throw new BadRequestException('Registro de serviço adicional não encontrado no histórico do atendimento.');
      }
      const targetAppointmentServiceId = targetEntry.appointmentServiceId ? String(targetEntry.appointmentServiceId) : undefined;
      const updated = await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${id} FOR UPDATE`;
        const locked = await tx.petAppointment.findUnique({ where: { id }, select: { updatedAt: true } });
        if (!locked || locked.updatedAt.getTime() !== current.updatedAt.getTime()) {
          throw new ConflictException('Atendimento alterado por outra sessão. Atualize a agenda.');
        }
        const existing = await tx.petCommission.findMany({
          where: {
            appointmentId: id,
            stageKey: 'service_added',
            ...(targetAppointmentServiceId ? { appointmentServiceId: targetAppointmentServiceId } : {}),
          },
          select: { id: true, state: true, operatorId: true },
        });
        if (existing.some(row => ['APPROVED', 'PAID', 'REVERSED'].includes(row.state))) {
          throw new ConflictException('Comissão deste serviço já foi aprovada, paga ou estornada. Corrija pela gestão de comissões antes de alterar o responsável.');
        }
        if (existing.length > 0) {
          await tx.petCommission.updateMany?.({
            where: {
              appointmentId: id,
              stageKey: 'service_added',
              ...(targetAppointmentServiceId ? { appointmentServiceId: targetAppointmentServiceId } : {}),
              state: { in: ['PENDING', 'AWAITING_PAYMENT'] },
            },
            data: { operatorId: recipient.id },
          });
        }
        const prevOperatorId = targetEntry.operatorId || existing[0]?.operatorId || null;
        const prevOperatorName = targetEntry.commissionRecipientName || targetEntry.operatorName || null;
        const nextHistory = history.map(entry => {
          if (entry === targetEntry || (entry?.kind === 'service_added' && targetAppointmentServiceId && entry.appointmentServiceId === targetAppointmentServiceId)) {
            return {
              ...entry,
              previousOperatorId: prevOperatorId,
              previousOperatorName: prevOperatorName,
              operatorId: recipient.id,
              commissionRecipientName: recipient.name,
            };
          }
          return entry;
        });
        nextHistory.push({
          kind: 'stage_assigned',
          status: 'service_added',
          appointmentServiceId: targetAppointmentServiceId,
          label: `${targetEntry.label || 'Serviço adicional'}: ${recipient.name}`,
          notes: prevOperatorName && prevOperatorName !== recipient.name
            ? `Comissão transferida de ${prevOperatorName} para ${recipient.name}`
            : `Comissão atribuída para ${recipient.name}`,
          at: new Date().toISOString(),
          userId: actorId,
          userName: actorName,
          operatorId: recipient.id,
          operatorName: recipient.name,
          previousOperatorId: prevOperatorId,
          previousOperatorName: prevOperatorName,
          skipped: false,
        });
      return tx.petAppointment.update({
          where: { id },
          data: { stageHistory: nextHistory },
          include: {
            pet: true, customer: true, professional: { select: { id: true, name: true } },
            services: { include: {
              customerPackage: { select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true } },
              customerPackageItem: { select: { id: true, totalQuantity: true, usedQuantity: true, reservedQuantity: true, availableQuantity: true } },
            } },
          },
        });
      });
      return { ...updated, resolvedStages: stages };
    }

    const keys = stages.map((stage: any) => typeof stage === 'string' ? stage : stage.key);
    const stageIndex = keys.indexOf(stageKey);
    const currentIndex = current.status === 'delivered' ? keys.length : keys.indexOf(current.status);
    if (stageIndex < 0) throw new BadRequestException('Esta etapa não pertence ao atendimento.');
    if (stageIndex > currentIndex) throw new BadRequestException('Avance o atendimento até esta etapa antes de apontar o funcionário.');
    const configuredStages = await this.getTenantStages();
    const tracked = configuredStages.some(stage => stage.key === stageKey && stage.trackProfessional);
    const executionEntry = [...history].reverse().find(entry => entry?.status === stageKey && !entry.skipped && entry.kind !== 'stage_assigned');
    const executedAt = executionEntry?.at ? new Date(executionEntry.at) : new Date();
    const stage = stages[stageIndex];
    const stageLabel = typeof stage === 'string' ? STAGE_LABELS_PT[stage] || stage : stage.label || STAGE_LABELS_PT[stageKey] || stageKey;

    const updated = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${id} FOR UPDATE`;
      const locked = await tx.petAppointment.findUnique({ where: { id }, select: { updatedAt: true } });
      if (!locked || locked.updatedAt.getTime() !== current.updatedAt.getTime()) throw new ConflictException('Atendimento alterado por outra sessão. Atualize a agenda.');
      const existing = await tx.petCommission.findMany({ where: { appointmentId: id, stageKey }, select: { state: true, operatorId: true } });
      if (existing.some(row => ['APPROVED', 'PAID', 'REVERSED'].includes(row.state))) {
        throw new ConflictException('Comissão desta etapa já foi aprovada, paga ou estornada. Corrija pela gestão de comissões antes de alterar o responsável.');
      }
      if (tracked || existing.length > 0) {
        await this.commissions.recordExecution(tx, current, stageKey, recipient.id, executedAt);
      }
      if (existing.length > 0) {
        await tx.petCommission.updateMany?.({
          where: {
            appointmentId: id,
            stageKey,
            state: { in: ['PENDING', 'AWAITING_PAYMENT'] },
            closingId: null,
            operatorId: { not: recipient.id },
          },
          data: { operatorId: recipient.id },
        });
      }
      const prevOperatorId = existing[0]?.operatorId || executionEntry?.operatorId || null;
      const prevOperatorName = executionEntry?.operatorName || executionEntry?.userName || null;
      const updatedStageHistory = history.map(entry => {
        if (entry?.status === stageKey && !entry.skipped && entry.kind !== 'stage_assigned') {
          return {
            ...entry,
            previousOperatorId: entry.operatorId || prevOperatorId,
            previousOperatorName: entry.operatorName || entry.userName || null,
            operatorId: recipient.id,
            operatorName: recipient.name,
          };
        }
        return entry;
      });
      updatedStageHistory.push({
        kind: 'stage_assigned',
        status: stageKey,
        label: `${stageLabel}: ${recipient.name}`,
        notes: prevOperatorName && prevOperatorName !== recipient.name
          ? `Comissão/execução transferida de ${prevOperatorName} para ${recipient.name}`
          : undefined,
        at: new Date().toISOString(),
        userId: actorId,
        userName: actorName,
        operatorId: recipient.id,
        operatorName: recipient.name,
        previousOperatorId: prevOperatorId,
        previousOperatorName: prevOperatorName,
        skipped: false,
      });
      return tx.petAppointment.update({
        where: { id },
        data: { stageHistory: updatedStageHistory },
        include: {
          pet: true, customer: true, professional: { select: { id: true, name: true } },
          services: { include: {
            customerPackage: { select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true } },
            customerPackageItem: { select: { id: true, totalQuantity: true, usedQuantity: true, reservedQuantity: true, availableQuantity: true } },
          } },
        },
      });
    });
    return { ...updated, resolvedStages: stages };
  }

  async updateAppointmentStatus(id: string, data: any, req?: any) {
    const prisma = await this.prisma();
    const { userId } = this.tenantContext.get();
    const current = await prisma.petAppointment.findUnique({
      where: { id },
      include: {
        services: {
          include: {
            service: true,
          },
        },
      },
    });
    if (!current) throw new NotFoundException('Agendamento não encontrado.');

    const operatorName = await this.resolveUserDisplayName(prisma, userId, req);

    const resolvedStages = this.pricing.resolveAppointmentStages(current);
    const resolvedKeys = resolvedStages.map((s: any) => (typeof s === 'string' ? s : s.key));
    const status = data.status ? requiredText(data.status, 'Status') : current.status;
    if (!APPOINTMENT_STATUSES.has(status) && !resolvedKeys.includes(status)) {
      throw new BadRequestException('Status inválido.');
    }
    const hasStageOperatorsMap = Boolean(data?.stageOperators && typeof data.stageOperators === 'object' && Object.keys(data.stageOperators).length > 0);
    const isDirectComplete = Boolean(data?.directComplete || hasStageOperatorsMap);
    if (hasStageOperatorsMap || data?.directComplete) await this.stationAccess?.assertPetshopCommissionAdmin(req);
    const isReopening = current.status === 'delivered' && status === 'ready' && data?.reopen === true;
    const reopenReason = isReopening ? requiredText(data.reopenReason, 'Motivo da reabertura') : '';
    if (isReopening) {
      await this.stationAccess?.assertPetshopCommissionAdmin(req);
      if (reopenReason.length < 10) throw new BadRequestException('Informe o motivo da reabertura com pelo menos 10 caracteres.');
    }

    if ((['delivered', 'cancelled', 'no_show'].includes(current.status) || current.completedAt) && !hasStageOperatorsMap && !isReopening) {
      throw new ConflictException('Atendimento finalizado. Não é permitido reabrir ou cobrar novamente.');
    }
    if (status === 'delivered') {
      if (current.status !== 'ready' && !isDirectComplete) throw new BadRequestException('Conclua os cuidados antes da retirada.');
      const lastPaid = await prisma.comanda.findFirst({
        where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } },
        orderBy: { sale: { createdAt: 'desc' } }, select: { sale: { select: { createdAt: true } } },
      });
      const history = Array.isArray(current.stageHistory) ? current.stageHistory as any[] : [];
      const payable = current.services.some(s => !s.comboParentId && !['reserved', 'consumed'].includes(s.coverageStatus) &&
        !s.chargedSaleId && Number(s.priceSnapshot) > Number(s.coveredAmount || 0) &&
        (!lastPaid || history.some(entry => entry?.kind === 'service_added' && entry.appointmentServiceId === s.id &&
          new Date(entry.at).getTime() > lastPaid.sale!.createdAt.getTime())));
      const transport = parseAppointmentTransport(current.checkInNotes);
      const taxiPayable = transport && !transport.coveredByPackage && transport.fee > 0 &&
        (!lastPaid || history.some(entry => entry?.kind === 'taxi_added' &&
          new Date(entry.at).getTime() > lastPaid.sale!.createdAt.getTime()));
      if ((payable || taxiPayable) && !isDirectComplete) throw new BadRequestException('Há serviços ou Táxi Dog a cobrar. Finalize o pagamento na Agenda.');
    }
    if (['cancelled', 'no_show'].includes(status) &&
        await prisma.comanda.findFirst({ where: { notes: { contains: id }, status: 'closed', sale: { is: { status: 'completed' } } }, select: { id: true } })) {
      throw new BadRequestException('Atendimento pago antecipadamente. Estorne a venda antes de cancelar ou registrar falta.');
    }

    const getStageLabel = (stKey: string) => {
      const match = resolvedStages.find((s: any) => (typeof s === 'string' ? s : s.key) === stKey);
      if (match && typeof match === 'object' && match.label) return match.label;
      const def = DEFAULT_STAGE_DEFINITIONS.find(d => d.key === stKey);
      return def?.label || STAGE_LABELS_PT[stKey] || (stKey.startsWith('custom_') ? stKey.replace(/^custom_/, '') : stKey);
    };

    const now = new Date();
    const nextPhotoUrl = data.stagePhotoUrl !== undefined ? optionalText(data.stagePhotoUrl) : undefined;
    const nextStageNotes = data.cancelReason !== undefined
      ? optionalText(data.cancelReason)
      : data.stageNotes !== undefined
        ? optionalText(data.stageNotes)
        : undefined;

    const existingHistory = Array.isArray(current.stageHistory) ? (current.stageHistory as any[]) : [];
    const statusChanged = status !== current.status;
    const configuredStages = await this.getTenantStages();
    const trackedStage = configuredStages.find(s => s.key === status && s.trackProfessional);
    let assignedOperator: { id: string; name: string } | null = null;
    if (data.commissionOperatorId !== undefined) {
      await this.stationAccess?.assertPetshopCommissionAdmin(req);
      if (!statusChanged || !resolvedKeys.includes(status)) throw new BadRequestException('Escolha uma nova etapa para apontar o funcionário.');
      assignedOperator = await prisma.operator.findFirst({
        where: { id: String(data.commissionOperatorId), active: true }, select: { id: true, name: true },
      });
      if (!assignedOperator) throw new BadRequestException('Funcionário inválido ou inativo.');
    }
    if (hasStageOperatorsMap) {
      for (const [stageKey, operatorId] of Object.entries(data.stageOperators)) {
        if (!resolvedKeys.includes(stageKey) || !configuredStages.some(stage => stage.key === stageKey && stage.trackProfessional)) {
          throw new BadRequestException('Etapa inválida para apontamento de comissão.');
        }
        const valid = await prisma.operator.findFirst({ where: { id: String(operatorId), active: true }, select: { id: true } });
        if (!valid) throw new BadRequestException('Funcionário inválido ou inativo.');
      }
    }
    const actor = req?.headers?.['x-operator-token'] || (statusChanged && trackedStage)
      ? await this.commissions.sessionOperator(req) : null;
    const photoAdded = Boolean(nextPhotoUrl && nextPhotoUrl !== current.stagePhotoUrl);
    const notesAdded = Boolean(nextStageNotes && nextStageNotes !== current.stageNotes);

    let updatedHistory = existingHistory;
    if (statusChanged || photoAdded || notesAdded) {
      const newEntries: any[] = [];
      if (statusChanged) {
        // Identifica e registra etapas puladas no fluxo para auditoria completa
        const skipped = isReopening ? [] : this.pricing.getSkippedStages(current.status, status, resolvedStages);
        for (const skippedItem of skipped) {
          const skippedKey = typeof skippedItem === 'string' ? skippedItem : skippedItem.key;
          const skippedLabel = typeof skippedItem === 'object' && skippedItem.label ? skippedItem.label : getStageLabel(skippedKey);
          newEntries.push({
            status: skippedKey,
            label: skippedLabel,
            at: now.toISOString(),
            skipped: true,
            reason: 'Etapa ignorada no fluxo para avançar diretamente',
            userId: actor?.id || userId || null,
            userName: actor?.name || operatorName || req?.user?.email || null,
          });
        }
      }

      newEntries.push({
        status,
        kind: isReopening ? 'reopened' : undefined,
        label: isReopening ? 'Reaberto para correção' : getStageLabel(status),
        at: now.toISOString(),
        photoUrl: nextPhotoUrl !== undefined ? nextPhotoUrl : null,
        notes: isReopening ? reopenReason : nextStageNotes !== undefined ? nextStageNotes : null,
        userId: actor?.id || userId || null,
        userName: actor?.name || operatorName || req?.user?.email || null,
        operatorId: assignedOperator?.id || (trackedStage ? actor?.id : null) || null,
        operatorName: assignedOperator?.name || (trackedStage ? actor?.name : null) || null,
        skipped: false,
      });

      updatedHistory = [...existingHistory, ...newEntries];
    }

    let consumedInfo: Array<{
      customerPackageId: string;
      remainingAvailable: number;
    }> = [];

    const updatedAppointment = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${id} FOR UPDATE`;
      const locked = await tx.petAppointment.findUnique({ where: { id }, select: { status: true, updatedAt: true } });
      if (locked?.status !== current.status || locked?.updatedAt.getTime() !== current.updatedAt.getTime()) throw new ConflictException('Atendimento alterado por outra sessão. Atualize a agenda.');
      // Efetiva consumo de sessão do pacote somente quando o serviço é concluído (ready ou delivered)
      if ((status === 'ready' || status === 'delivered') && !isReopening) {
        const res = await this.packages.consumeReservedSessionsForAppointmentInTx(tx, id, {
          userId,
          operatorId: actor?.id || data.operatorId,
          name: actor?.name || data.operatorName || operatorName || undefined,
        });
        consumedInfo = res.consumedItems;
      }

      // Se o agendamento for cancelado ou falta (no_show) antes do consumo, libera as sessões reservadas
      if (status === 'cancelled' || status === 'no_show') {
        const cancelReasonNotes = data.cancelReason || data.stageNotes || `Atendimento marcado como ${status}`;
        await this.packages.releaseReservedSessionsForAppointmentInTx(
          tx,
          id,
          cancelReasonNotes,
          {
            userId,
            operatorId: actor?.id || data.operatorId,
            name: actor?.name || data.operatorName || operatorName || undefined,
          },
        );
        await this.commissions.reverseAppointmentInTx(tx, id, req?.user?.id || userId || 'system', cancelReasonNotes);

        // Cancela comandas abertas ou aguardando pagamento geradas para este agendamento
        const openComandas = await tx.comanda.findMany({
          where: {
            status: { in: ['open', 'waiting_payment'] },
            notes: { contains: id },
          },
        });
        for (const cmd of openComandas) {
          await tx.comanda.update({
            where: { id: cmd.id },
            data: {
              status: 'cancelled',
              notes: `${cmd.notes || ''} [Comanda cancelada junto ao agendamento ${id}]`.trim(),
            },
          });
        }
      }

      const effectiveExecDate =
        current.startsAt && new Date(current.startsAt) < now ? new Date(current.startsAt) : now;

      if (actor && statusChanged && trackedStage) {
        if (assignedOperator) {
          const settled = await tx.petCommission.findFirst({ where: { appointmentId: id, stageKey: status, state: { in: ['APPROVED', 'PAID', 'REVERSED'] } }, select: { id: true } });
          if (settled) throw new ConflictException('Comissão desta etapa já foi aprovada, paga ou estornada. Corrija pela gestão de comissões.');
        }
        const execution = await tx.petAppointment.findUnique({ where: { id }, include: { pet: { select: { size: true } }, services: { include: { service: true, customerPackageItem: true } } } });
        if (execution) await this.commissions.recordExecution(tx, execution, status, assignedOperator?.id || actor.id, effectiveExecDate);
      }

      if (hasStageOperatorsMap) {
        const execution = await tx.petAppointment.findUnique({
          where: { id },
          include: {
            pet: { select: { size: true } },
            services: { include: { service: true, customerPackageItem: true } },
          },
        });
        if (execution) {
          for (const [stgKey, opId] of Object.entries(data.stageOperators)) {
            if (opId && opId !== 'none') {
              await this.commissions.recordExecution(tx, execution, stgKey, String(opId), effectiveExecDate);
            }
          }
        }
      }

      if (status === 'delivered' && statusChanged) {
        await recordAddedServiceCommissions(tx, current, this.tenantContext.get().tenantId, effectiveExecDate);
      }

      return tx.petAppointment.update({
        where: { id },
        data: {
          status,
          customStages: (current as any).customStages || resolvedStages,
          professionalId:
            data.professionalId !== undefined
              ? !data.professionalId || data.professionalId === 'none'
                ? null
                : String(data.professionalId)
              : undefined,
          checkInNotes: data.checkInNotes === undefined ? undefined : parseAppointmentTransport(current.checkInNotes)
            ? JSON.stringify({ transport: parseAppointmentTransport(current.checkInNotes), notes: optionalText(data.checkInNotes) })
            : optionalText(data.checkInNotes),
          stagePhotoUrl: nextPhotoUrl,
          stageNotes: nextStageNotes,
          stageHistory: updatedHistory,
          checkedInAt: status === 'checked_in' && !current.checkedInAt ? now : undefined,
          readyAt: status === 'ready' && !current.readyAt ? now : undefined,
          completedAt: isReopening ? null : status === 'delivered' ? now : undefined,
        },
        include: {
          pet: true,
          customer: true,
          professional: { select: { id: true, name: true } },
          services: {
            include: {
              customerPackage: {
                select: { id: true, planNameSnapshot: true, expiresAt: true, status: true, paymentStatus: true },
              },
              customerPackageItem: {
                select: {
                  id: true,
                  unitValueSnapshot: true,
                  totalQuantity: true,
                  usedQuantity: true,
                  reservedQuantity: true,
                  availableQuantity: true,
                },
              },
            },
          },
        },
      });
    });

    if (status === 'ready' && !isReopening) {
      try {
        await this.prepareCheckout(id);
      } catch (comandaErr: any) {
        console.error('[PetshopService] Falha ao criar comanda automática para pronto para buscar:', comandaErr?.message || comandaErr);
      }
      if (statusChanged) {
        this.whatsapp.enqueueAppointmentEvent('PET_READY', id).catch(() => {});
      }
    }

    if (status === 'scheduled' && statusChanged) {
      this.whatsapp.enqueueAppointmentEvent('APPOINTMENT_CONFIRMED', id).catch(() => {});
    }

    if (data.notifyTutor === true && nextPhotoUrl && status !== 'ready') {
      this.whatsapp.enqueueStagePhoto(id).catch(() => {});
    }

    // Se algum pacote consumido atingiu a última sessão ou zerou, dispara alerta de renovação
    for (const item of consumedInfo) {
      if (item.remainingAvailable <= 1) {
        this.whatsapp
          .enqueuePackageLastSessionAlert({
            customerPackageId: item.customerPackageId,
            remainingAvailable: item.remainingAvailable,
          })
          .catch(() => {});
      }
    }

    return {
      ...updatedAppointment,
      resolvedStages,
    };
  }
}

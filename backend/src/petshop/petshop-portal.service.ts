import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { HeartPrismaService } from '../prisma/heart-prisma.service';
import { TenantConnectionManager } from '../prisma/tenant-prisma.service';
import { PetshopPricingService } from './petshop-pricing.service';
import { PetshopPackagesService } from './petshop-packages.service';
import { PetshopWhatsappService } from './petshop-whatsapp.service';
import { normalizeTransport, serializeAppointmentTransport } from './petshop-transport';
import { readTaxiDefaultFee } from './taxi-default-fee';
import {
  PORTAL_CONFIG_SETTINGS_ID,
  brtDateTime,
  computePortalSlots,
  hydratePortalConfig,
  normalizePortalLookupText,
  normalizePortalPhoneDigits,
  portalPhonesMatch,
  toBrtDateKey,
  validatePortalBookingWindow,
} from './petshop-portal-config.helper';

const VALID_PET_SPECIES = new Set(['dog', 'cat', 'bird', 'other']);
const VALID_PET_SIZES = new Set(['mini', 'small', 'medium', 'large', 'giant']);
const VALID_COAT_TYPES = new Set(['short', 'long', 'double']);

const STAGE_PT_LABELS: Record<string, string> = {
  requested: 'Aguardando confirmação',
  scheduled: 'Agendado',
  checked_in: 'Recebido (Check-in)',
  bathing: 'Em banho',
  grooming: 'Em tosa',
  finishing: 'Em finalização',
  ready: 'Pronto',
  delivered: 'Entregue',
};

@Injectable()
export class PetshopPortalService {
  constructor(
    private readonly heart: HeartPrismaService,
    private readonly tenantManager: TenantConnectionManager,
    private readonly pricing: PetshopPricingService,
    private readonly packages: PetshopPackagesService,
    @Optional() private readonly whatsapp?: PetshopWhatsappService,
  ) {}

  private parseTransport(checkInNotes?: string | null) {
    if (!checkInNotes || !checkInNotes.trim().startsWith('{')) return null;
    try {
      const parsed = JSON.parse(checkInNotes);
      if (parsed && typeof parsed === 'object' && parsed.transport && parsed.transport.enabled) {
        return parsed.transport;
      }
    } catch {}
    return null;
  }

  private async resolveShop(shopId: string) {
    const cleanId = String(shopId || '').trim();
    if (!cleanId) throw new NotFoundException('Pet shop indisponível.');
    const tenant = await this.heart.tenant.findUnique({
      where: { tvPublicId: cleanId },
      select: { id: true, tvPublicId: true, databaseUrl: true, name: true, nomeFantasia: true, logoUrl: true, status: true, modulos: true },
    });
    const modules = tenant?.modulos && typeof tenant.modulos === 'object' ? (tenant.modulos as Record<string, unknown>) : {};
    if (!tenant || tenant.status !== 'active' || modules.petshop !== true) {
      throw new NotFoundException('Pet shop indisponível.');
    }
    const prisma = await this.tenantManager.getTenantClient(tenant.id, tenant.databaseUrl);
    const { configured, config } = await this.readPortalSettingsFromPrisma(prisma);
    return { tenant, prisma, configured, portalConfig: config };
  }

  private async readPortalSettingsFromPrisma(prisma: any) {
    if (typeof prisma?.tenantSettings?.findUnique !== 'function') {
      return hydratePortalConfig(null);
    }
    try {
      const row = await prisma.tenantSettings.findUnique({ where: { id: PORTAL_CONFIG_SETTINGS_ID } });
      return hydratePortalConfig(row);
    } catch {
      return hydratePortalConfig(null);
    }
  }

  private async issuePortalToken(prisma: any, customerId: string) {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 30 * 86_400_000);
    await prisma.petPortalAccessToken.create({
      data: { customerId, tokenHash, expiresAt },
    });
    return { token, expiresAt };
  }

  private async session(shopId: string, token: string) {
    if (!token || token.length < 32) throw new UnauthorizedException('Link de acesso inválido.');
    const { tenant, prisma, configured, portalConfig } = await this.resolveShop(shopId);
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const access = await prisma.petPortalAccessToken.findUnique({
      where: { tokenHash },
      select: { id: true, customerId: true, expiresAt: true, revokedAt: true },
    });
    if (!access || access.revokedAt || access.expiresAt <= new Date()) {
      throw new UnauthorizedException('Este link expirou ou foi revogado. Solicite um novo link ou informe seu telefone.');
    }
    await prisma.petPortalAccessToken.update({ where: { id: access.id }, data: { lastUsedAt: new Date() } });
    return { tenant, prisma, customerId: access.customerId, configured, portalConfig };
  }

  async getPublicBookingInfo(shopId: string) {
    const { tenant, prisma, portalConfig } = await this.resolveShop(shopId);
    const [rawServices, taxiDefaultFee] = await Promise.all([
      prisma.petService.findMany({
        where: { active: true },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          description: true,
          serviceType: true,
          category: true,
          durationMinutes: true,
          price: true,
          color: true,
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
      readTaxiDefaultFee(prisma),
    ]);

    const componentsMap = new Map<string, any>(rawServices.map((s: any) => [s.id, s]));
    const services = rawServices.map((svc: any) => ({
      ...svc,
      priceRange: this.pricing.calculatePriceRange(svc, componentsMap),
    }));

    return {
      shop: {
        id: tenant.tvPublicId,
        name: tenant.nomeFantasia || tenant.name,
        logoUrl: tenant.logoUrl,
      },
      bookingConfig: portalConfig,
      taxiDefaultFee,
      services,
    };
  }

  async getAvailableSlots(shopId: string, dateKeyInput?: string, durationInput?: string) {
    const { prisma, portalConfig } = await this.resolveShop(shopId);
    const dateKey = String(dateKeyInput || '').trim() || toBrtDateKey(new Date());
    const durationMinutes = Number(durationInput) || 60;

    const dayStart = brtDateTime(dateKey, '00:00');
    const dayEnd = new Date(brtDateTime(dateKey, '23:59').getTime() + 59_999);
    const existing =
      typeof prisma?.petAppointment?.findMany === 'function'
        ? await prisma.petAppointment.findMany({
            where: {
              status: { notIn: ['cancelled', 'no_show'] },
              startsAt: { lt: dayEnd },
              endsAt: { gt: dayStart },
            },
            select: { startsAt: true, endsAt: true },
          })
        : [];

    const result = computePortalSlots({
      config: portalConfig,
      dateKey,
      durationMinutes,
      existingAppointments: existing,
    });

    return {
      ...result,
      maxConcurrentPerSlot: portalConfig.maxConcurrentPerSlot,
      slotIntervalMinutes: portalConfig.slotIntervalMinutes,
    };
  }

  async identifyPublicTutor(shopId: string, body: { phone?: string; petName?: string }) {
    const { prisma, portalConfig } = await this.resolveShop(shopId);
    if (!portalConfig.enabled) {
      throw new BadRequestException(portalConfig.closedNotice || 'O agendamento online está temporariamente desativado pela loja.');
    }

    const rawPhone = String(body?.phone || '');
    const cleanDigits = normalizePortalPhoneDigits(rawPhone);
    if (cleanDigits.length < 10 || cleanDigits.length > 13) {
      throw new BadRequestException('Informe seu WhatsApp completo com DDD (ex: 14 99999-9999).');
    }

    const suffix8 = cleanDigits.slice(-8);
    const candidates = await prisma.customer.findMany({
      where: { phone: { endsWith: suffix8 } },
      select: {
        id: true,
        name: true,
        phone: true,
        pets: {
          where: { active: true },
          select: { id: true, name: true },
        },
      },
      take: 15,
    });

    const customer = candidates.find((c: any) => portalPhonesMatch(c.phone, rawPhone));
    if (!customer) {
      return {
        status: 'not_found' as const,
        allowNewCustomers: portalConfig.allowNewCustomers,
        message: portalConfig.allowNewCustomers
          ? 'Ainda não encontramos seu WhatsApp. Faça um cadastro rápido abaixo para continuar!'
          : 'Cadastro não encontrado para este telefone. Fale com a recepção do pet shop para liberar seu acesso.',
      };
    }

    const providedAnswer = normalizePortalLookupText(body?.petName);
    const activePets = Array.isArray(customer.pets) ? customer.pets : [];

    if (!providedAnswer) {
      return {
        status: 'verify_pet' as const,
        hasPets: activePets.length > 0,
        message: activePets.length > 0
          ? 'Encontramos seu cadastro! Para confirmar sua identidade, digite o nome de um dos seus pets.'
          : 'Encontramos seu cadastro! Para confirmar, digite seu primeiro nome.',
      };
    }

    let verified = false;
    if (activePets.length > 0) {
      verified = activePets.some((p: any) => {
        const stored = normalizePortalLookupText(p.name);
        if (!stored || !providedAnswer) return false;
        if (stored === providedAnswer) return true;
        if (providedAnswer.length >= 3 && stored.startsWith(providedAnswer)) return true;
        return false;
      });
    } else {
      const firstName = normalizePortalLookupText(String(customer.name || '').split(/\s+/)[0]);
      verified = Boolean(firstName && providedAnswer === firstName);
    }

    if (!verified) {
      throw new UnauthorizedException(
        activePets.length > 0
          ? 'O nome do pet informado não confere com o cadastro deste telefone.'
          : 'O nome informado não confere com o cadastro deste telefone.',
      );
    }

    const { token, expiresAt } = await this.issuePortalToken(prisma, customer.id);
    return {
      status: 'authenticated' as const,
      token,
      expiresAt,
    };
  }

  async registerPublicTutor(shopId: string, body: any) {
    const { prisma, portalConfig } = await this.resolveShop(shopId);
    if (!portalConfig.enabled) {
      throw new BadRequestException(portalConfig.closedNotice || 'O agendamento online está temporariamente desativado pela loja.');
    }
    if (!portalConfig.allowNewCustomers) {
      throw new BadRequestException('O auto-cadastro de novos clientes está desativado. Solicite o link diretamente ao pet shop.');
    }

    const tutorName = String(body?.name || '').trim();
    const rawPhone = String(body?.phone || '');
    const digits = rawPhone.replace(/\D/g, '');
    const normalizedDigits = digits.startsWith('55') && (digits.length === 12 || digits.length === 13) ? digits : (digits.length === 10 || digits.length === 11 ? digits : digits);
    if (tutorName.length < 2) throw new BadRequestException('Informe seu nome completo.');
    if (normalizedDigits.length < 10 || normalizedDigits.length > 15) {
      throw new BadRequestException('Informe um WhatsApp válido com DDD.');
    }

    const petInput = body?.pet || {};
    const petName = String(petInput?.name || '').trim();
    const species = String(petInput?.species || 'dog').trim().toLowerCase();
    const size = String(petInput?.size || 'small').trim().toLowerCase();
    const coatType = String(petInput?.coatType || 'short').trim().toLowerCase();
    if (!petName) throw new BadRequestException('Informe o nome do seu pet.');
    if (!VALID_PET_SPECIES.has(species)) throw new BadRequestException('Espécie do pet inválida.');
    if (!VALID_PET_SIZES.has(size)) throw new BadRequestException('Porte do pet inválido.');
    if (!VALID_COAT_TYPES.has(coatType)) throw new BadRequestException('Tipo de pelagem inválido.');

    const suffix8 = normalizePortalPhoneDigits(rawPhone).slice(-8);
    const existingCandidates = suffix8.length >= 8
      ? await prisma.customer.findMany({
          where: { phone: { endsWith: suffix8 } },
          select: { id: true, phone: true },
          take: 15,
        })
      : [];
    if (existingCandidates.some((c: any) => portalPhonesMatch(c.phone, rawPhone))) {
      throw new ConflictException('Este WhatsApp já está cadastrado. Use "Já sou cliente" e informe o nome do seu pet.');
    }

    const address = typeof body?.address === 'string' && body.address.trim() ? body.address.trim().slice(0, 250) : null;
    const reference = typeof body?.reference === 'string' && body.reference.trim() ? body.reference.trim().slice(0, 140) : null;
    const breed = typeof petInput?.breed === 'string' && petInput.breed.trim() ? petInput.breed.trim().slice(0, 100) : null;

    return prisma.$transaction(async (tx: any) => {
      const customer = await tx.customer.create({
        data: {
          name: tutorName.slice(0, 120),
          phone: normalizedDigits,
          address,
          reference,
          whatsappOptIn: true,
        },
      });
      await tx.pet.create({
        data: {
          customerId: customer.id,
          name: petName.slice(0, 80),
          species,
          breed,
          size,
          coatType,
          active: true,
        },
      });
      const token = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const expiresAt = new Date(Date.now() + 30 * 86_400_000);
      await tx.petPortalAccessToken.create({
        data: { customerId: customer.id, tokenHash, expiresAt },
      });
      return {
        status: 'authenticated' as const,
        token,
        expiresAt,
      };
    });
  }

  async createPortalPet(shopId: string, token: string, body: any) {
    const { prisma, customerId } = await this.session(shopId, token);
    const name = String(body?.name || '').trim();
    const species = String(body?.species || 'dog').trim().toLowerCase();
    const size = String(body?.size || 'small').trim().toLowerCase();
    const coatType = String(body?.coatType || 'short').trim().toLowerCase();
    const breed = typeof body?.breed === 'string' && body.breed.trim() ? body.breed.trim().slice(0, 100) : null;
    if (!name) throw new BadRequestException('Informe o nome do pet.');
    if (!VALID_PET_SPECIES.has(species)) throw new BadRequestException('Espécie inválida.');
    if (!VALID_PET_SIZES.has(size)) throw new BadRequestException('Porte inválido.');
    if (!VALID_COAT_TYPES.has(coatType)) throw new BadRequestException('Tipo de pelagem inválido.');

    return prisma.pet.create({
      data: {
        customerId,
        name: name.slice(0, 80),
        species,
        breed,
        size,
        coatType,
        active: true,
      },
    });
  }

  async getPortal(shopId: string, token: string) {
    const { tenant, prisma, customerId, portalConfig } = await this.session(shopId, token);
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [customer, rawServices, appointments, recentHistory, packages, taxiDefaultFee] = await Promise.all([
      prisma.customer.findUnique({
        where: { id: customerId },
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          address: true,
          reference: true,
          photoUrl: true,
          pets: {
            where: { active: true },
            orderBy: { name: 'asc' },
            select: {
              id: true,
              name: true,
              species: true,
              breed: true,
              sex: true,
              birthDate: true,
              size: true,
              coatType: true,
              weight: true,
              photoUrl: true,
              vaccinations: {
                orderBy: [{ nextDueAt: 'asc' }, { appliedAt: 'desc' }],
                select: {
                  id: true,
                  vaccineName: true,
                  status: true,
                  appliedAt: true,
                  nextDueAt: true,
                  manufacturer: true,
                  clinic: true,
                },
              },
            },
          },
        },
      }),
      prisma.petService.findMany({
        where: { active: true },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          description: true,
          serviceType: true,
          category: true,
          durationMinutes: true,
          price: true,
          color: true,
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
      prisma.petAppointment.findMany({
        where: {
          customerId,
          status: { notIn: ['cancelled', 'no_show'] },
          OR: [
            { startsAt: { gte: startOfToday } },
            { status: { in: ['checked_in', 'bathing', 'grooming', 'finishing', 'ready'] } },
          ],
        },
        orderBy: { startsAt: 'asc' },
        take: 20,
        include: {
          pet: { select: { id: true, name: true, species: true, breed: true, size: true, coatType: true, photoUrl: true } },
          professional: { select: { id: true, name: true } },
          services: true,
        },
      }),
      prisma.petAppointment.findMany({
        where: { customerId, status: 'delivered' },
        orderBy: { startsAt: 'desc' },
        take: 6,
        include: {
          pet: { select: { id: true, name: true, species: true, breed: true, size: true, coatType: true, photoUrl: true } },
          professional: { select: { id: true, name: true } },
          services: true,
        },
      }),
      prisma.customerPetPackage.findMany({
        where: { customerId, status: 'active' },
        include: {
          pet: { select: { id: true, name: true } },
          items: true,
        },
        orderBy: { expiresAt: 'asc' },
      }),
      readTaxiDefaultFee(prisma),
    ]);
    if (!customer) throw new UnauthorizedException('Tutor não encontrado.');

    const componentsMap = new Map<string, any>(rawServices.map((s: any) => [s.id, s]));
    const services = rawServices.map((svc: any) => ({
      ...svc,
      priceRange: this.pricing.calculatePriceRange(svc, componentsMap),
    }));

    return {
      shop: {
        name: tenant.nomeFantasia || tenant.name,
        logoUrl: tenant.logoUrl,
        modulos: tenant.modulos && typeof tenant.modulos === 'object' ? tenant.modulos : {},
      },
      bookingConfig: portalConfig,
      taxiDefaultFee,
      customer,
      services,
      packages,
      appointments: appointments.map((a: any) => ({ ...a, transport: this.parseTransport(a.checkInNotes) })),
      recentHistory: recentHistory.map((a: any) => ({ ...a, transport: this.parseTransport(a.checkInNotes) })),
    };
  }

  async requestAppointment(shopId: string, token: string, data: any) {
    const sessionRes = await this.session(shopId, token);
    const { prisma, customerId } = sessionRes;
    const settingsRead = await this.readPortalSettingsFromPrisma(prisma);
    const portalConfig = sessionRes.portalConfig ?? settingsRead.config;
    const configured = sessionRes.configured ?? settingsRead.configured;

    const petId = String(data.petId || '');
    const serviceIds: string[] = Array.from(new Set<string>(Array.isArray(data.serviceIds) ? data.serviceIds.map(String) : []));
    const startsAt = new Date(String(data.startsAt || ''));
    if (!petId || !serviceIds.length || Number.isNaN(startsAt.getTime())) throw new BadRequestException('Pet, serviço e horário são obrigatórios.');
    if (startsAt <= new Date()) throw new BadRequestException('Escolha um horário futuro.');

    const [pet, services] = await Promise.all([
      prisma.pet.findFirst({ where: { id: petId, customerId, active: true }, select: { id: true, customerId: true, species: true, size: true, coatType: true } }),
      prisma.petService.findMany({
        where: { id: { in: serviceIds }, active: true },
        include: {
          pricingRules: true,
          comboItems: {
            include: { componentService: { include: { pricingRules: true } } },
            orderBy: { order: 'asc' },
          },
        },
      }),
    ]);
    if (!pet || services.length !== serviceIds.length) throw new BadRequestException('Pet ou serviço inválido.');

    const petChar = { species: pet.species, size: pet.size, coatType: pet.coatType };
    const resolvedServices: Array<{
      serviceId: string;
      nameSnapshot: string;
      priceSnapshot: number;
      commissionWeightSnapshot?: number;
      durationMinutes: number;
      isCombo?: boolean;
      comboParentIdx?: number;
    }> = [];
    const stagesLists: any[][] = [];

    for (const service of services) {
      const res = this.pricing.resolvePriceAndDuration(service, petChar);
      if (service.serviceType === 'COMBO' && Array.isArray(service.comboItems) && service.comboItems.length > 0) {
        const parentIdx = resolvedServices.length;
        resolvedServices.push({
          serviceId: service.id,
          nameSnapshot: service.name,
          priceSnapshot: res.price,
          commissionWeightSnapshot: res.price,
          durationMinutes: res.durationMinutes,
          isCombo: true,
        });
        for (const ci of service.comboItems) {
          const comp = ci.componentService;
          if (!comp) continue;
          const compRes = this.pricing.resolvePriceAndDuration(comp, petChar);
          const qty = Math.max(1, Number(ci.quantity || 1));
          for (let q = 0; q < qty; q++) {
            resolvedServices.push({
              serviceId: comp.id,
              nameSnapshot: `${comp.name} (Combo: ${service.name})`,
              priceSnapshot: 0,
              commissionWeightSnapshot: compRes.price,
              durationMinutes: compRes.durationMinutes,
              isCombo: false,
              comboParentIdx: parentIdx,
            });
          }
        }
      } else {
        resolvedServices.push({
          serviceId: service.id,
          nameSnapshot: service.name,
          priceSnapshot: res.price,
          commissionWeightSnapshot: res.price,
          durationMinutes: res.durationMinutes,
        });
      }

      if (Array.isArray((service as any).customStages) && (service as any).customStages.length > 0) {
        try {
          stagesLists.push(this.pricing.validateStages((service as any).customStages));
          continue;
        } catch {}
      }
      stagesLists.push(this.pricing.suggestStages(service.name, service.category));
    }

    const duration = resolvedServices
      .filter(item => item.comboParentIdx === undefined)
      .reduce((total, item) => total + item.durationMinutes, 0);
    const endsAt = new Date(startsAt.getTime() + duration * 60_000);

    validatePortalBookingWindow({
      config: portalConfig,
      enforceSchedule: configured,
      startsAt,
      endsAt,
    });

    const rawTransport = normalizeTransport(data.transport);
    if (rawTransport && configured && !portalConfig.allowTaxiDog) {
      throw new BadRequestException('A solicitação de Táxi Dog online está desativada pela loja.');
    }
    const transport = rawTransport
      ? {
          ...rawTransport,
          fee: await readTaxiDefaultFee(prisma),
          coveredByPackage: false,
        }
      : null;

    const packageSelections: Record<string, string> =
      data.packageSelections && typeof data.packageSelections === 'object' ? data.packageSelections : {};
    const resolvedStages = this.pricing.consolidateStages(stagesLists);
    const initialStatus = configured && portalConfig.autoConfirm ? 'scheduled' : 'requested';
    const initialHistory = [
      {
        status: initialStatus,
        label: STAGE_PT_LABELS[initialStatus] || initialStatus,
        at: new Date().toISOString(),
        notes: 'Solicitado pelo tutor no Portal Online',
      },
    ];

    const created = await prisma.$transaction(async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM pets WHERE id = ${petId} FOR UPDATE`;
      }
      const duplicate = await tx.petAppointment.findFirst({
        where: { petId, status: { notIn: ['cancelled', 'no_show'] }, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } },
      });
      if (duplicate) throw new BadRequestException('Este pet já possui um atendimento nesse horário.');

      if (configured && typeof tx?.petAppointment?.count === 'function') {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM pet_appointments WHERE startsAt < ${endsAt} AND endsAt > ${startsAt} AND status NOT IN ('cancelled', 'no_show') FOR UPDATE`;
        }
        const concurrentCount = await tx.petAppointment.count({
          where: {
            status: { notIn: ['cancelled', 'no_show'] },
            startsAt: { lt: endsAt },
            endsAt: { gt: startsAt },
          },
        });
        if (concurrentCount >= portalConfig.maxConcurrentPerSlot) {
          throw new BadRequestException('Este horário acabou de preencher todas as vagas. Por favor, escolha outro horário.');
        }
      }

      const hasComboChildren = resolvedServices.some(s => s.comboParentIdx !== undefined);
      const appointment = await tx.petAppointment.create({
        data: {
          customerId,
          petId,
          startsAt,
          endsAt,
          status: initialStatus,
          source: 'client_portal',
          notes: String(data.notes || '').trim() || null,
          checkInNotes: serializeAppointmentTransport(transport),
          customStages: resolvedStages,
          stageHistory: initialHistory,
          ...(!hasComboChildren
            ? {
                services: {
                  create: resolvedServices.map(s => ({
                    serviceId: s.serviceId,
                    nameSnapshot: s.nameSnapshot,
                    priceSnapshot: s.priceSnapshot,
                    durationMinutes: s.durationMinutes,
                  })),
                },
              }
            : {}),
        },
        include: hasComboChildren ? undefined : { pet: true, services: true },
      });

      if (hasComboChildren && typeof tx?.petAppointmentService?.create === 'function') {
        const inserted: any[] = [];
        for (const planned of resolvedServices) {
          const comboParentId = planned.comboParentIdx !== undefined ? inserted[planned.comboParentIdx]?.id : null;
          const row = await tx.petAppointmentService.create({
            data: {
              appointmentId: appointment.id,
              serviceId: planned.serviceId,
              nameSnapshot: planned.nameSnapshot,
              priceSnapshot: planned.priceSnapshot,
              commissionWeightSnapshot: planned.commissionWeightSnapshot ?? planned.priceSnapshot,
              durationMinutes: planned.durationMinutes,
              isCombo: Boolean(planned.isCombo),
              comboParentId: comboParentId || null,
            },
          });
          inserted.push(row);
        }
      }

      if (Object.keys(packageSelections).length > 0 && typeof this.packages?.reserveSessionsForAppointmentInTx === 'function') {
        await this.packages.reserveSessionsForAppointmentInTx(tx, {
          appointmentId: appointment.id,
          petId,
          customerId,
          startsAt,
          packageSelections,
          actor: { userId: customerId, name: 'Tutor (Portal Online)' },
        });
      }

      if (hasComboChildren && typeof tx?.petAppointment?.findUnique === 'function') {
        return tx.petAppointment.findUnique({
          where: { id: appointment.id },
          include: { pet: true, services: true },
        });
      }
      return appointment;
    });

    if (created && created.status === 'scheduled' && this.whatsapp) {
      this.whatsapp.enqueueAppointmentEvent('APPOINTMENT_CONFIRMED', created.id).catch(() => {});
    }

    return created;
  }

  async cancelAppointment(shopId: string, token: string, appointmentId: string, reason?: string) {
    const { prisma, customerId } = await this.session(shopId, token);
    const appointment = await prisma.petAppointment.findFirst({
      where: { id: appointmentId, customerId },
      include: { pet: true },
    });

    if (!appointment) throw new NotFoundException('Agendamento não encontrado.');

    if (['delivered', 'cancelled', 'no_show'].includes(appointment.status)) {
      throw new BadRequestException('Este agendamento já foi finalizado ou cancelado.');
    }

    if (['checked_in', 'bathing', 'grooming', 'finishing', 'ready'].includes(appointment.status)) {
      throw new BadRequestException('O pet já está sob cuidados da equipe. Entre em contato diretamente com o pet shop para alterações.');
    }

    const cancelNotes = String(reason || 'Cancelado pelo tutor na Área do Cliente').trim();
    const existingHistory = Array.isArray(appointment.stageHistory) ? (appointment.stageHistory as any[]) : [];
    const updatedHistory = [
      ...existingHistory,
      {
        status: 'cancelled',
        label: 'Cancelado pelo Tutor (Área do Cliente)',
        at: new Date().toISOString(),
        notes: cancelNotes,
      },
    ];

    return prisma.$transaction(async tx => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${appointmentId} FOR UPDATE`;
      }
      const latest = await tx.petAppointment.findUnique({ where: { id: appointmentId }, select: { status: true } });
      if (!latest) throw new NotFoundException('Agendamento não encontrado.');
      if (['delivered', 'cancelled', 'no_show'].includes(latest.status)) {
        throw new BadRequestException('Este agendamento já foi finalizado ou cancelado.');
      }
      if (['checked_in', 'bathing', 'grooming', 'finishing', 'ready'].includes(latest.status)) {
        throw new BadRequestException('O pet já está sob cuidados da equipe. Entre em contato diretamente com o pet shop para alterações.');
      }

      await this.packages.releaseReservedSessionsForAppointmentInTx(
        tx,
        appointmentId,
        cancelNotes,
        { userId: customerId, name: 'Tutor (Área do Cliente)' },
      );

      const updated = await tx.petAppointment.update({
        where: { id: appointmentId },
        data: {
          status: 'cancelled',
          stageNotes: cancelNotes,
          stageHistory: updatedHistory,
        },
      });

      return {
        success: true,
        message: 'Agendamento cancelado com sucesso. Se havia sessão de pacote reservada, ela foi disponibilizada novamente em seu saldo.',
        appointment: updated,
      };
    });
  }

  async rescheduleAppointment(shopId: string, token: string, appointmentId: string, data: any) {
    const sessionRes = await this.session(shopId, token);
    const { prisma, customerId } = sessionRes;
    const settingsRead = await this.readPortalSettingsFromPrisma(prisma);
    const portalConfig = sessionRes.portalConfig ?? settingsRead.config;
    const configured = sessionRes.configured ?? settingsRead.configured;

    const appointment = await prisma.petAppointment.findFirst({
      where: { id: appointmentId, customerId },
      include: { pet: true, services: true },
    });

    if (!appointment) throw new NotFoundException('Agendamento não encontrado.');

    if (['delivered', 'cancelled', 'no_show'].includes(appointment.status)) {
      throw new BadRequestException('Não é possível reagendar um agendamento já finalizado ou cancelado.');
    }

    if (['checked_in', 'bathing', 'grooming', 'finishing', 'ready'].includes(appointment.status)) {
      throw new BadRequestException('O atendimento já está em andamento. Fale com a equipe do pet shop pelo WhatsApp.');
    }

    const nextStartsAt = new Date(String(data.startsAt || ''));
    if (isNaN(nextStartsAt.getTime()) || nextStartsAt <= new Date()) {
      throw new BadRequestException('Escolha uma data e horário futuros válidos.');
    }

    const durationMs = appointment.endsAt.getTime() - appointment.startsAt.getTime();
    const nextEndsAt = new Date(nextStartsAt.getTime() + (durationMs > 0 ? durationMs : 60 * 60_000));

    validatePortalBookingWindow({
      config: portalConfig,
      enforceSchedule: configured,
      startsAt: nextStartsAt,
      endsAt: nextEndsAt,
    });

    const petId = appointment.petId;
    const rescheduleReason = String(data.reason || 'Reagendado pelo tutor via portal').trim();

    return prisma.$transaction(async tx => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id = ${appointmentId} FOR UPDATE`;
      }
      const latest = await tx.petAppointment.findUnique({ where: { id: appointmentId }, select: { status: true } });
      if (!latest) throw new NotFoundException('Agendamento não encontrado.');
      if (['delivered', 'cancelled', 'no_show'].includes(latest.status)) {
        throw new BadRequestException('Não é possível reagendar um agendamento já finalizado ou cancelado.');
      }
      if (['checked_in', 'bathing', 'grooming', 'finishing', 'ready'].includes(latest.status)) {
        throw new BadRequestException('O atendimento já está em andamento. Fale com a equipe do pet shop pelo WhatsApp.');
      }
      await tx.$queryRaw`SELECT id FROM pets WHERE id = ${petId} FOR UPDATE`;
      const duplicate = await tx.petAppointment.findFirst({
        where: {
          id: { not: appointmentId },
          petId,
          status: { notIn: ['cancelled', 'no_show'] },
          startsAt: { lt: nextEndsAt },
          endsAt: { gt: nextStartsAt },
        },
      });
      if (duplicate) throw new BadRequestException('Você já possui outro agendamento para este pet nesse horário.');

      if (configured && typeof tx?.petAppointment?.count === 'function') {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM pet_appointments WHERE id <> ${appointmentId} AND startsAt < ${nextEndsAt} AND endsAt > ${nextStartsAt} AND status NOT IN ('cancelled', 'no_show') FOR UPDATE`;
        }
        const concurrentCount = await tx.petAppointment.count({
          where: {
            id: { not: appointmentId },
            status: { notIn: ['cancelled', 'no_show'] },
            startsAt: { lt: nextEndsAt },
            endsAt: { gt: nextStartsAt },
          },
        });
        if (concurrentCount >= portalConfig.maxConcurrentPerSlot) {
          throw new BadRequestException('Este horário já atingiu o limite de vagas. Escolha outro horário disponível.');
        }
      }

      const nextStr =
        nextStartsAt.toLocaleDateString('pt-BR') +
        ' às ' +
        nextStartsAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

      const existingHistory = Array.isArray(appointment.stageHistory) ? (appointment.stageHistory as any[]) : [];
      const updatedHistory = [
        ...existingHistory,
        {
          status: 'rescheduled',
          label: `Reagendado para ${nextStr}`,
          at: new Date().toISOString(),
          notes: rescheduleReason,
          rescheduledFrom: appointment.startsAt.toISOString(),
          rescheduledTo: nextStartsAt.toISOString(),
        },
      ];

      const updated = await tx.petAppointment.update({
        where: { id: appointmentId },
        data: {
          startsAt: nextStartsAt,
          endsAt: nextEndsAt,
          stageHistory: updatedHistory,
        },
      });

      return {
        success: true,
        message: 'Horário reagendado com sucesso!',
        appointment: updated,
      };
    });
  }
}

import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { computePortalSlots, DEFAULT_PORTAL_CONFIG, hydratePortalConfig, sanitizePortalConfig, validatePortalBookingWindow } from './petshop-portal-config.helper';
import { PetshopPortalService } from './petshop-portal.service';
import { PetshopPricingService } from './petshop-pricing.service';

describe('Portal Online Scheduling & Config', () => {
  describe('computePortalSlots & validatePortalBookingWindow', () => {
    it('bloqueia datas em período de férias e libera no dia de retorno com limite de vagas', () => {
      const cfg = sanitizePortalConfig({
        ...DEFAULT_PORTAL_CONFIG,
        slotIntervalMinutes: 60,
        maxConcurrentPerSlot: 2,
        minAdvanceMinutes: 30,
        maxAdvanceDays: 60,
        blockedDates: [
          { id: 'ferias', startDate: '2026-12-24', endDate: '2027-01-02', reason: 'Recesso de Ano Novo — voltamos dia 04/01' },
        ],
      });

      const now = new Date('2026-12-22T12:00:00-03:00');
      const blockedDay = computePortalSlots({
        config: cfg,
        dateKey: '2026-12-28',
        durationMinutes: 60,
        existingAppointments: [],
        now,
      });
      expect(blockedDay.closed).toBe(true);
      expect(blockedDay.closedReason).toContain('Recesso de Ano Novo');
      expect(blockedDay.slots).toEqual([]);

      // Dia 04/01 (segunda-feira) com 2 atendimentos já às 09:00 -> 09:00 fica lotado, 10:00 livre
      const openDay = computePortalSlots({
        config: cfg,
        dateKey: '2027-01-04',
        durationMinutes: 60,
        existingAppointments: [
          { startsAt: new Date('2027-01-04T09:00:00-03:00'), endsAt: new Date('2027-01-04T10:00:00-03:00') },
          { startsAt: new Date('2027-01-04T09:00:00-03:00'), endsAt: new Date('2027-01-04T10:00:00-03:00') },
          { startsAt: new Date('2027-01-04T10:00:00-03:00'), endsAt: new Date('2027-01-04T11:00:00-03:00') },
        ],
        now,
      });
      expect(openDay.closed).toBe(false);
      const slot09 = openDay.slots.find(s => s.time === '09:00');
      const slot10 = openDay.slots.find(s => s.time === '10:00');
      expect(slot09?.available).toBe(false);
      expect(slot09?.remainingSpots).toBe(0);
      expect(slot10?.available).toBe(true);
      expect(slot10?.remainingSpots).toBe(1);

      expect(() =>
        validatePortalBookingWindow({
          config: cfg,
          enforceSchedule: true,
          startsAt: new Date('2026-12-28T09:00:00-03:00'),
          endsAt: new Date('2026-12-28T10:00:00-03:00'),
          now,
        }),
      ).toThrow(BadRequestException);
    });

    it('mantém hydratePortalConfig compatível mesmo quando a tabela só tem configuração de Táxi Dog', () => {
      const hydrated = hydratePortalConfig({ paymentMethodsConfig: { fee: 35 } });
      expect(hydrated.configured).toBe(false);
      expect(hydrated.config.enabled).toBe(true);
    });
  });

  describe('PetshopPortalService — Identificação, Cadastro e Solicitação', () => {
    const activeShop = {
      id: 'tenant-1',
      tvPublicId: 'PETSH123',
      databaseUrl: 'mysql://root:pass@mysql:3306/petsh',
      name: 'PetSh',
      nomeFantasia: 'Pet Chic',
      logoUrl: null,
      status: 'active',
      modulos: { petshop: true },
    };

    it('identifica tutor existente por telefone somente após confirmar nome do pet (sem vazar dados antes)', async () => {
      const createdTokens: any[] = [];
      const prisma = {
        tenantSettings: { findUnique: jest.fn().mockResolvedValue(null) },
        customer: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'cust-1',
              name: 'Maria Clara',
              phone: '14999998888',
              pets: [{ id: 'pet-1', name: 'Meg' }],
            },
          ]),
        },
        petPortalAccessToken: {
          create: jest.fn().mockImplementation(args => {
            createdTokens.push(args);
            return args;
          }),
        },
      };

      const portal = new PetshopPortalService(
        { tenant: { findUnique: jest.fn().mockResolvedValue(activeShop) } } as any,
        { getTenantClient: jest.fn().mockResolvedValue(prisma) } as any,
        new PetshopPricingService(),
        {} as any,
      );

      // Passo 1: só telefone -> exige verificação e não vaza nome/pets
      const step1 = await portal.identifyPublicTutor('PETSH123', { phone: '(14) 99999-8888' });
      expect(step1.status).toBe('verify_pet');
      expect(JSON.stringify(step1)).not.toContain('Maria');
      expect(JSON.stringify(step1)).not.toContain('Meg');

      // Passo 2a: nome errado -> 401
      await expect(
        portal.identifyPublicTutor('PETSH123', { phone: '5514999998888', petName: 'Rex' }),
      ).rejects.toThrow(UnauthorizedException);

      // Passo 2b: nome certo (ignorando acento/maiúscula) -> gera token
      const step2 = await portal.identifyPublicTutor('PETSH123', { phone: '14999998888', petName: 'meg' });
      expect(step2.status).toBe('authenticated');
      expect(typeof (step2 as any).token).toBe('string');
      expect(createdTokens).toHaveLength(1);
    });

    it('cadastra novo tutor + pet no portal público quando allowNewCustomers está ativo', async () => {
      const tx = {
        customer: { create: jest.fn().mockResolvedValue({ id: 'cust-new' }) },
        pet: { create: jest.fn().mockResolvedValue({ id: 'pet-new' }) },
        petPortalAccessToken: { create: jest.fn().mockResolvedValue({}) },
      };
      const prisma = {
        tenantSettings: { findUnique: jest.fn().mockResolvedValue(null) },
        customer: { findMany: jest.fn().mockResolvedValue([]) },
        $transaction: jest.fn(cb => cb(tx)),
      };
      const portal = new PetshopPortalService(
        { tenant: { findUnique: jest.fn().mockResolvedValue(activeShop) } } as any,
        { getTenantClient: jest.fn().mockResolvedValue(prisma) } as any,
        new PetshopPricingService(),
        {} as any,
      );

      const res = await portal.registerPublicTutor('PETSH123', {
        name: 'Carlos Eduardo',
        phone: '(14) 98888-7777',
        pet: { name: 'Thor', species: 'dog', size: 'medium' },
      });

      expect(res.status).toBe('authenticated');
      expect(res.token.length).toBeGreaterThanOrEqual(32);
      expect(tx.customer.create).toHaveBeenCalled();
      expect(tx.pet.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ customerId: 'cust-new', name: 'Thor' }) }));
    });

    it('bloqueia solicitação no portal durante férias configuradas e cria com status autoConfirm + customStages quando livre', async () => {
      const createdAppointments: any[] = [];
      const enqueued: any[] = [];
      const configuredPortal = {
        portalConfig: true,
        ...DEFAULT_PORTAL_CONFIG,
        enabled: true,
        autoConfirm: true,
        maxConcurrentPerSlot: 2,
        blockedDates: [{ id: 'ferias', startDate: '2027-01-01', endDate: '2027-01-09', reason: 'Férias da equipe até dia 10' }],
      };

      const tx = {
        $queryRaw: jest.fn(),
        petAppointment: {
          findFirst: jest.fn().mockResolvedValue(null),
          count: jest.fn().mockResolvedValue(0),
          create: jest.fn().mockImplementation(args => {
            const row = { id: 'apt-auto-1', ...args.data };
            createdAppointments.push(row);
            return row;
          }),
        },
      };

      const prisma = {
        tenantSettings: {
          findUnique: jest.fn().mockImplementation(({ where }: any) => {
            if (where.id === 'petshop_portal_config') return { paymentMethodsConfig: configuredPortal };
            return { paymentMethodsConfig: { fee: 30 } };
          }),
        },
        pet: { findFirst: jest.fn().mockResolvedValue({ id: 'pet-1', customerId: 'cust-1', species: 'dog', size: 'small', coatType: 'short' }) },
        petService: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'svc-1',
              name: 'Banho',
              category: 'Higiene',
              serviceType: 'INDIVIDUAL',
              price: 50,
              durationMinutes: 60,
              pricingRules: [],
              comboItems: [],
              customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
            },
          ]),
        },
        petPortalAccessToken: {
          findUnique: jest.fn().mockResolvedValue({ id: 'tok-1', customerId: 'cust-1', expiresAt: new Date(Date.now() + 86400000), revokedAt: null }),
          update: jest.fn().mockResolvedValue({}),
        },
        $transaction: jest.fn(cb => cb(tx)),
      };

      const portal = new PetshopPortalService(
        { tenant: { findUnique: jest.fn().mockResolvedValue(activeShop) } } as any,
        { getTenantClient: jest.fn().mockResolvedValue(prisma) } as any,
        new PetshopPricingService(),
        {} as any,
        { enqueueAppointmentEvent: jest.fn((t, id) => { enqueued.push({ t, id }); return Promise.resolve(); }) } as any,
      );

      // Recesso de férias bloqueado
      await expect(
        portal.requestAppointment('PETSH123', 'a'.repeat(40), {
          petId: 'pet-1',
          serviceIds: ['svc-1'],
          startsAt: '2027-01-05T10:00:00-03:00',
        }),
      ).rejects.toThrow('Férias da equipe');

      // Dia livre após o dia 10 (segunda 2027-01-11 10:00 BRT) -> criado como scheduled com customStages!
      const ok = await portal.requestAppointment('PETSH123', 'a'.repeat(40), {
        petId: 'pet-1',
        serviceIds: ['svc-1'],
        startsAt: '2027-01-11T10:00:00-03:00',
      });

      expect(ok.status).toBe('scheduled');
      expect(createdAppointments[0].source).toBe('client_portal');
      expect(createdAppointments[0].customStages).toEqual(expect.arrayContaining(['checked_in', 'bathing', 'finishing', 'ready']));
      expect(enqueued).toEqual([{ t: 'APPOINTMENT_CONFIRMED', id: 'apt-auto-1' }]);
    });
  });
});

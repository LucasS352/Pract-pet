import { BadRequestException, ConflictException } from '@nestjs/common';
import { PACKAGE_UPGRADE_SERVICE_ID } from './petshop-packages.service';
import { PetshopService } from './petshop.service';
import { PetshopPricingService } from './petshop-pricing.service';

function fixture() {
  const startsAt = new Date('2026-11-25T14:00:00Z');
  const endsAt = new Date('2026-11-25T15:00:00Z');
  const bath = { id: 'bath', name: 'Banho', category: 'Higiene', customStages: ['checked_in', 'bathing', 'finishing', 'ready'] };
  const current: any = {
    id: 'apt', petId: 'pet', customerId: 'customer', status: 'scheduled', startsAt, endsAt,
    updatedAt: new Date('2026-11-20T10:00:00Z'), stageHistory: [], professionalId: null,
    pet: { id: 'pet', species: 'dog', size: 'small' }, customer: { id: 'customer' },
    services: [{ id: 'parent', appointmentId: 'apt', serviceId: 'bath', service: bath,
      nameSnapshot: 'Banho', durationMinutes: 60, priceSnapshot: 50, coverageStatus: 'none', comboParentId: null }],
  };
  const tx: any = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    petAppointment: {
      findUnique: jest.fn().mockResolvedValue({ status: current.status, updatedAt: current.updatedAt }),
      update: jest.fn().mockImplementation(({ data }: any) => ({ ...current, ...data })),
    },
    petAppointmentService: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(current.services[0]),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({}),
    },
    petCommission: { findFirst: jest.fn().mockResolvedValue(null), deleteMany: jest.fn().mockResolvedValue({ count: 0 }), create: jest.fn() },
  };
  const prisma: any = {
    petAppointment: { findUnique: jest.fn().mockResolvedValue(current) },
    comanda: { findFirst: jest.fn().mockResolvedValue(null) },
    petService: { findUnique: jest.fn() },
    tenantSettings: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((callback: any) => callback(tx)),
  };
  const service: any = Object.create(PetshopService.prototype);
  service.prisma = jest.fn().mockResolvedValue(prisma);
  service.pricing = new PetshopPricingService();
  service.tenantContext = { get: () => ({ userId: 'admin', tenantId: 'tenant' }) };
  service.stationAccess = { assertPetshopCommissionAdmin: jest.fn() };
  service.commissions = { sessionOperator: jest.fn() };
  return { service, prisma, tx, current };
}

describe('edição de serviços do atendimento', () => {
  it('remove componentes e comissões pendentes antes do serviço principal', async () => {
    const { service, tx, current } = fixture();
    current.services.push({ id: 'child', comboParentId: 'parent', durationMinutes: 20, service: { name: 'Hidratação' } });
    tx.petAppointmentService.findMany.mockResolvedValue([{ id: 'child' }]);
    await service.updateAppointment('apt', { removeAppointmentServiceId: 'parent' });
    expect(tx.petCommission.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ appointmentServiceId: { in: ['parent', 'child'] } }),
    }));
    expect(tx.petCommission.deleteMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ appointmentServiceId: { in: ['parent', 'child'] } }),
    }));
    expect(tx.petAppointmentService.deleteMany.mock.calls.map((call: any) => call[0].where.id)).toEqual([
      { in: ['child'] }, 'parent',
    ]);
  });

  it('recusa excluir comissão estornada para preservar o histórico financeiro', async () => {
    const { service, tx } = fixture();
    tx.petCommission.findFirst.mockResolvedValue({ id: 'reversed-commission' });
    await expect(service.updateAppointment('apt', { removeAppointmentServiceId: 'parent' })).rejects.toThrow('histórico');
    expect(tx.petAppointmentService.deleteMany).not.toHaveBeenCalled();
  });

  it('recalcula horário e etapas quando inclui um serviço', async () => {
    const { service, prisma, tx } = fixture();
    prisma.petService.findUnique.mockResolvedValue({
      id: 'groom', name: 'Tosa na Tesoura', category: 'Tosa', active: true,
      price: 30, priceSell: 30, durationMinutes: 30,
      customStages: ['checked_in', 'grooming', 'finishing', 'ready'],
    });
    await service.updateAppointment('apt', { addServices: [{ serviceId: 'groom', priceSnapshot: 30 }] });
    expect(tx.petAppointment.update.mock.calls[0][0].data.endsAt).toEqual(new Date('2026-11-25T15:30:00Z'));
    expect(tx.petAppointment.update.mock.calls[0][0].data.customStages).toContain('grooming');
  });

  it('exige confirmação explícita para ajustar a data de atendimento já concluído (delivered)', async () => {
    const { service, tx, current } = fixture();
    current.status = 'delivered';
    tx.petAppointment.findUnique.mockResolvedValue({ status: 'delivered', updatedAt: current.updatedAt });
    await expect(service.updateAppointment('apt', {
      startsAt: '2026-11-19T14:00:00Z',
      endsAt: '2026-11-19T15:00:00Z',
    })).rejects.toThrow('já está concluído');
    expect(tx.petAppointment.update).not.toHaveBeenCalled();
  });

  it('ajusta data de atendimento concluído preservando status delivered e sincroniza comissões pendentes quando solicitado', async () => {
    const { service, prisma, tx, current } = fixture();
    current.status = 'delivered';
    current.professionalId = 'op-1';
    prisma.operator = { findFirst: jest.fn().mockResolvedValue({ id: 'op-1', name: 'Sara' }) };
    tx.petAppointment.findUnique.mockResolvedValue({ status: 'delivered', updatedAt: current.updatedAt });
    tx.petAppointment.findFirst = jest.fn();
    tx.petCommission.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    tx.$queryRaw.mockResolvedValue([{ id: 'op-1', active: 1 }]);

    const nextStart = '2026-11-19T14:00:00.000Z';
    const nextEnd = '2026-11-19T15:00:00.000Z';

    await service.updateAppointment('apt', {
      startsAt: nextStart,
      endsAt: nextEnd,
      professionalId: 'op-1',
      rescheduleReason: 'Data lançada incorretamente (feriado)',
      allowCompletedReschedule: true,
      syncCommissionDate: true,
    }, { user: { role: 'admin', tenantId: 'tenant' } });

    expect(service.stationAccess.assertPetshopCommissionAdmin).toHaveBeenCalled();
    expect(tx.petAppointment.findFirst).not.toHaveBeenCalled();
    expect(tx.petAppointment.update.mock.calls[0][0].data).toEqual(expect.objectContaining({
      status: 'delivered',
      startsAt: new Date(nextStart),
      endsAt: new Date(nextEnd),
      stageHistory: expect.arrayContaining([
        expect.objectContaining({
          kind: 'completed_rescheduled',
          status: 'delivered',
          rescheduledTo: nextStart,
        }),
      ]),
    }));
    expect(tx.petCommission.updateMany).toHaveBeenCalledWith({
      where: {
        appointmentId: 'apt',
        state: { in: ['PENDING', 'AWAITING_PAYMENT'] },
      },
      data: { executedAt: new Date(nextStart) },
    });
  });
});

describe('PetshopService — Edição de valor de serviço/diferença (updateAppointmentServicePrice)', () => {
  function buildPriceHarness(opts?: {
    aptStatus?: string;
    serviceRow?: Partial<any>;
    contract?: Partial<any> | null;
    commissions?: any[];
    paidComanda?: any;
  }) {
    const svcRow: any = {
      id: 'apt-svc-1',
      appointmentId: 'apt-1',
      serviceId: PACKAGE_UPGRADE_SERVICE_ID,
      nameSnapshot: 'Diferença (Banho + tosa higiênica por Banho + tosa na máquina)',
      priceSnapshot: 30,
      coveredAmount: 30,
      coverageStatus: 'none',
      customerPackageId: 'pkg-1',
      chargedSaleId: null,
      isCombo: false,
      comboParentId: null,
      ...(opts?.serviceRow || {}),
    };
    const contractRow: any =
      opts?.contract === null
        ? null
        : {
            id: 'pkg-1',
            customerId: 'cust-1',
            status: 'active',
            paymentStatus: 'pending',
            basePriceSnapshot: 165,
            finalPrice: 165,
            comandaId: 'cmd-pkg-1',
            notes: null,
            items: [{ id: 'pkg-item-1' }],
            ...(opts?.contract || {}),
          };
    const appointmentRow: any = {
      id: 'apt-1',
      petId: 'pet-1',
      customerId: 'cust-1',
      status: opts?.aptStatus || 'scheduled',
      checkInNotes: null,
      stageHistory: [{ status: 'scheduled', label: 'Agendado', at: '2026-12-01T10:00:00.000Z' }],
      services: [svcRow],
      pet: { id: 'pet-1', name: 'Tekila' },
      customer: { id: 'cust-1', name: 'Tutor' },
      professional: null,
    };

    const updatedAppointmentServices: any[] = [];
    const updatedCommissions: any[] = [];
    const adjustPendingContractValueInTx = jest.fn().mockResolvedValue(undefined);
    const ensureComandaForAppointment = jest.fn().mockResolvedValue({ id: 'cmd-apt-1' });

    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      petAppointment: {
        findUnique: jest.fn().mockResolvedValue(appointmentRow),
        update: jest.fn().mockImplementation(async ({ data }) => ({
          ...appointmentRow,
          stageHistory: data.stageHistory,
          services: appointmentRow.services.map((s: any) =>
            updatedAppointmentServices.length ? { ...s, ...updatedAppointmentServices[updatedAppointmentServices.length - 1] } : s,
          ),
        })),
      },
      customerPetPackage: {
        findUnique: jest.fn().mockResolvedValue(contractRow),
      },
      petAppointmentService: {
        update: jest.fn().mockImplementation(async ({ data }) => {
          updatedAppointmentServices.push(data);
          Object.assign(svcRow, data);
          return svcRow;
        }),
      },
      comanda: {
        findFirst: jest.fn().mockResolvedValue(opts?.paidComanda ?? null),
      },
      petCommission: {
        findMany: jest.fn().mockResolvedValue(opts?.commissions ?? []),
        updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
          expect(where.state).toEqual({ in: ['PENDING', 'AWAITING_PAYMENT'] });
          expect(where.closingId).toBeNull();
          updatedCommissions.push({ id: where.id, ...data });
          return { count: 1 };
        }),
      },
    };

    const prisma: any = {
      $transaction: jest.fn((cb: any) => cb(tx)),
      comanda: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const service = new PetshopService(
      { getTenantClient: jest.fn().mockResolvedValue(prisma) } as any,
      { get: jest.fn().mockReturnValue({ tenantId: 't-1', databaseUrl: 'mysql://test', userId: 'u-1' }) } as any,
      {} as any,
      { adjustPendingContractValueInTx } as any,
      {} as any,
      new PetshopPricingService(),
      { sessionOperator: jest.fn().mockResolvedValue({ id: 'op-1', name: 'Juliana' }) } as any,
      {} as any,
    );
    (service as any).ensureComandaForAppointment = ensureComandaForAppointment;

    return {
      service,
      svcRow,
      updatedAppointmentServices,
      updatedCommissions,
      adjustPendingContractValueInTx,
      ensureComandaForAppointment,
    };
  }

  it('ajusta item "Somado ao pacote" de R$ 30 para R$ 35 propagando ao contrato e histórico sem quebrar comanda avulsa', async () => {
    const h = buildPriceHarness();

    const updated: any = await h.service.updateAppointmentServicePrice(
      'apt-1',
      'apt-svc-1',
      { price: 35, reason: 'Valor lançado incorreto' },
      { user: { role: 'admin', name: 'Juliana' } },
    );

    expect(h.adjustPendingContractValueInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        previousCents: 3000,
        nextCents: 3500,
        appointmentId: 'apt-1',
        petId: 'pet-1',
        reason: 'Valor lançado incorreto',
      }),
    );
    expect(Number(h.updatedAppointmentServices[0].priceSnapshot)).toBe(35);
    expect(Number(h.updatedAppointmentServices[0].coveredAmount)).toBe(35);
    expect(h.updatedAppointmentServices[0].customerPackageId).toBe('pkg-1');
    expect(h.ensureComandaForAppointment).not.toHaveBeenCalled();
    expect(updated.stageHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'service_value_updated',
          appointmentServiceId: 'apt-svc-1',
          previousAmount: 30,
          nextAmount: 35,
          addedToPackage: true,
        }),
      ]),
    );
  });

  it('desvincula customerPackageId quando item "Somado ao pacote" é reduzido para R$ 0,00', async () => {
    const h = buildPriceHarness();

    await h.service.updateAppointmentServicePrice(
      'apt-1',
      'apt-svc-1',
      { price: 0, reason: 'Sem cobrança adicional' },
      { user: { role: 'admin', name: 'Juliana' } },
    );

    expect(h.adjustPendingContractValueInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ previousCents: 3000, nextCents: 0 }),
    );
    expect(Number(h.updatedAppointmentServices[0].priceSnapshot)).toBe(0);
    expect(Number(h.updatedAppointmentServices[0].coveredAmount)).toBe(0);
    expect(h.updatedAppointmentServices[0].customerPackageId).toBeNull();
  });

  it.each(['PENDING', 'AWAITING_PAYMENT'])('recalcula comissão PERCENT %s ao editar valor de serviço avulso não pago', async state => {
    const h = buildPriceHarness({
      serviceRow: {
        serviceId: 'srv-extra',
        nameSnapshot: 'Hidratação',
        priceSnapshot: 40,
        coveredAmount: 0,
        customerPackageId: null,
        coverageStatus: 'none',
      },
      contract: null,
      commissions: [
        { id: 'comm-1', state, ruleKind: 'PERCENT', ruleValue: 25 },
      ],
    });

    await h.service.updateAppointmentServicePrice(
      'apt-1',
      'apt-svc-1',
      { price: 60 },
      { user: { role: 'admin', name: 'Juliana' } },
    );

    expect(Number(h.updatedAppointmentServices[0].priceSnapshot)).toBe(60);
    expect(Number(h.updatedCommissions[0].baseAmount)).toBe(60);
    expect(Number(h.updatedCommissions[0].amount)).toBe(15);
  });

  it('bloqueia edição direta de sessão reservada do pacote ou item já pago no caixa', async () => {
    const reserved = buildPriceHarness({
      serviceRow: { coverageStatus: 'reserved', coveredAmount: 0 },
    });
    await expect(
      reserved.service.updateAppointmentServicePrice('apt-1', 'apt-svc-1', { price: 50 }),
    ).rejects.toThrow(BadRequestException);

    const charged = buildPriceHarness({
      serviceRow: { chargedSaleId: 'sale-9', coverageStatus: 'none', coveredAmount: 0, customerPackageId: null },
      contract: null,
    });
    await expect(
      charged.service.updateAppointmentServicePrice('apt-1', 'apt-svc-1', { price: 50 }),
    ).rejects.toThrow(BadRequestException);
  });

  it.each(['APPROVED', 'PAID', 'REVERSED', 'PENDING'])('preserva comissão %s com fechamento ao editar preço', async state => {
    const h = buildPriceHarness({
      serviceRow: { priceSnapshot: 40, coveredAmount: 0, customerPackageId: null, coverageStatus: 'none' },
      contract: null,
      commissions: [{ id: 'closed', state, closingId: 'closing', ruleKind: 'PERCENT', ruleValue: 25 }],
    });
    await expect(h.service.updateAppointmentServicePrice('apt-1', 'apt-svc-1', { price: 60 }, { user: { role: 'admin' } })).rejects.toThrow(BadRequestException);
    expect(h.updatedCommissions).toHaveLength(0);
    expect(h.updatedAppointmentServices).toHaveLength(0);
  });
});

describe('sincronização de etapas do serviço nos agendamentos (syncServiceStagesToScheduledAppointments)', () => {
  function buildSyncHarness() {
    const oldStages = ['checked_in', 'bathing', 'finishing', 'ready'];
    const targetService = {
      id: 'srv-tosa',
      name: 'Somente Tosa',
      category: 'Tosa',
      customStages: oldStages,
    };
    const siblingBathService = {
      id: 'srv-banho',
      name: 'Banho',
      category: 'Banho',
      customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
    };
    const updatedServiceCalls: any[] = [];
    const updatedAppointments: Array<{ id: string; customStages: any[]; stageHistory: any[] }> = [];

    const appointments = [
      {
        id: 'apt-open-single',
        status: 'scheduled',
        customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
        stageHistory: [{ status: 'scheduled', label: 'Agendado', at: '2026-12-05T09:00:00.000Z' }],
        services: [{ id: 's1', serviceId: 'srv-tosa', comboParentId: null, nameSnapshot: 'Somente Tosa', service: targetService }],
        commissions: [],
      },
      {
        id: 'apt-open-multi',
        status: 'checked_in',
        customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
        stageHistory: [{ status: 'checked_in', label: 'Check-in', at: '2026-12-05T10:00:00.000Z' }],
        services: [
          { id: 's2a', serviceId: 'srv-tosa', comboParentId: null, nameSnapshot: 'Somente Tosa', service: targetService },
          { id: 's2b', serviceId: 'srv-banho', comboParentId: null, nameSnapshot: 'Banho', service: siblingBathService },
        ],
        commissions: [],
      },
      {
        id: 'apt-already-synced',
        status: 'confirmed',
        customStages: [
          { key: 'checked_in', label: 'Check-in' },
          { key: 'grooming', label: 'Tosa' },
          { key: 'finishing', label: 'Finalização' },
          { key: 'ready', label: 'Pronto' },
        ],
        stageHistory: [],
        services: [{ id: 's3', serviceId: 'srv-tosa', comboParentId: null, nameSnapshot: 'Somente Tosa', service: targetService }],
        commissions: [],
      },
      {
        id: 'apt-bathing',
        status: 'bathing',
        customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
        stageHistory: [],
        services: [{ id: 's4', serviceId: 'srv-tosa', comboParentId: null, nameSnapshot: 'Somente Tosa', service: targetService }],
        commissions: [],
      },
      {
        id: 'apt-checked-in-with-commission',
        status: 'checked_in',
        customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
        stageHistory: [],
        services: [{ id: 's5', serviceId: 'srv-tosa', comboParentId: null, nameSnapshot: 'Somente Tosa', service: targetService }],
        commissions: [{ id: 'c-1', stageKey: 'bathing' }],
      },
    ];

    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      petService: {
        findUnique: jest.fn().mockResolvedValue(targetService),
        update: jest.fn().mockImplementation(async ({ data }: any) => {
          updatedServiceCalls.push(data);
          return { ...targetService, ...data };
        }),
      },
      petAppointment: {
        findMany: jest.fn().mockResolvedValue(appointments),
        update: jest.fn().mockImplementation(async ({ where, data }: any) => {
          updatedAppointments.push({ id: where.id, customStages: data.customStages, stageHistory: data.stageHistory });
          return { id: where.id, ...data };
        }),
      },
    };

    const prisma: any = {
      operator: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };

    const service = new PetshopService(
      { getTenantClient: jest.fn().mockResolvedValue(prisma) } as any,
      { get: jest.fn().mockReturnValue({ tenantId: 't-1', userId: 'u-1' }) } as any,
      {} as any,
      {} as any,
      {} as any,
      new PetshopPricingService(),
      { sessionOperator: jest.fn() } as any,
      {} as any,
    );

    return { service, updatedServiceCalls, updatedAppointments };
  }

  it('salva etapas no serviço, sincroniza abertos mantendo etapas de serviços irmãos e preserva em andamento/comissionados', async () => {
    const h = buildSyncHarness();

    const result: any = await h.service.syncServiceStagesToScheduledAppointments(
      'srv-tosa',
      {
        customStages: [
          { key: 'checked_in', label: 'Check-in' },
          { key: 'grooming', label: 'Tosa' },
          { key: 'finishing', label: 'Finalização' },
          { key: 'ready', label: 'Pronto' },
        ],
      },
      { user: { role: 'admin', name: 'Juliana' } },
    );

    expect(h.updatedServiceCalls).toHaveLength(1);
    expect(result).toEqual(
      expect.objectContaining({
        serviceId: 'srv-tosa',
        updatedCount: 2,
        alreadySyncedCount: 1,
        skippedActiveOrCompletedCount: 2,
      }),
    );

    const singleUpdate = h.updatedAppointments.find(u => u.id === 'apt-open-single');
    expect(singleUpdate?.customStages.map((s: any) => s.key || s)).toEqual([
      'checked_in',
      'grooming',
      'finishing',
      'ready',
    ]);
    expect(singleUpdate?.stageHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'service_stages_synced',
          userName: 'Juliana',
        }),
      ]),
    );

    // Agendamento multi-serviço não perde a etapa 'bathing' do serviço irmão
    const multiUpdate = h.updatedAppointments.find(u => u.id === 'apt-open-multi');
    expect(multiUpdate?.customStages.map((s: any) => s.key || s)).toEqual([
      'checked_in',
      'bathing',
      'grooming',
      'finishing',
      'ready',
    ]);

    expect(h.updatedAppointments.some(u => u.id === 'apt-bathing')).toBe(false);
    expect(h.updatedAppointments.some(u => u.id === 'apt-checked-in-with-commission')).toBe(false);
  });
});

describe('troca de serviço em atendimento avulso (swapAppointmentService)', () => {
  function buildSwapHarness(opts?: {
    aptStatus?: string;
    oldSvc?: Partial<any>;
    settledCommission?: any;
    paidComanda?: any;
    openComanda?: any;
    conflictApt?: any;
    newService?: any;
    extraHistory?: any[];
    addonRule?: any;
  }) {
    const startsAt = new Date('2026-12-05T14:00:00.000Z');
    const endsAt = new Date('2026-12-05T15:00:00.000Z');
    const oldBathService = {
      id: 'srv-banho',
      name: 'Banho',
      category: 'Banho',
      customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
    };
    const oldSvc = {
      id: 'apt-svc-1',
      appointmentId: 'apt-1',
      serviceId: 'srv-banho',
      nameSnapshot: 'Banho (Porte Pequeno)',
      priceSnapshot: 60,
      durationMinutes: 60,
      coverageStatus: 'none',
      coveredAmount: 0,
      customerPackageId: null,
      chargedSaleId: null,
      comboParentId: null,
      isCombo: false,
      service: oldBathService,
      ...opts?.oldSvc,
    };

    const newService = opts?.newService ?? {
      id: 'srv-combo',
      name: 'Banho + Tosa Máquina',
      serviceType: 'COMBO',
      category: 'Combo',
      price: 110,
      durationMinutes: 90,
      active: true,
      comboPricingType: 'FIXED_PRICE',
      customStages: ['checked_in', 'grooming', 'finishing', 'ready'],
      pricingRules: [],
      comboItems: [
        {
          id: 'ci-1',
          quantity: 1,
          componentService: {
            id: 'srv-banho',
            name: 'Banho',
            category: 'Banho',
            price: 60,
            durationMinutes: 45,
            pricingRules: [],
          },
        },
        {
          id: 'ci-2',
          quantity: 1,
          componentService: {
            id: 'srv-tosa',
            name: 'Tosa Máquina',
            category: 'Tosa',
            price: 60,
            durationMinutes: 45,
            pricingRules: [],
          },
        },
      ],
    };

    const appointment: any = {
      id: 'apt-1',
      petId: 'pet-1',
      customerId: 'cust-1',
      professionalId: 'op-1',
      status: opts?.aptStatus || 'bathing',
      startsAt,
      endsAt,
      checkInNotes: null,
      customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
      stageHistory: [
        { status: 'scheduled', label: 'Agendado', at: '2026-12-05T08:00:00.000Z' },
        {
          status: 'bathing',
          label: 'Banho',
          at: '2026-12-05T14:10:00.000Z',
          operatorId: 'op-1',
          operatorName: 'Sara',
        },
        ...(opts?.extraHistory || []),
      ],
      pet: { id: 'pet-1', name: 'Lilica', species: 'dog', size: 'small', coatType: 'short' },
      customer: { id: 'cust-1', name: 'Tutor' },
      professional: { id: 'op-1', name: 'Sara' },
      services: [oldSvc],
    };

    const createdAppointmentServices: any[] = [];
    let nextChildSeq = 1;
    let savedAppointmentPayload: any = null;
    const ensureComandaForAppointment = jest.fn().mockResolvedValue({ id: 'cmd-open-1' });
    const recordExecution = jest.fn().mockResolvedValue(undefined);

    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      petCommissionRule: {
        findFirst: jest.fn().mockResolvedValue(opts?.addonRule ?? null),
      },
      petAppointment: {
        findUnique: jest.fn().mockImplementation(async ({ include }: any) => {
          if (include?.pet && createdAppointmentServices.length > 0) {
            return {
              ...appointment,
              ...(savedAppointmentPayload || {}),
              services: createdAppointmentServices,
            };
          }
          return appointment;
        }),
        findFirst: jest.fn().mockResolvedValue(opts?.conflictApt ?? null),
        update: jest.fn().mockImplementation(async ({ data }: any) => {
          savedAppointmentPayload = data;
          return {
            ...appointment,
            ...data,
            services: createdAppointmentServices,
          };
        }),
      },
      petCommission: {
        findFirst: jest.fn().mockResolvedValue(opts?.settledCommission ?? null),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      petAppointmentService: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        delete: jest.fn().mockResolvedValue(oldSvc),
        create: jest.fn().mockImplementation(async ({ data }: any) => {
          const row = {
            id: data.comboParentId ? `child-${nextChildSeq++}` : 'new-apt-svc',
            ...data,
            service:
              data.serviceId === newService.id
                ? newService
                : { id: data.serviceId, name: data.nameSnapshot, category: 'Banho' },
          };
          createdAppointmentServices.push(row);
          return row;
        }),
      },
      comanda: {
        findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
          if (where?.status === 'closed') return opts?.paidComanda ?? null;
          return opts?.openComanda ?? null;
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      tenantSettings: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };

    const prisma: any = {
      operator: { findUnique: jest.fn().mockResolvedValue(null) },
      petService: { findUnique: jest.fn().mockResolvedValue(newService) },
      comanda: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };

    const service = new PetshopService(
      { getTenantClient: jest.fn().mockResolvedValue(prisma) } as any,
      { get: jest.fn().mockReturnValue({ tenantId: 't-1', userId: 'u-1' }) } as any,
      {} as any,
      {} as any,
      {} as any,
      new PetshopPricingService(),
      { sessionOperator: jest.fn(), recordExecution } as any,
      {} as any,
    );
    (service as any).ensureComandaForAppointment = ensureComandaForAppointment;
    (service as any).attachPaymentStatus = jest.fn().mockImplementation(async (_p: any, rows: any[]) => rows);

    return {
      service,
      tx,
      createdAppointmentServices,
      ensureComandaForAppointment,
      recordExecution,
      getSavedPayload: () => savedAppointmentPayload,
    };
  }

  it('troca serviço avulso para combo mantendo etapa ativa, criando componentes, atualizando horário, comissão e comanda', async () => {
    const h = buildSwapHarness({
      aptStatus: 'bathing',
      openComanda: { id: 'cmd-open-1' },
    });

    const result: any = await h.service.swapAppointmentService(
      'apt-1',
      'apt-svc-1',
      { newServiceId: 'srv-combo', reason: 'Tutor pediu tosa na máquina' },
      { user: { role: 'admin', name: 'Juliana' } },
    );

    expect(h.tx.petCommission.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          appointmentServiceId: { in: ['apt-svc-1'] },
          state: { in: ['PENDING', 'AWAITING_PAYMENT'] },
        }),
      }),
    );

    // Parent do combo + 2 componentes criados
    expect(h.createdAppointmentServices).toHaveLength(3);
    expect(h.createdAppointmentServices[0]).toEqual(
      expect.objectContaining({
        serviceId: 'srv-combo',
        isCombo: true,
      }),
    );
    expect(Number(h.createdAppointmentServices[0].priceSnapshot)).toBe(110);
    expect(h.createdAppointmentServices[1].comboParentId).toBe('new-apt-svc');
    expect(h.createdAppointmentServices[2].comboParentId).toBe('new-apt-svc');

    const saved = h.getSavedPayload();
    expect(saved.endsAt.toISOString()).toBe('2026-12-05T15:30:00.000Z');
    // Preserva etapa 'bathing' por ser o status atual do atendimento em curso
    expect(saved.customStages.map((s: any) => s.key || s)).toContain('bathing');
    expect(saved.customStages.map((s: any) => s.key || s)).toContain('grooming');
    expect(saved.stageHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'service_swapped',
          appointmentServiceId: 'new-apt-svc',
          serviceId: 'srv-combo',
        }),
      ]),
    );

    expect(h.recordExecution).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'bathing',
      'op-1',
      expect.any(Date),
    );
    expect(h.ensureComandaForAppointment).toHaveBeenCalledWith(
      expect.anything(),
      'apt-1',
      false,
      false,
    );
    expect(result.appointment.id).toBe('apt-1');
  });

  it('ao trocar um adicional com bônus, aponta a entrada service_added para a regra do serviço novo (senão o caixa recusa a cobrança)', async () => {
    const addedEntry = {
      kind: 'service_added',
      appointmentServiceId: 'apt-svc-1',
      serviceId: 'srv-banho',
      operatorId: 'op-vendedor',
      commissionRuleId: 'rule-addon-banho',
      at: '2026-12-05T14:05:00.000Z',
    };
    const withRule = buildSwapHarness({ extraHistory: [addedEntry], addonRule: { id: 'rule-addon-combo' } });
    await withRule.service.swapAppointmentService('apt-1', 'apt-svc-1', { newServiceId: 'srv-combo' }, { user: { role: 'admin' } });
    expect(withRule.tx.petCommissionRule.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stageKey: 'service_added', serviceId: 'srv-combo', active: true, kind: 'FIXED' },
      }),
    );
    const patched = withRule.getSavedPayload().stageHistory.find((e: any) => e.kind === 'service_added');
    expect(patched).toEqual(
      expect.objectContaining({ appointmentServiceId: 'new-apt-svc', serviceId: 'srv-combo', commissionRuleId: 'rule-addon-combo' }),
    );

    const withoutRule = buildSwapHarness({ extraHistory: [addedEntry], addonRule: null });
    await withoutRule.service.swapAppointmentService('apt-1', 'apt-svc-1', { newServiceId: 'srv-combo' }, { user: { role: 'admin' } });
    const patchedNoRule = withoutRule.getSavedPayload().stageHistory.find((e: any) => e.kind === 'service_added');
    expect(patchedNoRule.commissionRuleId).toBeNull();
  });

  it('ao trocar serviço avulso após check-in (checked_in), ajusta as próximas etapas e preserva status checked_in', async () => {
    const h = buildSwapHarness({
      aptStatus: 'checked_in',
      newService: {
        id: 'srv-somente-tosa',
        name: 'Somente Tosa',
        serviceType: 'INDIVIDUAL',
        category: 'Tosa',
        price: 85,
        durationMinutes: 60,
        active: true,
        customStages: ['checked_in', 'grooming', 'finishing', 'ready'],
        pricingRules: [],
        comboItems: [],
      },
    });

    const result: any = await h.service.swapAppointmentService(
      'apt-1',
      'apt-svc-1',
      { newServiceId: 'srv-somente-tosa', reason: 'Tutor mudou no check-in' },
      { user: { role: 'admin', name: 'Juliana' } },
    );

    const saved = h.getSavedPayload();
    expect(saved.status).toBeUndefined(); // mantém checked_in sem regredir
    expect(saved.customStages.map((s: any) => s.key || s)).toEqual([
      'checked_in',
      'grooming',
      'finishing',
      'ready',
    ]);
    expect(result.appointment.status).toBe('checked_in');
  });

  it('bloqueia troca quando há comissão aprovada/paga, pagamento registrado ou item protegido por pacote', async () => {
    const withPaidCommission = buildSwapHarness({
      settledCommission: { id: 'comm-paid', state: 'PAID' },
    });
    await expect(
      withPaidCommission.service.swapAppointmentService('apt-1', 'apt-svc-1', { newServiceId: 'srv-combo' }),
    ).rejects.toThrow(ConflictException);

    const withPaidComanda = buildSwapHarness({
      paidComanda: { id: 'cmd-paid', sale: { id: 'sale-1', createdAt: new Date('2026-12-05T16:00:00.000Z') } },
    });
    await expect(
      withPaidComanda.service.swapAppointmentService('apt-1', 'apt-svc-1', { newServiceId: 'srv-combo' }),
    ).rejects.toThrow(BadRequestException);

    const coveredByPackage = buildSwapHarness({
      oldSvc: { coverageStatus: 'reserved', customerPackageId: 'pkg-1' },
    });
    await expect(
      coveredByPackage.service.swapAppointmentService('apt-1', 'apt-svc-1', { newServiceId: 'srv-combo' }),
    ).rejects.toThrow(BadRequestException);

    const deliveredApt = buildSwapHarness({ aptStatus: 'delivered' });
    await expect(
      deliveredApt.service.swapAppointmentService('apt-1', 'apt-svc-1', { newServiceId: 'srv-combo' }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('preservação de comissões específicas ao salvar etapas da loja (updateTenantStages)', () => {
  it('não cria regras Sem comissão (NONE) duplicadas nem sobrescreve regras específicas de serviço/porte ao salvar etapas', async () => {
    const createdRules: any[] = [];
    const updatedRules: any[] = [];
    const tx: any = {
      tenantSettings: {
        upsert: jest.fn().mockResolvedValue({}),
      },
      petCommissionRule: {
        findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
          if (where?.scopeKey) {
            return null; // sem regra global *:* pré-existente
          }
          if (where?.stageKey === 'bathing' && where?.active) {
            return { id: 'rule-specific-bath-p' }; // já existe regra específica de serviço+porte
          }
          return null;
        }),
        create: jest.fn().mockImplementation(async ({ data }: any) => {
          createdRules.push(data);
          return data;
        }),
        update: jest.fn().mockImplementation(async arg => {
          updatedRules.push(arg);
          return arg;
        }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new PetshopService(
      { getTenantClient: jest.fn().mockResolvedValue(prisma) } as any,
      { get: jest.fn().mockReturnValue({ tenantId: 't-1', userId: 'u-1' }) } as any,
      {} as any,
      {} as any,
      {} as any,
      new PetshopPricingService(),
      { sessionOperator: jest.fn() } as any,
      {} as any,
    );

    const stages = [
      { key: 'checked_in', label: 'Check-in', isSystem: true, trackProfessional: false },
      { key: 'bathing', label: 'Lavatório & Banho', trackProfessional: true },
      { key: 'grooming', label: 'Tosa', trackProfessional: true },
      { key: 'finishing', label: 'Finalização', trackProfessional: true },
      { key: 'ready', label: 'Pronto', isSystem: true, trackProfessional: false },
    ];

    // Envia apenas fallback explícito alterado (grooming = FIXED 3.00) + bathing sem alteração (omitido ou NONE enquanto já tem específica)
    await service.updateTenantStages(
      {
        stages,
        commissionRules: [
          { stageKey: 'bathing', kind: 'NONE', value: '0' },
          { stageKey: 'grooming', kind: 'FIXED', value: '3.00' },
        ],
      },
      { user: { id: 'admin-1', role: 'admin' } },
    );

    expect(updatedRules).toHaveLength(0);
    // Apenas grooming recebe a nova regra global padrão; bathing não cria NONE falso porque já possui regra específica; finishing omitido não é tocado
    expect(createdRules).toHaveLength(1);
    expect(createdRules[0]).toEqual(
      expect.objectContaining({
        scopeKey: 'grooming:*:*',
        stageKey: 'grooming',
        kind: 'FIXED',
      }),
    );
  });
});

describe('detecção e sincronização global de etapas pendentes em agendamentos abertos', () => {
  it('lista pendências e sincroniza em lote apenas agendamentos em aberto sem etapas executadas cujo fluxo divergiu do catálogo', async () => {
    const { service, prisma, tx } = fixture();
    const svc = {
      id: 'svc-bath-clip',
      name: 'Banho + tosa na máquina',
      category: 'Tosa',
      active: true,
      customStages: ['checked_in', 'bathing', 'grooming', 'ready'],
      comboItems: [],
    };
    const appointments = [
      {
        id: 'apt-drifted',
        status: 'scheduled',
        customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
        stageHistory: [],
        commissions: [],
        services: [{ id: 'as-1', serviceId: 'svc-bath-clip', comboParentId: null, nameSnapshot: svc.name, service: svc }],
      },
      {
        id: 'apt-synced',
        status: 'scheduled',
        customStages: ['checked_in', 'bathing', 'grooming', 'ready'],
        stageHistory: [],
        commissions: [],
        services: [{ id: 'as-2', serviceId: 'svc-bath-clip', comboParentId: null, nameSnapshot: svc.name, service: svc }],
      },
      {
        id: 'apt-started',
        status: 'scheduled',
        customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
        stageHistory: [],
        commissions: [{ id: 'c-1', stageKey: 'bathing' }],
        services: [{ id: 'as-3', serviceId: 'svc-bath-clip', comboParentId: null, nameSnapshot: svc.name, service: svc }],
      },
    ];

    prisma.petService.findMany = jest.fn().mockResolvedValue([svc]);
    prisma.petAppointment.findMany = jest.fn().mockResolvedValue(appointments);
    tx.petAppointment.findMany = jest.fn().mockResolvedValue(appointments);
    tx.petAppointment.update = jest.fn().mockResolvedValue({});

    const pending = await service.getPendingStagesSync();
    expect(pending.totalPendingCount).toBe(1);
    expect(pending.byService).toEqual([
      expect.objectContaining({
        serviceId: 'svc-bath-clip',
        serviceName: 'Banho + tosa na máquina',
        pendingCount: 1,
      }),
    ]);

    const result = await service.syncAllPendingServiceStages();
    expect(result.updatedCount).toBe(1);
    expect(result.updatedServicesCount).toBe(1);
    expect(tx.petAppointment.update).toHaveBeenCalledTimes(1);
    expect(tx.petAppointment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'apt-drifted' },
        data: expect.objectContaining({
          customStages: ['checked_in', 'bathing', 'grooming', 'ready'],
          stageHistory: expect.arrayContaining([
            expect.objectContaining({ kind: 'service_stages_synced' }),
          ]),
        }),
      }),
    );
  });
});

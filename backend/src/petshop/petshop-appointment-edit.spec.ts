import { BadRequestException } from '@nestjs/common';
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
        update: jest.fn().mockImplementation(async ({ where, data }) => {
          updatedCommissions.push({ id: where.id, ...data });
          return { id: where.id, ...data };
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

  it('recalcula comissão PERCENT pendente ao editar valor de serviço avulso não pago', async () => {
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
        { id: 'comm-1', state: 'PENDING', ruleKind: 'PERCENT', ruleValue: 25 },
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
});

import { Prisma } from '@prisma/client';
import { PetshopService } from './petshop.service';
import { PetshopPricingService } from './petshop-pricing.service';
import { PetshopCommissionsService } from './petshop-commissions.service';
import { enrichAppointmentHistory } from './appointment-history.helper';

const D = (v: string | number) => new Prisma.Decimal(v);

describe('Sincronização automática ao atualizar Pet e Tutor em aberto', () => {
  it('atualiza porte (Grande -> Gigante), nomeSnapshot, preço, duração, comanda, pacote ativo e recalcula comissão pendente', async () => {
    const startsAt = new Date('2026-12-07T10:00:00Z');
    const bathService = {
      id: 'svc-banho',
      name: 'Banho + Tosa Higiênica',
      serviceType: 'INDIVIDUAL',
      category: 'Higiene',
      price: D('60.00'),
      durationMinutes: 60,
      pricingRules: [
        { species: 'dog', size: 'large', coatType: 'all', price: D('80.00'), durationMinutes: 60, label: 'Porte Grande' },
        { species: 'dog', size: 'giant', coatType: 'all', price: D('110.00'), durationMinutes: 90, label: 'Porte Gigante' },
      ],
    };

    const pkgContract = {
      id: 'pkg-active',
      petId: 'pet-1',
      isShared: false,
      status: 'active',
      speciesSnapshot: 'dog',
      sizeSnapshot: 'large',
      coatTypeSnapshot: 'short',
      notes: JSON.stringify({
        userNotes: 'Cliente prefere sábado',
        packageGroup: { id: 'grp-1', mode: 'per_pet', petIds: ['pet-1'], petNames: ['Thor'] },
      }),
    };

    const openAppointment: any = {
      id: 'apt-open',
      petId: 'pet-1',
      customerId: 'cust-1',
      status: 'bathing',
      startsAt,
      endsAt: new Date('2026-12-07T11:00:00Z'),
      stageHistory: [{ status: 'scheduled', label: 'Agendado', at: startsAt.toISOString() }],
      services: [
        {
          id: 'row-bath',
          appointmentId: 'apt-open',
          serviceId: 'svc-banho',
          service: bathService,
          nameSnapshot: 'Banho + Tosa Higiênica (Porte Grande)',
          priceSnapshot: D('80.00'),
          commissionWeightSnapshot: D('80.00'),
          durationMinutes: 60,
          coverageStatus: 'none',
          chargedSaleId: null,
          comboParentId: null,
          isCombo: false,
        },
        {
          id: 'row-manual',
          appointmentId: 'apt-open',
          serviceId: 'svc-banho',
          service: bathService,
          nameSnapshot: 'Banho + Tosa Higiênica (Porte Grande)',
          priceSnapshot: D('95.00'),
          commissionWeightSnapshot: D('95.00'),
          durationMinutes: 60,
          coverageStatus: 'none',
          chargedSaleId: null,
          comboParentId: null,
          isCombo: false,
        },
        {
          id: 'row-pkg-session',
          appointmentId: 'apt-open',
          serviceId: 'svc-banho',
          service: bathService,
          nameSnapshot: 'Banho + Tosa Higiênica (Porte Grande)',
          priceSnapshot: D('0.00'),
          commissionWeightSnapshot: D('0.00'),
          durationMinutes: 60,
          coverageStatus: 'reserved',
          customerPackageId: 'pkg-active',
          customerPackageItem: { unitValueSnapshot: D('70.00') },
          chargedSaleId: null,
          comboParentId: null,
          isCombo: false,
        },
      ],
    };
    openAppointment.stageHistory.push({
      kind: 'service_value_updated',
      appointmentServiceId: 'row-manual',
      status: 'bathing',
      at: new Date('2026-12-07T09:00:00Z').toISOString(),
    });

    const pendingCommRows = [
      {
        id: 'comm-1',
        appointmentId: 'apt-open',
        appointmentServiceId: 'row-bath',
        operatorId: 'op-1',
        stageKey: 'bathing',
        state: 'PENDING',
        baseAmount: D('80.00'),
        ruleId: 'rule-large',
        ruleVersion: 1,
        ruleKind: 'FIXED',
        ruleValue: D('0.50'),
        amount: D('0.50'),
      },
      {
        id: 'comm-pkg',
        appointmentId: 'apt-open',
        appointmentServiceId: 'row-pkg-session',
        operatorId: 'op-1',
        stageKey: 'bathing',
        state: 'PENDING',
        baseAmount: D('70.00'),
        ruleId: 'rule-large',
        ruleVersion: 1,
        ruleKind: 'FIXED',
        ruleValue: D('0.50'),
        amount: D('0.50'),
      },
    ];

    const updatedPkgCalls: any[] = [];
    const updatedSvcCalls: any[] = [];
    const updatedCommCalls: any[] = [];
    const updatedAptCalls: any[] = [];
    const ensureComandaCalls: any[] = [];

    const tx: any = {
      pet: {
        update: jest.fn().mockResolvedValue({
          id: 'pet-1',
          customerId: 'cust-1',
          name: 'Thor',
          species: 'dog',
          size: 'giant',
          coatType: 'short',
          customer: { id: 'cust-1', name: 'Carlos' },
        }),
      },
      customerPetPackage: {
        findMany: jest.fn().mockResolvedValue([pkgContract]),
        update: jest.fn().mockImplementation(arg => {
          updatedPkgCalls.push(arg);
          return arg.data;
        }),
      },
      petAppointment: {
        findMany: jest.fn().mockResolvedValue([openAppointment]),
        findUnique: jest.fn().mockResolvedValue({
          ...openAppointment,
          pet: { size: 'giant' },
        }),
        update: jest.fn().mockImplementation(arg => {
          updatedAptCalls.push(arg);
          return arg.data;
        }),
      },
      petAppointmentService: {
        update: jest.fn().mockImplementation(arg => {
          updatedSvcCalls.push(arg);
          return arg.data;
        }),
      },
      petCommission: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue(pendingCommRows),
        updateMany: jest.fn().mockImplementation(arg => {
          updatedCommCalls.push(arg);
          return { count: 1 };
        }),
      },
      petCommissionRule: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'rule-large', stageKey: 'bathing', serviceId: 'svc-banho', operatorId: null, scopeKey: 'bathing:svc-banho:*:large', kind: 'FIXED', value: D('0.50'), version: 1 },
          { id: 'rule-giant', stageKey: 'bathing', serviceId: 'svc-banho', operatorId: null, scopeKey: 'bathing:svc-banho:*:giant', kind: 'FIXED', value: D('1.00'), version: 2 },
        ]),
      },
      comanda: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null) // no closed paid sale
          .mockResolvedValueOnce({ id: 'cmd-open' }), // open comanda exists
      },
    };

    const prisma: any = {
      pet: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pet-1',
          customerId: 'cust-1',
          name: 'Thor',
          species: 'dog',
          size: 'large',
          coatType: 'short',
        }),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };

    const pricing = new PetshopPricingService();
    const commissions = new PetshopCommissionsService(
      {} as any,
      { get: () => ({ tenantId: 't1', userId: 'admin-1' }) } as any,
      {} as any,
      pricing,
    );

    const service: any = Object.create(PetshopService.prototype);
    service.prisma = jest.fn().mockResolvedValue(prisma);
    service.tenantContext = { get: () => ({ tenantId: 't1', userId: 'admin-1' }) };
    service.pricing = pricing;
    service.commissions = commissions;
    service.ensureComandaForAppointment = jest.fn().mockImplementation((_tx, appId) => {
      ensureComandaCalls.push(appId);
      return Promise.resolve({ id: 'cmd-open' });
    });

    const result = await service.updatePet('pet-1', { size: 'giant' });

    expect(result.syncSummary).toEqual({
      updatedAppointmentsCount: 1,
      updatedPackagesCount: 1,
      recalculatedCommissionsCount: 2,
    });

    // Filtro explícito de segurança: apenas agendamentos em aberto e pacotes ativos
    expect(tx.customerPetPackage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'active' }),
      }),
    );
    expect(tx.petAppointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          petId: 'pet-1',
          status: { notIn: ['delivered', 'cancelled', 'no_show'] },
        }),
      }),
    );

    // Pacote ativo recebeu sizeSnapshot = 'giant'
    expect(updatedPkgCalls[0].data).toEqual({
      speciesSnapshot: 'dog',
      sizeSnapshot: 'giant',
      coatTypeSnapshot: 'short',
    });

    // Serviço avulso não editado manualmente mudou nome, duração e preço (80 -> 110)
    const bathCall = updatedSvcCalls.find(c => c.where.id === 'row-bath');
    expect(bathCall.data.nameSnapshot).toBe('Banho + Tosa Higiênica (Porte Gigante)');
    expect(bathCall.data.priceSnapshot.toString()).toBe('110');
    expect(bathCall.data.durationMinutes).toBe(90);

    // Serviço editado manualmente preservou preço R$ 95,00 mas atualizou nameSnapshot para Porte Gigante
    const manualCall = updatedSvcCalls.find(c => c.where.id === 'row-manual');
    expect(manualCall.data.nameSnapshot).toBe('Banho + Tosa Higiênica (Porte Gigante)');
    expect(manualCall.data.priceSnapshot).toBeUndefined();

    // Sessão coberta por pacote atualizou nameSnapshot sem alterar priceSnapshot (0)
    const pkgSessCall = updatedSvcCalls.find(c => c.where.id === 'row-pkg-session');
    expect(pkgSessCall.data.nameSnapshot).toBe('Banho + Tosa Higiênica (Porte Gigante)');
    expect(pkgSessCall.data.priceSnapshot).toBeUndefined();

    // Ambas as comissões pendentes atualizaram para regra do Porte Gigante (R$ 1,00) e nova base
    expect(updatedCommCalls).toHaveLength(2);
    expect(updatedCommCalls[0].data.ruleId).toBe('rule-giant');
    expect(updatedCommCalls[0].data.amount.toString()).toBe('1');
    expect(updatedCommCalls[0].data.baseAmount.toString()).toBe('110');
    expect(updatedCommCalls[1].data.amount.toString()).toBe('1');
    expect(updatedCommCalls[1].data.baseAmount.toString()).toBe('70');

    // Comanda aberta foi ressincronizada e histórico registrou pet_profile_synced
    expect(ensureComandaCalls).toEqual(['apt-open']);
    const savedHistory = updatedAptCalls[0].data.stageHistory;
    expect(savedHistory[savedHistory.length - 1].kind).toBe('pet_profile_synced');
  });

  it('atualiza endereço e referência do Táxi Dog em agendamentos em aberto e pacotes ativos ao editar tutor preservando recibo/notas', async () => {
    const openApt = {
      id: 'apt-taxi',
      status: 'scheduled',
      checkInNotes: JSON.stringify({
        transport: {
          enabled: true,
          mode: 'round_trip',
          fee: 25,
          coveredByPackage: false,
          street: 'Rua Antiga, 10',
          neighborhood: 'Centro',
          address: 'Rua Antiga, 10 - Centro',
          reference: 'Portão azul',
          notes: 'Cão bravo',
        },
        notes: 'Observação recepção',
      }),
      stageHistory: [{ status: 'scheduled', label: 'Agendado', at: '2026-12-01T10:00:00Z' }],
    };

    const activePkg = {
      id: 'pkg-taxi',
      notes: JSON.stringify({
        userNotes: 'Contrato semanal',
        receipt: { receivedAt: '2026-12-01T10:00:00Z', payments: [{ method: 'pix', amount: 150 }] },
        transport: {
          enabled: true,
          mode: 'round_trip',
          fee: 40,
          street: 'Rua Antiga, 10',
          neighborhood: 'Centro',
          address: 'Rua Antiga, 10 - Centro',
          reference: 'Portão azul',
        },
      }),
    };

    const aptUpdates: any[] = [];
    const pkgUpdates: any[] = [];
    const tx: any = {
      customer: {
        update: jest.fn().mockResolvedValue({
          id: 'cust-1',
          name: 'Maria Silva',
          phone: '14999998888',
          address: 'Av. Brasil, 500 - Jardim Paulista - Bauru',
          reference: 'Ao lado da padaria',
        }),
      },
      petAppointment: {
        findMany: jest.fn().mockResolvedValue([openApt]),
        update: jest.fn().mockImplementation(arg => {
          aptUpdates.push(arg);
          return arg.data;
        }),
      },
      customerPetPackage: {
        findMany: jest.fn().mockResolvedValue([activePkg]),
        update: jest.fn().mockImplementation(arg => {
          pkgUpdates.push(arg);
          return arg.data;
        }),
      },
    };

    const prisma: any = {
      customer: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cust-1',
          name: 'Maria',
          phone: '14999998888',
          address: 'Rua Antiga, 10 - Centro',
          reference: 'Portão azul',
        }),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };

    const service: any = Object.create(PetshopService.prototype);
    service.prisma = jest.fn().mockResolvedValue(prisma);
    service.tenantContext = { get: () => ({ tenantId: 't1', userId: 'admin-1' }) };

    const updated = await service.updateTutor('cust-1', {
      address: 'Av. Brasil, 500 - Jardim Paulista - Bauru',
      reference: 'Ao lado da padaria',
    });

    expect(updated.syncSummary).toEqual({
      updatedAppointmentsCount: 1,
      updatedPackagesCount: 1,
    });

    expect(tx.petAppointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { notIn: ['delivered', 'cancelled', 'no_show'] },
        }),
      }),
    );
    expect(tx.customerPetPackage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          customerId: 'cust-1',
          status: 'active',
        }),
      }),
    );

    const nextAptJson = JSON.parse(aptUpdates[0].data.checkInNotes);
    expect(nextAptJson.notes).toBe('Observação recepção');
    expect(nextAptJson.transport.address).toBe('Av. Brasil, 500 - Jardim Paulista - Bauru');
    expect(nextAptJson.transport.street).toBe('Av. Brasil, 500');
    expect(nextAptJson.transport.neighborhood).toBe('Jardim Paulista');
    expect(nextAptJson.transport.reference).toBe('Ao lado da padaria');
    expect(nextAptJson.transport.notes).toBe('Cão bravo');

    const nextPkgJson = JSON.parse(pkgUpdates[0].data.notes);
    expect(nextPkgJson.userNotes).toBe('Contrato semanal');
    expect(nextPkgJson.receipt.payments[0].amount).toBe(150);
    expect(nextPkgJson.transport.address).toBe('Av. Brasil, 500 - Jardim Paulista - Bauru');
    expect(nextPkgJson.transport.street).toBe('Av. Brasil, 500');
    expect(nextPkgJson.transport.neighborhood).toBe('Jardim Paulista');
    expect(nextPkgJson.transport.reference).toBe('Ao lado da padaria');
  });

  it('preserva eventos pet_profile_synced e tutor_address_synced na reconstrução histórica sem tratá-los como etapas', () => {
    const pricing = new PetshopPricingService();
    const enriched = enrichAppointmentHistory(
      {
        id: 'apt-hist',
        status: 'delivered',
        startsAt: new Date('2026-12-01T10:00:00Z'),
        endsAt: new Date('2026-12-01T11:00:00Z'),
        completedAt: new Date('2026-12-01T11:00:00Z'),
        stageHistory: [
          { kind: 'pet_profile_synced', status: 'bathing', label: 'Pet atualizado', at: '2026-12-01T10:05:00Z' },
          { kind: 'tutor_address_synced', status: 'bathing', label: 'Endereço Táxi Dog', at: '2026-12-01T10:06:00Z' },
        ],
        commissions: [{ stageKey: 'bathing', executedAt: new Date('2026-12-01T10:20:00Z'), operator: { id: 'op-1', name: 'Ana' } }],
        services: [{ id: 's1', nameSnapshot: 'Banho', service: { name: 'Banho', customStages: ['checked_in', 'bathing', 'finishing', 'ready'] } }],
      },
      pricing,
    );

    expect(enriched.stageHistory.some((h: any) => h.kind === 'pet_profile_synced')).toBe(true);
    expect(enriched.stageHistory.some((h: any) => h.kind === 'tutor_address_synced')).toBe(true);
    expect(enriched.stageHistory.some((h: any) => h.status === 'delivered')).toBe(true);
  });
});

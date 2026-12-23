import { Prisma } from '@prisma/client';
import { PetshopCommissionsService } from './petshop-commissions.service';

const D = (value: string | number) => new Prisma.Decimal(value);
const service = new PetshopCommissionsService({} as any, { get: () => ({ tenantId: 'tenant-a' }) } as any, {} as any, { suggestStages: () => ['bathing'] } as any);
const rule = (kind: string, value: string, serviceId: string | null = null, operatorId: string | null = null) => ({ id: `${kind}-${serviceId}-${operatorId}`, stageKey: 'bathing', kind, value: D(value), version: 1, serviceId, operatorId });

describe('PetshopCommissionsService', () => {
  it('aplica precedência serviço+profissional, profissional, serviço, etapa', () => {
    const rules = [rule('NONE', '0'), rule('PERCENT', '5', 'bath'), rule('PERCENT', '8', null, 'ana'), rule('FIXED', '12', 'bath', 'ana')];
    const choose = (service as any).resolveRule.bind(service);
    expect(choose(rules, 'bath', 'ana').kind).toBe('FIXED');
    expect(choose(rules, 'other', 'ana').value.toString()).toBe('8');
    expect(choose(rules, 'bath', 'other').value.toString()).toBe('5');
    expect(choose(rules, 'other', 'other').kind).toBe('NONE');
  });

  it('distribui combo sem contar valor no item pai e preserva centavos', () => {
    const bases = (service as any).bases([
      { id: 'combo', isCombo: true, priceSnapshot: D('100.00') },
      { id: 'bath', comboParentId: 'combo', commissionWeightSnapshot: D('60.00') },
      { id: 'groom', comboParentId: 'combo', commissionWeightSnapshot: D('40.00') },
    ]);
    expect(bases.has('combo')).toBe(false);
    expect(bases.get('bath').toString()).toBe('60');
    expect(bases.get('groom').toString()).toBe('40');
  });

  it.each(['reserved', 'consumed'])('usa valor contratual da sessão %s e arredonda percentual em decimal', async (coverageStatus) => {
    const created: any[] = [];
    const tx = { petCommissionRule: { findMany: jest.fn().mockResolvedValue([rule('PERCENT', '7.5')]) }, petCommission: { createMany: jest.fn().mockImplementation(({ data }) => { created.push(...data); }) } } as any;
    await service.recordExecution(tx, { id: 'appointment', services: [{ id: 'session', serviceId: 'bath', priceSnapshot: D('0'), coverageStatus, customerPackageItem: { unitValueSnapshot: D('33.33') } }] }, 'bathing', 'ana', new Date());
    expect(created[0].baseAmount.toString()).toBe('33.33');
    expect(created[0].amount.toString()).toBe('2.5');
    expect(created[0].tenantId).toBe('tenant-a');
  });

  it('registra produtividade sem valor e comissão fixa por execução', async () => {
    const created: any[] = [];
    const tx = { petCommissionRule: { findMany: jest.fn().mockResolvedValue([rule('NONE', '0'), rule('FIXED', '9.50', 'bath')]) }, petCommission: { createMany: jest.fn().mockImplementation(({ data }) => { created.push(...data); }) } } as any;
    await service.recordExecution(tx, { id: 'a', services: [{ id: 's1', serviceId: 'bath', priceSnapshot: D('100') }, { id: 's2', serviceId: 'other', priceSnapshot: D('20') }] }, 'bathing', 'ana', new Date());
    expect(created.map(c => c.amount.toString())).toEqual(['9.5', '0']);
    expect(tx.petCommission.createMany).toHaveBeenCalledWith(expect.objectContaining({ skipDuplicates: true }));
  });

  it('gera ajuste auditável ao cancelar e não duplica estorno', async () => {
    const tx = {
      petCommission: {
        findMany: jest.fn().mockResolvedValue([{ id: 'commission', state: 'PAID', amount: D('12.50') }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      petCommissionAdjustment: { create: jest.fn() },
    } as any;
    await service.reverseAppointmentInTx(tx, 'appointment', 'admin', 'cancelado');
    expect(tx.petCommissionAdjustment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ commissionId: 'commission', amount: D('-12.50'), actorId: 'admin' }) });
    tx.petCommission.updateMany.mockResolvedValueOnce({ count: 0 });
    await service.reverseAppointmentInTx(tx, 'appointment', 'admin', 'cancelado');
    expect(tx.petCommissionAdjustment.create).toHaveBeenCalledTimes(1);
  });

  it('atribui etapas do mesmo atendimento a profissionais diferentes', async () => {
    const created: any[] = [];
    const tx = { petCommissionRule: { findMany: jest.fn().mockResolvedValue([rule('FIXED', '5')]) }, petCommission: { createMany: jest.fn().mockImplementation(({ data }) => created.push(...data)) } } as any;
    const appointment = { id: 'a', services: [{ id: 's', serviceId: 'bath', priceSnapshot: D('50'), service: { customStages: ['bathing', 'grooming'] } }] };
    await service.recordExecution(tx, appointment, 'bathing', 'ana', new Date());
    await service.recordExecution(tx, appointment, 'grooming', 'bia', new Date());
    expect(created.map(row => row.operatorId)).toEqual(['ana', 'bia']);
    expect(created.map(row => row.stageKey)).toEqual(['bathing', 'grooming']);
    expect(created.every(row => row.appointmentId === 'a')).toBe(true);
  });

  it('transfere comissão pendente ao executor indicado sem mudar a data nem a base do pacote', async () => {
    const executedAt = new Date('2026-11-17T11:00:00Z');
    const tx = {
      petCommissionRule: { findMany: jest.fn().mockResolvedValue([rule('PERCENT', '10')]) },
      petCommission: {
        findUnique: jest.fn().mockResolvedValue({ id: 'commission-1', state: 'PENDING', executedAt }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }), createMany: jest.fn(),
      },
    } as any;
    await service.recordExecution(tx, { id: 'appointment-1', pet: { size: 'small' }, services: [{
      id: 'session-1', serviceId: 'bath', priceSnapshot: D(0), coverageStatus: 'consumed',
      customerPackageItem: { unitValueSnapshot: D('30.00') },
    }] }, 'bathing', 'banhista', new Date('2026-11-17T16:00:00Z'));
    expect(tx.petCommission.updateMany).toHaveBeenCalledWith({ where: { id: 'commission-1', state: { in: ['PENDING', 'AWAITING_PAYMENT'] }, closingId: null }, data: expect.objectContaining({
      operatorId: 'banhista', executedAt, baseAmount: D('30.00'), amount: D('3.00'),
    }) });
    expect(tx.petCommission.createMany).not.toHaveBeenCalled();
  });

  it('preserva comissão pendente antiga se o novo executor não tem regra aplicável', async () => {
    const tx = {
      petCommissionRule: { findMany: jest.fn().mockResolvedValue([rule('FIXED', '5', null, 'outro-operador')]) },
      petCommission: {
        findUnique: jest.fn().mockResolvedValue({ id: 'commission-1', state: 'PENDING' }),
        update: jest.fn(), createMany: jest.fn(),
      },
    } as any;
    await expect(service.recordExecution(tx, { id: 'appointment-1', services: [{ id: 'session-1', serviceId: 'bath', priceSnapshot: D(50) }] }, 'bathing', 'banhista', new Date())).rejects.toThrow('não possui regra');
    expect(tx.petCommission.update).not.toHaveBeenCalled();
    expect(tx.petCommission.createMany).not.toHaveBeenCalled();
  });

  it('recusa regras monetárias inválidas', () => {
    const validate = (service as any).validateRule.bind(service);
    expect(() => validate({ stageKey: 'bathing', kind: 'PERCENT', value: '100.1' })).toThrow();
    expect(() => validate({ stageKey: 'bathing', kind: 'FIXED', value: '1.001' })).toThrow();
    expect(() => validate({ stageKey: 'bathing', kind: 'NONE', value: '1' })).toThrow();
  });

  it('restringe todas as ações financeiras à administração', () => {
    expect(() => service.assertAdmin({ user: { role: 'operator' } })).toThrow();
    expect(() => service.assertAdmin({ user: { role: 'station', type: 'station-session' } })).toThrow();
    expect(() => service.assertAdmin({ user: { role: 'admin' } })).not.toThrow();
  });

  it('aprova lançamentos e registra pagamento apenas em operação separada', async () => {
    const tx = {
      petCommissionClosing: { upsert: jest.fn().mockResolvedValue({ id: 'closing', state: 'DRAFT' }), update: jest.fn(), findUnique: jest.fn().mockResolvedValue({ id: 'closing', state: 'APPROVED', approvedAmount: D('10') }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      petCommission: { updateMany: jest.fn(), findMany: jest.fn().mockResolvedValueOnce([]).mockResolvedValue([{ amount: D('10') }]), count: jest.fn().mockResolvedValue(0) },
      petCommissionAdjustment: { updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    } as any;
    const db = { $transaction: (callback: any) => callback(tx) };
    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;
    const actor = { user: { role: 'admin', id: 'admin' } };
    await target.approve(actor, '2020-01');
    expect(tx.petCommission.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ state: 'APPROVED' }) }));
    await target.pay(actor, '2020-01', 'pix-123');
    expect(tx.petCommissionClosing.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ state: 'APPROVED' }), data: expect.objectContaining({ state: 'PAID', paymentRef: 'pix-123', paidAmount: D('10') }) }));
    expect(tx.petCommission.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ state: 'PAID' }) }));
  });

  it('salva e desativa regra de serviço extra adicionado mantendo settings sincronizados', async () => {
    const upsertedSettings: any[] = [];
    const createdRules: any[] = [];
    const updatedRules: any[] = [];
    const tx = {
      tenantSettings: {
        upsert: jest.fn().mockImplementation(arg => { upsertedSettings.push(arg); }),
        findUnique: jest.fn().mockResolvedValue({ paymentMethodsConfig: { trackAddedBy: true, commissionOnAdd: true, commissionAmount: 5 } }),
      },
      petCommissionRule: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(arg => { createdRules.push(arg.data); return { id: 'rule-addon-1', ...arg.data }; }),
        update: jest.fn().mockImplementation(arg => { updatedRules.push(arg); return { id: arg.where.id, ...arg.data }; }),
      },
    } as any;
    const db = {
      petService: { findUnique: jest.fn().mockResolvedValue({ id: 'svc-1', serviceType: 'INDIVIDUAL' }) },
      tenantSettings: { findUnique: jest.fn().mockResolvedValue(null) },
      petCommissionRule: { findUnique: jest.fn().mockResolvedValue({ id: 'rule-addon-1', stageKey: 'service_added', serviceId: 'svc-1', active: true }) },
      $transaction: (callback: any) => callback(tx),
    } as any;

    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;
    const actor = { user: { role: 'admin', id: 'admin' } };

    const saved = await target.saveRule(actor, { stageKey: 'service_added', serviceId: 'svc-1', kind: 'FIXED', value: '7.50' });
    expect(saved.stageKey).toBe('service_added');
    expect(upsertedSettings[0]).toEqual(expect.objectContaining({ where: { id: 'petshop_addon:svc-1' } }));
    expect(createdRules[0]).toEqual(expect.objectContaining({ scopeKey: 'service_added:svc-1:*', kind: 'FIXED', value: D(7.5) }));

    await target.deleteRule(actor, 'rule-addon-1');
    expect(updatedRules[0]).toEqual({ where: { id: 'rule-addon-1' }, data: { active: false } });
    expect(upsertedSettings[1].update.paymentMethodsConfig).toEqual(expect.objectContaining({ commissionOnAdd: false, commissionAmount: 0 }));
  });

  it('normaliza porte salvo em português (Pequeno, Grande, Gigante) ao resolver regra exata por porte', async () => {
    const created: any[] = [];
    const sizedRules = [
      { id: 'r-geral', stageKey: 'bathing', kind: 'FIXED', value: D('5.00'), version: 1, serviceId: null, operatorId: null, scopeKey: 'bathing:*:*' },
      { id: 'r-small', stageKey: 'bathing', kind: 'FIXED', value: D('0.50'), version: 1, serviceId: 'bath', operatorId: null, scopeKey: 'bathing:bath:*:small' },
      { id: 'r-giant', stageKey: 'bathing', kind: 'FIXED', value: D('2.00'), version: 1, serviceId: 'bath', operatorId: null, scopeKey: 'bathing:bath:*:giant' },
    ];
    const tx = {
      petCommissionRule: { findMany: jest.fn().mockResolvedValue(sizedRules) },
      petCommission: { createMany: jest.fn().mockImplementation(({ data }) => { created.push(...data); }) },
    } as any;

    await service.recordExecution(tx, {
      id: 'apt-pt-small',
      pet: { size: 'Pequeno' },
      services: [{ id: 's-small', serviceId: 'bath', priceSnapshot: D('60') }],
    }, 'bathing', 'ana', new Date());

    await service.recordExecution(tx, {
      id: 'apt-pt-giant',
      pet: { size: 'Gigante' },
      services: [{ id: 's-giant', serviceId: 'bath', priceSnapshot: D('180') }],
    }, 'bathing', 'ana', new Date());

    expect(created.map(c => c.amount.toString())).toEqual(['0.5', '2']);
  });

  it('aplica regras por porte em lote para múltiplos serviços individuais preservando versões anteriores e bloqueando combos', async () => {
    const updateManyCalls: any[] = [];
    const createdRows: any[] = [];
    const tx = {
      petCommissionRule: {
        updateMany: jest.fn().mockImplementation(arg => {
          updateManyCalls.push(arg);
          return { count: 1 };
        }),
        findFirst: jest.fn().mockResolvedValue({ version: 2 }),
        create: jest.fn().mockImplementation(arg => {
          const row = { id: `rule-${createdRows.length + 1}`, ...arg.data };
          createdRows.push(row);
          return row;
        }),
      },
    } as any;

    const db = {
      tenantSettings: {
        findUnique: jest.fn().mockResolvedValue({
          paymentMethodsConfig: { stages: [{ key: 'bathing', trackProfessional: true }] },
        }),
      },
      operator: { findUnique: jest.fn().mockResolvedValue({ id: 'op-1' }) },
      petService: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'svc-a', name: 'Banho + Tosa Máquina', serviceType: 'INDIVIDUAL' },
          { id: 'svc-b', name: 'Banho Simples', serviceType: 'INDIVIDUAL' },
        ]),
      },
      $transaction: (cb: any) => cb(tx),
    } as any;

    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;
    const adminReq = { user: { role: 'admin', id: 'admin-1' } };

    const res = await target.applyRulesToServices(adminReq, {
      stageKey: 'bathing',
      operatorId: null,
      targetServiceIds: ['svc-a', 'svc-b'],
      rules: [
        { size: 'mini', kind: 'FIXED', value: '0.50' },
        { size: 'giant', kind: 'FIXED', value: '1.00' },
      ],
    });

    expect(res.updatedServicesCount).toBe(2);
    expect(res.removedServicesCount).toBe(0);
    expect(res.rulesCreatedCount).toBe(4);
    expect(updateManyCalls).toEqual([
      { where: { stageKey: 'bathing', serviceId: 'svc-a', operatorId: null, active: true }, data: { active: false } },
      { where: { stageKey: 'bathing', serviceId: 'svc-b', operatorId: null, active: true }, data: { active: false } },
    ]);
    expect(createdRows.map(r => [r.serviceId, r.scopeKey, r.version])).toEqual([
      ['svc-a', 'bathing:svc-a:*:mini', 3],
      ['svc-a', 'bathing:svc-a:*:giant', 3],
      ['svc-b', 'bathing:svc-b:*:mini', 3],
      ['svc-b', 'bathing:svc-b:*:giant', 3],
    ]);

    updateManyCalls.length = 0;
    createdRows.length = 0;
    db.petService.findMany.mockResolvedValueOnce([
      { id: 'svc-b', name: 'Banho Simples', serviceType: 'INDIVIDUAL' },
    ]);
    const removalRes = await target.applyRulesToServices(adminReq, {
      stageKey: 'bathing',
      operatorId: null,
      targetServiceIds: [],
      removeServiceIds: ['svc-b'],
      rules: [],
    });
    expect(removalRes.updatedServicesCount).toBe(0);
    expect(removalRes.removedServicesCount).toBe(1);
    expect(updateManyCalls).toEqual([
      { where: { stageKey: 'bathing', serviceId: 'svc-b', operatorId: null, active: true }, data: { active: false } },
    ]);
    expect(createdRows.length).toBe(0);

    db.petService.findMany.mockResolvedValueOnce([{ id: 'combo-1', name: 'Combo Pet', serviceType: 'COMBO' }]);
    await expect(
      target.applyRulesToServices(adminReq, {
        stageKey: 'bathing',
        targetServiceIds: ['combo-1'],
        rules: [{ size: 'all', kind: 'FIXED', value: '1.00' }],
      }),
    ).rejects.toThrow('Combos calculam comissões');

    await expect(
      target.applyRulesToServices(adminReq, {
        stageKey: 'service_added',
        targetServiceIds: ['svc-a'],
        rules: [{ size: 'all', kind: 'FIXED', value: '2.00' }],
      }),
    ).rejects.toThrow('inclusão extra');
  });

  it('lançamento pago e depois estornado soma zero no relatório (pago + ajuste negativo), sem contar o estorno duas vezes', async () => {
    const operator = { id: 'op-1', name: 'Sara' };
    const appointmentService = { serviceId: 'bath', nameSnapshot: 'Banho' };
    const paidReversed = {
      id: 'comm-1', operatorId: 'op-1', operator, appointmentService, state: 'REVERSED', paidAt: new Date('2026-11-05'),
      amount: D('10.00'), baseAmount: D('100.00'), ruleKind: 'PERCENT', ruleValue: D('10'),
    };
    const approvedReversed = {
      id: 'comm-2', operatorId: 'op-1', operator, appointmentService, state: 'REVERSED', paidAt: null,
      amount: D('7.00'), baseAmount: D('70.00'), ruleKind: 'PERCENT', ruleValue: D('10'),
    };
    const clawback = { id: 'adj-1', amount: D('-10.00'), state: 'PENDING', commission: { operatorId: 'op-1', operator, appointmentService } };
    const db = {
      petCommission: { findMany: jest.fn().mockResolvedValue([paidReversed, approvedReversed]) },
      petCommissionAdjustment: { findMany: jest.fn().mockResolvedValue([clawback]) },
    } as any;
    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;

    const res = await target.report({ user: { role: 'admin', id: 'admin-1' } }, { period: 'all' });
    expect(res.totals.generated.toString()).toBe('0');
    expect(res.totals.paid.toString()).toBe('10');
    expect(res.totals.pending.toString()).toBe('-10');
    expect(res.byOperator[0].amount.toString()).toBe('0');
  });

  it('consulta histórico completo (period=all e intervalo from/to) no relatório por funcionário', async () => {
    const commissionFindMany = jest.fn().mockResolvedValue([]);
    const adjustmentFindMany = jest.fn().mockResolvedValue([]);
    const db = {
      petCommission: { findMany: commissionFindMany },
      petCommissionAdjustment: { findMany: adjustmentFindMany },
    } as any;
    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;
    const adminReq = { user: { role: 'admin', id: 'admin-1' } };

    const allRes = await target.report(adminReq, { period: 'all', operatorId: 'op-miria' });
    expect(allRes.period).toBe('all');
    expect(commissionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { operatorId: 'op-miria' },
      }),
    );

    await target.report(adminReq, { operatorId: 'op-miria', from: '2026-10-01', to: '2026-12-06' });
    expect(commissionFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          operatorId: 'op-miria',
          executedAt: {
            gte: new Date(Date.UTC(2026, 9, 1, 3)),
            lt: new Date(Date.UTC(2026, 11, 7, 3)),
          },
        }),
      }),
    );
  });

  it('recalcula lançamentos PENDING sem fechamento ao atualizar regra do funcionário sem alterar cancelados nem liquidadas', async () => {
    const commissionUpdates: any[] = [];
    const tx = {
      petCommission: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'comm-delivered-pending',
            appointmentId: 'apt-1',
            appointmentServiceId: 'svc-row-1',
            operatorId: 'op-miria',
            stageKey: 'bathing',
            baseAmount: D('80.00'),
            ruleId: 'old-rule',
            ruleVersion: 1,
            ruleKind: 'FIXED',
            ruleValue: D('1.5000'),
            amount: D('1.50'),
            state: 'PENDING',
          },
          {
            id: 'comm-cancelled-apt',
            appointmentId: 'apt-cancelled',
            appointmentServiceId: 'svc-row-2',
            operatorId: 'op-miria',
            stageKey: 'bathing',
            baseAmount: D('80.00'),
            ruleId: 'old-rule',
            ruleVersion: 1,
            ruleKind: 'FIXED',
            ruleValue: D('1.5000'),
            amount: D('1.50'),
            state: 'PENDING',
          },
        ]),
        updateMany: jest.fn().mockImplementation(arg => {
          commissionUpdates.push(arg);
          return { count: 1 };
        }),
      },
      petAppointment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'apt-1',
            status: 'delivered',
            pet: { size: 'small' },
            services: [{ id: 'svc-row-1', serviceId: 'bath', priceSnapshot: D('80.00') }],
          },
          {
            id: 'apt-cancelled',
            status: 'cancelled',
            pet: { size: 'small' },
            services: [{ id: 'svc-row-2', serviceId: 'bath', priceSnapshot: D('80.00') }],
          },
        ]),
      },
      petCommissionRule: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'miria-new-rule',
            stageKey: 'bathing',
            serviceId: 'bath',
            operatorId: 'op-miria',
            scopeKey: 'bathing:bath:op-miria:small',
            kind: 'FIXED',
            value: D('5.0000'),
            version: 2,
          },
        ]),
      },
    } as any;

    const db = { $transaction: (cb: any) => cb(tx) } as any;
    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;

    const result = await target.recalculatePending(
      { user: { role: 'admin', id: 'admin-1' } },
      { operatorId: 'op-miria', period: '2026-12' },
    );

    expect(result).toEqual({
      checkedCount: 2,
      recalculatedCount: 1,
      skippedNoRuleCount: 0,
      updatedIds: ['comm-delivered-pending'],
      truncated: false,
    });
    expect(commissionUpdates).toEqual([
      {
        where: { id: 'comm-delivered-pending', state: { in: ['PENDING', 'AWAITING_PAYMENT'] }, closingId: null },
        data: {
          baseAmount: D('80.00'),
          ruleId: 'miria-new-rule',
          ruleVersion: 2,
          ruleKind: 'FIXED',
          ruleValue: D('5.0000'),
          amount: D('5.00'),
        },
      },
    ]);
  });

  it('só recalcula comissões PENDING quando pedido (recalculatePending) e nunca zera lançamento sem regra', async () => {
    const updates: any[] = [];
    let currentRules: any[] = [
      {
        id: 'rule-v1',
        scopeKey: 'bathing:bath:*:small',
        stageKey: 'bathing',
        serviceId: 'bath',
        operatorId: null,
        kind: 'FIXED',
        value: D('1.5000'),
        version: 1,
        active: true,
      },
    ];
    const pendingRows = [
      {
        id: 'comm-open-1',
        appointmentId: 'apt-open',
        appointmentServiceId: 'as-1',
        operatorId: 'op-miria',
        stageKey: 'bathing',
        baseAmount: D('80.00'),
        ruleId: 'rule-v1',
        ruleVersion: 1,
        ruleKind: 'FIXED',
        ruleValue: D('1.5000'),
        amount: D('1.50'),
        state: 'PENDING',
        closingId: null,
      },
    ];

    const tx = {
      petCommissionRule: {
        findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
          return currentRules.find(r => r.scopeKey === where?.scopeKey) || null;
        }),
        findMany: jest.fn().mockImplementation(async ({ where }: any) => {
          return currentRules.filter(r => r.active && (!where?.stageKey || r.stageKey === where.stageKey));
        }),
        update: jest.fn().mockImplementation(async ({ where, data }: any) => {
          currentRules = currentRules.map(r => (r.id === where.id ? { ...r, ...data } : r));
        }),
        updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
          currentRules = currentRules.map(r =>
            r.stageKey === where.stageKey &&
            r.serviceId === where.serviceId &&
            r.operatorId === where.operatorId &&
            r.active
              ? { ...r, ...data }
              : r,
          );
        }),
        create: jest.fn().mockImplementation(async ({ data }: any) => {
          const created = { id: `rule-v${currentRules.length + 1}`, active: true, ...data };
          currentRules.push(created);
          return created;
        }),
      },
      petCommission: {
        findMany: jest.fn().mockResolvedValue(pendingRows),
        updateMany: jest.fn().mockImplementation(async arg => {
          updates.push(arg);
          const idx = pendingRows.findIndex(p => p.id === arg.where.id);
          if (idx >= 0) pendingRows[idx] = { ...pendingRows[idx], ...arg.data };
          return { count: idx >= 0 ? 1 : 0 };
        }),
      },
      petAppointment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'apt-open',
            status: 'scheduled',
            pet: { size: 'small' },
            services: [{ id: 'as-1', serviceId: 'bath', priceSnapshot: D('80.00') }],
          },
        ]),
      },
    } as any;

    const db = {
      tenantSettings: {
        findUnique: jest.fn().mockResolvedValue({
          paymentMethodsConfig: { stages: [{ key: 'bathing', trackProfessional: true }] },
        }),
      },
      petService: {
        findUnique: jest.fn().mockResolvedValue({ id: 'bath', serviceType: 'INDIVIDUAL' }),
        findMany: jest.fn().mockResolvedValue([{ id: 'bath', name: 'Banho', serviceType: 'INDIVIDUAL' }]),
      },
      operator: { findUnique: jest.fn().mockResolvedValue({ id: 'op-miria' }) },
      petCommissionRule: {
        findUnique: jest.fn().mockImplementation(async ({ where }: any) =>
          currentRules.find(r => r.id === where.id) || null,
        ),
      },
      $transaction: (cb: any) => cb(tx),
    } as any;

    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;
    const adminReq = { user: { role: 'admin', id: 'admin-1' } };

    // 1. Salvar sem pedir recálculo mantém o lançamento na versão da regra usada na execução
    const savedOnly = await target.saveRule(adminReq, {
      stageKey: 'bathing',
      serviceId: 'bath',
      size: 'small',
      kind: 'FIXED',
      value: '6.00',
    });
    expect((savedOnly as any).recalculatedPendingCount).toBe(0);
    expect(updates).toHaveLength(0);

    // 2. Com recalculatePending o pendente vai para R$ 6,00
    const saved = await target.saveRule(adminReq, {
      stageKey: 'bathing',
      serviceId: 'bath',
      size: 'small',
      kind: 'FIXED',
      value: '6.00',
      recalculatePending: true,
    });
    expect((saved as any).recalculatedPendingCount).toBe(1);
    expect(updates[0].data.amount).toEqual(D('6.00'));
    expect(updates[0].where).toEqual({ id: 'comm-open-1', state: { in: ['PENDING', 'AWAITING_PAYMENT'] }, closingId: null });

    // 3. Remover em lote sem regra de fallback não zera o pendente, mesmo pedindo recálculo
    const bulkRemoved = await target.applyRulesToServices(adminReq, {
      stageKey: 'bathing',
      operatorId: null,
      targetServiceIds: [],
      removeServiceIds: ['bath'],
      rules: [],
      recalculatePending: true,
    });
    expect(bulkRemoved.recalculatedPendingCount).toBe(0);
    expect(updates).toHaveLength(1);
    expect(pendingRows[0].amount).toEqual(D('6.00'));
  });

  it('recalcula bônus de serviço extra (service_added) em aberto só quando pedido', async () => {
    const addonUpdates: any[] = [];
    const tx = {
      tenantSettings: { upsert: jest.fn() },
      petCommissionRule: {
        findFirst: jest.fn().mockResolvedValue({ id: 'addon-r1', active: true, version: 1 }),
        update: jest.fn(),
        create: jest.fn().mockImplementation(({ data }) => ({ id: 'addon-r2', ...data })),
      },
      petCommission: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'comm-addon-1',
            appointmentId: 'apt-addon',
            ruleId: 'addon-r1',
            ruleVersion: 1,
            ruleKind: 'FIXED',
            ruleValue: D('5.00'),
            amount: D('5.00'),
          },
        ]),
        updateMany: jest.fn().mockImplementation(arg => {
          addonUpdates.push(arg);
          return { count: 1 };
        }),
      },
      petAppointment: {
        findMany: jest.fn().mockResolvedValue([{ id: 'apt-addon', status: 'checked_in' }]),
      },
    } as any;
    const db = {
      petService: { findUnique: jest.fn().mockResolvedValue({ id: 'svc-1', serviceType: 'INDIVIDUAL' }) },
      tenantSettings: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: (cb: any) => cb(tx),
    } as any;

    const target = new PetshopCommissionsService({} as any, {} as any, {} as any, {} as any);
    (target as any).db = async () => db;
    const savedOnly = await target.saveRule(
      { user: { role: 'admin', id: 'admin-1' } },
      { stageKey: 'service_added', serviceId: 'svc-1', kind: 'FIXED', value: '9.50' },
    );
    expect((savedOnly as any).recalculatedPendingCount).toBe(0);
    expect(addonUpdates).toHaveLength(0);

    const saved = await target.saveRule(
      { user: { role: 'admin', id: 'admin-1' } },
      { stageKey: 'service_added', serviceId: 'svc-1', kind: 'FIXED', value: '9.50', recalculatePending: true },
    );
    expect((saved as any).recalculatedPendingCount).toBe(1);
    expect(addonUpdates[0].data).toEqual(
      expect.objectContaining({ ruleId: 'addon-r2', ruleVersion: 2, ruleKind: 'FIXED', amount: D('9.50') }),
    );
  });

  it('gera comissão para etapa herdada no agendamento quando o catálogo atual do serviço removeu a etapa intermediária', async () => {
    const created: any[] = [];
    const rules = [
      {
        id: 'rule-fin',
        stageKey: 'finishing',
        kind: 'FIXED',
        value: D('0.50'),
        version: 1,
        serviceId: 'svc-bath-clip',
        operatorId: null,
        scopeKey: 'finishing:svc-bath-clip:*',
      },
    ];
    const tx = {
      petCommissionRule: { findMany: jest.fn().mockResolvedValue(rules) },
      petCommission: {
        createMany: jest.fn().mockImplementation(({ data }) => {
          created.push(...data);
        }),
      },
    } as any;

    await service.recordExecution(
      tx,
      {
        id: 'apt-legacy',
        pet: { size: 'small' },
        customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
        services: [
          {
            id: 'as-1',
            serviceId: 'svc-bath-clip',
            priceSnapshot: D('80.00'),
            service: {
              id: 'svc-bath-clip',
              serviceType: 'INDIVIDUAL',
              customStages: ['checked_in', 'bathing', 'grooming', 'ready'],
            },
          },
        ],
      },
      'finishing',
      'op-miria',
      new Date('2026-12-10T15:00:00Z'),
    );

    expect(created).toHaveLength(1);
    expect(created[0]).toEqual(
      expect.objectContaining({
        appointmentServiceId: 'as-1',
        stageKey: 'finishing',
        ruleId: 'rule-fin',
      }),
    );
    expect(created[0].amount.toString()).toBe('0.5');
  });

  it('em agendamento multi-serviço não credita comissão ao serviço irmão quando outro serviço do catálogo reivindica explicitamente a etapa', async () => {
    const created: any[] = [];
    const rules = [
      {
        id: 'rule-groom-bath',
        stageKey: 'grooming',
        kind: 'FIXED',
        value: D('1.00'),
        version: 1,
        serviceId: 'svc-bath',
        operatorId: null,
        scopeKey: 'grooming:svc-bath:*',
      },
      {
        id: 'rule-groom-trim',
        stageKey: 'grooming',
        kind: 'FIXED',
        value: D('2.00'),
        version: 1,
        serviceId: 'svc-trim',
        operatorId: null,
        scopeKey: 'grooming:svc-trim:*',
      },
    ];
    const tx = {
      petCommissionRule: { findMany: jest.fn().mockResolvedValue(rules) },
      petCommission: {
        createMany: jest.fn().mockImplementation(({ data }) => {
          created.push(...data);
        }),
      },
    } as any;

    await service.recordExecution(
      tx,
      {
        id: 'apt-multi',
        pet: { size: 'small' },
        customStages: ['checked_in', 'bathing', 'grooming', 'ready'],
        services: [
          {
            id: 'as-bath',
            serviceId: 'svc-bath',
            priceSnapshot: D('50.00'),
            service: {
              id: 'svc-bath',
              serviceType: 'INDIVIDUAL',
              customStages: ['checked_in', 'bathing', 'ready'],
            },
          },
          {
            id: 'as-trim',
            serviceId: 'svc-trim',
            priceSnapshot: D('40.00'),
            service: {
              id: 'svc-trim',
              serviceType: 'INDIVIDUAL',
              customStages: ['checked_in', 'grooming', 'ready'],
            },
          },
        ],
      },
      'grooming',
      'op-1',
      new Date('2026-12-10T15:00:00Z'),
    );

    expect(created).toHaveLength(1);
    expect(created[0]).toEqual(
      expect.objectContaining({
        appointmentServiceId: 'as-trim',
        stageKey: 'grooming',
        ruleId: 'rule-groom-trim',
      }),
    );
  });
});

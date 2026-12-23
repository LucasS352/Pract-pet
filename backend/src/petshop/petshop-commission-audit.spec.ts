import { Prisma } from '@prisma/client';
import { PetshopCommissionsService } from './petshop-commissions.service';
import { PetshopService } from './petshop.service';
import { PetshopPricingService } from './petshop-pricing.service';
import { PetshopAccessGuard } from './petshop-access.guard';

const D = (n: number) => new Prisma.Decimal(n);
const admin = { user: { role: 'admin', id: 'admin' } };
const stages = ['checked_in', 'bathing', 'ready'];
const rule = { id: 'new', stageKey: 'bathing', scopeKey: 'bathing:*:*', kind: 'FIXED', value: D(8), version: 2, active: true };
const appointment = () => ({ id: 'apt', status: 'checked_in', pet: { size: 'Médio' }, customStages: stages,
  services: [{ id: 'item', serviceId: 'bath', priceSnapshot: D(50), service: { name: 'Banho', customStages: stages } }] });
function commissions(db: any = {}) {
  const service = new PetshopCommissionsService({} as any, { get: () => ({ tenantId: 'test' }) } as any, {} as any, new PetshopPricingService());
  (service as any).db = async () => db;
  return service;
}
function stageFixture(apts: any[]) {
  const tx = { $queryRaw: jest.fn().mockResolvedValue([]),
    petAppointment: { findMany: jest.fn().mockResolvedValue(apts), update: jest.fn().mockResolvedValue({}) },
    petService: { findUnique: jest.fn().mockResolvedValue({ id: 'bath', name: 'Banho', customStages: stages }) } };
  const db = { ...tx, $transaction: jest.fn((cb: any) => cb(tx)) };
  const service: any = Object.create(PetshopService.prototype);
  service.prisma = async () => db;
  service.tenantContext = { get: () => ({ userId: 'admin' }) };
  service.resolveUserDisplayName = async () => 'Admin';
  service.pricing = new PetshopPricingService();
  return { service, tx, db };
}

describe('auditoria de comissões', () => {
  it('NONE zera apenas abertos sem fechamento e ignora cancelados/no_show', async () => {
    const rows = ['PENDING', 'AWAITING_PAYMENT', 'APPROVED', 'PAID', 'REVERSED'].map((state, i) => ({
      id: String(i), appointmentId: 'apt', appointmentServiceId: 'item', operatorId: 'op', stageKey: 'bathing',
      state, closingId: null, baseAmount: D(50), ruleId: 'old', ruleVersion: 1, ruleKind: 'FIXED', ruleValue: D(5), amount: D(5),
    }));
    rows.push({ ...rows[0], id: 'closed', closingId: 'closing' } as any,
      { ...rows[0], id: 'cancelled', appointmentId: 'cancelled' }, { ...rows[0], id: 'no_show', appointmentId: 'no_show' });
    const tx: any = {
      petCommissionRule: { findMany: async () => [{ ...rule, kind: 'NONE', value: D(0) }] },
      petAppointment: { findMany: async () => [appointment(), { ...appointment(), id: 'cancelled', status: 'cancelled' }, { ...appointment(), id: 'no_show', status: 'no_show' }] },
      petCommission: {
        findMany: jest.fn(async ({ where }) => rows.filter(r => where.state.in.includes(r.state) && r.closingId === where.closingId)),
        updateMany: jest.fn(async ({ where, data }) => {
          const row = rows.find(r => r.id === where.id && where.state.in.includes(r.state) && r.closingId === where.closingId);
          if (row) Object.assign(row, data);
          return { count: row ? 1 : 0 };
        }),
      },
    };
    expect((await commissions().recalculatePendingForScopeInTx(tx, {})).recalculatedCount).toBe(2);
    expect(rows.map(r => r.amount.toNumber())).toEqual([0, 0, 5, 5, 5, 5, 5, 5]);
  });
  it('combo com etapa customizada comissiona só o componente correto e conserva resíduo', async () => {
    const target: any = commissions();
    const services = [
      { id: 'parent', isCombo: true, priceSnapshot: D(100) },
      ...['a', 'b', 'c'].map(id => ({ id, serviceId: id, comboParentId: 'parent', commissionWeightSnapshot: D(1),
        service: { customStages: ['checked_in', id === 'b' ? 'custom_spa' : 'bathing', 'ready'] } })),
    ];
    expect([...target.bases(services).values()].map((v: any) => v.toNumber())).toEqual([33.33, 33.33, 33.34]);
    const tx: any = { petCommissionRule: { findMany: async () => [{ ...rule, kind: 'PERCENT', value: D(10) }] }, petCommission: { createMany: jest.fn() } };
    await target.recordExecution(tx, { ...appointment(), services }, 'custom_spa', 'op', new Date());
    expect(tx.petCommission.createMany).toHaveBeenCalledTimes(1);
    expect(tx.petCommission.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ appointmentServiceId: 'b', baseAmount: D(33.33), amount: D(3.33) })], skipDuplicates: true });
  });
  it.each(['PENDING', 'AWAITING_PAYMENT'])('transfere %s com proteção atômica e preserva data', async state => {
    const at = new Date('2026-01-01T12:00:00Z');
    const tx: any = { petCommissionRule: { findMany: async () => [rule] }, petCommission: {
      findUnique: async () => ({ id: 'c', state, closingId: null, executedAt: at }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }), createMany: jest.fn() } };
    await commissions().recordExecution(tx, appointment(), 'bathing', 'new-op', new Date());
    expect(tx.petCommission.updateMany).toHaveBeenCalledWith({
      where: { id: 'c', state: { in: ['PENDING', 'AWAITING_PAYMENT'] }, closingId: null },
      data: expect.objectContaining({ executedAt: at, operatorId: 'new-op', amount: D(8) }),
    });
    tx.petCommission.updateMany.mockResolvedValue({ count: 0 });
    await expect(commissions().recordExecution(tx, appointment(), 'bathing', 'new-op', at)).rejects.toThrow('simultaneamente');
  });
  it.each(['APPROVED', 'PAID', 'REVERSED', 'PENDING'])('preserva %s com fechamento', async state => {
    const tx: any = { petCommissionRule: { findMany: async () => [rule] }, petCommission: {
      findUnique: async () => ({ id: 'c', state, closingId: 'closed' }), updateMany: jest.fn(), createMany: jest.fn() } };
    await commissions().recordExecution(tx, appointment(), 'bathing', 'op', new Date());
    expect(tx.petCommission.updateMany).not.toHaveBeenCalled();
    expect(tx.petCommission.createMany).not.toHaveBeenCalled();
  });
  it.each(['finishing', 'custom_spa'])('recusa atribuição ambígua da etapa herdada %s em multi-serviço e combo', async stageKey => {
    for (const combo of [false, true]) {
      const apt: any = appointment();
      apt.customStages = [...stages, stageKey];
      apt.services.push({ ...apt.services[0], id: 'second', serviceId: 'other' });
      if (combo) {
        apt.services.forEach((s: any) => { s.comboParentId = 'combo'; s.commissionWeightSnapshot = D(1); });
        apt.services.push({ id: 'combo', isCombo: true, priceSnapshot: D(100) });
      }
      const tx: any = { petCommissionRule: { findMany: async () => [{ ...rule, stageKey }] }, petCommission: { createMany: jest.fn() } };
      await expect(commissions().recordExecution(tx, apt, stageKey, 'op', new Date())).rejects.toThrow('sem serviço identificável');
      expect(tx.petCommission.createMany).not.toHaveBeenCalled();
    }
  });
  it.each([['Mini', 'mini'], ['Pequeno', 'small'], ['Médio', 'medium'], ['Grande', 'large'], ['Gigante', 'giant']])('resolve porte %s e precedência completa', (pt, size) => {
    const resolve = (commissions() as any).resolveRule.bind(commissions());
    const rules = [rule,
      { ...rule, id: 'size', scopeKey: `bathing:*:*:${size}` },
      { ...rule, id: 'service', serviceId: 'bath', scopeKey: `bathing:bath:*:${size}` },
      { ...rule, id: 'employee', serviceId: 'bath', operatorId: 'op', scopeKey: `bathing:bath:op:${size}` }];
    expect(resolve(rules, 'bath', 'op', pt).id).toBe('employee');
    expect(resolve(rules, 'bath', 'other', pt).id).toBe('service');
    expect(resolve(rules, 'other', 'other', pt).id).toBe('size');
    expect(resolve([rule], 'other', 'other', pt).id).toBe('new');
  });
  it.each([3000, 3501])('recalcula todos os %s adicionais, inclusive após a sexta página', async count => {
    const rows = Array.from({ length: count }, (_, i) => ({ id: String(i).padStart(5, '0'), appointmentId: 'apt', ruleId: 'old', ruleVersion: 1, ruleKind: 'FIXED', ruleValue: D(1), amount: D(1) }));
    const tx: any = { petAppointment: { findMany: async () => [{ id: 'apt', status: 'scheduled' }] }, petCommission: {
      findMany: jest.fn(async ({ cursor, take }) => rows.slice(cursor ? Number(cursor.id) + 1 : 0, (cursor ? Number(cursor.id) + 1 : 0) + take)),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    } };
    expect(await commissions().recalculateAddonPendingInTx(tx, 'bath', rule)).toBe(count);
    expect(tx.petCommission.updateMany).toHaveBeenCalledTimes(count);
    expect(tx.petCommission.findMany.mock.calls[0][0].where).toMatchObject({ closingId: null, state: { in: ['PENDING', 'AWAITING_PAYMENT'] } });
  });
  it('remover versão inativa de adicional não desliga a regra atual', async () => {
    const tx = { tenantSettings: { upsert: jest.fn() }, petCommissionRule: { update: jest.fn() } };
    const db = { petCommissionRule: { findUnique: async () => ({ id: 'old', active: false, stageKey: 'service_added', serviceId: 'bath' }) }, $transaction: (cb: any) => cb(tx) };
    expect(await commissions(db).deleteRule(admin, 'old', { recalculatePending: true })).toMatchObject({ recalculatedPendingCount: 0 });
    expect(tx.tenantSettings.upsert).not.toHaveBeenCalled();
    expect(tx.petCommissionRule.update).not.toHaveBeenCalled();
  });
  it.each([false, true])('excluir regra usa desativação, mantém FK e recálculo explícito=%s', async recalculatePending => {
    const tx = { petCommissionRule: { update: jest.fn() } };
    const db = { petCommissionRule: { findUnique: async () => ({ ...rule, serviceId: 'bath' }) }, $transaction: (cb: any) => cb(tx) };
    const target = commissions(db);
    const recalc = jest.spyOn(target, 'recalculatePendingForScopeInTx').mockResolvedValue({ checkedCount: 1, recalculatedCount: 0, skippedNoRuleCount: 1, updatedIds: [], truncated: false });
    await target.deleteRule(admin, rule.id, { recalculatePending });
    expect(tx.petCommissionRule.update).toHaveBeenCalledWith({ where: { id: rule.id }, data: { active: false } });
    expect(recalc).toHaveBeenCalledTimes(recalculatePending ? 1 : 0);
  });
});

describe('auditoria de sincronização de etapas', () => {
  it.each(['bathing', 'grooming', 'finishing', 'ready', 'delivered', 'custom_spa'])('protege status %s em lote e por serviço', async status => {
    const apt = { ...appointment(), status, customStages: ['checked_in', 'grooming', 'ready'] };
    const { service, tx } = stageFixture([apt]);
    expect((await service.syncAllPendingServiceStages()).updatedCount).toBe(0);
    expect((await service.syncServiceStagesToScheduledAppointments('bath')).updatedCount).toBe(0);
    expect(tx.petAppointment.update).not.toHaveBeenCalled();
  });
  it.each(['PENDING', 'AWAITING_PAYMENT', 'APPROVED', 'PAID', 'REVERSED'])('execução com comissão %s protege etapa, mesmo com status inicial', async state => {
    const apt = { ...appointment(), customStages: [], commissions: [{ id: 'c', stageKey: 'bathing', state }] };
    const { service, tx } = stageFixture([apt]);
    expect((await service.getPendingStagesSync()).totalPendingCount).toBe(0);
    await service.syncAllPendingServiceStages();
    await service.syncServiceStagesToScheduledAppointments('bath');
    expect(tx.petAppointment.update).not.toHaveBeenCalled();
    for (const [query] of tx.petAppointment.findMany.mock.calls as any) expect(query.include.commissions.where).toBeUndefined();
  });
  it('protege histórico de execução sem comissão e aceita apenas service_added', async () => {
    const apts = ['execution', 'addon', 'empty'].map(id => ({ ...appointment(), id, customStages: [],
      stageHistory: id === 'execution' ? [{ status: 'custom_spa', at: '2026-01-01' }] : [],
      commissions: id === 'addon' ? [{ stageKey: 'service_added' }] : [],
    }));
    const { service, tx, db } = stageFixture(apts);
    expect((await service.getPendingStagesSync()).totalPendingCount).toBe(2);
    expect((await service.syncAllPendingServiceStages()).updatedCount).toBe(2);
    expect(tx.petAppointment.update.mock.calls.map((args: any) => args[0].where.id)).toEqual(['addon', 'empty']);
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 60000, maxWait: 10000 });
  });
  it('normaliza strings/objetos sem label e fallback null; conta multi-serviço uma única vez', async () => {
    const apt: any = appointment();
    apt.services[0].service.customStages = null;
    apt.customStages = new PetshopPricingService().suggestStages('Banho').map(key => ({ key }));
    const { service, tx } = stageFixture([apt]);
    expect((await service.getPendingStagesSync()).totalPendingCount).toBe(0);
    apt.customStages = [];
    apt.services.push({ ...apt.services[0], id: 'second', serviceId: 'second' });
    const pending = await service.getPendingStagesSync();
    expect(pending.totalPendingCount).toBe(1);
    expect(pending.byService.map((s: any) => s.pendingCount)).toEqual([1, 1]);
    await service.syncAllPendingServiceStages();
    expect(tx.petAppointment.update).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])('alterar fallback global só recalcula com flag=%s', async recalculatePending => {
    const { service, tx } = stageFixture([]);
    (tx as any).tenantSettings = { upsert: jest.fn() };
    (tx as any).petCommissionRule = { findFirst: async () => rule, update: jest.fn(), create: jest.fn() };
    service.commissions = { recalculatePendingForScopeInTx: jest.fn() };
    await service.updateTenantStages({ stages: stages.map(key => ({ key, trackProfessional: key === 'bathing' })), commissionRules: [{ stageKey: 'bathing', kind: 'NONE', value: '0' }], recalculatePending }, admin);
    expect(service.commissions.recalculatePendingForScopeInTx).toHaveBeenCalledTimes(recalculatePending ? 1 : 0);
    expect((tx as any).petCommissionRule.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'NONE', value: D(0), scopeKey: 'bathing:*:*' }) });
  });
});

describe('permissões de sincronização', () => {
  it.each(['/petshop/stages/pending-sync', '/petshop/stages/sync-all', '/petshop/services/bath/sync-stages'])('%s permite admin/gerente e recusa operador', async path => {
    for (const [role, operator, allowed] of [['admin', null, true], ['admin', { isManager: true }, true], ['operator', { isManager: true }, false], ['admin', { isManager: false }, false]] as const) {
      const guard = new PetshopAccessGuard({ tenant: { findUnique: async () => ({ status: 'active', modulos: {}, databaseUrl: 'unused' }) } } as any, { sessionOperator: async () => operator } as any);
      const req = { user: { role, tenantId: 't' }, headers: operator ? { 'x-operator-token': 'mock' } : {}, originalUrl: `/api${path}`, method: path.endsWith('pending-sync') ? 'GET' : 'POST' };
      const result = guard.canActivate({ switchToHttp: () => ({ getRequest: () => req }) } as any);
      if (allowed) await expect(result).resolves.toBe(true); else await expect(result).rejects.toThrow('restrito');
    }
  });
});

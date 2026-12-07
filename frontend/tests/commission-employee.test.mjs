import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEmployeeCommissionCsv,
  buildOperatorDirectorySummaries,
  calculateDesiredFinalDelta,
  computeCommissionRowNet,
  filterEmployeeRows,
  summarizeEmployeeServices,
} from '../src/pages/petshop/commission-employee-history.ts';

const baseRows = [
  {
    id: 'c1',
    executedAt: '2026-12-01T14:00:00.000Z',
    stageKey: 'bathing',
    baseAmount: '70.00',
    ruleKind: 'FIXED',
    ruleValue: '1.5000',
    amount: '1.50',
    state: 'PENDING',
    operatorId: 'op-miria',
    closingId: null,
    appointment: {
      id: 'apt-11112222',
      startsAt: '2026-12-01T13:00:00.000Z',
      pet: { name: 'Melissa', size: 'Pequeno' },
      customer: { name: 'Carla' },
    },
    appointmentService: {
      serviceId: 'srv-banho',
      nameSnapshot: 'Banho + tosa na máquina (Porte Pequeno)',
    },
    operator: { id: 'op-miria', name: 'Miriã' },
    adjustments: [{ amount: '3.50', reason: 'Diferença combinada' }],
  },
  {
    id: 'c2',
    executedAt: '2026-12-02T15:00:00.000Z',
    stageKey: 'grooming',
    baseAmount: '120.00',
    ruleKind: 'PERCENT',
    ruleValue: '10.0000',
    amount: '12.00',
    state: 'PAID',
    operatorId: 'op-miria',
    closingId: 'cls-1',
    appointment: {
      id: 'apt-33334444',
      startsAt: '2026-12-02T14:00:00.000Z',
      pet: { name: 'Thor', size: 'Grande' },
      customer: { name: 'Marcos' },
    },
    appointmentService: {
      serviceId: 'srv-tosa',
      nameSnapshot: 'Tosa completa (Porte Grande)',
    },
    operator: { id: 'op-miria', name: 'Miriã' },
    adjustments: [],
  },
  {
    id: 'c3',
    executedAt: '2026-12-03T16:00:00.000Z',
    stageKey: 'bathing',
    baseAmount: '80.00',
    ruleKind: 'FIXED',
    ruleValue: '5.0000',
    amount: '5.00',
    state: 'REVERSED',
    operatorId: 'op-miria',
    closingId: null,
    reversalReason: 'Agendamento cancelado',
    appointment: {
      id: 'apt-55556666',
      startsAt: '2026-12-03T15:00:00.000Z',
      pet: { name: 'Nick', size: 'Médio' },
      customer: { name: 'Ana' },
    },
    appointmentService: {
      serviceId: 'srv-banho',
      nameSnapshot: 'Banho + tosa higiênica',
    },
    operator: { id: 'op-miria', name: 'Miriã' },
    adjustments: [],
  },
];

const adjustments = [
  {
    id: 'adj-1',
    createdAt: '2026-12-01T18:00:00.000Z',
    amount: '3.50',
    reason: 'Diferença combinada',
    state: 'PENDING',
    commission: {
      id: 'c1',
      operatorId: 'op-miria',
      appointment: baseRows[0].appointment,
      operator: { id: 'op-miria', name: 'Miriã' },
      appointmentService: baseRows[0].appointmentService,
    },
  },
];

test('calcula valor líquido por lançamento e diferença exata ao definir valor final desejado', () => {
  const c1Net = computeCommissionRowNet(baseRows[0]);
  assert.deepEqual(c1Net, { baseCommission: 1.5, adjustmentsSum: 3.5, netAmount: 5 });

  assert.equal(calculateDesiredFinalDelta(baseRows[0], 10), 5);
  assert.equal(calculateDesiredFinalDelta(baseRows[0], 2.5), -2.5);
  assert.equal(computeCommissionRowNet(baseRows[2]).netAmount, 0);
});

test('agrega diretório por funcionário preservando colaboradores sem lançamentos e regras próprias', () => {
  const directory = buildOperatorDirectorySummaries({
    operators: [
      { id: 'op-miria', name: 'Miriã', jobTitle: 'Tosadora', active: true },
      { id: 'op-bruno', name: 'Bruno', jobTitle: 'Banhista', active: true },
      { id: 'op-inativo', name: 'Ex-colaborador', active: false },
    ],
    rows: baseRows,
    adjustments,
    rules: [
      {
        id: 'r1',
        stageKey: 'bathing',
        serviceId: 'srv-banho',
        operatorId: 'op-miria',
        size: 'small',
        kind: 'FIXED',
        value: '5.00',
        version: 1,
      },
      {
        id: 'r2',
        stageKey: 'bathing',
        serviceId: null,
        operatorId: null,
        size: 'all',
        kind: 'FIXED',
        value: '1.50',
        version: 1,
      },
    ],
  });

  assert.equal(directory.length, 3);
  assert.equal(directory[0].id, 'op-miria');
  assert.equal(directory[0].proceduresCount, 3);
  assert.equal(directory[0].recalculablePendingCount, 1);
  assert.equal(directory[0].pendingNet, 5);
  assert.equal(directory[0].paidNet, 12);
  assert.equal(directory[0].adjustmentsNet, 3.5);
  assert.equal(directory[0].generatedNet, 17);
  assert.equal(directory[0].specificRulesCount, 1);
  assert.equal(directory[1].id, 'op-bruno');
  assert.equal(directory[1].generatedNet, 0);
  assert.equal(directory[2].active, false);
});

test('filtra histórico por pet, tutor, estado e resumo por serviço e exporta CSV protegido contra injeção', () => {
  const byPet = filterEmployeeRows(baseRows, { searchTerm: 'melissa' });
  assert.deepEqual(
    byPet.map(r => r.id),
    ['c1'],
  );

  const byState = filterEmployeeRows(baseRows, { stateFilter: 'PAID' });
  assert.deepEqual(
    byState.map(r => r.id),
    ['c2'],
  );

  const servicesSummary = summarizeEmployeeServices(baseRows);
  assert.deepEqual(
    servicesSummary.map(s => [s.serviceId, s.procedures, s.netAmount]),
    [
      ['srv-tosa', 1, 12],
      ['srv-banho', 2, 5],
    ],
  );

  const csv = buildEmployeeCommissionCsv({
    operatorName: 'Miriã',
    rows: baseRows,
    adjustments: [
      {
        ...adjustments[0],
        reason: '=CMD()',
      },
    ],
    stages: [
      { key: 'bathing', label: 'Banho' },
      { key: 'grooming', label: 'Tosa' },
    ],
    stateLabels: { PENDING: 'Pendente', PAID: 'Pago', REVERSED: 'Estornado' },
  });
  assert.match(csv, /"5\.00"/);
  assert.match(csv, /"'=CMD\(\)"/);
});

test('pago e depois estornado soma zero no resumo do funcionário (mesmo critério do backend)', () => {
  const operator = { id: 'op-x', name: 'Sara' };
  const rows = [
    {
      id: 'paid-rev',
      executedAt: '2026-11-03T14:00:00.000Z',
      stageKey: 'bathing',
      baseAmount: '100.00',
      ruleKind: 'PERCENT',
      ruleValue: '10',
      amount: '10.00',
      state: 'REVERSED',
      paidAt: '2026-12-01T12:00:00.000Z',
      operatorId: 'op-x',
      operator,
      appointment: { id: 'a1', startsAt: '2026-11-03T14:00:00.000Z', pet: { name: 'Lua' } },
      appointmentService: { serviceId: 'bath', nameSnapshot: 'Banho' },
      adjustments: [{ amount: '-10.00', reason: 'Estorno', state: 'PENDING' }],
    },
  ];
  const adjustments = [
    {
      id: 'adj-1',
      createdAt: '2026-12-02T12:00:00.000Z',
      amount: '-10.00',
      reason: 'Estorno',
      state: 'PENDING',
      commission: { operatorId: 'op-x', operator, appointment: { id: 'a1', pet: { name: 'Lua' } }, appointmentService: { nameSnapshot: 'Banho' } },
    },
  ];
  const [summary] = buildOperatorDirectorySummaries({ operators: [{ id: 'op-x', name: 'Sara' }], rows, adjustments, rules: [] });
  assert.equal(summary.generatedNet, 0);
  assert.equal(summary.paidNet, 10);
  assert.equal(summary.pendingNet, -10);
  assert.equal(computeCommissionRowNet(rows[0]).netAmount, 0);
  assert.equal(summarizeEmployeeServices(rows)[0].netAmount, 0);
});

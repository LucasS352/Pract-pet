import assert from 'node:assert/strict';
import test from 'node:test';
import {
  amountToCharge,
  filterAgendaAppointments,
  summarizeAgendaFilters,
} from '../src/pages/petshop/agenda-filters.ts';

function makeAppointment(overrides = {}) {
  return {
    id: 'apt-1',
    startsAt: '2026-12-02T11:00:00.000Z',
    endsAt: '2026-12-02T12:00:00.000Z',
    status: 'scheduled',
    isPaid: false,
    paidAmount: null,
    paidAt: null,
    pet: { id: 'pet-1', name: 'Nick', species: 'dog', size: 'Pequeno', sex: 'male' },
    customer: { id: 'cust-1', name: 'Carla' },
    professional: { id: 'prof-1', name: 'Sara' },
    services: [
      {
        id: 'svc-row-1',
        serviceId: 'srv-1',
        nameSnapshot: 'Banho + tosa higiênica',
        priceSnapshot: 80,
        durationMinutes: 60,
        coverageStatus: 'none',
        coveredAmount: 0,
      },
    ],
    transport: { enabled: false, mode: 'round_trip', fee: 0, coveredByPackage: false },
    stageHistory: [],
    ...overrides,
  };
}

const sampleDataset = [
  // 1. Avulso não pago (pendente R$ 80)
  makeAppointment({ id: 'avulso-pendente' }),
  // 2. Avulso já pago no caixa
  makeAppointment({
    id: 'avulso-pago',
    status: 'delivered',
    isPaid: true,
    paidAmount: 120,
    paidAt: '2026-12-01T13:03:00.000Z',
    pet: { id: 'pet-2', name: 'Sabina', species: 'dog', size: 'Médio' },
    services: [
      {
        id: 'svc-row-2',
        serviceId: 'srv-1',
        nameSnapshot: 'Banho',
        priceSnapshot: 120,
        durationMinutes: 60,
        coverageStatus: 'none',
        coveredAmount: 0,
      },
    ],
  }),
  // 3. Pacote já pago (sem saldo avulso)
  makeAppointment({
    id: 'pacote-pago',
    status: 'delivered',
    isPaid: true,
    pet: { id: 'pet-3', name: 'Lily', species: 'dog', size: 'Grande' },
    services: [
      {
        id: 'svc-row-3',
        serviceId: 'srv-1',
        nameSnapshot: 'Banho + tosa higiênica',
        priceSnapshot: 65,
        durationMinutes: 60,
        coverageStatus: 'consumed',
        coveredAmount: 65,
        customerPackageId: 'pkg-1',
        customerPackage: {
          id: 'pkg-1',
          planNameSnapshot: 'Pacote mensal',
          expiresAt: '2026-12-30T00:00:00.000Z',
          status: 'active',
          paymentStatus: 'paid',
        },
      },
    ],
    transport: { enabled: true, mode: 'round_trip', fee: 0, coveredByPackage: true },
  }),
  // 4. Pacote com pagamento ainda pendente no caixa
  makeAppointment({
    id: 'pacote-pendente',
    status: 'scheduled',
    isPaid: false,
    pet: { id: 'pet-4', name: 'Suzy', species: 'dog', size: 'Pequeno' },
    services: [
      {
        id: 'svc-row-4',
        serviceId: 'srv-1',
        nameSnapshot: 'Banho + tosa higiênica',
        priceSnapshot: 65,
        durationMinutes: 60,
        coverageStatus: 'reserved',
        coveredAmount: 65,
        customerPackageId: 'pkg-2',
        customerPackage: {
          id: 'pkg-2',
          planNameSnapshot: 'Pacote quinzenal',
          expiresAt: '2026-12-30T00:00:00.000Z',
          status: 'active',
          paymentStatus: 'pending',
        },
      },
    ],
    transport: { enabled: true, mode: 'round_trip', fee: 0, coveredByPackage: true },
  }),
  // 5. Sessão de pacote pago com taxa extra / Táxi Dog avulso pendente (R$ 25)
  makeAppointment({
    id: 'pacote-com-extra-avulso',
    status: 'ready',
    isPaid: false,
    pet: { id: 'pet-5', name: 'Thor', species: 'dog', size: 'Grande' },
    services: [
      {
        id: 'svc-row-5',
        serviceId: 'srv-1',
        nameSnapshot: 'Banho',
        priceSnapshot: 60,
        durationMinutes: 60,
        coverageStatus: 'reserved',
        coveredAmount: 60,
        customerPackageId: 'pkg-1',
        customerPackage: {
          id: 'pkg-1',
          planNameSnapshot: 'Pacote mensal',
          expiresAt: '2026-12-30T00:00:00.000Z',
          status: 'active',
          paymentStatus: 'paid',
        },
      },
      {
        id: 'svc-row-5b',
        serviceId: 'srv-hid',
        nameSnapshot: 'Hidratação',
        priceSnapshot: 25,
        durationMinutes: 20,
        coverageStatus: 'none',
        coveredAmount: 0,
      },
    ],
  }),
  // 6. Cancelado não pago (não deve contaminar filtros de pendentes nem pagos)
  makeAppointment({
    id: 'cancelado',
    status: 'cancelled',
    isPaid: false,
    pet: { id: 'pet-6', name: 'Rex', species: 'dog', size: 'Mini' },
  }),
];

test('oculta cancelados por padrão e exibe apenas quando o filtro Cancelado está ativo', () => {
  const defaultView = filterAgendaAppointments(sampleDataset, {});
  assert.equal(
    defaultView.some(a => a.status === 'cancelled'),
    false,
  );
  assert.equal(summarizeAgendaFilters(sampleDataset, {}).allCount, 5);

  const cancelledOnly = filterAgendaAppointments(sampleDataset, {
    selectedStatus: 'cancelled',
    hideCompleted: true,
  });
  assert.deepEqual(
    cancelledOnly.map(a => a.id),
    ['cancelado'],
  );
});

test('separa corretamente Somente Pacotes vs Somente Avulsos', () => {
  const packagesOnly = filterAgendaAppointments(sampleDataset, { selectedType: 'package' });
  assert.deepEqual(
    packagesOnly.map(a => a.id),
    ['pacote-pago', 'pacote-pendente', 'pacote-com-extra-avulso'],
  );

  const standaloneOnly = filterAgendaAppointments(sampleDataset, { selectedType: 'standalone' });
  assert.deepEqual(
    standaloneOnly.map(a => a.id),
    ['avulso-pendente', 'avulso-pago'],
  );
});

test('filtra Pagos, Avulsos pendentes, Pacote pendente e Todos pendentes sem incluir cancelados', () => {
  const paid = filterAgendaAppointments(sampleDataset, { selectedPayment: 'paid' });
  assert.deepEqual(paid.map(a => a.id), ['avulso-pago', 'pacote-pago']);

  const pendingStandalone = filterAgendaAppointments(sampleDataset, {
    selectedPayment: 'pending_standalone',
  });
  assert.deepEqual(
    pendingStandalone.map(a => a.id),
    ['avulso-pendente', 'pacote-com-extra-avulso'],
  );

  const pendingPureStandalone = filterAgendaAppointments(sampleDataset, {
    selectedType: 'standalone',
    selectedPayment: 'pending_standalone',
  });
  assert.deepEqual(pendingPureStandalone.map(a => a.id), ['avulso-pendente']);

  const pendingPkg = filterAgendaAppointments(sampleDataset, {
    selectedPayment: 'pending_package',
  });
  assert.deepEqual(pendingPkg.map(a => a.id), ['pacote-pendente']);

  const pendingAny = filterAgendaAppointments(sampleDataset, {
    selectedPayment: 'pending_any',
  });
  assert.deepEqual(
    pendingAny.map(a => a.id),
    ['avulso-pendente', 'pacote-pendente', 'pacote-com-extra-avulso'],
  );
});

test('suporta pagamento parcial anterior seguido de serviço adicional após o pagamento', () => {
  const withPostExtra = makeAppointment({
    id: 'pago-com-extra-depois',
    isPaid: true,
    paidAmount: 100,
    paidAt: '2026-12-01T10:00:00.000Z',
    services: [
      {
        id: 's1',
        serviceId: 'srv-1',
        nameSnapshot: 'Banho',
        priceSnapshot: 100,
        durationMinutes: 60,
        coverageStatus: 'none',
        coveredAmount: 0,
      },
      {
        id: 's2',
        serviceId: 'srv-2',
        nameSnapshot: 'Corte de unhas',
        priceSnapshot: 20,
        durationMinutes: 15,
        coverageStatus: 'none',
        coveredAmount: 0,
      },
    ],
    stageHistory: [
      {
        kind: 'service_added',
        status: 'scheduled',
        appointmentServiceId: 's2',
        at: '2026-12-01T11:00:00.000Z',
      },
    ],
  });

  assert.equal(amountToCharge(withPostExtra), 20);
  assert.equal(
    filterAgendaAppointments([withPostExtra], { selectedPayment: 'pending_standalone' }).length,
    1,
  );
  assert.equal(filterAgendaAppointments([withPostExtra], { selectedPayment: 'paid' }).length, 0);
});

test('filtra Táxi Dog e Porte e calcula resumo com concluídos pendentes ocultos', () => {
  const withTaxi = filterAgendaAppointments(sampleDataset, { selectedTaxi: 'with_taxi' });
  assert.deepEqual(withTaxi.map(a => a.id), ['pacote-pago', 'pacote-pendente']);

  const largeSize = filterAgendaAppointments(sampleDataset, { selectedSize: 'large' });
  assert.deepEqual(largeSize.map(a => a.id), ['pacote-pago', 'pacote-com-extra-avulso']);

  const deliveredUnpaid = makeAppointment({
    id: 'concluido-nao-pago',
    status: 'delivered',
    isPaid: false,
  });
  const summary = summarizeAgendaFilters([...sampleDataset, deliveredUnpaid], {
    hideCompleted: true,
    selectedPayment: 'pending_standalone',
  });
  assert.equal(summary.hiddenDeliveredPendingCount, 1);
  assert.equal(summary.pendingStandaloneCount, 2);
  assert.equal(summary.pendingStandaloneTotal, 105);
  assert.equal(summary.filteredPendingStandaloneTotal, 105);
});

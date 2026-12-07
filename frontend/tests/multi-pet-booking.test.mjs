import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectProfessionalConflicts,
  pickFirstAvailablePackageForService,
  reconcileMultiPetPackageSelections,
  resolveMultiPetTransport,
  staggerConflictingDraftStartsAt,
  summarizeMultiPetBooking,
} from '../src/pages/petshop/multi-pet-booking.ts';

const pets = [
  { id: 'pet-1', customerId: 'c1', name: 'Lala', species: 'dog', size: 'small', customer: { id: 'c1', name: 'Rafaela', phone: '11999990000' } },
  { id: 'pet-2', customerId: 'c1', name: 'Lilica', species: 'dog', size: 'large', customer: { id: 'c1', name: 'Rafaela', phone: '11999990000' } },
];

const services = [
  { id: 'svc-bath', name: 'Banho + tosa higiênica', serviceType: 'INDIVIDUAL', category: 'bath', targetSpecies: 'dog', durationMinutes: 60, price: 50, color: '#0d6e5a', active: true },
  { id: 'svc-nail', name: 'Corte de unha', serviceType: 'INDIVIDUAL', category: 'grooming', targetSpecies: 'dog', durationMinutes: 30, price: 15, color: '#0d6e5a', active: true },
];

const resolveService = (svc, pet) => ({
  price: svc.id === 'svc-bath' && pet?.size === 'large' ? 80 : Number(svc.price),
  duration: Number(svc.durationMinutes),
});

test('single_fee Taxi Dog mode charges once on chosen pet and zeroes second pet while keeping it enabled in Taxi Dog list', () => {
  const drafts = [
    { petId: 'pet-1', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: true, taxiFee: '40' },
    { petId: 'pet-2', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: true, taxiFee: '0' },
  ];

  const summary = summarizeMultiPetBooking(
    drafts,
    pets,
    services,
    {},
    {
      enabled: true,
      mode: 'both',
      singleFee: '40',
      splitMode: 'single_fee',
      chargePetId: 'pet-1',
      street: 'Rua A, 100',
      neighborhood: 'Centro',
      reference: '',
      notes: '',
    },
    resolveService,
  );

  assert.equal(summary.items[0].servicesSubtotal, 50);
  assert.equal(summary.items[0].taxi.fee, 40);
  assert.equal(summary.items[0].taxi.enabled, true);
  assert.equal(summary.items[0].taxi.statusKind, 'charged');
  assert.equal(summary.items[0].total, 90);

  assert.equal(summary.items[1].servicesSubtotal, 80);
  assert.equal(summary.items[1].taxi.fee, 0);
  assert.equal(summary.items[1].taxi.enabled, true);
  assert.equal(summary.items[1].taxi.coveredByPackage, false);
  assert.equal(summary.items[1].taxi.statusKind, 'shared_zero');
  assert.equal(summary.items[1].taxi.payerPetName, 'Lala');
  assert.equal(summary.items[1].total, 80);

  assert.equal(summary.totalTaxiFee, 40);
  assert.equal(summary.grandTotal, 170);
  assert.equal(summary.includedTaxiCount, 2);
  assert.equal(summary.chargedTaxiCount, 1);
});

test('per_pet Taxi Dog mode allows charging both pets or explicitly leaving one pet at 0,00', () => {
  const drafts = [
    { petId: 'pet-1', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: true, taxiFee: '30,50' },
    { petId: 'pet-2', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: true, taxiFee: '0' },
  ];

  const { results } = resolveMultiPetTransport(drafts, pets, {}, {
    enabled: true,
    mode: 'pickup',
    singleFee: '40',
    splitMode: 'per_pet',
    chargePetId: 'pet-1',
    street: 'Rua B, 200',
    neighborhood: 'Vila Nova',
    reference: '',
    notes: '',
  });

  assert.equal(results[0].fee, 30.5);
  assert.equal(results[0].statusKind, 'charged');
  assert.equal(results[1].enabled, true);
  assert.equal(results[1].fee, 0);
  assert.equal(results[1].statusKind, 'individual_zero');
});

test('single_fee falls back to second pet when first pet is excluded from Taxi Dog or covered by package', () => {
  const drafts = [
    { petId: 'pet-1', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: false, taxiFee: '40' },
    { petId: 'pet-2', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: true, taxiFee: '0' },
  ];

  const { results, singlePayerPetId } = resolveMultiPetTransport(drafts, pets, {}, {
    enabled: true,
    mode: 'both',
    singleFee: '35',
    splitMode: 'single_fee',
    chargePetId: 'pet-1',
    street: 'Rua C, 50',
    neighborhood: 'Centro',
    reference: '',
    notes: '',
  });

  assert.equal(singlePayerPetId, 'pet-2');
  assert.equal(results[0].enabled, false);
  assert.equal(results[0].statusKind, 'excluded');
  assert.equal(results[1].enabled, true);
  assert.equal(results[1].fee, 35);
  assert.equal(results[1].statusKind, 'charged');
});

test('shared package quota reconciler prevents double-reserving the last session across pets', () => {
  const sharedPkg = {
    id: 'pkg-shared-1',
    customerId: 'c1',
    isShared: true,
    planNameSnapshot: 'Pacote Família',
    status: 'active',
    paymentStatus: 'paid',
    expiresAt: '2027-01-01T00:00:00Z',
    items: [{ id: 'pi-1', serviceId: 'svc-bath', availableQuantity: 1, totalQuantity: 4 }],
  };
  const packagesByPet = { 'pet-1': [sharedPkg], 'pet-2': [sharedPkg] };

  const drafts = [
    { petId: 'pet-1', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: { 'svc-bath': 'pkg-shared-1' }, notes: '', taxiIncluded: true, taxiFee: '40' },
    { petId: 'pet-2', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: '', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: { 'svc-bath': 'pkg-shared-1' }, notes: '', taxiIncluded: true, taxiFee: '0' },
  ];

  const reconciled = reconcileMultiPetPackageSelections(drafts, packagesByPet);
  assert.equal(reconciled[0].packageSelections['svc-bath'], 'pkg-shared-1');
  assert.equal(reconciled[1].packageSelections['svc-bath'], undefined);
  assert.equal(pickFirstAvailablePackageForService(reconciled, packagesByPet, 'pet-2', 'svc-bath'), '');
});

test('detects overlapping same-professional slots and staggers subsequent pets automatically', () => {
  const drafts = [
    { petId: 'pet-1', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: 'op-1', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: true, taxiFee: '40' },
    { petId: 'pet-2', startsAt: '2026-12-07T09:00', startsAtCustomized: false, professionalId: 'op-1', professionalCustomized: false, serviceIds: ['svc-bath'], packageSelections: {}, notes: '', taxiIncluded: true, taxiFee: '0' },
  ];

  const conflicts = detectProfessionalConflicts(drafts, pets, services, svc => resolveService(svc).duration);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].petNames, ['Lala', 'Lilica']);

  const staggered = staggerConflictingDraftStartsAt(drafts, pets, services, svc => resolveService(svc).duration);
  assert.equal(staggered[0].startsAt, '2026-12-07T09:00');
  assert.equal(staggered[1].startsAt, '2026-12-07T10:00');
  assert.equal(detectProfessionalConflicts(staggered, pets, services, svc => resolveService(svc).duration).length, 0);
});

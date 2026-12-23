const test = require('node:test');
const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const { PetshopPackagesService } = require('../dist/petshop/petshop-packages.service');
const { PetshopService } = require('../dist/petshop/petshop.service');
const { PetshopPricingService } = require('../dist/petshop/petshop-pricing.service');

const url = process.env.PRACTPET_AGENDA_QA_URL || '';
const parsed = new URL(url || 'https://invalid');
if (parsed.protocol !== 'mysql:' || parsed.hostname !== '127.0.0.1' || parsed.port !== '3311' || parsed.pathname !== '/practpet_audit') {
  throw new Error('Use somente a base descartável practpet_audit em 127.0.0.1:3311.');
}

test('Táxi Dog avulso após reserva de banho em pacote: cobra só a corrida uma vez', async () => {
  const db = new PrismaClient({ datasources: { db: { url } } });
  const manager = { getTenantClient: async () => db };
  const context = { get: () => ({ tenantId: 'audit-a', databaseUrl: url }) };
  const packages = new PetshopPackagesService(manager, context);
  const petshop = new PetshopService(manager, context, {}, packages, { enqueueAppointmentEvent: async () => {} }, new PetshopPricingService(), {}, {});
  try {
    const customer = await db.customer.create({ data: { name: '[AUDIT_TEST] Tutor Táxi', phone: String(Date.now()), address: 'Rua Teste, 1 - Centro' } });
    const pet = await db.pet.create({ data: { customerId: customer.id, name: '[AUDIT_TEST] Lua', species: 'dog', size: 'small' } });
    const service = await db.petService.create({ data: { name: '[AUDIT_TEST] Banho', price: 50 } });
    const plan = await db.petPackagePlan.create({ data: { name: '[AUDIT_TEST] 3 banhos', basePrice: 150, items: { create: { serviceId: service.id, quantity: 3 } } } });
    const startsAt = new Date(Date.now() + 86400000).toISOString();
    const contract = await packages.createContract({ customerId: customer.id, petId: pet.id, packagePlanId: plan.id,
      scheduledSessions: [{ startsAt }] });
    const appointment = await db.petAppointment.findFirst({ where: { petId: pet.id }, include: { services: true } });
    assert(appointment);
    assert.equal(appointment.services[0].coverageStatus, 'reserved');
    assert.equal(appointment.checkInNotes, null);
    const transport = { enabled: true, mode: 'round_trip', fee: 25, coveredByPackage: false,
      street: 'Rua Teste, 1', neighborhood: 'Centro', address: 'Rua Teste, 1 - Centro' };
    const updated = await petshop.updateAppointment(appointment.id, { transport });
    assert.equal(updated.transport.fee, 25);
    assert.equal(updated.transport.coveredByPackage, false);
    const first = await petshop.ensureComandaForAppointment(db, appointment.id);
    assert(first);
    assert.equal(Number(first.total), 25);
    const second = await petshop.ensureComandaForAppointment(db, appointment.id);
    assert.equal(second.id, first.id);
    assert.equal(Number(second.total), 25);
    assert.equal(second.items.filter(item => item.status === 'active').length, 1);
    assert.equal(second.items.find(item => item.status === 'active').productId, 'petshop-taxi-dog-fee');
    await assert.rejects(petshop.updateAppointment(appointment.id, { transport: { ...transport, coveredByPackage: true, fee: 0 } }));
    assert.equal((await db.petAppointment.findUnique({ where: { id: appointment.id } })).checkInNotes.includes('"fee":25'), true);
    const changed = await petshop.updateAppointment(appointment.id, { transport: { ...transport, fee: 30 } });
    assert.equal(changed.transport.fee, 30);
    const refreshed = await petshop.ensureComandaForAppointment(db, appointment.id);
    assert.equal(Number(refreshed.total), 30);
    assert.equal(refreshed.items.filter(item => item.status === 'active').length, 1);
    assert.equal((await db.customerPetPackageItem.findFirst({ where: { customerPackageId: contract.id } })).reservedQuantity, 1);

    const standalone = await petshop.createAppointment({ petId: pet.id, serviceIds: [service.id], startsAt: new Date(Date.now() + 2 * 86400000).toISOString() });
    assert.equal(standalone.transport, null);
    await petshop.updateAppointment(standalone.id, { transport });
    const standaloneComanda = await petshop.ensureComandaForAppointment(db, standalone.id);
    assert.equal(Number(standaloneComanda.total), 75);
    assert.equal(standaloneComanda.items.filter(item => item.status === 'active').length, 2);
  } finally { await db.$disconnect(); }
});

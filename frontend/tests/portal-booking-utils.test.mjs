import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToDateKey,
  findBlockedDateReason,
  getLocalDateKey,
  getPortalAuthStorageKey,
  isDateClosedBySchedule,
  resolvePostBookingFeedback,
} from '../src/pages/petshop/portal-booking-utils.ts';

test('findBlockedDateReason flags vacation ranges like 01 to 09 and clears day 10', () => {
  const blockedDates = [
    { id: 'vac-jan', startDate: '2027-01-01', endDate: '2027-01-09', reason: 'Férias da equipe' },
  ];

  assert.equal(findBlockedDateReason('2027-01-01', blockedDates), 'Férias da equipe');
  assert.equal(findBlockedDateReason('2027-01-05', blockedDates), 'Férias da equipe');
  assert.equal(findBlockedDateReason('2027-01-09', blockedDates), 'Férias da equipe');
  assert.equal(findBlockedDateReason('2027-01-10', blockedDates), null);
});

test('isDateClosedBySchedule respects weekday hours and blockedDates', () => {
  const hours = {
    '0': { enabled: false, start: '09:00', end: '13:00' }, // Domingo fechado
    '1': { enabled: true, start: '08:00', end: '18:00' },
  };
  const blockedDates = [{ startDate: '2027-01-11', endDate: '2027-01-11', reason: 'Manutenção' }];

  // 2027-01-10 é Domingo
  assert.equal(isDateClosedBySchedule('2027-01-10', hours, blockedDates), true);
  // 2027-01-11 é Segunda bloqueada
  assert.equal(isDateClosedBySchedule('2027-01-11', hours, blockedDates), true);
  // 2027-01-18 é Segunda livre
  assert.equal(isDateClosedBySchedule('2027-01-18', hours, blockedDates), false);
});

test('getLocalDateKey and addDaysToDateKey handle month boundaries safely', () => {
  assert.equal(getLocalDateKey(new Date(2026, 11, 31, 23, 30)), '2026-12-31');
  assert.equal(addDaysToDateKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToDateKey('2026-12-31', 10), '2027-01-10');
});

test('portal auth storage key isolates sessions per shopId', () => {
  assert.equal(getPortalAuthStorageKey('pet-chic'), 'practpet_portal_token_pet-chic');
  assert.notEqual(getPortalAuthStorageKey('shop-a'), getPortalAuthStorageKey('shop-b'));
});

test('resolvePostBookingFeedback differentiates autoConfirm from pending confirmation', () => {
  assert.match(resolvePostBookingFeedback(true).title, /Confirmado/i);
  assert.match(resolvePostBookingFeedback(false).title, /Solicitação Enviada/i);
});

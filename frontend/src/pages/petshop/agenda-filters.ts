import type { Appointment } from './types';

export type AgendaTypeFilter = 'all' | 'package' | 'standalone';
export type AgendaPaymentFilter =
  | 'all'
  | 'pending_any'
  | 'pending_standalone'
  | 'pending_package'
  | 'paid';
export type AgendaTaxiFilter = 'all' | 'with_taxi' | 'without_taxi';

export type AgendaFilterCriteria = {
  searchTerm?: string;
  selectedProfessional?: string;
  selectedService?: string;
  selectedStatus?: string;
  selectedType?: AgendaTypeFilter;
  selectedPayment?: AgendaPaymentFilter;
  selectedTaxi?: AgendaTaxiFilter;
  selectedSex?: string;
  selectedSize?: string;
  hideCompleted?: boolean;
};

export function payableServiceAmount(
  appointment: Appointment,
  service: Appointment['services'][number],
): number {
  if (
    service.comboParentId ||
    ['reserved', 'consumed'].includes(service.coverageStatus || '') ||
    service.chargedSaleId
  ) {
    return 0;
  }
  const amount = Math.max(
    0,
    Number(service.priceSnapshot || 0) - Number(service.coveredAmount || 0),
  );
  if (amount <= 0) return 0;
  if (appointment.paidAmount == null) return amount;
  const paidAt = appointment.paidAt ? new Date(appointment.paidAt).getTime() : 0;
  return appointment.stageHistory?.some(
    entry =>
      entry.kind === 'service_added' &&
      entry.appointmentServiceId === service.id &&
      new Date(entry.at).getTime() > paidAt,
  )
    ? amount
    : 0;
}

export function payableTaxiAmount(appointment: Appointment): number {
  const taxiAddedAfterPayment = appointment.stageHistory?.some(
    entry =>
      entry.kind === 'taxi_added' &&
      new Date(entry.at).getTime() >
        (appointment.paidAt ? new Date(appointment.paidAt).getTime() : 0),
  );
  return (appointment.paidAmount == null || taxiAddedAfterPayment) &&
    appointment.transport?.enabled &&
    !appointment.transport.coveredByPackage
    ? Math.max(0, Number(appointment.transport.fee || 0))
    : 0;
}

export function amountToCharge(appointment: Appointment): number {
  const services = (appointment.services || []).reduce(
    (sum, service) => sum + payableServiceAmount(appointment, service),
    0,
  );
  return Math.round((services + payableTaxiAmount(appointment)) * 100) / 100;
}

export function getPendingPackageContract(
  appointment: Appointment,
): { id: string; planNameSnapshot: string } | null {
  const match = (appointment.services || []).find(
    service =>
      (service.coverageStatus === 'reserved' || service.coverageStatus === 'consumed') &&
      service.customerPackage?.paymentStatus === 'pending',
  );
  return match?.customerPackage
    ? {
        id: match.customerPackage.id,
        planNameSnapshot: match.customerPackage.planNameSnapshot,
      }
    : null;
}

export function isPackageCoveredAppointment(appointment: Appointment): boolean {
  return Boolean(
    appointment.services?.some(
      service =>
        service.coverageStatus === 'reserved' || service.coverageStatus === 'consumed',
    ),
  );
}

export function isPendingStandalonePayment(appointment: Appointment): boolean {
  if (['cancelled', 'no_show'].includes(appointment.status)) return false;
  return amountToCharge(appointment) > 0;
}

export function isPendingPackageAppointment(appointment: Appointment): boolean {
  if (['cancelled', 'no_show'].includes(appointment.status)) return false;
  return getPendingPackageContract(appointment) !== null;
}

export function isPaidAppointment(appointment: Appointment): boolean {
  if (['cancelled', 'no_show'].includes(appointment.status)) return false;
  return Boolean(appointment.isPaid) && amountToCharge(appointment) <= 0;
}

export function isExtraServiceEntry(
  appointment: Appointment,
  service: Appointment['services'][number],
): boolean {
  return Boolean(
    appointment.stageHistory?.some(
      entry => entry.kind === 'service_added' && entry.appointmentServiceId === service.id,
    ),
  );
}

export function canChargeExtraEarly(appointment: Appointment): boolean {
  if (['cancelled', 'no_show'].includes(appointment.status)) return false;
  if (amountToCharge(appointment) <= 0) return false;
  return (appointment.services || []).every(service => {
    if (service.comboParentId) return true;
    if (service.coverageStatus === 'reserved' || service.coverageStatus === 'consumed') {
      return true;
    }
    if (Number(service.coveredAmount || 0) >= Number(service.priceSnapshot || 0) - 0.009) {
      return true;
    }
    if (service.chargedSaleId) return true;
    if (appointment.paidAmount != null && !isExtraServiceEntry(appointment, service)) {
      return true;
    }
    return isExtraServiceEntry(appointment, service);
  });
}

export function resolveDirectChargeFlags(appointment: Appointment): {
  canCharge: boolean;
  prepay: boolean;
  addonOnly: boolean;
} {
  const pending = amountToCharge(appointment);
  if (pending <= 0 || ['cancelled', 'no_show'].includes(appointment.status)) {
    return { canCharge: false, prepay: false, addonOnly: false };
  }
  const canEarly = canChargeExtraEarly(appointment);
  const canCharge =
    ['ready', 'delivered', 'requested', 'scheduled'].includes(appointment.status) || canEarly;
  return {
    canCharge,
    prepay: !canEarly && ['requested', 'scheduled'].includes(appointment.status),
    addonOnly: canEarly && !['ready', 'delivered'].includes(appointment.status),
  };
}

export function normalizeSizeKey(rawSize?: string | null): string {
  if (!rawSize) return 'small';
  const s = rawSize.toLowerCase().trim();
  if (s.includes('mini')) return 'mini';
  if (s.includes('pequeno') || s === 'small' || s === 'p') return 'small';
  if (s.includes('médio') || s.includes('medio') || s === 'medium' || s === 'm') {
    return 'medium';
  }
  if (s.includes('grande') || s === 'large' || s === 'g') return 'large';
  if (s.includes('gigante') || s === 'giant' || s === 'gg') return 'giant';
  return s;
}

function matchesBaseCriteria(item: Appointment, criteria: AgendaFilterCriteria): boolean {
  const searchTerm = (criteria.searchTerm || '').trim();
  if (searchTerm) {
    const term = searchTerm.toLowerCase();
    const petName = (item.pet?.name || '').toLowerCase();
    const tutorName = (item.customer?.name || '').toLowerCase();
    const profName = (item.professional?.name || '').toLowerCase();
    const svcNames =
      item.services?.map(s => (s.nameSnapshot || '').toLowerCase()).join(' ') || '';
    if (
      !petName.includes(term) &&
      !tutorName.includes(term) &&
      !profName.includes(term) &&
      !svcNames.includes(term)
    ) {
      return false;
    }
  }

  const selectedProfessional = criteria.selectedProfessional || 'all';
  if (selectedProfessional !== 'all') {
    if (
      item.professional?.id !== selectedProfessional &&
      item.professionalId !== selectedProfessional
    ) {
      return false;
    }
  }

  const selectedService = criteria.selectedService || 'all';
  if (selectedService !== 'all') {
    const hasSvc = item.services?.some(
      s => s.serviceId === selectedService || s.id === selectedService,
    );
    if (!hasSvc) return false;
  }

  const selectedStatus = criteria.selectedStatus || 'all';
  // Cancelados saem da tela principal por padrão e ficam disponíveis apenas no filtro "Cancelado".
  if (item.status === 'cancelled' && selectedStatus !== 'cancelled') {
    return false;
  }

  if (criteria.hideCompleted && item.status === 'delivered' && selectedStatus !== 'delivered') {
    return false;
  }

  if (selectedStatus !== 'all') {
    if (selectedStatus === 'in_progress') {
      if (!['checked_in', 'bathing', 'grooming', 'finishing'].includes(item.status)) {
        return false;
      }
    } else if (item.status !== selectedStatus) {
      return false;
    }
  }

  const selectedSex = criteria.selectedSex || 'all';
  if (selectedSex !== 'all' && item.pet?.sex !== selectedSex) {
    return false;
  }

  const selectedSize = criteria.selectedSize || 'all';
  if (selectedSize !== 'all' && normalizeSizeKey(item.pet?.size) !== selectedSize) {
    return false;
  }

  return true;
}

function matchesTypePaymentAndTaxi(
  item: Appointment,
  criteria: AgendaFilterCriteria,
): boolean {
  const selectedType = criteria.selectedType || 'all';
  if (selectedType === 'package' && !isPackageCoveredAppointment(item)) {
    return false;
  }
  if (selectedType === 'standalone' && isPackageCoveredAppointment(item)) {
    return false;
  }

  const selectedPayment = criteria.selectedPayment || 'all';
  if (selectedPayment === 'pending_standalone' && !isPendingStandalonePayment(item)) {
    return false;
  }
  if (
    selectedPayment === 'pending_any' &&
    !isPendingStandalonePayment(item) &&
    !isPendingPackageAppointment(item)
  ) {
    return false;
  }
  if (selectedPayment === 'pending_package' && !isPendingPackageAppointment(item)) {
    return false;
  }
  if (selectedPayment === 'paid' && !isPaidAppointment(item)) {
    return false;
  }

  const selectedTaxi = criteria.selectedTaxi || 'all';
  if (selectedTaxi === 'with_taxi' && !item.transport?.enabled) {
    return false;
  }
  if (selectedTaxi === 'without_taxi' && Boolean(item.transport?.enabled)) {
    return false;
  }

  return true;
}

export function matchesAgendaFilters(
  item: Appointment,
  criteria: AgendaFilterCriteria,
): boolean {
  return matchesBaseCriteria(item, criteria) && matchesTypePaymentAndTaxi(item, criteria);
}

export function filterAgendaAppointments(
  items: Appointment[],
  criteria: AgendaFilterCriteria,
): Appointment[] {
  return items.filter(item => matchesAgendaFilters(item, criteria));
}

export type AgendaFilterSummary = {
  allCount: number;
  packageCount: number;
  standaloneCount: number;
  paidCount: number;
  pendingAnyCount: number;
  pendingStandaloneCount: number;
  pendingStandaloneTotal: number;
  pendingPackageCount: number;
  withTaxiCount: number;
  filteredPendingStandaloneTotal: number;
  hiddenDeliveredPendingCount: number;
};

export function summarizeAgendaFilters(
  items: Appointment[],
  criteria: AgendaFilterCriteria,
): AgendaFilterSummary {
  const baseItems = items.filter(item => matchesBaseCriteria(item, criteria));
  let packageCount = 0;
  let standaloneCount = 0;
  let paidCount = 0;
  let pendingAnyCount = 0;
  let pendingStandaloneCount = 0;
  let pendingStandaloneTotal = 0;
  let pendingPackageCount = 0;
  let withTaxiCount = 0;

  for (const item of baseItems) {
    const pkg = isPackageCoveredAppointment(item);
    if (pkg) packageCount += 1;
    else standaloneCount += 1;

    const pendingStandalone = isPendingStandalonePayment(item);
    const pendingPkg = isPendingPackageAppointment(item);
    if (pendingStandalone) {
      pendingStandaloneCount += 1;
      pendingStandaloneTotal += amountToCharge(item);
    }
    if (pendingPkg) {
      pendingPackageCount += 1;
    }
    if (pendingStandalone || pendingPkg) {
      pendingAnyCount += 1;
    }
    if (isPaidAppointment(item)) {
      paidCount += 1;
    }
    if (item.transport?.enabled) {
      withTaxiCount += 1;
    }
  }

  const filteredItems = baseItems.filter(item => matchesTypePaymentAndTaxi(item, criteria));
  const filteredPendingStandaloneTotal =
    Math.round(
      filteredItems.reduce(
        (sum, item) => sum + (isPendingStandalonePayment(item) ? amountToCharge(item) : 0),
        0,
      ) * 100,
    ) / 100;

  let hiddenDeliveredPendingCount = 0;
  if (
    criteria.hideCompleted &&
    criteria.selectedStatus !== 'delivered' &&
    criteria.selectedStatus !== 'cancelled'
  ) {
    const withoutHideCompleted = { ...criteria, hideCompleted: false };
    hiddenDeliveredPendingCount = items.filter(
      item =>
        item.status === 'delivered' &&
        isPendingStandalonePayment(item) &&
        matchesAgendaFilters(item, withoutHideCompleted),
    ).length;
  }

  return {
    allCount: baseItems.length,
    packageCount,
    standaloneCount,
    paidCount,
    pendingAnyCount,
    pendingStandaloneCount,
    pendingStandaloneTotal: Math.round(pendingStandaloneTotal * 100) / 100,
    pendingPackageCount,
    withTaxiCount,
    filteredPendingStandaloneTotal,
    hiddenDeliveredPendingCount,
  };
}

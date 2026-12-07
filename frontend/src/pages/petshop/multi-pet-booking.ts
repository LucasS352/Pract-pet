import type { CustomerPetPackage, Pet, PetService } from './types';

export type TaxiSplitMode = 'single_fee' | 'per_pet';
export type TaxiUiMode = 'both' | 'pickup' | 'dropoff';

export type MultiPetDraft = {
  petId: string;
  startsAt: string;
  startsAtCustomized: boolean;
  professionalId: string;
  professionalCustomized: boolean;
  serviceIds: string[];
  packageSelections: Record<string, string>;
  notes: string;
  taxiIncluded: boolean;
  taxiFee: string;
};

export type MultiPetTransportConfig = {
  enabled: boolean;
  mode: TaxiUiMode;
  singleFee: string;
  splitMode: TaxiSplitMode;
  chargePetId: string;
  street: string;
  neighborhood: string;
  reference: string;
  notes: string;
};

export type ResolvedPetTransport = {
  petId: string;
  petName: string;
  enabled: boolean;
  included: boolean;
  coveredByPackage: boolean;
  fee: number;
  isSingleFeePayer: boolean;
  payerPetName: string | null;
  statusKind: 'disabled' | 'excluded' | 'package' | 'charged' | 'shared_zero' | 'individual_zero';
  payload?: {
    enabled: true;
    mode: TaxiUiMode;
    fee: number;
    coveredByPackage: boolean;
    street: string;
    neighborhood: string;
    reference?: string;
    notes?: string;
    address: string;
  };
};

export type PetBookingSummary = {
  petId: string;
  petName: string;
  startsAt: string;
  totalMinutes: number;
  servicesSubtotal: number;
  coveredServicesCount: number;
  taxi: ResolvedPetTransport;
  total: number;
};

export type MultiPetBookingSummary = {
  items: PetBookingSummary[];
  totalServices: number;
  totalTaxiFee: number;
  grandTotal: number;
  includedTaxiCount: number;
  chargedTaxiCount: number;
  singlePayerPetId: string | null;
  singlePayerPetName: string | null;
};

export type ProfessionalConflict = {
  professionalId: string;
  petIds: [string, string];
  petNames: [string, string];
};

export function parseCurrencyInput(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.max(0, Math.round(value * 100) / 100) : 0;
  }
  const normalized = String(value ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/,/g, '.');
  if (!normalized) return 0;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100) / 100;
}

const isPickupMode = (mode?: string | null) =>
  mode === 'pickup_only' || mode === 'pickup' || mode === 'round_trip' || mode === 'both';

const isDropoffMode = (mode?: string | null) =>
  mode === 'dropoff_only' || mode === 'dropoff' || mode === 'round_trip' || mode === 'both';

export function packageCoversRequestedTransport(
  requestedMode?: string | null,
  packageMode?: string | null,
): boolean {
  return Boolean(
    packageMode &&
    (!isPickupMode(requestedMode) || isPickupMode(packageMode)) &&
    (!isDropoffMode(requestedMode) || isDropoffMode(packageMode)),
  );
}

export function doesPetDraftCoverTransport(
  draft: Pick<MultiPetDraft, 'serviceIds' | 'packageSelections'>,
  packagesForPet: CustomerPetPackage[],
  requestedMode: TaxiUiMode,
): boolean {
  return packagesForPet.some(
    pkg =>
      pkg.transport?.enabled &&
      draft.serviceIds.some(serviceId => draft.packageSelections[serviceId] === pkg.id) &&
      packageCoversRequestedTransport(requestedMode, pkg.transport.mode),
  );
}

function quotaKey(pkgId: string, serviceId: string) {
  return `${pkgId}:${serviceId}`;
}

export function remainingPackageQuantityForDraft(
  drafts: Array<Pick<MultiPetDraft, 'petId' | 'serviceIds' | 'packageSelections'>>,
  packagesByPet: Record<string, CustomerPetPackage[]>,
  targetPetId: string,
  pkgId: string,
  serviceId: string,
): { remainingForTarget: number; reservedByPetNames: string[]; petsMap?: never } {
  const pkg = (packagesByPet[targetPetId] || []).find(p => p.id === pkgId);
  const item = pkg?.items?.find(i => i.serviceId === serviceId);
  const baseQty = Math.max(0, Number(item?.availableQuantity ?? 0));
  let usedByOthers = 0;
  const otherPetIds: string[] = [];

  for (const draft of drafts) {
    if (draft.petId === targetPetId) continue;
    if (draft.serviceIds.includes(serviceId) && draft.packageSelections[serviceId] === pkgId) {
      usedByOthers += 1;
      otherPetIds.push(draft.petId);
    }
  }

  return {
    remainingForTarget: Math.max(0, baseQty - usedByOthers),
    reservedByPetNames: otherPetIds,
  };
}

/**
 * Ensures shared/individual package selections across multiple pets never exceed real availableQuantity.
 * Earlier drafts keep priority; later drafts exceeding the pool fall back to standalone billing ('').
 */
export function reconcileMultiPetPackageSelections(
  drafts: MultiPetDraft[],
  packagesByPet: Record<string, CustomerPetPackage[]>,
): MultiPetDraft[] {
  const poolRemaining = new Map<string, number>();

  for (const pkgs of Object.values(packagesByPet)) {
    for (const pkg of pkgs) {
      for (const item of pkg.items || []) {
        const key = quotaKey(pkg.id, item.serviceId);
        if (!poolRemaining.has(key)) {
          poolRemaining.set(key, Math.max(0, Number(item.availableQuantity || 0)));
        }
      }
    }
  }

  let changed = false;
  const nextDrafts = drafts.map(draft => {
    const petPkgs = packagesByPet[draft.petId] || [];
    const nextSelections: Record<string, string> = {};
    let draftChanged = false;

    for (const serviceId of draft.serviceIds) {
      const selectedPkgId = draft.packageSelections[serviceId];
      if (!selectedPkgId) continue;

      const matchedPkg = petPkgs.find(
        p =>
          p.id === selectedPkgId &&
          p.items?.some(it => it.serviceId === serviceId && Number(it.availableQuantity) > 0),
      );
      if (!matchedPkg) {
        draftChanged = true;
        continue;
      }

      const key = quotaKey(selectedPkgId, serviceId);
      const left = poolRemaining.get(key) ?? 0;
      if (left > 0) {
        nextSelections[serviceId] = selectedPkgId;
        poolRemaining.set(key, left - 1);
      } else {
        draftChanged = true;
      }
    }

    if (Object.keys(draft.packageSelections).length !== Object.keys(nextSelections).length) {
      draftChanged = true;
    }
    if (draftChanged) changed = true;
    return draftChanged ? { ...draft, packageSelections: nextSelections } : draft;
  });

  return changed ? nextDrafts : drafts;
}

export function pickFirstAvailablePackageForService(
  drafts: MultiPetDraft[],
  packagesByPet: Record<string, CustomerPetPackage[]>,
  targetPetId: string,
  serviceId: string,
): string {
  const petPkgs = packagesByPet[targetPetId] || [];
  for (const pkg of petPkgs) {
    const item = pkg.items?.find(it => it.serviceId === serviceId && Number(it.availableQuantity) > 0);
    if (!item) continue;
    const { remainingForTarget } = remainingPackageQuantityForDraft(drafts, packagesByPet, targetPetId, pkg.id, serviceId);
    if (remainingForTarget > 0) return pkg.id;
  }
  return '';
}

function parseDateTimeLocal(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function formatDateTimeLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function resolveDraftDurationMinutes(
  pet: Pet | undefined,
  serviceIds: string[],
  services: PetService[],
  resolveServiceDuration: (svc: PetService, pet?: Pet) => number,
): number {
  let total = 0;
  for (const svcId of serviceIds) {
    const svc = services.find(s => s.id === svcId);
    if (svc) total += Math.max(1, resolveServiceDuration(svc, pet));
  }
  return total > 0 ? total : 60;
}

export function detectProfessionalConflicts(
  drafts: MultiPetDraft[],
  pets: Pet[],
  services: PetService[],
  resolveServiceDuration: (svc: PetService, pet?: Pet) => number,
): ProfessionalConflict[] {
  const conflicts: ProfessionalConflict[] = [];
  const intervals = drafts.map(draft => {
    const start = parseDateTimeLocal(draft.startsAt);
    const pet = pets.find(p => p.id === draft.petId);
    const dur = resolveDraftDurationMinutes(pet, draft.serviceIds, services, resolveServiceDuration);
    const startMs = start ? start.getTime() : NaN;
    const endMs = Number.isFinite(startMs) ? startMs + dur * 60_000 : NaN;
    return { draft, petName: pet?.name || 'Pet', startMs, endMs };
  });

  for (let i = 0; i < intervals.length; i += 1) {
    for (let j = i + 1; j < intervals.length; j += 1) {
      const a = intervals[i];
      const b = intervals[j];
      if (!a.draft.professionalId || a.draft.professionalId !== b.draft.professionalId) continue;
      if (!Number.isFinite(a.startMs) || !Number.isFinite(b.startMs)) continue;
      if (a.startMs < b.endMs && b.startMs < a.endMs) {
        conflicts.push({
          professionalId: a.draft.professionalId,
          petIds: [a.draft.petId, b.draft.petId],
          petNames: [a.petName, b.petName],
        });
      }
    }
  }
  return conflicts;
}

export function staggerConflictingDraftStartsAt(
  drafts: MultiPetDraft[],
  pets: Pet[],
  services: PetService[],
  resolveServiceDuration: (svc: PetService, pet?: Pet) => number,
): MultiPetDraft[] {
  const occupiedByProf = new Map<string, Array<{ startMs: number; endMs: number }>>();

  return drafts.map(draft => {
    const start = parseDateTimeLocal(draft.startsAt);
    const pet = pets.find(p => p.id === draft.petId);
    const durMs = resolveDraftDurationMinutes(pet, draft.serviceIds, services, resolveServiceDuration) * 60_000;
    if (!start || !draft.professionalId) return draft;

    let candidateStart = start.getTime();
    const list = occupiedByProf.get(draft.professionalId) || [];
    let moved = true;
    while (moved) {
      moved = false;
      for (const slot of list) {
        if (candidateStart < slot.endMs && slot.startMs < candidateStart + durMs) {
          candidateStart = slot.endMs;
          moved = true;
        }
      }
    }

    list.push({ startMs: candidateStart, endMs: candidateStart + durMs });
    occupiedByProf.set(draft.professionalId, list);
    const nextStr = formatDateTimeLocal(new Date(candidateStart));
    return nextStr === draft.startsAt ? draft : { ...draft, startsAt: nextStr, startsAtCustomized: true };
  });
}

export function resolveMultiPetTransport(
  drafts: MultiPetDraft[],
  pets: Pet[],
  packagesByPet: Record<string, CustomerPetPackage[]>,
  config: MultiPetTransportConfig,
): { results: ResolvedPetTransport[]; singlePayerPetId: string | null; singlePayerPetName: string | null } {
  const petName = (petId: string) => pets.find(p => p.id === petId)?.name || 'Pet';
  const street = config.street.trim();
  const neighborhood = config.neighborhood.trim();
  const fullAddress = [street, neighborhood].filter(Boolean).join(' - ');
  const singleFeeAmount = parseCurrencyInput(config.singleFee);

  const prelim = drafts.map(draft => {
    const pkgs = packagesByPet[draft.petId] || [];
    const included = Boolean(config.enabled && draft.taxiIncluded);
    const coveredByPackage = Boolean(included && doesPetDraftCoverTransport(draft, pkgs, config.mode));
    return { draft, included, coveredByPackage, name: petName(draft.petId) };
  });

  const eligibleSinglePayers = prelim.filter(item => item.included && !item.coveredByPackage);
  const chosenPayer =
    config.enabled && config.splitMode === 'single_fee'
      ? eligibleSinglePayers.find(item => item.draft.petId === config.chargePetId) || eligibleSinglePayers[0] || null
      : null;

  const singlePayerPetId = chosenPayer ? chosenPayer.draft.petId : null;
  const singlePayerPetName = chosenPayer ? chosenPayer.name : null;

  const results: ResolvedPetTransport[] = prelim.map(item => {
    if (!config.enabled) {
      return {
        petId: item.draft.petId,
        petName: item.name,
        enabled: false,
        included: false,
        coveredByPackage: false,
        fee: 0,
        isSingleFeePayer: false,
        payerPetName: null,
        statusKind: 'disabled',
      };
    }

    if (!item.included) {
      return {
        petId: item.draft.petId,
        petName: item.name,
        enabled: false,
        included: false,
        coveredByPackage: false,
        fee: 0,
        isSingleFeePayer: false,
        payerPetName: singlePayerPetName,
        statusKind: 'excluded',
      };
    }

    if (item.coveredByPackage) {
      return {
        petId: item.draft.petId,
        petName: item.name,
        enabled: true,
        included: true,
        coveredByPackage: true,
        fee: 0,
        isSingleFeePayer: false,
        payerPetName: singlePayerPetName,
        statusKind: 'package',
        payload: {
          enabled: true,
          mode: config.mode,
          fee: 0,
          coveredByPackage: true,
          street,
          neighborhood,
          ...(config.reference.trim() ? { reference: config.reference.trim() } : {}),
          ...(config.notes.trim() ? { notes: config.notes.trim() } : {}),
          address: fullAddress,
        },
      };
    }

    const isPayer = config.splitMode === 'single_fee' && item.draft.petId === singlePayerPetId;
    const fee = config.splitMode === 'single_fee' ? (isPayer ? singleFeeAmount : 0) : parseCurrencyInput(item.draft.taxiFee);
    const statusKind: ResolvedPetTransport['statusKind'] =
      config.splitMode === 'single_fee'
        ? (isPayer ? (fee > 0 ? 'charged' : 'shared_zero') : 'shared_zero')
        : (fee > 0 ? 'charged' : 'individual_zero');

    return {
      petId: item.draft.petId,
      petName: item.name,
      enabled: true,
      included: true,
      coveredByPackage: false,
      fee,
      isSingleFeePayer: isPayer,
      payerPetName: singlePayerPetName,
      statusKind,
      payload: {
        enabled: true,
        mode: config.mode,
        fee,
        coveredByPackage: false,
        street,
        neighborhood,
        ...(config.reference.trim() ? { reference: config.reference.trim() } : {}),
        ...(config.notes.trim() ? { notes: config.notes.trim() } : {}),
        address: fullAddress,
      },
    };
  });

  return { results, singlePayerPetId, singlePayerPetName };
}

export function summarizeMultiPetBooking(
  drafts: MultiPetDraft[],
  pets: Pet[],
  services: PetService[],
  packagesByPet: Record<string, CustomerPetPackage[]>,
  transportConfig: MultiPetTransportConfig,
  resolveService: (svc: PetService, pet?: Pet) => { price: number; duration: number },
): MultiPetBookingSummary {
  const { results: transportResults, singlePayerPetId, singlePayerPetName } = resolveMultiPetTransport(
    drafts,
    pets,
    packagesByPet,
    transportConfig,
  );

  const items: PetBookingSummary[] = drafts.map((draft, idx) => {
    const pet = pets.find(p => p.id === draft.petId);
    const taxi = transportResults[idx];
    let servicesSubtotal = 0;
    let coveredServicesCount = 0;
    let totalMinutes = 0;

    for (const serviceId of draft.serviceIds) {
      const svc = services.find(s => s.id === serviceId);
      if (!svc) continue;
      const eff = resolveService(svc, pet);
      totalMinutes += eff.duration;
      if (draft.packageSelections[serviceId]) {
        coveredServicesCount += 1;
      } else {
        servicesSubtotal += eff.price;
      }
    }

    servicesSubtotal = Math.round(servicesSubtotal * 100) / 100;
    const total = Math.round((servicesSubtotal + taxi.fee) * 100) / 100;

    return {
      petId: draft.petId,
      petName: pet?.name || 'Pet',
      startsAt: draft.startsAt,
      totalMinutes,
      servicesSubtotal,
      coveredServicesCount,
      taxi,
      total,
    };
  });

  const totalServices = Math.round(items.reduce((sum, item) => sum + item.servicesSubtotal, 0) * 100) / 100;
  const totalTaxiFee = Math.round(items.reduce((sum, item) => sum + item.taxi.fee, 0) * 100) / 100;
  const grandTotal = Math.round((totalServices + totalTaxiFee) * 100) / 100;

  return {
    items,
    totalServices,
    totalTaxiFee,
    grandTotal,
    includedTaxiCount: items.filter(item => item.taxi.enabled).length,
    chargedTaxiCount: items.filter(item => item.taxi.fee > 0).length,
    singlePayerPetId,
    singlePayerPetName,
  };
}

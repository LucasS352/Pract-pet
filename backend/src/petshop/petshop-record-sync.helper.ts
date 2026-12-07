import { Prisma } from '@prisma/client';
import type { PetshopPricingService } from './petshop-pricing.service';
import type { PetshopCommissionsService } from './petshop-commissions.service';
import { patchTransportPayloadJson } from './petshop-transport';

const TERMINAL_APPOINTMENT_STATUSES = ['delivered', 'cancelled', 'no_show'];
const PRE_CARE_APPOINTMENT_STATUSES = new Set(['requested', 'scheduled', 'confirmed']);

const supportsRawLocks = (tx: any) => typeof tx?.$queryRaw === 'function';

/**
 * Trava (SELECT ... FOR UPDATE) o tutor, os agendamentos em aberto e os pacotes ativos dele. Deve ser a primeira
 * instrução da transação: no MySQL (REPEATABLE READ) a foto de leitura nasce na primeira leitura comum, e um
 * read-modify-write de stageHistory/checkInNotes sem trava sobrescreveria etapas lançadas em paralelo.
 */
export async function lockOpenRecordsForCustomerInTx(tx: any, customerId: string): Promise<void> {
  if (!supportsRawLocks(tx)) return;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM customers WHERE id = ${customerId} FOR UPDATE`);
  await tx.$queryRaw(
    Prisma.sql`SELECT pa.id FROM pet_appointments pa LEFT JOIN pets p ON p.id = pa.petId WHERE (pa.customerId = ${customerId} OR p.customerId = ${customerId}) AND pa.status NOT IN (${Prisma.join(TERMINAL_APPOINTMENT_STATUSES)}) ORDER BY pa.id FOR UPDATE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM customer_pet_packages WHERE customerId = ${customerId} AND status = 'active' ORDER BY id FOR UPDATE`,
  );
}

/** Mesmo papel de lockOpenRecordsForCustomerInTx para a edição de um pet. */
export async function lockOpenRecordsForPetInTx(tx: any, petId: string): Promise<void> {
  if (!supportsRawLocks(tx)) return;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM pets WHERE id = ${petId} FOR UPDATE`);
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM pet_appointments WHERE petId = ${petId} AND status NOT IN (${Prisma.join(TERMINAL_APPOINTMENT_STATUSES)}) ORDER BY id FOR UPDATE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM customer_pet_packages WHERE status = 'active' AND (petId = ${petId} OR notes LIKE ${`%${petId}%`}) ORDER BY id FOR UPDATE`,
  );
}

export type RecordSyncSummary = {
  updatedAppointmentsCount: number;
  updatedPackagesCount: number;
  recalculatedCommissionsCount: number;
};

/** Propaga alterações de endereço e referência do tutor para agendamentos em aberto e pacotes ativos com Táxi Dog. */
export async function syncTutorUpdatesToOpenRecordsInTx(
  tx: any,
  params: {
    customerId: string;
    previousAddress: string;
    previousReference: string;
    nextAddress: string;
    nextReference: string;
    addressSubmitted: boolean;
    referenceSubmitted: boolean;
    actorId?: string | null;
  },
): Promise<Omit<RecordSyncSummary, 'recalculatedCommissionsCount'>> {
  const {
    customerId,
    previousAddress,
    previousReference,
    nextAddress,
    nextReference,
    addressSubmitted,
    referenceSubmitted,
    actorId = null,
  } = params;

  const addressChanged = addressSubmitted && Boolean(nextAddress) && nextAddress !== previousAddress;
  const referenceChanged = referenceSubmitted && nextReference !== previousReference;
  if (!addressChanged && !referenceChanged) {
    return { updatedAppointmentsCount: 0, updatedPackagesCount: 0 };
  }

  let updatedAppointmentsCount = 0;
  let updatedPackagesCount = 0;
  const nowIso = new Date().toISOString();

  if (typeof tx.petAppointment?.findMany === 'function') {
    const openAppointments = await tx.petAppointment.findMany({
      where: {
        status: { notIn: TERMINAL_APPOINTMENT_STATUSES },
        checkInNotes: { contains: '"transport"' },
        OR: [{ customerId }, { pet: { customerId } }],
      },
      select: {
        id: true,
        status: true,
        checkInNotes: true,
        stageHistory: true,
      },
    });

    for (const apt of openAppointments) {
      const nextCheckInNotes = patchTransportPayloadJson(
        apt.checkInNotes,
        nextAddress,
        nextReference,
        addressChanged,
        referenceChanged,
        { address: previousAddress, reference: previousReference },
      );
      if (!nextCheckInNotes) continue;

      const history = Array.isArray(apt.stageHistory) ? [...apt.stageHistory] : [];
      history.push({
        kind: 'tutor_address_synced',
        status: apt.status,
        label: 'Endereço do Táxi Dog atualizado',
        notes: 'Sincronizado automaticamente após alteração no cadastro do tutor.',
        at: nowIso,
        userId: actorId,
      });

      await tx.petAppointment.update({
        where: { id: apt.id },
        data: {
          checkInNotes: nextCheckInNotes,
          stageHistory: history,
        },
      });
      updatedAppointmentsCount += 1;
    }
  }

  if (typeof tx.customerPetPackage?.findMany === 'function') {
    const activePackages = await tx.customerPetPackage.findMany({
      where: {
        customerId,
        status: 'active',
        notes: { contains: '"transport"' },
      },
      select: {
        id: true,
        notes: true,
      },
    });

    for (const pkg of activePackages) {
      const nextNotes = patchTransportPayloadJson(
        pkg.notes,
        nextAddress,
        nextReference,
        addressChanged,
        referenceChanged,
        { address: previousAddress, reference: previousReference },
      );
      if (!nextNotes) continue;

      await tx.customerPetPackage.update({
        where: { id: pkg.id },
        data: { notes: nextNotes },
      });
      updatedPackagesCount += 1;
    }
  }

  return { updatedAppointmentsCount, updatedPackagesCount };
}

function patchPackageGroupPetName(rawNotes: string | null | undefined, petId: string, nextPetName: string): string | null {
  if (!rawNotes?.trim().startsWith('{')) return null;
  try {
    const parsed = JSON.parse(rawNotes);
    const group = parsed?.packageGroup;
    if (!group || !Array.isArray(group.petIds) || !Array.isArray(group.petNames)) return null;
    const idx = group.petIds.indexOf(petId);
    if (idx < 0 || group.petNames[idx] === nextPetName) return null;
    const nextNames = [...group.petNames];
    nextNames[idx] = nextPetName;
    return JSON.stringify({
      ...parsed,
      packageGroup: { ...group, petNames: nextNames },
    });
  } catch {
    return null;
  }
}

/** Propaga alterações do pet (porte, espécie, pelagem, nome ou tutor) para atendimentos em aberto e pacotes ativos. */
export async function syncPetUpdatesToOpenRecordsInTx(
  tx: any,
  params: {
    pet: {
      id: string;
      customerId: string;
      name: string;
      species: string;
      size: string | null;
      coatType: string | null;
    };
    previousPet: {
      customerId: string;
      name: string;
      species: string;
      size: string | null;
      coatType: string | null;
    };
    pricing: PetshopPricingService;
    commissions: PetshopCommissionsService;
    petSizeLabels: Record<string, string>;
    upgradeServiceId: string;
    ensureComandaForAppointment?: (
      txClient: any,
      appointmentId: string,
      forceAddonFlag?: boolean,
      hasPaidSale?: boolean,
    ) => Promise<any>;
    actorId?: string | null;
  },
): Promise<RecordSyncSummary> {
  const {
    pet,
    previousPet,
    pricing,
    commissions,
    petSizeLabels,
    upgradeServiceId,
    ensureComandaForAppointment,
    actorId = null,
  } = params;

  const characteristicsChanged =
    previousPet.species !== pet.species ||
    (previousPet.size || null) !== (pet.size || null) ||
    (previousPet.coatType || null) !== (pet.coatType || null);
  const customerChanged = previousPet.customerId !== pet.customerId;
  const nameChanged = previousPet.name !== pet.name;

  if (!characteristicsChanged && !customerChanged && !nameChanged) {
    return { updatedAppointmentsCount: 0, updatedPackagesCount: 0, recalculatedCommissionsCount: 0 };
  }

  let updatedAppointmentsCount = 0;
  let updatedPackagesCount = 0;
  let recalculatedCommissionsCount = 0;
  const nowIso = new Date().toISOString();

  // 1. Pacotes ativos individuais deste pet atualizam snapshots de características sem mexer no financeiro contratado
  if (typeof tx.customerPetPackage?.findMany === 'function') {
    const activeContracts = await tx.customerPetPackage.findMany({
      where: {
        status: 'active',
        OR: [
          { petId: pet.id, isShared: false },
          ...(nameChanged ? [{ notes: { contains: pet.id } }] : []),
        ],
      },
      select: {
        id: true,
        petId: true,
        isShared: true,
        speciesSnapshot: true,
        sizeSnapshot: true,
        coatTypeSnapshot: true,
        notes: true,
      },
    });

    for (const contract of activeContracts) {
      const dataToUpdate: Record<string, any> = {};
      if (characteristicsChanged && !contract.isShared && contract.petId === pet.id) {
        if (
          contract.speciesSnapshot !== pet.species ||
          (contract.sizeSnapshot || null) !== (pet.size || null) ||
          (contract.coatTypeSnapshot || null) !== (pet.coatType || null)
        ) {
          dataToUpdate.speciesSnapshot = pet.species;
          dataToUpdate.sizeSnapshot = pet.size;
          dataToUpdate.coatTypeSnapshot = pet.coatType;
        }
      }
      if (nameChanged) {
        const nextNotes = patchPackageGroupPetName(contract.notes, pet.id, pet.name);
        if (nextNotes) {
          dataToUpdate.notes = nextNotes;
        }
      }
      if (Object.keys(dataToUpdate).length > 0 && typeof tx.customerPetPackage?.update === 'function') {
        await tx.customerPetPackage.update({
          where: { id: contract.id },
          data: dataToUpdate,
        });
        updatedPackagesCount += 1;
      }
    }
  }

  if (!characteristicsChanged && !customerChanged) {
    return { updatedAppointmentsCount, updatedPackagesCount, recalculatedCommissionsCount };
  }

  // 2. Agendamentos e atendimentos ainda em aberto deste pet
  if (typeof tx.petAppointment?.findMany !== 'function') {
    return { updatedAppointmentsCount, updatedPackagesCount, recalculatedCommissionsCount };
  }

  const openAppointments = await tx.petAppointment.findMany({
    where: {
      petId: pet.id,
      status: { notIn: TERMINAL_APPOINTMENT_STATUSES },
    },
    include: {
      services: {
        include: {
          service: {
            include: {
              pricingRules: true,
              comboItems: {
                include: {
                  componentService: {
                    include: { pricingRules: true },
                  },
                },
                orderBy: { order: 'asc' },
              },
            },
          },
        },
      },
    },
  });

  const petChar = { species: pet.species, size: pet.size, coatType: pet.coatType };

  for (const apt of openAppointments) {
    const services: any[] = Array.isArray(apt.services) ? apt.services : [];
    const hasPackageCoverage = services.some(s => Boolean(s.customerPackageId));
    const history = Array.isArray(apt.stageHistory) ? [...apt.stageHistory] : [];

    let aptChanged = false;
    let comandaNeedsRefresh = false;
    let durationChanged = false;
    const changesNotes: string[] = [];
    const aptUpdateData: Record<string, any> = {};

    if (customerChanged && !hasPackageCoverage && apt.customerId !== pet.customerId) {
      aptUpdateData.customerId = pet.customerId;
      aptChanged = true;
      changesNotes.push('Tutor do atendimento atualizado');
    }

    let paidComandaSaleCreatedAt: number | null = null;
    if (characteristicsChanged) {
      if (typeof tx.comanda?.findFirst === 'function') {
        const paidComanda = await tx.comanda.findFirst({
          where: { notes: { contains: apt.id }, status: 'closed', sale: { is: { status: 'completed' } } },
          orderBy: { sale: { createdAt: 'desc' } },
          select: { sale: { select: { id: true, createdAt: true } } },
        });
        paidComandaSaleCreatedAt = paidComanda?.sale?.createdAt ? new Date(paidComanda.sale.createdAt).getTime() : null;
      }

      const manuallyPricedIds = new Set(
        history
          .filter(e => e?.kind === 'service_value_updated' && e?.appointmentServiceId)
          .map(e => String(e.appointmentServiceId)),
      );
      const postPaymentAddedIds = new Set(
        paidComandaSaleCreatedAt !== null
          ? history
              .filter(
                e =>
                  e?.kind === 'service_added' &&
                  e?.appointmentServiceId &&
                  new Date(e.at).getTime() > paidComandaSaleCreatedAt!,
              )
              .map(e => String(e.appointmentServiceId))
          : [],
      );

      // Item de combo só é recalculado quando o combo pai também pode ser: com o pai pago, de preço editado
      // ou com comissão liquidada, mexer no peso dos filhos redistribuiria a base das comissões pendentes.
      const lockedComboParentIds = new Set<string>();
      for (const parent of services.filter(s => s.isCombo && !s.comboParentId)) {
        const childIds = services.filter(c => c.comboParentId === parent.id).map(c => c.id);
        let parentSettled = false;
        if (typeof tx.petCommission?.findFirst === 'function') {
          parentSettled = Boolean(
            await tx.petCommission.findFirst({
              where: {
                appointmentServiceId: { in: [parent.id, ...childIds] },
                state: { in: ['APPROVED', 'PAID', 'REVERSED'] },
              },
              select: { id: true },
            }),
          );
        }
        const parentEditable =
          parent.coverageStatus === 'none' &&
          !parent.chargedSaleId &&
          (paidComandaSaleCreatedAt === null || postPaymentAddedIds.has(parent.id)) &&
          !manuallyPricedIds.has(parent.id) &&
          !parentSettled;
        const parentCoveredByPackage = ['reserved', 'consumed'].includes(parent.coverageStatus);
        if (parentSettled || (!parentEditable && !parentCoveredByPackage)) lockedComboParentIds.add(parent.id);
      }

      for (const svc of services) {
        if (!svc.service || svc.serviceId === upgradeServiceId) continue;

        if (svc.comboParentId && lockedComboParentIds.has(svc.comboParentId)) continue;

        if (svc.comboParentId) {
          const resolvedComp = pricing.resolvePriceAndDuration(svc.service, petChar);
          const nextWeight = new Prisma.Decimal(resolvedComp.price).toDecimalPlaces(2);
          const nextDuration = Math.max(15, Number(resolvedComp.durationMinutes || svc.durationMinutes || 15));
          const weightChanged = !new Prisma.Decimal(svc.commissionWeightSnapshot ?? 0).eq(nextWeight);
          const compDurChanged = Number(svc.durationMinutes || 0) !== nextDuration;
          if ((weightChanged || compDurChanged) && typeof tx.petAppointmentService?.update === 'function') {
            await tx.petAppointmentService.update({
              where: { id: svc.id },
              data: {
                commissionWeightSnapshot: nextWeight,
                durationMinutes: nextDuration,
              },
            });
            aptChanged = true;
          }
          continue;
        }

        const resolved = pricing.resolvePriceAndDuration(svc.service, petChar);
        const sizeLabel =
          !svc.isCombo &&
          (resolved.matchedRule?.label ||
            (resolved.matchedRule?.size && resolved.matchedRule.size !== 'all'
              ? `Porte ${petSizeLabels[resolved.matchedRule.size] || resolved.matchedRule.size}`
              : null));
        const nextNameSnapshot = svc.isCombo
          ? svc.service.name
          : sizeLabel
            ? `${svc.service.name} (${sizeLabel})`
            : svc.service.name;

        const childIds = services.filter(c => c.comboParentId === svc.id).map(c => c.id);
        let hasSettledCommission = false;
        if (typeof tx.petCommission?.findFirst === 'function') {
          const settled = await tx.petCommission.findFirst({
            where: {
              appointmentServiceId: { in: [svc.id, ...childIds] },
              state: { in: ['APPROVED', 'PAID', 'REVERSED'] },
            },
            select: { id: true },
          });
          hasSettledCommission = Boolean(settled);
        }

        const canRecalculatePrice =
          svc.coverageStatus === 'none' &&
          !svc.chargedSaleId &&
          (paidComandaSaleCreatedAt === null || postPaymentAddedIds.has(svc.id)) &&
          !manuallyPricedIds.has(svc.id) &&
          !hasSettledCommission;

        const nextPriceDec = new Prisma.Decimal(resolved.price).toDecimalPlaces(2);
        const prevPriceDec = new Prisma.Decimal(svc.priceSnapshot ?? 0).toDecimalPlaces(2);
        const nextDuration = Math.max(15, Number(resolved.durationMinutes || svc.durationMinutes || 60));

        const nameDiff = nextNameSnapshot !== svc.nameSnapshot;
        const priceDiff = canRecalculatePrice && !prevPriceDec.eq(nextPriceDec);
        const durationDiff = Number(svc.durationMinutes || 0) !== nextDuration;

        if (nameDiff || priceDiff || durationDiff) {
          const svcUpdate: Record<string, any> = {};
          if (nameDiff) svcUpdate.nameSnapshot = nextNameSnapshot;
          if (durationDiff) {
            svcUpdate.durationMinutes = nextDuration;
            durationChanged = true;
          }
          if (priceDiff) {
            svcUpdate.priceSnapshot = nextPriceDec;
            svcUpdate.commissionWeightSnapshot = nextPriceDec;
            comandaNeedsRefresh = true;
            svc.priceSnapshot = nextPriceDec;
            svc.commissionWeightSnapshot = nextPriceDec;
          } else if (svc.coverageStatus === 'none' && !svc.chargedSaleId && nameDiff) {
            comandaNeedsRefresh = true;
          }

          if (typeof tx.petAppointmentService?.update === 'function') {
            await tx.petAppointmentService.update({
              where: { id: svc.id },
              data: svcUpdate,
            });
          }
          aptChanged = true;
          svc.durationMinutes = nextDuration;
        }
      }

      if (durationChanged && PRE_CARE_APPOINTMENT_STATUSES.has(apt.status) && apt.startsAt) {
        const topTotalMinutes = services
          .filter(s => !s.comboParentId)
          .reduce((sum, s) => sum + Number(s.durationMinutes || 0), 0);
        if (topTotalMinutes > 0) {
          aptUpdateData.endsAt = new Date(new Date(apt.startsAt).getTime() + topTotalMinutes * 60_000);
        }
      }

      const commRecalculated = await commissions.recalculateOpenAppointmentInTx(tx, apt.id);
      if (commRecalculated > 0) {
        recalculatedCommissionsCount += commRecalculated;
        aptChanged = true;
        changesNotes.push(
          `${commRecalculated} ${commRecalculated === 1 ? 'comissão pendente recalculada' : 'comissões pendentes recalculadas'}`,
        );
      }

      if (comandaNeedsRefresh && ensureComandaForAppointment && typeof tx.comanda?.findFirst === 'function') {
        const openComanda = await tx.comanda.findFirst({
          where: { status: { in: ['open', 'waiting_payment'] }, notes: { contains: apt.id } },
          select: { id: true },
        });
        if (openComanda) {
          const hasPaidSale = paidComandaSaleCreatedAt !== null;
          await ensureComandaForAppointment(tx, apt.id, hasPaidSale, hasPaidSale);
        }
      }

      if (aptChanged && changesNotes.length === 0) {
        changesNotes.push('Serviço/porte do atendimento sincronizado');
      }
    }

    if (aptChanged && typeof tx.petAppointment?.update === 'function') {
      const sizeText = pet.size ? `Porte ${petSizeLabels[pet.size] || pet.size}` : null;
      history.push({
        kind: 'pet_profile_synced',
        status: apt.status,
        label: 'Cadastro do pet atualizado no atendimento',
        notes: [sizeText, ...changesNotes].filter(Boolean).join(' · '),
        at: nowIso,
        userId: actorId,
      });

      await tx.petAppointment.update({
        where: { id: apt.id },
        data: {
          ...aptUpdateData,
          stageHistory: history,
        },
      });
      updatedAppointmentsCount += 1;
    }
  }

  return {
    updatedAppointmentsCount,
    updatedPackagesCount,
    recalculatedCommissionsCount,
  };
}

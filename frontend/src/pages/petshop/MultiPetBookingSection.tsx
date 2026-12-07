import {
  AlertTriangle,
  CalendarDays,
  Car,
  Check,
  Coins,
  Copy,
  Loader2,
  MapPin,
  MessageSquare,
  PackageCheck,
  RefreshCw,
  Scissors,
  UserRound,
} from 'lucide-react';
import {
  detectProfessionalConflicts,
  parseCurrencyInput,
  pickFirstAvailablePackageForService,
  remainingPackageQuantityForDraft,
  staggerConflictingDraftStartsAt,
  summarizeMultiPetBooking,
  type MultiPetDraft,
  type MultiPetTransportConfig,
  type TaxiSplitMode,
} from './multi-pet-booking';
import { money, type CustomerPetPackage, type Pet, type PetService } from './types';

type Props = {
  selectedPets: Pet[];
  drafts: MultiPetDraft[];
  onChangeDrafts: (updater: (prev: MultiPetDraft[]) => MultiPetDraft[]) => void;
  defaultStartsAt: string;
  defaultProfessionalId: string;
  onChangeDefaultStartsAt: (value: string) => void;
  onChangeDefaultProfessionalId: (value: string) => void;
  onApplyDefaultsToAll: () => void;
  services: PetService[];
  operators: any[];
  packagesByPet: Record<string, CustomerPetPackage[]>;
  loadingPackagesByPet: Record<string, boolean>;
  packagesErrorByPet: Record<string, boolean>;
  onRetryPackages: () => void;
  resolveService: (svc: PetService, pet?: Pet | null) => { price: number; duration: number; variantLabel?: string };
  transportConfig: MultiPetTransportConfig;
  onToggleTransportEnabled: (enabled: boolean) => void;
  onChangeTransportConfig: (updater: (prev: MultiPetTransportConfig) => MultiPetTransportConfig) => void;
  saveAddressToCustomer: boolean;
  onChangeSaveAddressToCustomer: (value: boolean) => void;
  onUpdatePetSize: (petId: string, size: string) => Promise<void>;
  sizeLabel: (size?: string | null) => string;
  renderPetAvatar: (pet: Pet) => React.ReactNode;
  inputClass: string;
  tutorName: string;
  tutorHasSavedAddress: boolean;
};

export function MultiPetBookingSection({
  selectedPets,
  drafts,
  onChangeDrafts,
  defaultStartsAt,
  defaultProfessionalId,
  onChangeDefaultStartsAt,
  onChangeDefaultProfessionalId,
  onApplyDefaultsToAll,
  services,
  operators,
  packagesByPet,
  loadingPackagesByPet,
  packagesErrorByPet,
  onRetryPackages,
  resolveService,
  transportConfig,
  onToggleTransportEnabled,
  onChangeTransportConfig,
  saveAddressToCustomer,
  onChangeSaveAddressToCustomer,
  onUpdatePetSize,
  sizeLabel,
  renderPetAvatar,
  inputClass,
  tutorName,
  tutorHasSavedAddress,
}: Props) {
  const firstPet = selectedPets[0];
  const firstDraft = drafts[0];

  const summary = summarizeMultiPetBooking(
    drafts,
    selectedPets,
    services,
    packagesByPet,
    transportConfig,
    (svc, pet) => resolveService(svc, pet),
  );

  const conflicts = detectProfessionalConflicts(
    drafts,
    selectedPets,
    services,
    (svc, pet) => resolveService(svc, pet).duration,
  );

  const petsWithoutSize = selectedPets.filter(p => !p.size);

  const updatePetDraft = (petId: string, updater: (draft: MultiPetDraft) => MultiPetDraft) => {
    onChangeDrafts(prev => prev.map(d => (d.petId === petId ? updater(d) : d)));
  };

  const copyFirstPetServicesTo = (targetPetIds: string[]) => {
    if (!firstDraft) return;
    onChangeDrafts(prev => {
      const next = [...prev];
      for (const pid of targetPetIds) {
        const idx = next.findIndex(d => d.petId === pid);
        if (idx === -1) continue;
        const clonedSelections: Record<string, string> = {};
        // Calcula considerando os demais rascunhos já atualizados até aqui
        const tempList = next.map((item, i) => (i === idx ? { ...item, serviceIds: [...firstDraft.serviceIds], packageSelections: {} } : item));
        for (const svcId of firstDraft.serviceIds) {
          const pkgId = pickFirstAvailablePackageForService(tempList, packagesByPet, pid, svcId);
          if (pkgId) {
            clonedSelections[svcId] = pkgId;
            tempList[idx].packageSelections[svcId] = pkgId;
          }
        }
        next[idx] = {
          ...next[idx],
          serviceIds: [...firstDraft.serviceIds],
          packageSelections: clonedSelections,
        };
      }
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Banner Informativo Multi-Pet */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 text-xs text-teal-950">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 items-center rounded-full bg-[#0d6e5a] px-2.5 text-[11px] font-bold text-white">
            {selectedPets.length} agendamentos no mesmo lote
          </span>
          <span className="font-medium">
            Será criado <strong>1 agendamento individual</strong> para cada pet selecionado ({selectedPets.map(p => p.name).join(', ')}).
          </span>
        </div>
      </div>

      {/* Alerta para pets sem porte definido */}
      {petsWithoutSize.map(pet => (
        <div key={pet.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50/70 p-3 shadow-2xs">
          <div className="flex items-center gap-2.5 min-w-0">
            {renderPetAvatar(pet)}
            <div className="min-w-0">
              <strong className="block text-sm font-bold text-zinc-900 truncate">{pet.name}</strong>
              <span className="text-[11px] font-semibold text-amber-900">Sem porte definido para cobrança!</span>
            </div>
          </div>
          <select
            className="rounded-lg border border-amber-400 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-800"
            defaultValue=""
            onChange={e => {
              const val = e.target.value;
              if (val) void onUpdatePetSize(pet.id, val);
            }}
          >
            <option value="">Definir porte de {pet.name} agora…</option>
            <option value="mini">Mini (até 5kg)</option>
            <option value="small">Pequeno (5 a 10kg)</option>
            <option value="medium">Médio (10 a 20kg)</option>
            <option value="large">Grande (20 a 35kg)</option>
            <option value="giant">Gigante (acima de 35kg)</option>
          </select>
        </div>
      ))}

      {/* Padrão geral de Data/Hora e Profissional */}
      <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-zinc-800">Horário e profissional padrão (você pode personalizar por pet logo abaixo)</span>
          <button
            type="button"
            onClick={onApplyDefaultsToAll}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-teal-300 bg-white px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-50"
          >
            <RefreshCw size={12} /> Aplicar horário e profissional a todos
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label>
            <span className="block text-xs font-bold text-zinc-700 mb-1 flex items-center gap-1.5">
              <CalendarDays size={13} className="text-teal-700" />
              <span>Data e hora padrão *</span>
            </span>
            <input
              required
              type="datetime-local"
              className={inputClass}
              value={defaultStartsAt}
              onChange={e => onChangeDefaultStartsAt(e.target.value)}
            />
          </label>
          <label>
            <span className="block text-xs font-bold text-zinc-700 mb-1 flex items-center gap-1.5">
              <UserRound size={13} className="text-teal-700" />
              <span>Profissional padrão</span>
            </span>
            <select
              className={inputClass}
              value={defaultProfessionalId}
              onChange={e => onChangeDefaultProfessionalId(e.target.value)}
            >
              <option value="">Definir depois</option>
              {operators.map(op => (
                <option key={op.id} value={op.id}>
                  {op.name} {op.jobTitle ? `(${op.jobTitle})` : ''}
                </option>
              ))}
            </select>
          </label>
        </div>

        {conflicts.length > 0 && (
          <div role="alert" className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
            <div className="flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 text-rose-700 mt-0.5" />
              <span>
                <strong>Conflito de agenda detectado:</strong> o mesmo profissional está marcado no mesmo horário para{' '}
                <strong>{conflicts.map(c => c.petNames.join(' e ')).join('; ')}</strong>. Altere o horário de um dos pets ou deixe em &ldquo;Definir depois&rdquo;.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onChangeDefaultProfessionalId('')}
                className="cursor-pointer rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-bold text-rose-800 hover:bg-rose-100"
              >
                Usar &ldquo;Definir depois&rdquo;
              </button>
              <button
                type="button"
                onClick={() =>
                  onChangeDrafts(prev =>
                    staggerConflictingDraftStartsAt(prev, selectedPets, services, (svc, pet) => resolveService(svc, pet).duration),
                  )
                }
                className="cursor-pointer rounded-lg bg-rose-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-800"
              >
                Escalonar horários
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Cards Individuais por Pet */}
      <div className="space-y-3">
        {selectedPets.map((pet, idx) => {
          const draft = drafts.find(d => d.petId === pet.id);
          if (!draft) return null;
          const petSummary = summary.items[idx];
          const petPackages = packagesByPet[pet.id] || [];
          const loadingPkg = Boolean(loadingPackagesByPet[pet.id]);
          const pkgError = Boolean(packagesErrorByPet[pet.id]);
          const coveredSvcIds = new Set(
            petPackages.flatMap(pkg => pkg.items.filter(it => Number(it.availableQuantity) > 0).map(it => it.serviceId)),
          );
          const sortedServices = [...services].sort(
            (a, b) => Number(coveredSvcIds.has(b.id)) - Number(coveredSvcIds.has(a.id)),
          );

          return (
            <section
              key={pet.id}
              aria-label={`Agendamento ${idx + 1}: ${pet.name}`}
              className="rounded-2xl border border-zinc-200 bg-white p-3.5 sm:p-4 shadow-xs space-y-3"
            >
              {/* Cabeçalho do Pet */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 pb-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-teal-100 text-[11px] font-extrabold text-teal-900">
                    {idx + 1}
                  </span>
                  {renderPetAvatar(pet)}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h4 className="text-sm font-bold text-zinc-900 truncate">Agendamento · {pet.name}</h4>
                      {pet.size && (
                        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-700">
                          {sizeLabel(pet.size)}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-zinc-500 truncate">
                      {pet.breed || (pet.species === 'cat' ? 'Gato' : 'Cão')} · {draft.serviceIds.length}{' '}
                      {draft.serviceIds.length === 1 ? 'serviço' : 'serviços'} ({petSummary?.totalMinutes || 0} min)
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {idx === 0 && selectedPets.length >= 2 && draft.serviceIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => copyFirstPetServicesTo(selectedPets.slice(1).map(p => p.id))}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-100"
                    >
                      <Copy size={12} /> Aplicar serviços nos demais pets
                    </button>
                  )}
                  {idx > 0 && firstDraft && firstDraft.serviceIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => copyFirstPetServicesTo([pet.id])}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-bold text-zinc-700 hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800"
                    >
                      <Copy size={12} /> Copiar serviços de {firstPet.name}
                    </button>
                  )}
                  <span className="rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-extrabold tabular-nums text-emerald-900">
                    Total {pet.name}: {money(petSummary?.total || 0)}
                  </span>
                </div>
              </div>

              {/* Horário e Profissional deste Pet */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label>
                  <span className="block text-[11px] font-semibold text-zinc-600 mb-1">Data e hora ({pet.name}) *</span>
                  <input
                    required
                    type="datetime-local"
                    className={inputClass}
                    value={draft.startsAt}
                    onChange={e =>
                      updatePetDraft(pet.id, curr => ({
                        ...curr,
                        startsAt: e.target.value,
                        startsAtCustomized: true,
                      }))
                    }
                  />
                </label>
                <label>
                  <span className="block text-[11px] font-semibold text-zinc-600 mb-1">Profissional ({pet.name})</span>
                  <select
                    className={inputClass}
                    value={draft.professionalId}
                    onChange={e =>
                      updatePetDraft(pet.id, curr => ({
                        ...curr,
                        professionalId: e.target.value,
                        professionalCustomized: true,
                      }))
                    }
                  >
                    <option value="">Definir depois</option>
                    {operators.map(op => (
                      <option key={op.id} value={op.id}>
                        {op.name} {op.jobTitle ? `(${op.jobTitle})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Pacotes pagos deste pet */}
              {loadingPkg ? (
                <p className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/40 px-3 py-2 text-xs text-teal-800" role="status">
                  <Loader2 size={13} className="animate-spin" /> Consultando pacotes pagos de {pet.name}…
                </p>
              ) : pkgError ? (
                <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800" role="alert">
                  <span>Não foi possível consultar os pacotes de {pet.name}.</span>
                  <button type="button" className="font-bold underline cursor-pointer" onClick={onRetryPackages}>
                    Tentar novamente
                  </button>
                </div>
              ) : petPackages.length > 0 ? (
                <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-2.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-teal-950">
                    <PackageCheck size={14} className="text-teal-700" />
                    <span>Pacotes pagos disponíveis para {pet.name} ({petPackages.length})</span>
                  </div>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {petPackages.map(pkg => (
                      <div key={pkg.id} className="rounded-lg border border-teal-200 bg-white px-2.5 py-2 text-[11px]">
                        <div className="flex items-center justify-between gap-1 font-bold text-zinc-900">
                          <span className="truncate">{pkg.planNameSnapshot}</span>
                          <span className="shrink-0 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.2 text-[9px] text-emerald-800">
                            {pkg.isShared ? 'Compartilhado' : 'Pago'}
                          </span>
                        </div>
                        <div className="mt-1 space-y-0.5 text-[10px] text-zinc-600">
                          {pkg.items.filter(it => Number(it.availableQuantity) > 0).map(item => (
                            <div key={item.id} className="flex items-center justify-between gap-2">
                              <span className="truncate">{item.serviceNameSnapshot || item.service?.name || 'Serviço'}</span>
                              <strong className="shrink-0 text-teal-800">{item.availableQuantity}/{item.totalQuantity} livres</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-zinc-500">
                  Pacotes: nenhum pacote pago com saldo para {pet.name} nesta data.
                </p>
              )}

              {/* Serviços deste pet */}
              <fieldset className="space-y-1.5">
                <legend className="text-xs font-bold text-zinc-700 flex items-center gap-1.5">
                  <Scissors size={13} className="text-teal-700" />
                  <span>Serviços para {pet.name} *</span>
                </legend>
                <div className="grid gap-2 sm:grid-cols-2 max-h-48 overflow-y-auto pr-1">
                  {sortedServices.map(svc => {
                    const isSelected = draft.serviceIds.includes(svc.id);
                    const eff = resolveService(svc, pet);
                    const isCombo = svc.serviceType === 'COMBO';
                    const eligiblePackages = petPackages.filter(pkg =>
                      pkg.items?.some(it => it.serviceId === svc.id && Number(it.availableQuantity) > 0),
                    );
                    const selectedPkgId = draft.packageSelections[svc.id] || '';

                    return (
                      <div
                        key={svc.id}
                        className={`rounded-xl border p-2 transition ${
                          isSelected
                            ? isCombo
                              ? 'border-purple-500 bg-purple-50/70 ring-1 ring-purple-500'
                              : 'border-teal-500 bg-teal-50/70 ring-1 ring-teal-500'
                            : 'border-zinc-200 bg-white hover:border-zinc-300'
                        }`}
                      >
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            className="h-4 w-4 rounded accent-[#0d6e5a]"
                            onChange={e => {
                              const checked = e.target.checked;
                              onChangeDrafts(prev => {
                                const next = prev.map(item => {
                                  if (item.petId !== pet.id) return item;
                                  const nextServices = checked
                                    ? [...item.serviceIds, svc.id]
                                    : item.serviceIds.filter(id => id !== svc.id);
                                  const nextSelections = { ...item.packageSelections };
                                  if (!checked) {
                                    delete nextSelections[svc.id];
                                  } else if (!nextSelections[svc.id]) {
                                    const pkgId = pickFirstAvailablePackageForService(prev, packagesByPet, pet.id, svc.id);
                                    if (pkgId) nextSelections[svc.id] = pkgId;
                                  }
                                  return {
                                    ...item,
                                    serviceIds: nextServices,
                                    packageSelections: nextSelections,
                                  };
                                });
                                return next;
                              });
                            }}
                          />
                          <div className="flex-1 min-w-0">
                            <span className="text-xs font-bold text-zinc-900 block truncate">{svc.name}</span>
                            <span className="text-[11px] text-zinc-500">
                              {eff.duration} min ·{' '}
                              {isSelected && selectedPkgId ? (
                                <span className="font-bold text-teal-700">Coberto por pacote (R$ 0,00)</span>
                              ) : (
                                <>
                                  <strong className="font-bold text-zinc-800">{money(eff.price)}</strong>
                                  {eff.variantLabel && (
                                    <span className="ml-1 text-[10px] text-teal-700 font-semibold">({eff.variantLabel})</span>
                                  )}
                                </>
                              )}
                            </span>
                          </div>
                        </label>

                        {isSelected && eligiblePackages.length > 0 && (
                          <div className="mt-2 border-t border-teal-200/80 pt-1.5">
                            <label className="block text-[10px] font-bold uppercase tracking-wider text-teal-800 mb-1">
                              Cobertura de Pacote
                            </label>
                            <select
                              aria-label={`Cobertura de ${svc.name} para ${pet.name}`}
                              className="min-h-9 w-full min-w-0 rounded-lg border border-teal-300 bg-white px-2 py-1 text-xs font-semibold text-zinc-800 outline-none"
                              value={selectedPkgId}
                              onChange={e => {
                                const val = e.target.value;
                                updatePetDraft(pet.id, curr => ({
                                  ...curr,
                                  packageSelections: { ...curr.packageSelections, [svc.id]: val },
                                }));
                              }}
                            >
                              <option value="">Cobrar avulso ({money(eff.price)})</option>
                              {eligiblePackages.map(pkg => {
                                const item = pkg.items?.find(i => i.serviceId === svc.id);
                                const quota = remainingPackageQuantityForDraft(
                                  drafts,
                                  packagesByPet,
                                  pet.id,
                                  pkg.id,
                                  svc.id,
                                );
                                const disabledOption = selectedPkgId !== pkg.id && quota.remainingForTarget <= 0;
                                const reservedNames = quota.reservedByPetNames
                                  .map(otherId => selectedPets.find(p => p.id === otherId)?.name || 'outro pet')
                                  .join(', ');
                                return (
                                  <option key={pkg.id} value={pkg.id} disabled={disabledOption}>
                                    {disabledOption
                                      ? `${pkg.planNameSnapshot} (saldo reservado em ${reservedNames})`
                                      : `Abater de: ${pkg.planNameSnapshot} (${quota.remainingForTarget} de ${item?.totalQuantity} livre${quota.remainingForTarget === 1 ? '' : 's'} p/ este pet)`}
                                  </option>
                                );
                              })}
                            </select>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </fieldset>

              {/* Observação específica deste pet */}
              <label className="block">
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-600 mb-1">
                  <MessageSquare size={12} className="text-teal-700" />
                  <span>Observações de {pet.name} (opcional)</span>
                </span>
                <input
                  type="text"
                  className={inputClass}
                  placeholder={`Ex: Particularidades de ${pet.name}, alergia, temperamento...`}
                  value={draft.notes}
                  onChange={e => updatePetDraft(pet.id, curr => ({ ...curr, notes: e.target.value }))}
                />
              </label>
            </section>
          );
        })}
      </div>

      {/* Bloco Explícito do TÁXI DOG (Cobrar junto vs separado) */}
      <div className="rounded-2xl border border-amber-300 bg-amber-50/40 p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-zinc-900">
            <input
              type="checkbox"
              checked={transportConfig.enabled}
              onChange={e => onToggleTransportEnabled(e.target.checked)}
              className="h-4 w-4 rounded accent-[#0d6e5a]"
            />
            <span className="inline-flex items-center gap-1.5">
              <Car size={15} className="text-amber-700 shrink-0" />
              <span>Incluir Transporte do Animal (Táxi Dog) nestes agendamentos</span>
            </span>
          </label>
          {transportConfig.enabled && (
            <span className="rounded-full bg-amber-100 border border-amber-300 px-3 py-0.5 text-xs font-extrabold text-amber-950">
              Total Táxi Dog: {money(summary.totalTaxiFee)}
            </span>
          )}
        </div>

        {transportConfig.enabled && (
          <div className="space-y-3.5 pt-3 border-t border-amber-200/80">
            {/* Seleção explícita: Cobrar junto vs Cobrar separado */}
            <div className="space-y-2">
              <span className="block text-xs font-bold text-amber-950">
                Como o Táxi Dog será cobrado entre os {selectedPets.length} pets? *
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {(
                  [
                    {
                      key: 'single_fee' as TaxiSplitMode,
                      title: 'Cobrar junto (Taxa única)',
                      desc: 'Cobra apenas 1 valor em um dos pets e deixa R$ 0,00 (zerado) nos demais. Todos os pets marcados continuam na rota do Táxi Dog.',
                    },
                    {
                      key: 'per_pet' as TaxiSplitMode,
                      title: 'Cobrar separado (Por pet)',
                      desc: 'Define um valor individual para cada pet: você pode cobrar nos dois ou deixar um deles explicitamente zerado (R$ 0,00).',
                    },
                  ] as const
                ).map(opt => {
                  const active = transportConfig.splitMode === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        onChangeTransportConfig(prev => ({
                          ...prev,
                          splitMode: opt.key,
                        }))
                      }
                      className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition cursor-pointer ${
                        active
                          ? 'border-amber-600 bg-white ring-2 ring-amber-400/50 shadow-2xs'
                          : 'border-amber-200 bg-amber-50/40 hover:bg-white'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border ${
                          active ? 'border-amber-700 bg-amber-700 text-white' : 'border-amber-300 bg-white text-transparent'
                        }`}
                      >
                        <Check size={12} />
                      </span>
                      <span className="min-w-0">
                        <strong className="block text-xs font-bold text-zinc-900">{opt.title}</strong>
                        <span className="mt-0.5 block text-[11px] leading-snug text-zinc-600">{opt.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Configurador de valores explícito */}
            <div className="rounded-xl border border-amber-200 bg-white p-3 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label>
                  <span className="block text-xs font-semibold text-zinc-700 mb-1">Modalidade do Transporte *</span>
                  <select
                    value={transportConfig.mode}
                    onChange={e =>
                      onChangeTransportConfig(prev => ({
                        ...prev,
                        mode: e.target.value as MultiPetTransportConfig['mode'],
                      }))
                    }
                    className={inputClass}
                  >
                    <option value="both">Buscar e Levar (Ida e Volta)</option>
                    <option value="pickup">Apenas Buscar (Coleta)</option>
                    <option value="dropoff">Apenas Levar (Entrega)</option>
                  </select>
                </label>

                {transportConfig.splitMode === 'single_fee' ? (
                  <label>
                    <span className="block text-xs font-semibold text-zinc-700 mb-1">
                      Valor da taxa única do Táxi Dog (R$)
                    </span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={transportConfig.singleFee}
                      onChange={e =>
                        onChangeTransportConfig(prev => ({ ...prev, singleFee: e.target.value }))
                      }
                      className={inputClass}
                    />
                  </label>
                ) : (
                  <div className="flex items-end">
                    <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] text-zinc-600 w-full">
                      Informe abaixo o valor (ou deixe <strong>R$ 0,00</strong>) para cada pet individualmente.
                    </p>
                  </div>
                )}
              </div>

              {transportConfig.splitMode === 'single_fee' && summary.includedTaxiCount > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-zinc-700">Lançar a cobrança da taxa única em:</span>
                  {selectedPets.map((pet, idx) => {
                    const resolved = summary.items[idx]?.taxi;
                    if (!resolved?.included || resolved.coveredByPackage) return null;
                    const isPayer = summary.singlePayerPetId === pet.id;
                    return (
                      <button
                        key={pet.id}
                        type="button"
                        onClick={() => onChangeTransportConfig(prev => ({ ...prev, chargePetId: pet.id }))}
                        className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-bold transition ${
                          isPayer
                            ? 'border-[#0d6e5a] bg-[#0d6e5a] text-white'
                            : 'border-zinc-300 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'
                        }`}
                      >
                        {pet.name}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Tabela explícita de como ficará cada pet no Táxi Dog */}
              <div className="space-y-2 pt-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                  Situação do Táxi Dog em cada agendamento
                </span>
                {selectedPets.map((pet, idx) => {
                  const draft = drafts.find(d => d.petId === pet.id);
                  const resolved = summary.items[idx]?.taxi;
                  if (!draft || !resolved) return null;

                  return (
                    <div
                      key={pet.id}
                      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-xs ${
                        !draft.taxiIncluded
                          ? 'border-zinc-200 bg-zinc-50 opacity-75'
                          : resolved.coveredByPackage || resolved.fee > 0
                            ? 'border-amber-300 bg-amber-50/50'
                            : 'border-zinc-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draft.taxiIncluded}
                            onChange={e =>
                              updatePetDraft(pet.id, curr => ({ ...curr, taxiIncluded: e.target.checked }))
                            }
                            className="h-4 w-4 rounded accent-[#0d6e5a]"
                          />
                          <strong className="text-zinc-900">{pet.name}</strong>
                        </label>
                        {!draft.taxiIncluded ? (
                          <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-[10px] font-bold text-zinc-700">
                            Não vai no Táxi Dog (tutor leva/traz)
                          </span>
                        ) : resolved.coveredByPackage ? (
                          <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-800">
                            Incluso no Pacote (R$ 0,00)
                          </span>
                        ) : resolved.statusKind === 'charged' ? (
                          <span className="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                            Vai no Táxi · Cobrar {money(resolved.fee)}
                          </span>
                        ) : resolved.statusKind === 'shared_zero' ? (
                          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-900">
                            Vai no Táxi · R$ 0,00 (zerado{resolved.payerPetName && resolved.payerPetName !== pet.name ? ` · cobrado em ${resolved.payerPetName}` : ''})
                          </span>
                        ) : (
                          <span className="rounded-full border border-zinc-200 bg-zinc-100 px-2 py-0.5 text-[10px] font-bold text-zinc-700">
                            Vai no Táxi · R$ 0,00 (zerado)
                          </span>
                        )}
                      </div>

                      {draft.taxiIncluded && !resolved.coveredByPackage && (
                        transportConfig.splitMode === 'per_pet' ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[11px] font-medium text-zinc-600">Valor R$:</span>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              aria-label={`Valor do Táxi Dog para ${pet.name}`}
                              value={draft.taxiFee}
                              onChange={e =>
                                updatePetDraft(pet.id, curr => ({ ...curr, taxiFee: e.target.value }))
                              }
                              className="h-9 w-28 rounded-lg border border-zinc-300 bg-white px-2.5 text-xs font-bold tabular-nums text-zinc-900"
                            />
                            {parseCurrencyInput(draft.taxiFee) > 0 && (
                              <button
                                type="button"
                                onClick={() => updatePetDraft(pet.id, curr => ({ ...curr, taxiFee: '0' }))}
                                className="cursor-pointer rounded-md border border-zinc-200 px-2 py-1 text-[10px] font-semibold text-zinc-600 hover:bg-zinc-100"
                              >
                                Zerar
                              </button>
                            )}
                          </div>
                        ) : (
                          <strong className="shrink-0 tabular-nums text-xs text-zinc-900">
                            {resolved.fee > 0 ? `+ ${money(resolved.fee)}` : 'R$ 0,00'}
                          </strong>
                        )
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Endereço compartilhado do Táxi Dog */}
            {drafts.some(d => d.taxiIncluded) && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <label className="sm:col-span-2">
                    <span className="block text-xs font-medium text-zinc-600 mb-1">
                      <MapPin size={11} className="inline mr-1 text-amber-700" />
                      Endereço (Rua, Av. e Número) *
                    </span>
                    <input
                      type="text"
                      required={transportConfig.enabled && drafts.some(d => d.taxiIncluded)}
                      placeholder="Ex: Heitor de Andrada campos, 274"
                      value={transportConfig.street}
                      onChange={e =>
                        onChangeTransportConfig(prev => ({ ...prev, street: e.target.value }))
                      }
                      className={inputClass}
                    />
                  </label>
                  <label>
                    <span className="block text-xs font-medium text-zinc-600 mb-1">Bairro *</span>
                    <input
                      type="text"
                      required={transportConfig.enabled && drafts.some(d => d.taxiIncluded)}
                      placeholder="Ex: Jd prudencia"
                      value={transportConfig.neighborhood}
                      onChange={e =>
                        onChangeTransportConfig(prev => ({ ...prev, neighborhood: e.target.value }))
                      }
                      className={inputClass}
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label>
                    <span className="block text-xs font-medium text-zinc-600 mb-1">Ponto de Referência / Compl.</span>
                    <input
                      type="text"
                      placeholder="Ex: Próximo ao Campo Orlandão, Ap 12"
                      value={transportConfig.reference}
                      onChange={e =>
                        onChangeTransportConfig(prev => ({ ...prev, reference: e.target.value }))
                      }
                      className={inputClass}
                    />
                  </label>
                  <label>
                    <span className="block text-xs font-medium text-zinc-600 mb-1">Observação do Transporte</span>
                    <input
                      type="text"
                      placeholder="Ex: Interfone estragado, chamar no portão..."
                      value={transportConfig.notes}
                      onChange={e =>
                        onChangeTransportConfig(prev => ({ ...prev, notes: e.target.value }))
                      }
                      className={inputClass}
                    />
                  </label>
                </div>

                {!tutorHasSavedAddress && (
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-amber-50/90 border border-amber-300 cursor-pointer text-xs text-amber-950 font-medium hover:bg-amber-100/70 transition">
                    <input
                      type="checkbox"
                      checked={saveAddressToCustomer}
                      onChange={e => onChangeSaveAddressToCustomer(e.target.checked)}
                      className="mt-0.5 rounded text-teal-800 focus:ring-teal-700"
                    />
                    <div>
                      <span className="font-bold block text-[11px]">
                        Cadastrar este endereço na ficha de {tutorName}?
                      </span>
                      <span className="text-[10px] text-amber-800 leading-tight block">
                        Este cliente ainda não possui endereço registrado. Marque para salvar permanentemente no cadastro dele.
                      </span>
                    </div>
                  </label>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Resumo Financeiro Explícito dos N Agendamentos */}
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/75 p-3.5 space-y-2" aria-live="polite">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-zinc-900">
            <Coins size={16} className="text-[#0d6e5a]" />
            <span>Resumo dos {selectedPets.length} agendamentos a criar</span>
          </div>
          <strong className="text-base font-black tabular-nums text-teal-900">
            Total: {money(summary.grandTotal)}
          </strong>
        </div>
        <div className="space-y-1 border-t border-emerald-200/80 pt-2 text-xs">
          {summary.items.map((item, idx) => (
            <div key={item.petId} className="flex flex-wrap items-center justify-between gap-2 text-zinc-700">
              <span className="min-w-0">
                <strong className="text-zinc-900">{idx + 1}. {item.petName}</strong> · Serviços{' '}
                {money(item.servicesSubtotal)}
                {item.coveredServicesCount > 0 && ` (+${item.coveredServicesCount} por pacote)`}
                {item.taxi.enabled && (
                  <>
                    {' · '}
                    <span className={item.taxi.fee > 0 ? 'font-bold text-amber-900' : 'text-emerald-800 font-semibold'}>
                      {item.taxi.coveredByPackage
                        ? 'Táxi Dog incluso no pacote'
                        : item.taxi.fee > 0
                          ? `Táxi Dog ${money(item.taxi.fee)}`
                          : 'Táxi Dog R$ 0,00 (zerado)'}
                    </span>
                  </>
                )}
              </span>
              <strong className="shrink-0 tabular-nums text-zinc-900">{money(item.total)}</strong>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

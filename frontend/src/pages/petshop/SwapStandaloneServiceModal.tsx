import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Clock, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import {
  formatSwapText,
  money,
  PACKAGE_UPGRADE_SERVICE_ID,
  resolveEffectivePetServicePrice,
  type Appointment,
  type Pet,
  type PetService,
} from './types';
import { inputClass, labelClass, Modal, primaryButton, secondaryButton } from './ui';

export interface SwapStandaloneServiceTarget {
  appointmentId: string;
  appointmentStatus: string;
  appointmentIsPaid: boolean;
  pet?: Pet | null;
  serviceRowId: string;
  oldServiceId?: string | null;
  oldServiceName: string;
  oldServicePrice: number;
  oldDurationMinutes: number;
  isPostPaymentExtra: boolean;
  currentProfessionalId?: string | null;
}

interface SwapStandaloneOperatorOption {
  id: string;
  name: string;
  active: boolean;
  jobTitle?: string | null;
}

interface SwapStandaloneServiceModalProps {
  target: SwapStandaloneServiceTarget | null;
  services: PetService[];
  operators: SwapStandaloneOperatorOption[];
  onClose: () => void;
  onSuccess: (payload: { appointment: Appointment; payNow?: boolean }) => void;
}

const QUICK_REASONS = [
  'Tutor pediu outro serviço no dia',
  'Porte/pelagem diferente na avaliação',
  'Serviço lançado incorreto na agenda',
];

function parseMoneyInput(raw: string): number | null {
  const cleaned = String(raw || '').trim().replace(/[^\d.,]/g, '').replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

/** Modal enxuto para trocar o serviço de um atendimento avulso ou adicional sem quebrar agenda, etapas, comanda ou comissões. */
export function SwapStandaloneServiceModal({
  target,
  services,
  operators,
  onClose,
  onSuccess,
}: SwapStandaloneServiceModalProps) {
  const [search, setSearch] = useState('');
  const [newServiceId, setNewServiceId] = useState('');
  const [priceInput, setPriceInput] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [reason, setReason] = useState('');
  const [payNow, setPayNow] = useState(false);
  const [saving, setSaving] = useState(false);

  const candidates = useMemo(() => {
    const list = services.filter(
      s => s.active !== false && s.id !== PACKAGE_UPGRADE_SERVICE_ID && s.id !== target?.oldServiceId,
    );
    const term = search.trim().toLowerCase();
    if (!term) return list;
    return list.filter(s => s.name.toLowerCase().includes(term));
  }, [services, target?.oldServiceId, search]);

  const selectedService = useMemo(
    () => services.find(s => s.id === newServiceId) || null,
    [services, newServiceId],
  );

  const effectivePreview = useMemo(() => {
    if (!selectedService) return null;
    return resolveEffectivePetServicePrice(selectedService, target?.pet);
  }, [selectedService, target?.pet]);

  useEffect(() => {
    if (!target) return;
    setSearch('');
    setNewServiceId('');
    setPriceInput('');
    setProfessionalId(target.currentProfessionalId || '');
    setReason('');
    setPayNow(false);
    setSaving(false);
  }, [target]);

  useEffect(() => {
    if (!selectedService || !target) return;
    const eff = resolveEffectivePetServicePrice(selectedService, target.pet);
    setPriceInput(Number(eff.price || 0).toFixed(2).replace('.', ','));
  }, [selectedService, target]);

  const parsedPrice = useMemo(() => parseMoneyInput(priceInput), [priceInput]);
  const deltaAmount =
    target && parsedPrice !== null
      ? Math.round((parsedPrice - Number(target.oldServicePrice || 0)) * 100) / 100
      : null;

  if (!target) return null;

  const canOfferImmediateCharge =
    !target.appointmentIsPaid && (target.appointmentStatus === 'ready' || target.isPostPaymentExtra);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!newServiceId || parsedPrice === null || saving) return;

    setSaving(true);
    try {
      const payload: {
        newServiceId: string;
        price: number;
        professionalId?: string | null;
        reason?: string;
      } = {
        newServiceId,
        price: parsedPrice,
      };

      const initialProf = target.currentProfessionalId || '';
      if (professionalId !== initialProf) {
        payload.professionalId = professionalId || null;
      }
      if (reason.trim()) {
        payload.reason = reason.trim();
      }

      const res = await api.post<{ appointment: Appointment }>(
        `/petshop/appointments/${target.appointmentId}/services/${target.serviceRowId}/swap`,
        payload,
      );

      toast.success(`Serviço trocado para "${selectedService?.name || 'novo serviço'}"!`);
      onSuccess({
        appointment: res.data.appointment,
        payNow: canOfferImmediateCharge ? payNow : false,
      });
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível trocar o serviço deste atendimento.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Trocar serviço · ${target.pet?.name || 'Pet'}`}
      subtitle={`Atual: ${formatSwapText(target.oldServiceName)}`}
      onClose={() => {
        if (!saving) onClose();
      }}
      maxWidth="sm:max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Resumo do serviço atual */}
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-zinc-500 font-medium">Serviço atual no atendimento</span>
            <span className="font-bold text-zinc-900 tabular-nums">
              {money(target.oldServicePrice)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <strong className="text-zinc-800 truncate">{formatSwapText(target.oldServiceName)}</strong>
            {target.oldDurationMinutes > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 shrink-0">
                <Clock size={11} aria-hidden="true" />
                {target.oldDurationMinutes} min
              </span>
            )}
          </div>
        </div>

        {/* Seleção do novo serviço */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className={labelClass} htmlFor="swap-standalone-service-select">
              Novo serviço *
            </label>
            {services.length > 8 && (
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Filtrar serviço..."
                disabled={saving}
                className="w-40 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-800 focus:border-teal-600 focus:outline-none"
              />
            )}
          </div>

          <select
            id="swap-standalone-service-select"
            value={newServiceId}
            onChange={e => setNewServiceId(e.target.value)}
            disabled={saving}
            className={inputClass}
            required
          >
            <option value="">Selecione o novo serviço...</option>
            {candidates.map(s => {
              const eff = resolveEffectivePetServicePrice(s, target.pet);
              return (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.serviceType === 'COMBO' ? ' [Combo]' : ''} — {money(eff.price)}
                  {eff.duration > 0 ? ` (${eff.duration} min)` : ''}
                </option>
              );
            })}
          </select>

          {candidates.length === 0 && (
            <p className="text-[11px] text-amber-700">
              Nenhum outro serviço ativo encontrado para este filtro.
            </p>
          )}
        </div>

        {/* Preview comparativo + edição de valor + profissional */}
        {selectedService && effectivePreview && (
          <div className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-zinc-800 min-w-0">
                <span className="truncate text-zinc-500 line-through">
                  {formatSwapText(target.oldServiceName)}
                </span>
                <ArrowRight size={12} className="shrink-0 text-sky-700" aria-hidden="true" />
                <span className="truncate text-sky-950 font-bold">{selectedService.name}</span>
              </div>
              {effectivePreview.variantLabel && (
                <span className="rounded-md bg-white border border-sky-200 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                  {effectivePreview.variantLabel}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="swap-standalone-price-input">
                  Valor a cobrar (R$) *
                </label>
                <input
                  id="swap-standalone-price-input"
                  type="text"
                  inputMode="decimal"
                  value={priceInput}
                  onChange={e => setPriceInput(e.target.value)}
                  onFocus={e => e.target.select()}
                  disabled={saving}
                  className={`${inputClass} font-bold tabular-nums bg-white`}
                  required
                />
                {deltaAmount !== null && (
                  <p
                    className={`mt-1 text-[11px] font-semibold tabular-nums ${
                      deltaAmount > 0
                        ? 'text-amber-800'
                        : deltaAmount < 0
                        ? 'text-emerald-700'
                        : 'text-zinc-600'
                    }`}
                  >
                    {deltaAmount === 0
                      ? 'Mesmo valor do serviço anterior'
                      : deltaAmount > 0
                      ? `Diferença: +${money(deltaAmount)}`
                      : `Diferença: -${money(Math.abs(deltaAmount))}`}
                  </p>
                )}
              </div>

              <div>
                <label className={labelClass} htmlFor="swap-standalone-prof-select">
                  Profissional responsável
                </label>
                <select
                  id="swap-standalone-prof-select"
                  value={professionalId}
                  onChange={e => setProfessionalId(e.target.value)}
                  disabled={saving}
                  className={`${inputClass} bg-white`}
                >
                  <option value="">Sem profissional definido</option>
                  {operators
                    .filter(op => op.active)
                    .map(op => (
                      <option key={op.id} value={op.id}>
                        {op.name}
                        {op.jobTitle ? ` · ${op.jobTitle}` : ''}
                      </option>
                    ))}
                </select>
                {target.appointmentStatus !== 'ready' && effectivePreview.duration > 0 && (
                  <p className="mt-1 text-[11px] text-zinc-600">
                    Duração prevista: <strong>{effectivePreview.duration} min</strong>
                  </p>
                )}
              </div>
            </div>

            <p className="text-[11px] text-sky-900">
              As etapas na agenda, duração{target.appointmentStatus === 'ready' ? '' : '/horário final'}, comanda em aberto e comissões pendentes serão ajustadas automaticamente.
            </p>
          </div>
        )}

        {/* Motivo da troca */}
        <div className="space-y-1.5">
          <label className={labelClass} htmlFor="swap-standalone-reason">
            Motivo da troca (opcional)
          </label>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_REASONS.map(opt => (
              <button
                key={opt}
                type="button"
                disabled={saving}
                onClick={() => setReason(curr => (curr === opt ? '' : opt))}
                className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  reason === opt
                    ? 'border-teal-600 bg-teal-50 text-teal-900 font-semibold'
                    : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
          <input
            id="swap-standalone-reason"
            type="text"
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder="Ex.: Tutor preferiu tosa na máquina no check-in"
            disabled={saving}
            className={inputClass}
          />
        </div>

        {canOfferImmediateCharge && selectedService && (
          <label className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-950 cursor-pointer">
            <input
              type="checkbox"
              checked={payNow}
              onChange={e => setPayNow(e.target.checked)}
              disabled={saving}
              className="h-4 w-4 accent-teal-700"
            />
            <span>Abrir cobrança logo após trocar o serviço</span>
          </label>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-200">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className={secondaryButton}
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={!newServiceId || parsedPrice === null || saving}
            className={primaryButton}
          >
            {saving ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                Trocando...
              </>
            ) : (
              <>
                <RefreshCw size={14} />
                Confirmar troca
                {selectedService && parsedPrice !== null && (
                  <Check size={13} className="opacity-75" />
                )}
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}

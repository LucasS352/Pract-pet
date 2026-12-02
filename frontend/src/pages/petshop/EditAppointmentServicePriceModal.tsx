import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, Loader2, PackageCheck, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatSwapText, money } from './types';
import { inputClass, labelClass, Modal, primaryButton, secondaryButton } from './ui';

export interface EditAppointmentServicePriceTarget {
  appointmentId: string;
  serviceRowId: string;
  serviceName: string;
  petName: string;
  currentAmount: number;
  isBundledIntoPackage: boolean;
  packageName?: string | null;
}

interface EditAppointmentServicePriceModalProps {
  target: EditAppointmentServicePriceTarget | null;
  onClose: () => void;
  onSuccess: (updatedAppointment: any, meta: { previousAmount: number; nextAmount: number; isBundledIntoPackage: boolean }) => void | Promise<void>;
}

const QUICK_REASONS = [
  'Valor lançado incorreto',
  'Ajuste combinado com o tutor',
];

function parseMoneyInput(raw: string): number | null {
  const cleaned = String(raw || '').trim().replace(/[^\d.,]/g, '').replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

/** Modal enxuto para corrigir o valor de um adicional ou diferença da troca (avulso ou somado ao pacote pendente). */
export function EditAppointmentServicePriceModal({
  target,
  onClose,
  onSuccess,
}: EditAppointmentServicePriceModalProps) {
  const [priceInput, setPriceInput] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!target) return;
    setPriceInput(Number(target.currentAmount || 0).toFixed(2).replace('.', ','));
    setReason('');
    setSaving(false);
  }, [target]);

  const parsedPrice = useMemo(() => parseMoneyInput(priceInput), [priceInput]);
  const prevCents = target ? Math.round(Number(target.currentAmount || 0) * 100) : 0;
  const nextCents = parsedPrice !== null ? Math.round(parsedPrice * 100) : null;
  const deltaAmount = nextCents !== null ? (nextCents - prevCents) / 100 : 0;
  const hasChanged = nextCents !== null && nextCents !== prevCents;

  if (!target) return null;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (parsedPrice === null || !hasChanged || saving) return;

    setSaving(true);
    try {
      const { data: updated } = await api.patch(
        `/petshop/appointments/${target.appointmentId}/services/${target.serviceRowId}/price`,
        {
          price: parsedPrice,
          reason: reason.trim() || undefined,
        },
      );
      await onSuccess(updated, {
        previousAmount: target.currentAmount,
        nextAmount: parsedPrice,
        isBundledIntoPackage: target.isBundledIntoPackage,
      });
      toast.success(
        target.isBundledIntoPackage
          ? `Valor ajustado para ${money(parsedPrice)} e atualizado no pacote!`
          : `Valor ajustado para ${money(parsedPrice)}!`,
      );
    } catch (error: any) {
      toast.error(error?.response?.data?.message || 'Não foi possível atualizar o valor deste item.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`Editar valor · ${target.petName}`}
      subtitle={formatSwapText(target.serviceName)}
      onClose={() => {
        if (!saving) onClose();
      }}
      maxWidth="sm:max-w-md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-zinc-600 font-medium">Valor atual registrado:</span>
            <strong className="text-sm font-bold text-zinc-900 tabular-nums">{money(target.currentAmount)}</strong>
          </div>
          {target.isBundledIntoPackage && (
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-800 pt-0.5">
              <PackageCheck size={13} aria-hidden="true" />
              <span>
                Somado ao pacote{target.packageName ? `: ${target.packageName}` : ''} (pagamento pendente)
              </span>
            </div>
          )}
        </div>

        <div>
          <label className={labelClass} htmlFor="edit-service-price-input">
            Novo valor correto (R$) *
          </label>
          <div className="relative">
            <Pencil size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
            <input
              id="edit-service-price-input"
              type="text"
              inputMode="decimal"
              autoFocus
              onFocus={e => e.target.select()}
              value={priceInput}
              onChange={e => setPriceInput(e.target.value)}
              placeholder="0,00"
              disabled={saving}
              className={`${inputClass} pl-9 font-bold tabular-nums`}
              required
            />
          </div>
        </div>

        {nextCents !== null && hasChanged && (
          <div
            className={`rounded-xl border px-3 py-2.5 text-xs ${
              deltaAmount > 0
                ? 'border-amber-200 bg-amber-50/80 text-amber-950'
                : 'border-emerald-200 bg-emerald-50/80 text-emerald-950'
            }`}
          >
            {target.isBundledIntoPackage ? (
              parsedPrice === 0 ? (
                <p>
                  Os <strong>{money(target.currentAmount)}</strong> serão abatidos do contrato e da comanda pendente do pacote
                  {target.packageName ? ` (${target.packageName})` : ''}.
                </p>
              ) : (
                <p>
                  Diferença de{' '}
                  <strong>
                    {deltaAmount > 0 ? `+${money(deltaAmount)}` : `-${money(Math.abs(deltaAmount))}`}
                  </strong>{' '}
                  será {deltaAmount > 0 ? 'somada ao' : 'abatida do'} contrato e da comanda pendente do pacote
                  {target.packageName ? ` (${target.packageName})` : ''}.
                </p>
              )
            ) : (
              <p>
                O valor deste item no atendimento passará de <strong>{money(target.currentAmount)}</strong> para{' '}
                <strong>{money(parsedPrice ?? 0)}</strong>.
              </p>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <label className={labelClass} htmlFor="edit-service-price-reason">
            Motivo do ajuste (opcional)
          </label>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_REASONS.map(opt => (
              <button
                key={opt}
                type="button"
                disabled={saving}
                onClick={() => setReason(opt)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  reason === opt
                    ? 'border-teal-600 bg-teal-50 text-teal-900'
                    : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
          <input
            id="edit-service-price-reason"
            type="text"
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder="Ex: Era R$ 35,00 e foi lançado R$ 30,00"
            disabled={saving}
            className={inputClass}
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-100">
          <button
            type="button"
            className={secondaryButton}
            disabled={saving}
            onClick={onClose}
          >
            Cancelar
          </button>
          <button
            type="submit"
            className={primaryButton}
            disabled={saving || parsedPrice === null || !hasChanged}
          >
            {saving ? (
              <>
                <Loader2 size={14} className="animate-spin" /> Salvando...
              </>
            ) : (
              <>
                <Check size={14} /> Salvar novo valor
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}

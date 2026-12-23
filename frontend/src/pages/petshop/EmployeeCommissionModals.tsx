import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { PetService, PetshopStageItem } from './types';
import {
  calculateDesiredFinalDelta,
  computeCommissionRowNet,
  roundCommissionMoney,
  type EmployeeCommissionRow,
  type OperatorCommissionSummary,
} from './commission-employee-history';
import { formatCommissionBrl, PET_SIZE_OPTIONS, resolveStageLabel } from './commissionRulesUtils';
import { inputClass, labelClass, Modal, primaryButton, secondaryButton } from './ui';

export type EmployeeRuleDraft = {
  ruleId: string | null;
  stageKey: string;
  serviceId: string;
  size: string;
  kind: 'FIXED' | 'PERCENT' | 'NONE';
  value: string;
};

const ADJUST_REASON_CHIPS = [
  'Ajuste combinado com a equipe',
  'Diferença de porte do pet',
  'Bonificação por atendimento',
  'Correção de lançamento',
];

const REVERSE_REASON_CHIPS = [
  'Etapa executada por outro profissional',
  'Lançamento duplicado',
  'Atendimento cancelado / estornado',
];

export function AdjustCommissionLaunchModal({
  row,
  stages,
  onClose,
  onSaved,
}: {
  row: EmployeeCommissionRow | null;
  stages: PetshopStageItem[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [mode, setMode] = useState<'final' | 'add' | 'subtract'>('final');
  const [inputValue, setInputValue] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!row) return;
    const { netAmount } = computeCommissionRowNet(row);
    setMode('final');
    setInputValue(netAmount.toFixed(2));
    setReason('');
  }, [row]);

  if (!row) return null;

  const { baseCommission, adjustmentsSum, netAmount } = computeCommissionRowNet(row);
  const parsedValue = Number(String(inputValue || '0').replace(',', '.'));
  const validNumber = Number.isFinite(parsedValue) && parsedValue >= 0;

  let delta = 0;
  if (validNumber) {
    if (mode === 'final') {
      delta = calculateDesiredFinalDelta(row, parsedValue);
    } else if (mode === 'add') {
      delta = roundCommissionMoney(parsedValue);
    } else {
      delta = roundCommissionMoney(-parsedValue);
    }
  }

  const resultingNet = roundCommissionMoney(netAmount + delta);
  const negativeResult = resultingNet < 0;
  const canSubmit = validNumber && Math.abs(delta) >= 0.01 && !negativeResult && reason.trim().length > 0 && !submitting;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await api.post(`/petshop/commissions/${row.id}/correct`, {
        amount: delta.toFixed(2),
        reason: reason.trim(),
      });
      toast.success('Ajuste registrado com sucesso no histórico!');
      onClose();
      await onSaved();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível registrar o ajuste.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="Ajustar Valor da Comissão"
      subtitle={`${row.operator?.name || 'Colaborador'} · ${row.appointment?.pet?.name || 'Pet'} · ${row.appointmentService?.nameSnapshot}`}
      onClose={() => {
        if (!submitting) onClose();
      }}
      maxWidth="sm:max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/80 p-3 text-xs space-y-1">
          <div className="flex items-center justify-between text-zinc-600">
            <span>Etapa: <strong>{resolveStageLabel(row.stageKey, stages)}</strong></span>
            <span>Comissão base: <strong>{formatCommissionBrl(baseCommission)}</strong></span>
          </div>
          {Math.abs(adjustmentsSum) >= 0.01 && (
            <div className="flex items-center justify-between text-zinc-600">
              <span>Ajustes anteriores:</span>
              <strong className={adjustmentsSum >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                {adjustmentsSum >= 0 ? '+' : ''}{formatCommissionBrl(adjustmentsSum)}
              </strong>
            </div>
          )}
          <div className="flex items-center justify-between border-t border-zinc-200/80 pt-1.5 text-sm font-bold text-zinc-900">
            <span>Valor líquido atual</span>
            <span>{formatCommissionBrl(netAmount)}</span>
          </div>
        </div>

        <div>
          <span className={labelClass}>Forma do ajuste</span>
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'final' as const, label: 'Definir valor final' },
              { id: 'add' as const, label: '+ Acréscimo' },
              { id: 'subtract' as const, label: '- Desconto' },
            ].map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setMode(opt.id);
                  setInputValue(opt.id === 'final' ? netAmount.toFixed(2) : '');
                }}
                className={`h-9 rounded-lg border px-2 text-xs font-semibold transition cursor-pointer ${
                  mode === opt.id
                    ? 'border-[#0d6e5a] bg-[#e6f4ef] text-[#0d6e5a]'
                    : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className={labelClass} htmlFor="adjust-comm-amount">
            {mode === 'final'
              ? 'Novo valor líquido desejado (R$) *'
              : mode === 'add'
                ? 'Valor a acrescentar (R$) *'
                : 'Valor a descontar (R$) *'}
          </label>
          <input
            id="adjust-comm-amount"
            type="number"
            min="0"
            step="0.01"
            autoFocus
            onFocus={e => e.target.select()}
            value={inputValue}
            onChange={e => setInputValue(e.target.value)}
            disabled={submitting}
            placeholder="0.00"
            className={`${inputClass} font-bold tabular-nums`}
            required
          />
        </div>

        <div
          className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${
            negativeResult
              ? 'border-rose-300 bg-rose-50 text-rose-800'
              : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
          }`}
        >
          <span>
            Diferença lançada:{' '}
            <strong className="tabular-nums">
              {delta >= 0 ? '+' : ''}
              {formatCommissionBrl(delta)}
            </strong>
          </span>
          <span>
            Final após ajuste:{' '}
            <strong className="text-sm tabular-nums">{formatCommissionBrl(resultingNet)}</strong>
          </span>
        </div>

        {negativeResult && (
          <p className="text-xs font-semibold text-rose-600">
            O valor líquido final do lançamento não pode ficar negativo.
          </p>
        )}

        <div>
          <label className={labelClass} htmlFor="adjust-comm-reason">
            Motivo do ajuste auditável *
          </label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {ADJUST_REASON_CHIPS.map(chip => (
              <button
                key={chip}
                type="button"
                onClick={() => setReason(chip)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  reason === chip
                    ? 'border-[#0d6e5a] bg-[#e6f4ef] text-[#0d6e5a]'
                    : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                }`}
              >
                {chip}
              </button>
            ))}
          </div>
          <input
            id="adjust-comm-reason"
            type="text"
            value={reason}
            onChange={e => setReason(e.target.value)}
            disabled={submitting}
            placeholder="Descreva o motivo deste ajuste..."
            className={inputClass}
            required
          />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-3">
          <button type="button" onClick={onClose} disabled={submitting} className={secondaryButton}>
            Cancelar
          </button>
          <button type="submit" disabled={!canSubmit} className={primaryButton}>
            {submitting ? 'Salvando...' : 'Confirmar ajuste'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ReverseCommissionLaunchModal({
  row,
  stages,
  onClose,
  onReversed,
}: {
  row: EmployeeCommissionRow | null;
  stages: PetshopStageItem[];
  onClose: () => void;
  onReversed: () => Promise<void> | void;
}) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (row) setReason('');
  }, [row]);

  if (!row) return null;

  const { netAmount } = computeCommissionRowNet(row);
  const canSubmit = reason.trim().length > 0 && !submitting;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await api.post(`/petshop/commissions/${row.id}/reverse`, {
        reason: reason.trim(),
      });
      toast.success('Comissão estornada com registro auditável.');
      onClose();
      await onReversed();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível estornar a comissão.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="Estornar Comissão"
      subtitle={`${row.operator?.name || 'Colaborador'} · ${row.appointment?.pet?.name || 'Pet'} · ${resolveStageLabel(row.stageKey, stages)}`}
      onClose={() => {
        if (!submitting) onClose();
      }}
      maxWidth="sm:max-w-md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-950 space-y-1">
          <p className="font-semibold">
            Serviço: {row.appointmentService?.nameSnapshot} · Valor: {formatCommissionBrl(netAmount)}
          </p>
          <p className="text-rose-800">
            O lançamento será marcado como <strong>Estornado</strong>. Caso já esteja pago, um lançamento de compensação negativo será registrado para o próximo fechamento.
          </p>
        </div>

        <div>
          <label className={labelClass} htmlFor="reverse-comm-reason">
            Motivo do estorno *
          </label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {REVERSE_REASON_CHIPS.map(chip => (
              <button
                key={chip}
                type="button"
                onClick={() => setReason(chip)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  reason === chip
                    ? 'border-rose-400 bg-rose-50 text-rose-800'
                    : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                }`}
              >
                {chip}
              </button>
            ))}
          </div>
          <input
            id="reverse-comm-reason"
            type="text"
            autoFocus
            value={reason}
            onChange={e => setReason(e.target.value)}
            disabled={submitting}
            placeholder="Informe o motivo do estorno..."
            className={inputClass}
            required
          />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-3">
          <button type="button" onClick={onClose} disabled={submitting} className={secondaryButton}>
            Voltar
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="min-h-11 cursor-pointer rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Estornando...' : 'Confirmar estorno'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function EmployeeRuleEditorModal({
  draft,
  operator,
  services,
  stages,
  onClose,
  onSaved,
}: {
  draft: EmployeeRuleDraft | null;
  operator: OperatorCommissionSummary | null;
  services: PetService[];
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [form, setForm] = useState<EmployeeRuleDraft | null>(draft);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setForm(draft);
  }, [draft]);

  if (!form || !operator) return null;

  const pendingCount = operator.recalculablePendingCount;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.stageKey) {
      toast.error('Selecione a etapa.');
      return;
    }
    const normalizedVal =
      form.kind === 'NONE'
        ? '0'
        : String(Number(String(form.value || '0').replace(',', '.')) || 0);

    setSaving(true);
    try {
      const res = await api.post<{ recalculatedPendingCount?: number }>('/petshop/commissions/rules', {
        stageKey: form.stageKey,
        serviceId: form.serviceId || null,
        operatorId: operator.id,
        recalculatePending: true,
        size: form.size || 'all',
        kind: form.kind,
        value: normalizedVal,
      });

      const recalcCount = Number(res.data?.recalculatedPendingCount || 0);
      const recalcText =
        recalcCount > 0
          ? ` (${recalcCount} lançamento(s) pendente(s) atualizado(s) automaticamente)`
          : '';

      toast.success(`Regra de ${operator.name} salva${recalcText}!`);
      onClose();
      await onSaved();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível salvar a regra.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={form.ruleId ? `Editar regra de ${operator.name}` : `Definir comissão para ${operator.name}`}
      subtitle="Regras exclusivas por profissional têm prioridade máxima sobre as regras gerais da loja."
      onClose={() => {
        if (!saving) onClose();
      }}
      maxWidth="sm:max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-[#0d6e5a]/25 bg-[#e6f4ef]/60 px-3.5 py-2.5 text-xs text-zinc-800">
          Profissional vinculada: <strong className="text-[#0d6e5a]">{operator.name}</strong>
          {operator.jobTitle ? <span className="text-zinc-500"> · {operator.jobTitle}</span> : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className={labelClass} htmlFor="emp-rule-stage">
              Etapa rastreada *
            </label>
            <select
              id="emp-rule-stage"
              value={form.stageKey}
              onChange={e => setForm(curr => (curr ? { ...curr, stageKey: e.target.value } : curr))}
              disabled={saving}
              className={inputClass}
              required
            >
              <option value="">Selecione</option>
              {stages
                .filter(s => s.trackProfessional)
                .map(s => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className={labelClass} htmlFor="emp-rule-service">
              Serviço
            </label>
            <select
              id="emp-rule-service"
              value={form.serviceId}
              onChange={e => setForm(curr => (curr ? { ...curr, serviceId: e.target.value } : curr))}
              disabled={saving}
              className={inputClass}
            >
              <option value="">Todos os serviços deste profissional</option>
              {services
                .filter(s => s.serviceType !== 'COMBO')
                .map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className={labelClass} htmlFor="emp-rule-size">
              Porte do Pet
            </label>
            <select
              id="emp-rule-size"
              value={form.size}
              onChange={e => setForm(curr => (curr ? { ...curr, size: e.target.value } : curr))}
              disabled={saving}
              className={inputClass}
            >
              {PET_SIZE_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={labelClass} htmlFor="emp-rule-kind">
              Tipo de comissão
            </label>
            <select
              id="emp-rule-kind"
              value={form.kind}
              onChange={e =>
                setForm(curr =>
                  curr
                    ? {
                        ...curr,
                        kind: e.target.value as EmployeeRuleDraft['kind'],
                        value: e.target.value === 'NONE' ? '0' : curr.value,
                      }
                    : curr,
                )
              }
              disabled={saving}
              className={inputClass}
            >
              <option value="FIXED">Valor fixo absoluto (R$)</option>
              <option value="PERCENT">Percentual (%)</option>
              <option value="NONE">Sem comissão</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="emp-rule-value">
              {form.kind === 'PERCENT' ? 'Percentual (%)' : 'Valor fixo por execução (R$)'}
            </label>
            <input
              id="emp-rule-value"
              type="number"
              min="0"
              max={form.kind === 'PERCENT' ? 100 : undefined}
              step="0.01"
              autoFocus
              onFocus={e => e.target.select()}
              value={form.value}
              onChange={e => setForm(curr => (curr ? { ...curr, value: e.target.value } : curr))}
              disabled={saving || form.kind === 'NONE'}
              className={`${inputClass} font-bold tabular-nums`}
              required={form.kind !== 'NONE'}
            />
          </div>
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950">
          <strong>Atualização automática:</strong> ao salvar, agendamentos em aberto{pendingCount > 0 ? ` e os ${pendingCount} lançamento(s) pendente(s) de ${operator.name}` : ' e próximos atendimentos'} passam a usar a nova regra automaticamente (lançamentos aprovados/pagos permanecem intactos).
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-3">
          <button type="button" onClick={onClose} disabled={saving} className={secondaryButton}>
            Cancelar
          </button>
          <button type="submit" disabled={saving} className={primaryButton}>
            {saving ? 'Salvando...' : 'Salvar regra do profissional'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

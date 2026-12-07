import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Layers, Search, ShieldCheck, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { PetService, PetshopStageItem } from './types';
import {
  buildApplyTargetsForStage,
  type CommissionOperatorRef,
  type CommissionRuleRecord,
  type StageCommissionTemplateRule,
} from './commission-service-table';

export interface ApplyCommissionSourcePayload {
  stageKey: string;
  stageLabel: string;
  operatorId: string | null;
  operatorName: string;
  summaryText: string;
  templateRules: StageCommissionTemplateRule[];
  sourceServiceIds: string[];
}

interface ApplyCommissionToServicesModalProps {
  source: ApplyCommissionSourcePayload | null;
  services: PetService[];
  rules: CommissionRuleRecord[];
  operators: CommissionOperatorRef[];
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>;
  onClose: () => void;
  onApplied: () => Promise<void> | void;
}

/** Modal compartilhado com flags para marcar e desmarcar quais serviços individuais aplicam a comissão desta etapa. */
export function ApplyCommissionToServicesModal({
  source,
  services,
  rules,
  operators,
  stages,
  onClose,
  onApplied,
}: ApplyCommissionToServicesModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [showOtherServices, setShowOtherServices] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const targets = useMemo(() => {
    if (!source) return [];
    return buildApplyTargetsForStage({
      services,
      rules,
      operators,
      stages,
      stageKey: source.stageKey,
      operatorId: source.operatorId,
      templateRules: source.templateRules,
      sourceServiceIds: source.sourceServiceIds,
    });
  }, [source, services, rules, operators, stages]);

  // Pré-seleciona só ao abrir para uma nova origem: recarregar regras/serviços com o modal aberto
  // não pode apagar o que o usuário já marcou.
  const initializedSourceRef = useRef<typeof source>(null);
  useEffect(() => {
    if (!source) {
      initializedSourceRef.current = null;
      return;
    }
    if (initializedSourceRef.current === source) return;
    initializedSourceRef.current = source;
    setSelectedIds(targets.filter(t => t.defaultSelected).map(t => t.serviceId));
    setSearchTerm('');
    setShowOtherServices(false);
  }, [source, targets]);

  if (!source) return null;

  const selectedSet = new Set(selectedIds);
  const initiallyAppliedIds = new Set(targets.filter(t => t.alreadyAppliesPattern).map(t => t.serviceId));

  const stageEligibleTargets = targets.filter(t => t.usesStage);
  const withoutDifferentRuleTargets = stageEligibleTargets.filter(t => !t.hasOwnSpecificRule);
  const nonStageCount = targets.filter(t => !t.usesStage).length;

  const normalizedQuery = searchTerm.trim().toLowerCase();
  const visibleTargets = targets.filter(t => {
    if (!showOtherServices && !t.usesStage) return false;
    if (!normalizedQuery) return true;
    return `${t.serviceName} ${t.category}`.toLowerCase().includes(normalizedQuery);
  });

  const toApplyIds = selectedIds.filter(id => !initiallyAppliedIds.has(id));
  const toRemoveIds = Array.from(initiallyAppliedIds).filter(id => !selectedSet.has(id));
  const overwriteCount = targets.filter(
    t => selectedSet.has(t.serviceId) && t.hasOwnSpecificRule,
  ).length;
  const hasPendingChanges = toApplyIds.length > 0 || toRemoveIds.length > 0;

  const toggleService = (serviceId: string) => {
    setSelectedIds(curr =>
      curr.includes(serviceId) ? curr.filter(id => id !== serviceId) : [...curr, serviceId],
    );
  };

  const handleApply = async () => {
    if (!hasPendingChanges) {
      toast.info('Marque ou desmarque ao menos um serviço para salvar.');
      return;
    }

    setSubmitting(true);
    try {
      const payloadRules = source.templateRules.map(r => ({
        size: r.size || 'all',
        kind: r.kind,
        value: r.kind === 'NONE' ? '0' : String(Number(r.value || 0)),
      }));
      const res = await api.post('/petshop/commissions/rules/apply-bulk', {
        stageKey: source.stageKey,
        operatorId: source.operatorId || null,
        targetServiceIds: toApplyIds,
        removeServiceIds: toRemoveIds,
        rules: payloadRules,
      });
      const updatedCount = Number(res.data?.updatedServicesCount || 0);
      const removedCount = Number(res.data?.removedServicesCount || 0);
      const recalcCount = Number(res.data?.recalculatedPendingCount || 0);
      const recalcSuffix = recalcCount > 0 ? ` (${recalcCount} pendente(s) atualizado(s))` : '';
      if (updatedCount > 0 && removedCount > 0) {
        toast.success(
          `"${source.stageLabel}": aplicada em ${updatedCount} serviço(s) e removida de ${removedCount}${recalcSuffix}.`,
        );
      } else if (removedCount > 0) {
        toast.success(
          `Comissão de "${source.stageLabel}" removida de ${removedCount} ${removedCount === 1 ? 'serviço' : 'serviços'}${recalcSuffix}.`,
        );
      } else {
        toast.success(
          `Comissão de "${source.stageLabel}" aplicada em ${updatedCount} ${updatedCount === 1 ? 'serviço' : 'serviços'}${recalcSuffix}!`,
        );
      }
      await onApplied();
      onClose();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível salvar a seleção dos serviços.');
    } finally {
      setSubmitting(false);
    }
  };

  let submitLabel = 'Nenhuma alteração pendente';
  if (submitting) {
    submitLabel = 'Salvando...';
  } else if (toApplyIds.length > 0 && toRemoveIds.length > 0) {
    submitLabel = `Aplicar (+${toApplyIds.length}) e remover (-${toRemoveIds.length})`;
  } else if (toApplyIds.length > 0) {
    submitLabel = `Aplicar em +${toApplyIds.length} ${toApplyIds.length === 1 ? 'serviço' : 'serviços'}`;
  } else if (toRemoveIds.length > 0) {
    submitLabel = `Remover de ${toRemoveIds.length} ${toRemoveIds.length === 1 ? 'serviço' : 'serviços'}`;
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 pt-[max(1rem,env(safe-area-inset-top,0px))] pb-[max(1rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xs">
      <div className="relative flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-2rem)]">
        <div className="flex items-start justify-between gap-3 border-b border-zinc-100 bg-zinc-50/80 px-5 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-100/80 text-teal-800 ring-1 ring-teal-200">
              <Layers size={19} />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-zinc-900 sm:text-base">
                Marcar serviços com esta comissão
              </h3>
              <p className="text-xs text-zinc-500">
                Etapa: <strong className="text-zinc-700">{source.stageLabel}</strong> ·{' '}
                {source.operatorName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !submitting && onClose()}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-700"
            aria-label="Fechar"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <div className="rounded-xl border border-emerald-200/90 bg-emerald-50/70 p-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-900">
              <ShieldCheck size={14} className="shrink-0 text-emerald-700" />
              Comissão padrão desta seleção:
            </div>
            <p className="text-xs font-extrabold text-zinc-900 tabular-nums">
              {source.summaryText}
            </p>
            <p className="text-[11px] leading-relaxed text-emerald-950/90">
              Marque os serviços que devem receber esta comissão ou desmarque para retirar de um
              serviço específico. Cada serviço mantém edição individual na Tabela de Comissões.
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-zinc-800">
                Serviços desta etapa ({selectedIds.length} de {stageEligibleTargets.length} marcado
                {selectedIds.length === 1 ? '' : 's'})
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={submitting || withoutDifferentRuleTargets.length === 0}
                  onClick={() => setSelectedIds(withoutDifferentRuleTargets.map(t => t.serviceId))}
                  className="rounded-lg bg-[#0d6e5a] px-2.5 py-1 text-[11px] font-bold text-white transition hover:bg-[#0b5c4b] disabled:opacity-45 cursor-pointer"
                >
                  Aplicar nos sem regra ({withoutDifferentRuleTargets.length})
                </button>
                <button
                  type="button"
                  disabled={submitting || stageEligibleTargets.length === 0}
                  onClick={() => setSelectedIds(stageEligibleTargets.map(t => t.serviceId))}
                  className="rounded-lg border border-teal-200 bg-teal-50/70 px-2.5 py-1 text-[11px] font-semibold text-teal-800 transition hover:bg-teal-100 disabled:opacity-45 cursor-pointer"
                >
                  Marcar todos ({stageEligibleTargets.length})
                </button>
                <button
                  type="button"
                  disabled={submitting || selectedIds.length === 0}
                  onClick={() => setSelectedIds([])}
                  className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-500 transition hover:bg-zinc-100 disabled:opacity-45 cursor-pointer"
                >
                  Desmarcar todos
                </button>
              </div>
            </div>

            {targets.length > 5 && (
              <div className="relative">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
                />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="Filtrar serviços por nome..."
                  className="h-9 w-full rounded-lg border border-zinc-200 bg-white pl-8 pr-3 text-xs text-zinc-800 outline-none focus:border-teal-600 focus:ring-1 focus:ring-teal-600"
                />
              </div>
            )}

            <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white max-h-64 overflow-y-auto">
              {visibleTargets.length === 0 ? (
                <p className="p-4 text-center text-xs text-zinc-500">
                  Nenhum serviço individual elegível encontrado nesta etapa.
                </p>
              ) : (
                visibleTargets.map(item => {
                  const checked = selectedSet.has(item.serviceId);
                  const willRemove = item.alreadyAppliesPattern && !checked;
                  const willAdd = !item.alreadyAppliesPattern && checked;
                  return (
                    <label
                      key={item.serviceId}
                      className={`flex items-start gap-2.5 px-3 py-2.5 text-xs transition cursor-pointer ${
                        willRemove
                          ? 'bg-rose-50/50'
                          : checked
                          ? 'bg-teal-50/45'
                          : 'hover:bg-zinc-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={submitting}
                        onChange={() => toggleService(item.serviceId)}
                        className="mt-0.5 h-4 w-4 accent-[#0d6e5a] shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-zinc-900">{item.serviceName}</span>
                          {item.alreadyAppliesPattern && checked && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 border border-emerald-200">
                              <Check size={10} /> Ativa
                            </span>
                          )}
                          {willAdd && (
                            <span className="rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-teal-800">
                              Será aplicada
                            </span>
                          )}
                          {willRemove && (
                            <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                              Será removida
                            </span>
                          )}
                        </div>
                        <p
                          className={`mt-0.5 text-[11px] ${
                            willRemove
                              ? 'font-medium text-rose-700'
                              : item.hasOwnSpecificRule
                              ? 'font-medium text-amber-800'
                              : item.alreadyAppliesPattern
                              ? 'text-emerald-700'
                              : item.usesStage
                              ? 'text-zinc-500'
                              : 'text-zinc-400'
                          }`}
                        >
                          {willRemove
                            ? 'Desmarcado — a comissão desta etapa será removida deste serviço ao salvar'
                            : item.currentStatusLabel}
                        </p>
                      </div>
                    </label>
                  );
                })
              )}
            </div>

            {nonStageCount > 0 && (
              <button
                type="button"
                onClick={() => setShowOtherServices(v => !v)}
                className="text-[11px] font-semibold text-zinc-500 hover:text-zinc-800 underline cursor-pointer"
              >
                {showOtherServices
                  ? `Ocultar ${nonStageCount} serviço(s) que não usam "${source.stageLabel}"`
                  : `Mostrar também ${nonStageCount} serviço(s) onde "${source.stageLabel}" está desmarcada`}
              </button>
            )}

            {overwriteCount > 0 && (
              <p className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-900">
                Atenção: <strong>{overwriteCount}</strong> serviço(s) marcado(s) já possui(em)
                outra regra própria nesta etapa e serão atualizados com os valores acima.
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-zinc-100 bg-zinc-50/80 px-5 py-3.5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-semibold text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={submitting || !hasPendingChanges}
            onClick={() => void handleApply()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0d6e5a] px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-[#0b5c4b] disabled:opacity-50 cursor-pointer"
          >
            <Check size={14} />
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { CheckCircle2, Layers, Plus, Scissors, ShieldCheck, Table2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { PetService, PetshopStageItem } from './types';
import {
  buildServiceCommissionTable,
  COMMISSION_SIZE_OPTIONS,
  type CommissionOperatorRef,
  type CommissionRuleRecord,
} from './commission-service-table';
import { CommissionServiceTableModule } from './CommissionServiceTableModule';
import {
  ApplyCommissionToServicesModal,
  type ApplyCommissionSourcePayload,
} from './ApplyCommissionToServicesModal';
import { inputClass, labelClass, Modal, pageClass, PageHeader, primaryButton, secondaryButton, TeamTabs } from './ui';

type RuleDraft = {
  ruleId: string | null;
  stageKey: string;
  serviceId: string;
  operatorId: string;
  size: string;
  kind: 'FIXED' | 'PERCENT' | 'NONE';
  value: string;
};

const EMPTY_DRAFT: RuleDraft = {
  ruleId: null,
  stageKey: '',
  serviceId: '',
  operatorId: '',
  size: 'all',
  kind: 'FIXED',
  value: '0',
};

/** Tela dedicada para visualização em tabela ("serviço abaixo de serviço") e manutenção direta das comissões. */
export default function PetshopCommissionTablePage() {
  const [services, setServices] = useState<PetService[]>([]);
  const [rules, setRules] = useState<CommissionRuleRecord[]>([]);
  const [operators, setOperators] = useState<CommissionOperatorRef[]>([]);
  const [stages, setStages] = useState<Array<PetshopStageItem & { trackProfessional?: boolean }>>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copySourceServiceId, setCopySourceServiceId] = useState('');
  const [applySource, setApplySource] = useState<ApplyCommissionSourcePayload | null>(null);
  const [draft, setDraft] = useState<RuleDraft>(EMPTY_DRAFT);

  const loadData = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const [rulesRes, opRes, svcRes, stgRes] = await Promise.all([
        api.get<CommissionRuleRecord[]>('/petshop/commissions/rules'),
        api.get<CommissionOperatorRef[]>('/operators'),
        api.get<PetService[]>('/petshop/services'),
        api.get<Array<PetshopStageItem & { trackProfessional?: boolean }>>('/petshop/stages'),
      ]);
      setRules(Array.isArray(rulesRes.data) ? rulesRes.data : []);
      setOperators(Array.isArray(opRes.data) ? opRes.data : []);
      setServices(Array.isArray(svcRes.data) ? svcRes.data : []);
      setStages(Array.isArray(stgRes.data) ? stgRes.data : []);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível carregar a tabela de comissões.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData(true);
  }, [loadData]);

  const overviewRows = useMemo(
    () =>
      buildServiceCommissionTable({
        services,
        rules,
        operators,
        stages,
      }),
    [services, rules, operators, stages],
  );

  const stats = useMemo(() => {
    const activeServices = overviewRows.length;
    const withCommission = overviewRows.filter(r => r.hasAnyPositiveRule).length;
    const withoutCommission = activeServices - withCommission;
    return {
      activeServices,
      withCommission,
      withoutCommission,
      totalRules: rules.length,
    };
  }, [overviewRows, rules.length]);

  const openCreateModal = (prefill?: {
    stageKey?: string;
    serviceId?: string;
    operatorId?: string;
    size?: string;
  }) => {
    const stageKey = prefill?.stageKey || stages.find(s => s.trackProfessional)?.key || 'bathing';
    setDraft({
      ruleId: null,
      stageKey,
      serviceId: prefill?.serviceId || '',
      operatorId: stageKey === 'service_added' ? '' : prefill?.operatorId || '',
      size: stageKey === 'service_added' ? 'all' : prefill?.size || 'all',
      kind: 'FIXED',
      value: '0',
    });
    setCopySourceServiceId('');
    setModalOpen(true);
  };

  const openEditModal = (ruleId: string) => {
    const target = rules.find(r => r.id === ruleId);
    if (!target) return;
    setDraft({
      ruleId: target.id,
      stageKey: target.stageKey,
      serviceId: target.serviceId || '',
      operatorId: target.operatorId || '',
      size: target.size || 'all',
      kind: (['FIXED', 'PERCENT', 'NONE'].includes(String(target.kind).toUpperCase())
        ? String(target.kind).toUpperCase()
        : 'FIXED') as RuleDraft['kind'],
      value: String(Number(target.value || 0)),
    });
    setCopySourceServiceId('');
    setModalOpen(true);
  };

  const copyCandidates = useMemo(() => {
    if (!draft.stageKey || !draft.serviceId || draft.stageKey === 'service_added') return [];
    const byService = new Map<string, number>();
    for (const r of rules) {
      if (
        r.stageKey === draft.stageKey &&
        r.serviceId &&
        r.serviceId !== draft.serviceId &&
        r.kind !== 'NONE' &&
        Number(r.value || 0) > 0
      ) {
        byService.set(r.serviceId, (byService.get(r.serviceId) || 0) + 1);
      }
    }
    return Array.from(byService.entries())
      .map(([svcId, count]) => ({
        serviceId: svcId,
        serviceName: services.find(s => s.id === svcId)?.name || 'Outro serviço',
        count,
      }))
      .sort((a, b) => a.serviceName.localeCompare(b.serviceName, 'pt-BR'));
  }, [draft.stageKey, draft.serviceId, rules, services]);

  const handleCopyRulesFromService = async () => {
    if (!draft.stageKey || !draft.serviceId || !copySourceServiceId || saving) return;
    const sourceRules = rules.filter(
      r =>
        r.stageKey === draft.stageKey &&
        r.serviceId === copySourceServiceId &&
        r.kind !== 'NONE' &&
        Number(r.value || 0) > 0,
    );
    if (sourceRules.length === 0) return;

    setSaving(true);
    try {
      let totalRecalc = 0;
      for (const srcRule of sourceRules) {
        const res = await api.post<{ recalculatedPendingCount?: number }>('/petshop/commissions/rules', {
          stageKey: draft.stageKey,
          serviceId: draft.serviceId,
          operatorId: srcRule.operatorId || null,
          size: srcRule.size || 'all',
          kind: String(srcRule.kind).toUpperCase(),
          value: String(Number(srcRule.value || 0)),
        });
        totalRecalc += Number(res.data?.recalculatedPendingCount || 0);
      }
      toast.success(
        `${sourceRules.length} regra(s) copiada(s)${totalRecalc > 0 ? ` e ${totalRecalc} pendente(s) atualizado(s)` : ''}!`,
      );
      setModalOpen(false);
      await loadData(false);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível copiar as regras.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    const target = rules.find(r => r.id === ruleId);
    const stageName = stages.find(s => s.key === target?.stageKey)?.label || target?.stageKey || 'etapa';
    if (!window.confirm(`Remover a regra ativa de "${stageName}"?`)) return;
    try {
      const res = await api.delete<{ recalculatedPendingCount?: number }>(`/petshop/commissions/rules/${ruleId}`);
      const recalcCount = Number(res.data?.recalculatedPendingCount || 0);
      toast.success(
        recalcCount > 0
          ? `Regra removida e ${recalcCount} lançamento(s) pendente(s) atualizado(s).`
          : 'Regra removida com sucesso.',
      );
      await loadData(false);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível remover a regra.');
    }
  };

  const handleSaveRule = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft.stageKey) {
      toast.error('Selecione a etapa.');
      return;
    }
    const normalizedVal =
      draft.kind === 'NONE'
        ? '0'
        : String(Number(String(draft.value || '0').replace(',', '.')) || 0);

    setSaving(true);
    try {
      const res = await api.post<{ recalculatedPendingCount?: number }>('/petshop/commissions/rules', {
        stageKey: draft.stageKey,
        serviceId: draft.serviceId || null,
        operatorId: draft.stageKey === 'service_added' ? null : draft.operatorId || null,
        size: draft.stageKey === 'service_added' ? 'all' : draft.size || 'all',
        kind: draft.kind,
        value: normalizedVal,
      });
      const recalcCount = Number(res.data?.recalculatedPendingCount || 0);
      toast.success(
        recalcCount > 0
          ? `Regra salva e ${recalcCount} lançamento(s) pendente(s) atualizado(s)!`
          : 'Regra de comissão salva!',
      );
      setModalOpen(false);
      await loadData(false);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível salvar a regra.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`${pageClass} space-y-5 text-zinc-900`}>
      <PageHeader
        eyebrow="Equipe"
        title="Tabela de Comissões por Serviço"
        description="Consulte e ajuste de forma clara quanto cada serviço paga de comissão por etapa, porte e profissional."
        action={
          <button
            type="button"
            onClick={() => openCreateModal()}
            className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-[#0d6e5a] px-4 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-[#0b5c4b]"
          >
            <Plus size={15} />
            Nova regra de comissão
          </button>
        }
      />

      <TeamTabs />

      {/* Resumo visual rápido */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="flex items-center gap-3 rounded-2xl border border-zinc-200/80 bg-white p-3.5 shadow-2xs">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-[#0d6e5a]">
            <Scissors size={18} />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-zinc-500">Serviços ativos</p>
            <p className="text-lg font-extrabold text-zinc-900">{stats.activeServices}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-2xl border border-zinc-200/80 bg-white p-3.5 shadow-2xs">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
            <CheckCircle2 size={18} />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-zinc-500">Com comissão ativa</p>
            <p className="text-lg font-extrabold text-emerald-700">{stats.withCommission}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-2xl border border-zinc-200/80 bg-white p-3.5 shadow-2xs">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <Layers size={18} />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-zinc-500">Sem comissão</p>
            <p className="text-lg font-extrabold text-amber-700">{stats.withoutCommission}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 rounded-2xl border border-zinc-200/80 bg-white p-3.5 shadow-2xs">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-700">
            <Table2 size={18} />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-zinc-500">Regras cadastradas</p>
            <p className="text-lg font-extrabold text-zinc-900">{stats.totalRules}</p>
          </div>
        </div>
      </section>

      {/* Garantia explícita de fidelidade dos valores */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200/90 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950">
        <ShieldCheck size={16} className="mt-0.5 shrink-0 text-emerald-700" />
        <p>
          <strong>Valores exatos do motor de comissões:</strong> itens com selo <strong>Valor fixo</strong> pagam exatamente o valor em R$ por execução (inclusive em pacotes, combos ou com desconto); regras em <strong>%</strong> multiplicam pela base real da sessão/componente.
        </p>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500">
          Carregando serviços e regras de comissão...
        </div>
      ) : (
        <CommissionServiceTableModule
          dedicatedMode
          services={services}
          rules={rules}
          operators={operators}
          stages={stages}
          onPrefillRule={openCreateModal}
          onApplyToOthers={setApplySource}
          onEditRule={openEditModal}
          onDeleteRule={ruleId => void handleDeleteRule(ruleId)}
        />
      )}

      {modalOpen && (
        <Modal
          title={draft.ruleId ? 'Editar Regra de Comissão' : 'Ajustar Regra de Comissão'}
          subtitle="As alterações atualizam imediatamente esta tabela e os próximos cálculos de atendimento."
          onClose={() => {
            if (!saving) setModalOpen(false);
          }}
          maxWidth="sm:max-w-lg"
        >
          <form onSubmit={handleSaveRule} className="space-y-4">
            {!draft.ruleId && draft.serviceId && copyCandidates.length > 0 && (
              <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3 space-y-2">
                <p className="text-[11px] font-bold text-teal-950">
                  Atalho: copiar regras existentes desta etapa de outro serviço
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={copySourceServiceId}
                    onChange={e => setCopySourceServiceId(e.target.value)}
                    disabled={saving}
                    className="h-9 flex-1 rounded-lg border border-teal-300 bg-white px-2.5 text-xs text-zinc-800"
                  >
                    <option value="">Escolha um serviço para copiar...</option>
                    {copyCandidates.map(c => (
                      <option key={c.serviceId} value={c.serviceId}>
                        {c.serviceName} ({c.count} {c.count === 1 ? 'regra' : 'regras'})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!copySourceServiceId || saving}
                    onClick={() => void handleCopyRulesFromService()}
                    className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-teal-700 px-3 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50"
                  >
                    Copiar regras
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="table-rule-stage">
                  Etapa rastreada *
                </label>
                <select
                  id="table-rule-stage"
                  value={draft.stageKey}
                  onChange={e => setDraft(curr => ({ ...curr, stageKey: e.target.value }))}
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
                  <option value="service_added">Serviço Extra Adicionado</option>
                </select>
              </div>

              <div>
                <label className={labelClass} htmlFor="table-rule-service">
                  Serviço
                </label>
                <select
                  id="table-rule-service"
                  value={draft.serviceId}
                  onChange={e => setDraft(curr => ({ ...curr, serviceId: e.target.value }))}
                  disabled={saving}
                  className={inputClass}
                >
                  <option value="">Todos os serviços</option>
                  {services.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelClass} htmlFor="table-rule-size">
                  Porte do Pet
                </label>
                <select
                  id="table-rule-size"
                  value={draft.stageKey === 'service_added' ? 'all' : draft.size}
                  onChange={e => setDraft(curr => ({ ...curr, size: e.target.value }))}
                  disabled={saving || draft.stageKey === 'service_added'}
                  className={inputClass}
                >
                  {COMMISSION_SIZE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelClass} htmlFor="table-rule-operator">
                  Profissional
                </label>
                <select
                  id="table-rule-operator"
                  value={draft.stageKey === 'service_added' ? '' : draft.operatorId}
                  onChange={e => setDraft(curr => ({ ...curr, operatorId: e.target.value }))}
                  disabled={saving || draft.stageKey === 'service_added'}
                  className={inputClass}
                >
                  <option value="">Todos os profissionais</option>
                  {operators.map(op => (
                    <option key={op.id} value={op.id}>
                      {op.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelClass} htmlFor="table-rule-kind">
                  Tipo de comissão
                </label>
                <select
                  id="table-rule-kind"
                  value={draft.kind}
                  onChange={e =>
                    setDraft(curr => ({
                      ...curr,
                      kind: e.target.value as RuleDraft['kind'],
                      value: e.target.value === 'NONE' ? '0' : curr.value,
                    }))
                  }
                  disabled={saving}
                  className={inputClass}
                >
                  <option value="FIXED">Valor fixo absoluto (R$)</option>
                  {draft.stageKey !== 'service_added' && <option value="PERCENT">Percentual (%)</option>}
                  <option value="NONE">Sem comissão</option>
                </select>
              </div>

              <div>
                <label className={labelClass} htmlFor="table-rule-value">
                  {draft.kind === 'PERCENT' ? 'Percentual (%)' : 'Valor fixo (R$)'}
                </label>
                <input
                  id="table-rule-value"
                  type="number"
                  min="0"
                  max={draft.kind === 'PERCENT' ? 100 : undefined}
                  step="0.01"
                  autoFocus
                  onFocus={e => e.target.select()}
                  value={draft.value}
                  onChange={e => setDraft(curr => ({ ...curr, value: e.target.value }))}
                  disabled={saving || draft.kind === 'NONE'}
                  className={`${inputClass} font-bold tabular-nums`}
                  required={draft.kind !== 'NONE'}
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-3">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                disabled={saving}
                className={secondaryButton}
              >
                Cancelar
              </button>
              <button type="submit" disabled={saving} className={primaryButton}>
                {saving ? 'Salvando...' : 'Salvar regra'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      <ApplyCommissionToServicesModal
        source={applySource}
        services={services}
        rules={rules}
        operators={operators}
        stages={stages}
        onClose={() => setApplySource(null)}
        onApplied={() => loadData(false)}
      />
    </div>
  );
}

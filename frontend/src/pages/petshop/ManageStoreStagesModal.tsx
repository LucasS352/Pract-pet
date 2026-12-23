import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  X,
  Plus,
  Trash2,
  RotateCcw,
  Save,
  CheckCircle2,
  Copy,
  Sparkles,
  Droplets,
  Scissors,
  LogIn,
  Info,
  ShieldCheck,
  Table2,
  Workflow,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { api } from '@/lib/api';
import { toast } from 'sonner';
import { ALL_PETSHOP_STAGES, type PendingStageSyncResponse, type PetService, type PetshopStageItem, normalizeStages } from './types';
import {
  formatCommissionRuleValue,
  summarizeCommissionRulesByStage,
  type CommissionOperatorRef,
  type CommissionRuleRecord,
} from './commission-service-table';
import {
  ApplyCommissionToServicesModal,
  type ApplyCommissionSourcePayload,
} from './ApplyCommissionToServicesModal';

interface ManageStoreStagesModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUpdated?: () => void;
}

const COLOR_OPTIONS = [
  { id: 'sky', label: 'Azul Celeste', bg: 'bg-sky-100 text-sky-800 border-sky-300' },
  { id: 'indigo', label: 'Índigo / Roxo', bg: 'bg-indigo-100 text-indigo-800 border-indigo-300' },
  { id: 'purple', label: 'Púrpura', bg: 'bg-purple-100 text-purple-800 border-purple-300' },
  { id: 'amber', label: 'Âmbar / Dourado', bg: 'bg-amber-100 text-amber-800 border-amber-300' },
  { id: 'teal', label: 'Verde PetCare', bg: 'bg-teal-100 text-teal-800 border-teal-300' },
  { id: 'rose', label: 'Rosa Suave', bg: 'bg-rose-100 text-rose-800 border-rose-300' },
];

export const ManageStoreStagesModal: React.FC<ManageStoreStagesModalProps> = ({
  isOpen,
  onClose,
  onUpdated,
}) => {
  const [stages, setStages] = useState<PetshopStageItem[]>([]);
  const [commissionRules, setCommissionRules] = useState<Record<string, { kind: string; value: string }>>({});
  const [initialGeneralRules, setInitialGeneralRules] = useState<Record<string, { kind: string; value: string }>>({});
  const [allRules, setAllRules] = useState<CommissionRuleRecord[]>([]);
  const [servicesList, setServicesList] = useState<PetService[]>([]);
  const [operatorsList, setOperatorsList] = useState<CommissionOperatorRef[]>([]);
  const [applySource, setApplySource] = useState<ApplyCommissionSourcePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pendingSync, setPendingSync] = useState<PendingStageSyncResponse>({ totalPendingCount: 0, byService: [] });
  const [syncingAll, setSyncingAll] = useState(false);

  // Estado para adicionar nova etapa customizada
  const [showAddForm, setShowAddForm] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPosition, setNewPosition] = useState<'after_bathing' | 'after_grooming' | 'before_ready'>('after_bathing');
  const [newColor, setNewColor] = useState('indigo');

  const syncCommissionState = useCallback((fetchedRules: CommissionRuleRecord[]) => {
    setAllRules(fetchedRules);
    // Filtra exclusivamente as regras globais padrão (*:*:all) para evitar confundir ou sobrescrever regras por serviço/porte/profissional.
    const generalMap = Object.fromEntries(
      fetchedRules
        .filter(rule => !rule.serviceId && !rule.operatorId && (!rule.size || rule.size === 'all'))
        .map(rule => [rule.stageKey, { kind: rule.kind, value: String(rule.value ?? '0') }]),
    );
    setCommissionRules(generalMap);
    setInitialGeneralRules(generalMap);
  }, []);

  const refreshRulesData = useCallback(async () => {
    try {
      const [rulesRes, svcRes, opRes] = await Promise.all([
        api.get<CommissionRuleRecord[]>('/petshop/commissions/rules'),
        api.get<PetService[]>('/petshop/services').catch(() => ({ data: [] })),
        api.get<CommissionOperatorRef[]>('/operators').catch(() => ({ data: [] })),
      ]);
      const fetchedRules = Array.isArray(rulesRes.data) ? rulesRes.data : [];
      syncCommissionState(fetchedRules);
      setServicesList(Array.isArray(svcRes.data) ? svcRes.data : []);
      setOperatorsList(Array.isArray(opRes.data) ? opRes.data : []);
    } catch {
      // Mantém dados atuais em caso de falha transitória ao atualizar após aplicação em lote
    }
  }, [syncCommissionState]);

  const loadStages = useCallback(async () => {
    setLoading(true);
    try {
      const [res, rulesRes, svcRes, opRes, pendingRes] = await Promise.all([
        api.get<PetshopStageItem[]>('/petshop/stages'),
        api.get<CommissionRuleRecord[]>('/petshop/commissions/rules'),
        api.get<PetService[]>('/petshop/services').catch(() => ({ data: [] })),
        api.get<CommissionOperatorRef[]>('/operators').catch(() => ({ data: [] })),
        api
          .get<PendingStageSyncResponse>('/petshop/stages/pending-sync'),
      ]);
      const fetchedRules = Array.isArray(rulesRes.data) ? rulesRes.data : [];
      syncCommissionState(fetchedRules);
      setServicesList(Array.isArray(svcRes.data) ? svcRes.data : []);
      setOperatorsList(Array.isArray(opRes.data) ? opRes.data : []);
      setPendingSync(pendingRes.data || { totalPendingCount: 0, byService: [] });
      if (Array.isArray(res.data) && res.data.length > 0) {
        setStages(normalizeStages(res.data));
      } else {
        setStages(normalizeStages([]));
      }
    } catch {
      toast.error('Não foi possível carregar as etapas e suas pendências. Tente novamente.');
    } finally {
      setLoading(false);
    }
  }, [syncCommissionState]);

  const handleSyncAllPending = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    try {
      const res = await api.post<{ updatedCount: number; updatedServicesCount: number }>(
        '/petshop/stages/sync-all',
        {},
      );
      const updatedCount = Number(res.data?.updatedCount || 0);
      if (updatedCount > 0) {
        toast.success(
          `${updatedCount} agendamento(s) em aberto atualizado(s) com as etapas atuais dos serviços!`,
        );
      } else {
        toast.info('Todos os agendamentos em aberto já estão sincronizados.');
      }
      const pendingRes = await api
        .get<PendingStageSyncResponse>('/petshop/stages/pending-sync');
      setPendingSync(pendingRes.data || { totalPendingCount: 0, byService: [] });
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Não foi possível atualizar os agendamentos.');
    } finally {
      setSyncingAll(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    void loadStages();
  }, [isOpen, loadStages]);

  const stageSummaries = useMemo(
    () =>
      summarizeCommissionRulesByStage({
        rules: allRules,
        services: servicesList,
        operators: operatorsList,
        stages: stages.map(s => ({
          key: s.key,
          label: s.label,
          trackProfessional: Boolean(s.trackProfessional),
        })),
      }),
    [allRules, servicesList, operatorsList, stages],
  );

  const handleLabelChange = (key: string, newName: string) => {
    setStages(prev =>
      prev.map(s => (s.key === key ? { ...s, label: newName } : s))
    );
  };

  const handleDescChange = (key: string, newDesc: string) => {
    setStages(prev =>
      prev.map(s => (s.key === key ? { ...s, description: newDesc } : s))
    );
  };

  const handleTrackChange = (key: string, checked: boolean) => {
    setStages(prev => prev.map(s => s.key === key ? { ...s, trackProfessional: checked } : s));
  };

  const handleResetStage = (key: string) => {
    const def = ALL_PETSHOP_STAGES.find(d => d.key === key);
    if (!def) return;
    setStages(prev =>
      prev.map(s =>
        s.key === key ? { ...s, label: def.label, description: def.description } : s
      )
    );
  };

  const handleRemoveCustomStage = (key: string) => {
    setStages(prev => prev.filter(s => s.key !== key));
  };

  const handleAddCustomStage = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = newLabel.trim();
    if (!cleanLabel) {
      toast.error('Informe o nome da etapa.');
      return;
    }

    const slug = cleanLabel
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 20);

    const key = `custom_${slug || 'etapa'}_${Date.now().toString(36).slice(-4)}`;

    const newStageItem: PetshopStageItem = {
      key,
      label: cleanLabel,
      description: newDesc.trim() || undefined,
      isCustom: true,
      isSystem: false,
      color: newColor,
    };

    setStages(prev => {
      const updated = [...prev];
      const readyIdx = updated.findIndex(s => s.key === 'ready');
      const bathingIdx = updated.findIndex(s => s.key === 'bathing');
      const groomingIdx = updated.findIndex(s => s.key === 'grooming');

      let insertIdx = readyIdx !== -1 ? readyIdx : updated.length;

      if (newPosition === 'after_bathing' && bathingIdx !== -1) {
        insertIdx = bathingIdx + 1;
      } else if (newPosition === 'after_grooming' && groomingIdx !== -1) {
        insertIdx = groomingIdx + 1;
      }

      updated.splice(insertIdx, 0, newStageItem);
      return updated;
    });

    setNewLabel('');
    setNewDesc('');
    setShowAddForm(false);
    toast.success(`Etapa "${cleanLabel}" adicionada ao fluxo!`);
  };

  const handleResetAllToDefaults = () => {
    if (!window.confirm('Deseja restaurar todas as etapas e nomes para o padrão original do sistema?')) {
      return;
    }
    setStages(normalizeStages([]));
    toast.info('Etapas restauradas para o padrão. Clique em Salvar para confirmar.');
  };

  const handleSave = async () => {
    // Validações básicas
    if (stages.length < 3) {
      toast.error('O fluxo deve conter pelo menos uma etapa intermediária.');
      return;
    }
    const emptyNames = stages.some(s => !s.label.trim());
    if (emptyNames) {
      toast.error('Todas as etapas devem possuir um nome válido.');
      return;
    }

    setSaving(true);
    try {
      // Envia atualização de regra global apenas se o usuário alterou ou se já havia fallback/regra global definida,
      // preservando intactas todas as regras específicas por serviço, porte ou profissional.
      const changedCommissionRules = stages
        .filter(stage => stage.trackProfessional)
        .flatMap(stage => {
          const curr = commissionRules[stage.key] || { kind: 'NONE', value: '0' };
          const init = initialGeneralRules[stage.key];
          const wasModified =
            curr.kind !== (init?.kind || 'NONE') ||
            String(Number(curr.value || 0)) !== String(Number(init?.value || 0));
          const hasSpecific = (stageSummaries[stage.key]?.specificRulesCount || 0) > 0;
          if (!wasModified && !init && hasSpecific) {
            return [];
          }
          return [{ stageKey: stage.key, kind: curr.kind, value: curr.value }];
        });

      await api.put('/petshop/stages', {
        stages,
        commissionRules: changedCommissionRules,
      });
      toast.success('Etapas da loja salvas com sucesso!');
      onUpdated?.();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Falha ao salvar etapas da loja.');
    } finally {
      setSaving(false);
    }
  };

  const getStageIcon = (key: string, isCustom?: boolean) => {
    if (key === 'checked_in') return <LogIn size={16} className="text-teal-700" />;
    if (key === 'bathing') return <Droplets size={16} className="text-sky-700" />;
    if (key === 'grooming') return <Scissors size={16} className="text-purple-700" />;
    if (key === 'finishing') return <Sparkles size={16} className="text-amber-700" />;
    if (key === 'ready') return <CheckCircle2 size={16} className="text-emerald-700" />;
    return <Workflow size={16} className="text-indigo-600" />;
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 pt-[max(1rem,env(safe-area-inset-top,0px))] pb-[max(1rem,env(safe-area-inset-bottom,0px))] backdrop-blur-xs">
      <div className="relative w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-zinc-200 overflow-hidden flex flex-col max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-2rem)]">
        {/* Cabeçalho */}
        <div className="flex items-center justify-between border-b border-zinc-100 px-6 py-4 bg-zinc-50/70">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-100/80 text-teal-800 ring-1 ring-teal-200">
              <Workflow size={20} />
            </div>
            <div>
              <h2 className="text-base font-bold text-zinc-900">
                Gerenciar Etapas do Atendimento (Loja)
              </h2>
              <p className="text-xs text-zinc-500">
                Personalize os nomes das etapas padrão ou crie novas etapas para a sua operação.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Corpo com scroll */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {pendingSync.totalPendingCount > 0 && (
            <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-4 space-y-3 shadow-xs">
              <div className="flex items-start gap-2.5">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-800 border border-amber-200">
                  <AlertTriangle size={17} />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-bold text-amber-950">
                    {pendingSync.totalPendingCount} agendamento(s) em aberto com etapas desatualizadas
                  </p>
                  <p className="text-xs text-amber-900">
                    Esses agendamentos foram marcados antes de você alterar o fluxo do serviço e ainda carregam etapas antigas (o que pode impedir etapas e comissões novas). Atendimentos já iniciados ou concluídos não são alterados.
                  </p>
                </div>
              </div>

              {pendingSync.byService.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {pendingSync.byService.map(item => (
                    <span
                      key={item.serviceId}
                      className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-amber-950"
                    >
                      <span>{item.serviceName}</span>
                      <strong className="text-amber-700">({item.pendingCount})</strong>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => void handleSyncAllPending()}
                  disabled={syncingAll}
                  className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw size={14} className={syncingAll ? 'animate-spin' : ''} />
                  {syncingAll
                    ? 'Atualizando agendamentos...'
                    : `Atualizar todos os agendamentos agora (${pendingSync.totalPendingCount})`}
                </button>
              </div>
            </div>
          )}

          {/* Alerta Informativo */}
          <div className="rounded-xl border border-teal-200/80 bg-teal-50/60 p-3.5 flex items-start gap-2.5">
            <Info size={18} className="text-teal-700 shrink-0 mt-0.5" />
            <div className="text-xs text-teal-950 space-y-1">
              <p className="font-semibold">
                Etapas da Loja &amp; Vínculo com Comissões:
              </p>
              <p className="text-teal-900">
                Renomeie ou crie etapas operacionais (ex.: <em>Lavatório &amp; Spa</em>). Se alguma etapa possuir regras específicas por <strong>Serviço / Porte / Profissional</strong>, elas aparecem listadas dentro da etapa e <strong>nunca são sobrescritas</strong> ao salvar.
              </p>
              <Link
                to="/petshop/equipe/comissoes/tabela"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 font-bold text-teal-800 underline hover:text-teal-950"
              >
                <Table2 size={13} />
                Abrir Tabela de Comissões por Serviço →
              </Link>
            </div>
          </div>

          {/* Lista de Etapas em Sequência */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-zinc-700 uppercase tracking-wider">
                Sequência Operacional da Loja ({stages.length} etapas)
              </span>
              <button
                type="button"
                onClick={() => setShowAddForm(prev => !prev)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 hover:text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg px-2.5 py-1 transition cursor-pointer"
              >
                <Plus size={14} />
                Nova Etapa Personalizada
              </button>
            </div>

            {/* Formulário Inline de Nova Etapa */}
            {showAddForm && (
              <form
                onSubmit={handleAddCustomStage}
                className="rounded-xl border-2 border-dashed border-teal-300 bg-teal-50/40 p-4 space-y-3 animate-in fade-in"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-teal-950 uppercase tracking-wider flex items-center gap-1.5">
                    <Sparkles size={14} className="text-teal-700" />
                    Adicionar Nova Etapa ao Fluxo
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    className="text-zinc-400 hover:text-zinc-600 text-xs"
                  >
                    Cancelar
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-zinc-700 mb-1">
                      Nome da Etapa *
                    </label>
                    <input
                      type="text"
                      value={newLabel}
                      onChange={e => setNewLabel(e.target.value)}
                      placeholder="Ex: Secador e Soprador, Ozonioterapia, etc."
                      className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                      autoFocus
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-zinc-700 mb-1">
                      Onde entra no fluxo?
                    </label>
                    <select
                      value={newPosition}
                      onChange={e => setNewPosition(e.target.value as any)}
                      className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                    >
                      <option value="after_bathing">Após o Banho (secagem/ozônio)</option>
                      <option value="after_grooming">Após a Tosa (inspeção/escovação)</option>
                      <option value="before_ready">Antes de Pronto (ensaio/finalização)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    Descrição Curta (opcional)
                  </label>
                  <input
                    type="text"
                    value={newDesc}
                    onChange={e => setNewDesc(e.target.value)}
                    placeholder="Ex: Secagem profunda e remoção de pelos mortos"
                    className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    className="rounded-lg border border-zinc-300 px-3 py-1 text-xs text-zinc-600 hover:bg-zinc-100"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-700 px-3 py-1 text-xs font-semibold text-white hover:bg-teal-800 shadow-xs"
                  >
                    Adicionar Etapa
                  </button>
                </div>
              </form>
            )}

            {/* Cards de Etapas */}
            <div className="space-y-2">
              {stages.map((st, idx) => {
                const isDefault = ALL_PETSHOP_STAGES.some(d => d.key === st.key);
                const originalDef = ALL_PETSHOP_STAGES.find(d => d.key === st.key);
                const isModified = originalDef && originalDef.label !== st.label;

                return (
                  <div
                    key={st.key}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 transition ${
                      st.isSystem
                        ? 'bg-zinc-50/70 border-zinc-200'
                        : st.isCustom
                        ? 'bg-indigo-50/40 border-indigo-200 ring-1 ring-indigo-200/60'
                        : 'bg-white border-zinc-200 hover:border-zinc-300'
                    }`}
                  >
                    {/* Número e Ícone */}
                    <div className="flex items-center gap-2.5 min-w-[140px] sm:min-w-[180px]">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-[11px] font-bold text-zinc-700">
                        {idx + 1}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {getStageIcon(st.key, st.isCustom)}
                        <span className="text-xs font-semibold text-zinc-500">
                          {st.isSystem ? (st.key === 'checked_in' ? 'Início' : 'Conclusão') : 'Etapa'}
                        </span>
                      </div>
                    </div>

                    {/* Inputs de Nome e Descrição */}
                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <input
                          type="text"
                          value={st.label}
                          onChange={e => handleLabelChange(st.key, e.target.value)}
                          placeholder="Nome da etapa"
                          className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-bold text-zinc-900 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                        />
                        {isModified && (
                          <span className="text-[10px] text-zinc-400 block mt-0.5">
                            Original: {originalDef?.label}
                          </span>
                        )}
                      </div>

                      <div className="hidden sm:block">
                        <input
                          type="text"
                          value={st.description || ''}
                          onChange={e => handleDescChange(st.key, e.target.value)}
                          placeholder="Descrição opcional"
                          className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-500 focus:border-teal-500 focus:outline-none focus:ring-1 focus:ring-teal-500"
                        />
                      </div>
                    </div>

                    <label className="flex min-h-11 items-center gap-2 text-xs font-medium text-zinc-700">
                      <input type="checkbox" checked={Boolean(st.trackProfessional)} disabled={st.key === 'checked_in'} onChange={e => handleTrackChange(st.key, e.target.checked)} className="h-4 w-4 accent-teal-700 disabled:opacity-50" />
                      Rastrear profissional responsável
                    </label>
                    {st.trackProfessional && (() => {
                      const summary = stageSummaries[st.key];
                      const specificCount = summary?.specificRulesCount || 0;
                      const profiles = summary?.commissionProfiles || [];
                      const currentGeneralKind = commissionRules[st.key]?.kind || 'NONE';
                      const currentGeneralValue = Number(commissionRules[st.key]?.value || 0);
                      const hasDraftGeneralRule =
                        currentGeneralKind !== 'NONE' && Number.isFinite(currentGeneralValue) && currentGeneralValue > 0;
                      const uncoveredServices = summary?.uncoveredStageServices || [];
                      const eligibleServices = summary?.eligibleStageServices || [];
                      const fallbackTargets = hasDraftGeneralRule
                        ? summary?.generalRule?.isActivePositive
                          ? summary.generalFallbackServices
                          : eligibleServices.filter(
                              svc => !profiles.some(p => !p.isGlobalScope && p.effectiveServices.some(e => e.id === svc.id)),
                            )
                        : [];

                      return (
                        <div className="w-full border-t border-zinc-200/70 pt-2.5 mt-0.5 space-y-2.5">
                          <div className="space-y-1.5">
                            <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                              <label className="text-[11px] font-semibold text-zinc-700 flex-1">
                                Regra padrão geral da etapa (fallback para todos os serviços)
                                <select
                                  value={currentGeneralKind}
                                  onChange={e =>
                                    setCommissionRules(prev => ({
                                      ...prev,
                                      [st.key]: { kind: e.target.value, value: '0' },
                                    }))
                                  }
                                  className="mt-1 min-h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-xs text-zinc-800"
                                >
                                  <option value="NONE">
                                    {specificCount > 0
                                      ? 'Sem regra padrão geral (usar apenas regras por serviço/porte)'
                                      : 'Sem comissão padrão geral'}
                                  </option>
                                  <option value="PERCENT">Percentual padrão (%)</option>
                                  <option value="FIXED">Valor fixo padrão (R$)</option>
                                </select>
                              </label>

                              {currentGeneralKind !== 'NONE' && (
                                <label className="text-[11px] font-semibold text-zinc-700 sm:w-36">
                                  {currentGeneralKind === 'PERCENT' ? 'Percentual (%)' : 'Valor fixo (R$)'}
                                  <input
                                    type="number"
                                    min="0"
                                    max={currentGeneralKind === 'PERCENT' ? 100 : undefined}
                                    step="0.01"
                                    value={commissionRules[st.key]?.value || '0'}
                                    onChange={e =>
                                      setCommissionRules(prev => ({
                                        ...prev,
                                        [st.key]: {
                                          kind: prev[st.key]?.kind || 'NONE',
                                          value: e.target.value,
                                        },
                                      }))
                                    }
                                    className="mt-1 min-h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-xs font-bold text-zinc-900"
                                  />
                                </label>
                              )}
                            </div>

                            {hasDraftGeneralRule && eligibleServices.length > 0 && (
                              <div className="rounded-lg border border-teal-200/80 bg-teal-50/45 px-2.5 py-2 text-[11px] space-y-1.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-semibold text-teal-950">
                                    {fallbackTargets.length > 0
                                      ? `Aplicando regra padrão geral em ${fallbackTargets.length} ${fallbackTargets.length === 1 ? 'serviço sem regra própria' : 'serviços sem regra própria'}:`
                                      : 'Todos os serviços desta etapa já possuem regra específica (fallback em reserva).'}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setApplySource({
                                        stageKey: st.key,
                                        stageLabel: st.label,
                                        operatorId: null,
                                        operatorName: 'Todos os profissionais',
                                        summaryText: formatCommissionRuleValue(
                                          currentGeneralKind,
                                          currentGeneralValue,
                                        ),
                                        templateRules: [
                                          {
                                            size: 'all',
                                            kind: currentGeneralKind,
                                            value: currentGeneralValue,
                                          },
                                        ],
                                        sourceServiceIds: [],
                                      })
                                    }
                                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#0d6e5a] px-2.5 py-1 text-[11px] font-bold text-white transition hover:bg-[#0b5c4b]"
                                  >
                                    <Copy size={12} />
                                    Marcar / escolher serviços ({eligibleServices.length})
                                  </button>
                                </div>
                                {fallbackTargets.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {fallbackTargets.map(svc => (
                                      <span
                                        key={svc.id}
                                        className="rounded-md border border-teal-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-teal-900"
                                      >
                                        {svc.name}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {specificCount > 0 && summary && (
                            <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/55 p-2.5 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-900">
                                  <ShieldCheck size={13} className="text-emerald-700 shrink-0" />
                                  {specificCount} {specificCount === 1 ? 'regra específica vinculada' : 'regras específicas vinculadas'} a esta etapa
                                  {eligibleServices.length > 0 && (
                                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-teal-800 border border-emerald-200">
                                      {eligibleServices.length - uncoveredServices.length} de {eligibleServices.length} serviços com comissão
                                    </span>
                                  )}
                                </span>
                                <Link
                                  to="/petshop/equipe/comissoes/tabela"
                                  onClick={onClose}
                                  className="text-[11px] font-bold text-teal-800 underline hover:text-teal-950"
                                >
                                  Ver na Tabela de Comissões →
                                </Link>
                              </div>

                              <div className="space-y-2">
                                {profiles.map(profile => {
                                  const sourceServiceIds = profile.explicitServices
                                    .map(ref => ref.serviceId)
                                    .filter((id): id is string => Boolean(id));
                                  const canApplyToOthers =
                                    profile.templateRules.some(r => r.kind !== 'NONE' && r.value > 0) &&
                                    eligibleServices.length > 0;

                                  return (
                                    <div
                                      key={profile.profileKey}
                                      className="rounded-lg border border-emerald-200/80 bg-white/95 p-2.5 space-y-2"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="min-w-0 space-y-0.5">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-xs font-extrabold text-emerald-800 tabular-nums">
                                              {profile.summaryText}
                                            </span>
                                            {profile.isGlobalScope && (
                                              <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-bold text-teal-800 border border-teal-200">
                                                Regra global por porte
                                              </span>
                                            )}
                                            {profile.operatorId && (
                                              <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700">
                                                {profile.operatorName}
                                              </span>
                                            )}
                                          </div>
                                        </div>

                                        {canApplyToOthers && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setApplySource({
                                                stageKey: st.key,
                                                stageLabel: st.label,
                                                operatorId: profile.operatorId,
                                                operatorName: profile.operatorName,
                                                summaryText: profile.summaryText,
                                                templateRules: profile.templateRules,
                                                sourceServiceIds,
                                              })
                                            }
                                            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-[#0d6e5a] px-2.5 py-1.5 text-[11px] font-bold text-white shadow-2xs transition hover:bg-[#0b5c4b]"
                                          >
                                            <Copy size={12} />
                                            {profile.remainingStageServicesCount > 0 && !profile.isGlobalScope
                                              ? `Aplicar / marcar serviços (${profile.effectiveServices.length}/${eligibleServices.length})`
                                              : `Marcar / desmarcar serviços (${profile.effectiveServices.length}/${eligibleServices.length})`}
                                          </button>
                                        )}
                                      </div>

                                      <div className="space-y-1">
                                        <span className="text-[10px] font-semibold uppercase tracking-wide text-zinc-500 block">
                                          Serviços aplicando esta comissão ({profile.effectiveServices.length})
                                        </span>
                                        {profile.effectiveServices.length > 0 ? (
                                          <div className="flex flex-wrap gap-1">
                                            {profile.effectiveServices.map(svc => (
                                              <span
                                                key={svc.id}
                                                className="inline-flex items-center rounded-md border border-emerald-200 bg-emerald-50/70 px-2 py-0.5 text-[11px] font-semibold text-emerald-950"
                                              >
                                                {svc.name}
                                              </span>
                                            ))}
                                          </div>
                                        ) : (
                                          <span className="text-[11px] text-zinc-500">
                                            Nenhum serviço ativo vinculado no momento.
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {!hasDraftGeneralRule && uncoveredServices.length > 0 && (
                            <div className="rounded-lg border border-amber-200/80 bg-amber-50/55 px-2.5 py-2 space-y-1">
                              <span className="text-[11px] font-semibold text-amber-950 block">
                                {uncoveredServices.length}{' '}
                                {uncoveredServices.length === 1
                                  ? 'serviço desta etapa ainda está sem comissão:'
                                  : 'serviços desta etapa ainda estão sem comissão:'}
                              </span>
                              <div className="flex flex-wrap gap-1">
                                {uncoveredServices.map(svc => (
                                  <span
                                    key={svc.id}
                                    className="rounded-md border border-amber-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-amber-900"
                                  >
                                    {svc.name}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Ações / Badges */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      {st.isCustom ? (
                        <button
                          type="button"
                          onClick={() => handleRemoveCustomStage(st.key)}
                          className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 hover:text-rose-700 transition cursor-pointer"
                          title="Remover esta etapa customizada"
                        >
                          <Trash2 size={15} />
                        </button>
                      ) : isModified ? (
                        <button
                          type="button"
                          onClick={() => handleResetStage(st.key)}
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 transition cursor-pointer"
                          title="Restaurar nome padrão original"
                        >
                          <RotateCcw size={14} />
                        </button>
                      ) : (
                        <span className="text-[10px] text-zinc-400 px-1.5 py-0.5">
                          Padrão
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Rodapé de Ações */}
        <div className="flex items-center justify-between border-t border-zinc-100 px-6 py-3.5 bg-zinc-50/80">
          <button
            type="button"
            onClick={handleResetAllToDefaults}
            className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800 transition"
          >
            <RotateCcw size={13} />
            Restaurar Padrões do Sistema
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-xl border border-zinc-300 px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 transition"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2 text-xs font-bold text-white hover:bg-teal-800 shadow-sm transition disabled:opacity-50 cursor-pointer"
            >
              <Save size={14} />
              {saving ? 'Salvando...' : 'Salvar Etapas da Loja'}
            </button>
          </div>
        </div>
      </div>

      <ApplyCommissionToServicesModal
        source={applySource}
        services={servicesList}
        rules={allRules}
        operators={operatorsList}
        stages={stages}
        onClose={() => setApplySource(null)}
        onApplied={async () => {
          await refreshRulesData();
          onUpdated?.();
        }}
      />
    </div>
  );
};

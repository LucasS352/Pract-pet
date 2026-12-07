import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coins,
  Copy,
  Download,
  Edit3,
  FileText,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { PetService, PetshopStageItem } from './types';
import {
  buildServiceCommissionTable,
  COMMISSION_SIZE_OPTIONS,
  type CommissionRuleRecord,
} from './commission-service-table';
import {
  ApplyCommissionToServicesModal,
  type ApplyCommissionSourcePayload,
} from './ApplyCommissionToServicesModal';
import {
  AdjustCommissionLaunchModal,
  EmployeeRuleEditorModal,
  ReverseCommissionLaunchModal,
  type EmployeeRuleDraft,
} from './EmployeeCommissionModals';
import {
  buildEmployeeCommissionCsv,
  buildOperatorDirectorySummaries,
  computeCommissionRowNet,
  filterEmployeeRows,
  summarizeEmployeeServices,
  type EmployeeCommissionReportPayload,
  type EmployeeCommissionRow,
  type OperatorDirectoryRecord,
} from './commission-employee-history';
import {
  formatCommissionBrl as brl,
  formatRuleValue,
  resolveStageLabel,
  SIZE_LABEL_MAP as sizeLabelMap,
} from './commissionRulesUtils';
import { EmptyState, pageClass, PageHeader, SearchField, TeamTabs } from './ui';

type WindowPreset = 'month' | 'last_30d' | 'last_90d' | 'all' | 'custom';
type EmployeeSubTab = 'history' | 'adjustments' | 'rules';

const STATE_LABEL: Record<string, string> = {
  AWAITING_PAYMENT: 'Aguardando cobrança',
  PENDING: 'Pendente',
  APPROVED: 'Aprovado',
  PAID: 'Pago',
  REVERSED: 'Estornado',
};

const currentMonthStr = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 7);

const currentDayStr = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 10);

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMonthTitle(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 15));
  return d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function renderStateBadge(itemState: string) {
  switch (itemState) {
    case 'APPROVED':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200/90 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
          <CheckCircle2 size={11} strokeWidth={2.5} /> Aprovado
        </span>
      );
    case 'PENDING':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-200/90 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700">
          <Clock size={11} strokeWidth={2.5} /> Pendente
        </span>
      );
    case 'PAID':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-sky-200/90 bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700">
          <CheckCircle2 size={11} strokeWidth={2.5} /> Pago
        </span>
      );
    case 'REVERSED':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-200/90 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-700">
          <XCircle size={11} strokeWidth={2.5} /> Estornado
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium text-zinc-700">
          {STATE_LABEL[itemState] || itemState}
        </span>
      );
  }
}

/** Visão dedicada por colaborador: histórico de comissões, ajustes manuais e regras exclusivas. */
export default function PetshopCommissionEmployeesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [windowPreset, setWindowPreset] = useState<WindowPreset>('month');
  const [monthPeriod, setMonthPeriod] = useState(currentMonthStr);
  const [fromDate, setFromDate] = useState(() => `${currentMonthStr()}-01`);
  const [toDate, setToDate] = useState(currentDayStr);

  const [selectedOperatorId, setSelectedOperatorId] = useState(
    () => searchParams.get('operatorId') || '',
  );
  const [operatorSearch, setOperatorSearch] = useState('');
  const [showInactiveOperators, setShowInactiveOperators] = useState(false);

  const [subTab, setSubTab] = useState<EmployeeSubTab>('history');
  const [rowSearch, setRowSearch] = useState('');
  const [rowStateFilter, setRowStateFilter] = useState('');
  const [rowStageFilter, setRowStageFilter] = useState('');
  const [serviceRuleSearch, setServiceRuleSearch] = useState('');

  const [operators, setOperators] = useState<OperatorDirectoryRecord[]>([]);
  const [services, setServices] = useState<PetService[]>([]);
  const [stages, setStages] = useState<Array<PetshopStageItem & { trackProfessional?: boolean }>>([]);
  const [rules, setRules] = useState<CommissionRuleRecord[]>([]);
  const [report, setReport] = useState<EmployeeCommissionReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [recalculating, setRecalculating] = useState(false);

  const [adjustRow, setAdjustRow] = useState<EmployeeCommissionRow | null>(null);
  const [reverseRow, setReverseRow] = useState<EmployeeCommissionRow | null>(null);
  const [ruleDraft, setRuleDraft] = useState<EmployeeRuleDraft | null>(null);
  const [applySource, setApplySource] = useState<ApplyCommissionSourcePayload | null>(null);

  const buildReportParams = useCallback(() => {
    if (windowPreset === 'custom') {
      return { from: fromDate || undefined, to: toDate || undefined };
    }
    if (windowPreset === 'month') {
      return { period: monthPeriod };
    }
    return { period: windowPreset };
  }, [windowPreset, monthPeriod, fromDate, toDate]);

  // Respostas fora de ordem (troca rápida de período) não podem sobrescrever a janela mais recente.
  const loadSeqRef = useRef(0);
  const loadData = useCallback(
    async (showSpinner = false) => {
      const seq = ++loadSeqRef.current;
      if (showSpinner) setLoading(true);
      try {
        const [opRes, svcRes, stgRes, rulesRes, repRes] = await Promise.all([
          api.get<OperatorDirectoryRecord[]>('/operators'),
          api.get<PetService[]>('/petshop/services'),
          api.get<Array<PetshopStageItem & { trackProfessional?: boolean }>>('/petshop/stages'),
          api.get<CommissionRuleRecord[]>('/petshop/commissions/rules'),
          api.get<EmployeeCommissionReportPayload>('/petshop/commissions/report', {
            params: buildReportParams(),
          }),
        ]);
        if (seq !== loadSeqRef.current) return;
        setOperators(Array.isArray(opRes.data) ? opRes.data : []);
        setServices(Array.isArray(svcRes.data) ? svcRes.data : []);
        setStages(Array.isArray(stgRes.data) ? stgRes.data : []);
        setRules(Array.isArray(rulesRes.data) ? rulesRes.data : []);
        setReport(repRes.data || null);
      } catch (err: unknown) {
        if (seq !== loadSeqRef.current) return;
        const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
        toast.error(msg || 'Não foi possível carregar os dados dos funcionários.');
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [buildReportParams],
  );

  useEffect(() => {
    // No período personalizado espera o usuário terminar de escolher as datas antes de consultar.
    if (windowPreset === 'custom' && fromDate && toDate && fromDate > toDate) return;
    const delay = windowPreset === 'custom' ? 450 : 0;
    const timer = window.setTimeout(() => {
      void loadData(true);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [loadData, windowPreset, fromDate, toDate]);

  const directorySummaries = useMemo(
    () =>
      buildOperatorDirectorySummaries({
        operators,
        rows: report?.rows || [],
        adjustments: report?.adjustments || [],
        rules,
      }),
    [operators, report, rules],
  );

  const visibleOperators = useMemo(() => {
    const q = operatorSearch.trim().toLowerCase();
    return directorySummaries.filter(op => {
      if (!showInactiveOperators && !op.active && op.proceduresCount === 0 && op.specificRulesCount === 0) {
        return false;
      }
      if (!q) return true;
      return (
        op.name.toLowerCase().includes(q) ||
        (op.jobTitle || '').toLowerCase().includes(q)
      );
    });
  }, [directorySummaries, showInactiveOperators, operatorSearch]);

  useEffect(() => {
    if (!directorySummaries.length) return;
    const stillValid = directorySummaries.some(o => o.id === selectedOperatorId);
    if (!selectedOperatorId || !stillValid) {
      const nextId = visibleOperators[0]?.id || directorySummaries[0].id;
      setSelectedOperatorId(nextId);
    }
  }, [directorySummaries, visibleOperators, selectedOperatorId]);

  const handleSelectOperator = (opId: string) => {
    setSelectedOperatorId(opId);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('operatorId', opId);
    setSearchParams(nextParams, { replace: true });
  };

  const selectedSummary = useMemo(
    () => directorySummaries.find(o => o.id === selectedOperatorId) || null,
    [directorySummaries, selectedOperatorId],
  );

  const employeeAllRows = useMemo(
    () => (report?.rows || []).filter(r => r.operatorId === selectedOperatorId),
    [report, selectedOperatorId],
  );

  const employeeFilteredRows = useMemo(
    () =>
      filterEmployeeRows(employeeAllRows, {
        searchTerm: rowSearch,
        stateFilter: rowStateFilter,
        stageKeyFilter: rowStageFilter,
        stages,
      }),
    [employeeAllRows, rowSearch, rowStateFilter, rowStageFilter, stages],
  );

  const employeeAdjustments = useMemo(
    () =>
      (report?.adjustments || []).filter(
        adj => (adj.commission?.operatorId || adj.commission?.operator?.id) === selectedOperatorId,
      ),
    [report, selectedOperatorId],
  );

  const employeeServiceBreakdown = useMemo(
    () => summarizeEmployeeServices(employeeAllRows),
    [employeeAllRows],
  );

  const employeeSpecificRules = useMemo(
    () =>
      rules
        .filter(r => r.operatorId === selectedOperatorId)
        .sort((a, b) => a.stageKey.localeCompare(b.stageKey)),
    [rules, selectedOperatorId],
  );

  const simulatedServiceTable = useMemo(() => {
    if (!selectedOperatorId) return [];
    return buildServiceCommissionTable({
      services,
      rules,
      operators: operators.map(o => ({ id: o.id, name: o.name })),
      stages,
      operatorId: selectedOperatorId,
      searchTerm: serviceRuleSearch,
    });
  }, [services, rules, operators, stages, selectedOperatorId, serviceRuleSearch]);

  const trackedStagesForRules = useMemo(
    () => stages.filter(s => s.trackProfessional),
    [stages],
  );

  const handleRecalculatePending = async (commissionId?: string) => {
    if (!selectedSummary || recalculating) return;
    setRecalculating(true);
    try {
      const params = buildReportParams();
      const res = await api.post<{ checkedCount?: number; recalculatedCount?: number; skippedNoRuleCount?: number; truncated?: boolean }>(
        '/petshop/commissions/recalculate-pending',
        {
          operatorId: selectedSummary.id,
          ...(commissionId ? { commissionId } : {}),
          ...(!commissionId ? params : {}),
        },
      );
      const updated = Number(res.data?.recalculatedCount || 0);
      const checked = Number(res.data?.checkedCount || 0);
      const skippedNoRule = Number(res.data?.skippedNoRuleCount || 0);
      if (skippedNoRule > 0) {
        toast.warning(`${skippedNoRule} lançamento(s) sem regra vigente foram mantidos com o valor original.`);
      }
      if (res.data?.truncated) {
        toast.warning('Muitos lançamentos no período: só parte foi recalculada. Reduza o período e rode de novo.');
      }
      if (updated > 0) {
        toast.success(`${updated} lançamento(s) pendente(s) atualizado(s) com a regra atual!`);
      } else if (checked > 0) {
        toast.info('Os lançamentos pendentes já estão alinhados com a regra atual.');
      } else {
        toast.info('Nenhum lançamento pendente elegível encontrado.');
      }
      await loadData(false);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível recalcular os pendentes.');
    } finally {
      setRecalculating(false);
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    const target = rules.find(r => r.id === ruleId);
    const stageName = resolveStageLabel(target?.stageKey || '', stages);
    if (!window.confirm(`Remover regra exclusiva de "${stageName}" para ${selectedSummary?.name || 'este funcionário'}?`)) {
      return;
    }
    try {
      const res = await api.delete<{ recalculatedPendingCount?: number }>(`/petshop/commissions/rules/${ruleId}`);
      const recalcCount = Number(res.data?.recalculatedPendingCount || 0);
      toast.success(
        recalcCount > 0
          ? `Regra exclusiva removida e ${recalcCount} lançamento(s) pendente(s) atualizado(s).`
          : 'Regra exclusiva removida. Passará a valer a regra geral da loja, se houver.',
      );
      await loadData(false);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(msg || 'Não foi possível remover a regra.');
    }
  };

  const handleExportEmployeeCsv = () => {
    if (!selectedSummary) return;
    const csv = buildEmployeeCommissionCsv({
      operatorName: selectedSummary.name,
      rows: employeeFilteredRows,
      adjustments: employeeAdjustments,
      stages,
      stateLabels: STATE_LABEL,
    });
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    const slug = selectedSummary.name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-');
    anchor.download = `comissoes-${slug}-${windowPreset === 'month' ? monthPeriod : windowPreset}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const openCreateEmployeeRule = (prefill?: { stageKey?: string; serviceId?: string; size?: string }) => {
    const defaultStage = prefill?.stageKey || trackedStagesForRules[0]?.key || 'bathing';
    setRuleDraft({
      ruleId: null,
      stageKey: defaultStage,
      serviceId: prefill?.serviceId || '',
      size: prefill?.size || 'all',
      kind: 'FIXED',
      value: '0',
    });
  };

  const openEditEmployeeRule = (r: CommissionRuleRecord) => {
    setRuleDraft({
      ruleId: r.id,
      stageKey: r.stageKey,
      serviceId: r.serviceId || '',
      size: r.size || 'all',
      kind: (['FIXED', 'PERCENT', 'NONE'].includes(String(r.kind).toUpperCase())
        ? String(r.kind).toUpperCase()
        : 'FIXED') as EmployeeRuleDraft['kind'],
      value: String(Number(r.value || 0)),
    });
  };

  const openApplyRuleToServices = (r: CommissionRuleRecord) => {
    if (!selectedSummary || !r.serviceId) return;
    const shortSize = COMMISSION_SIZE_OPTIONS.find(o => o.value === (r.size || 'all'))?.short || 'Todos';
    setApplySource({
      stageKey: r.stageKey,
      stageLabel: resolveStageLabel(r.stageKey, stages),
      operatorId: selectedSummary.id,
      operatorName: selectedSummary.name,
      summaryText: `${shortSize}: ${formatRuleValue(r.kind, r.value)}`,
      templateRules: [
        {
          size: r.size || 'all',
          kind: r.kind,
          value: Number(r.value || 0),
        },
      ],
      sourceServiceIds: [r.serviceId],
    });
  };

  const inactiveCount = directorySummaries.filter(o => !o.active).length;

  return (
    <div className={`${pageClass} space-y-5 text-zinc-900`}>
      <PageHeader
        eyebrow="Equipe"
        title="Comissões por Funcionário"
        description="Histórico individual de procedimentos, ajustes manuais de valores e regras exclusivas de cada colaborador."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {selectedSummary && (
              <>
                <button
                  type="button"
                  onClick={handleExportEmployeeCsv}
                  className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-semibold text-zinc-700 shadow-2xs transition hover:bg-zinc-50"
                >
                  <Download size={14} />
                  <span>Exportar CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => openCreateEmployeeRule()}
                  className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-[#0d6e5a] px-4 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-[#0b5c4b]"
                >
                  <Plus size={15} />
                  <span>Nova regra para {selectedSummary.name}</span>
                </button>
              </>
            )}
          </div>
        }
      />

      <TeamTabs />

      {/* Barra de janela temporal */}
      <section className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'month', label: 'Mês específico' },
                { id: 'last_30d', label: 'Últimos 30 dias' },
                { id: 'last_90d', label: 'Últimos 90 dias' },
                { id: 'all', label: 'Todo o histórico' },
                { id: 'custom', label: 'Personalizado' },
              ] as const
            ).map(preset => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setWindowPreset(preset.id)}
                className={`h-9 rounded-xl border px-3 text-xs font-semibold transition cursor-pointer ${
                  windowPreset === preset.id
                    ? 'border-[#0d6e5a] bg-[#0d6e5a] text-white shadow-2xs'
                    : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {windowPreset === 'month' && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMonthPeriod(p => shiftMonth(p, -1))}
                title="Mês anterior"
                className="grid h-9 w-9 place-items-center rounded-xl border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                <ChevronLeft size={16} />
              </button>
              <div className="relative flex items-center">
                <Calendar size={14} className="pointer-events-none absolute left-3 text-zinc-400" />
                <input
                  type="month"
                  aria-label="Selecionar mês de referência"
                  value={monthPeriod}
                  onChange={e => e.target.value && setMonthPeriod(e.target.value)}
                  className="h-9 rounded-xl border border-zinc-200 bg-white pl-8 pr-2.5 text-xs font-semibold text-zinc-800 outline-none focus:border-[#0d6e5a]"
                />
              </div>
              <button
                type="button"
                onClick={() => setMonthPeriod(p => shiftMonth(p, 1))}
                title="Próximo mês"
                className="grid h-9 w-9 place-items-center rounded-xl border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer"
              >
                <ChevronRight size={16} />
              </button>
              <span className="hidden sm:inline text-xs font-medium capitalize text-zinc-500 ml-1">
                {formatMonthTitle(monthPeriod)}
              </span>
            </div>
          )}

          {windowPreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-medium text-zinc-500 flex items-center gap-1.5">
                De
                <input
                  type="date"
                  value={fromDate}
                  onChange={e => setFromDate(e.target.value)}
                  className="h-9 rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-semibold text-zinc-800"
                />
              </label>
              <label className="text-xs font-medium text-zinc-500 flex items-center gap-1.5">
                Até
                <input
                  type="date"
                  value={toDate}
                  onChange={e => setToDate(e.target.value)}
                  className="h-9 rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-semibold text-zinc-800"
                />
              </label>
            </div>
          )}
        </div>
      </section>

      {loading ? (
        <div className="rounded-2xl border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500">
          Carregando colaboradores e histórico de comissões...
        </div>
      ) : directorySummaries.length === 0 ? (
        <div className="rounded-2xl border border-zinc-200 bg-white">
          <EmptyState
            icon={Users}
            title="Nenhum colaborador cadastrado"
            description="Cadastre profissionais na aba Colaboradores & PINs para acompanhar comissões e regras individuais."
            action={
              <Link
                to="/petshop/equipe"
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0d6e5a] px-4 text-xs font-bold text-white hover:bg-[#0b5c4b]"
              >
                Ir para Colaboradores & PINs
              </Link>
            }
          />
        </div>
      ) : (
        <>
          {/* Seletor de Funcionários */}
          <section className="space-y-2.5" aria-label="Selecionar funcionário">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserCheck size={17} className="text-[#0d6e5a]" />
                <h2 className="text-sm font-bold text-zinc-900">
                  Selecione o funcionário ({visibleOperators.length})
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {directorySummaries.length > 4 && (
                  <div className="w-56">
                    <SearchField
                      value={operatorSearch}
                      onChange={setOperatorSearch}
                      placeholder="Buscar colaborador..."
                      label="Buscar colaborador"
                    />
                  </div>
                )}
                {inactiveCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowInactiveOperators(v => !v)}
                    className={`h-9 rounded-xl border px-3 text-xs font-semibold transition cursor-pointer ${
                      showInactiveOperators
                        ? 'border-zinc-400 bg-zinc-100 text-zinc-900'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                    }`}
                  >
                    {showInactiveOperators ? 'Ocultar inativos' : `Mostrar inativos (${inactiveCount})`}
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {visibleOperators.map(op => {
                const isSelected = op.id === selectedOperatorId;
                return (
                  <button
                    key={op.id}
                    type="button"
                    onClick={() => handleSelectOperator(op.id)}
                    className={`flex flex-col justify-between gap-2 rounded-2xl border p-3.5 text-left transition cursor-pointer ${
                      isSelected
                        ? 'border-[#0d6e5a] bg-[#e6f4ef]/60 ring-2 ring-[#0d6e5a]/15 shadow-xs'
                        : 'border-zinc-200/90 bg-white hover:border-zinc-300 hover:bg-zinc-50/70 shadow-2xs'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl text-xs font-bold ${
                            isSelected
                              ? 'bg-[#0d6e5a] text-white'
                              : 'bg-zinc-100 text-zinc-700'
                          }`}
                        >
                          {op.name.slice(0, 2).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-zinc-900">{op.name}</p>
                          <p className="truncate text-[11px] text-zinc-500">
                            {op.jobTitle || (op.isManager ? 'Gerência' : 'Equipe operacional')}
                            {!op.active ? ' · Inativo' : ''}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 text-sm font-extrabold tabular-nums text-[#0d6e5a]">
                        {brl(op.generatedNet)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-zinc-200/60 pt-2 text-[11px] text-zinc-600">
                      <span>
                        <strong>{op.proceduresCount}</strong>{' '}
                        {op.proceduresCount === 1 ? 'lançamento' : 'lançamentos'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {op.pendingCount > 0 && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            {op.pendingCount} pendente{op.pendingCount > 1 ? 's' : ''}
                          </span>
                        )}
                        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-700">
                          {op.specificRulesCount} {op.specificRulesCount === 1 ? 'regra' : 'regras'}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Ficha Completa do Funcionário Selecionado */}
          {selectedSummary && (
            <section className="space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-4 sm:p-5 shadow-xs">
              {/* Cabeçalho do perfil + Recalcular pendentes */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#0d6e5a] text-base font-extrabold text-white shadow-xs">
                    {selectedSummary.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-extrabold text-zinc-900 truncate">
                        {selectedSummary.name}
                      </h2>
                      {selectedSummary.jobTitle && (
                        <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-[11px] font-semibold text-zinc-700">
                          {selectedSummary.jobTitle}
                        </span>
                      )}
                      {!selectedSummary.active && (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                          Inativo
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-500">
                      {selectedSummary.specificRulesCount > 0
                        ? `${selectedSummary.specificRulesCount} regra(s) exclusiva(s) ativa(s) + regras gerais da loja.`
                        : 'Seguindo apenas as regras gerais da loja (sem exceções exclusivas).'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedSummary.recalculablePendingCount > 0 && (
                    <button
                      type="button"
                      disabled={recalculating}
                      onClick={() => void handleRecalculatePending()}
                      title="Reaplica as regras vigentes nos lançamentos pendentes deste colaborador que ainda não entraram em fechamento."
                      className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    >
                      <RefreshCw size={13} className={recalculating ? 'animate-spin' : ''} />
                      <span>
                        Recalcular {selectedSummary.recalculablePendingCount} pendente(s) pela regra atual
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openCreateEmployeeRule()}
                    className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-[#0d6e5a]/30 bg-[#e6f4ef] px-3 text-xs font-bold text-[#0d6e5a] hover:bg-[#d5ede5]"
                  >
                    <SlidersHorizontal size={13} />
                    <span>Ajustar regra de {selectedSummary.name}</span>
                  </button>
                </div>
              </div>

              {/* 6 KPIs do Funcionário */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3">
                  <p className="text-[11px] font-medium text-zinc-500">Total líquido</p>
                  <p className="mt-0.5 text-lg font-extrabold tabular-nums text-zinc-900">
                    {brl(selectedSummary.generatedNet)}
                  </p>
                </div>
                <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 p-3">
                  <p className="text-[11px] font-medium text-amber-800">Pendente</p>
                  <p className="mt-0.5 text-lg font-extrabold tabular-nums text-amber-900">
                    {brl(selectedSummary.pendingNet)}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3">
                  <p className="text-[11px] font-medium text-emerald-800">Aprovado</p>
                  <p className="mt-0.5 text-lg font-extrabold tabular-nums text-emerald-900">
                    {brl(selectedSummary.approvedNet)}
                  </p>
                </div>
                <div className="rounded-xl border border-sky-200/80 bg-sky-50/60 p-3">
                  <p className="text-[11px] font-medium text-sky-800">Pago</p>
                  <p className="mt-0.5 text-lg font-extrabold tabular-nums text-sky-900">
                    {brl(selectedSummary.paidNet)}
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3">
                  <p className="text-[11px] font-medium text-zinc-500">Procedimentos</p>
                  <p className="mt-0.5 text-lg font-extrabold tabular-nums text-zinc-900">
                    {selectedSummary.proceduresCount}
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3">
                  <p className="text-[11px] font-medium text-zinc-500">Ajustes manuais</p>
                  <p
                    className={`mt-0.5 text-lg font-extrabold tabular-nums ${
                      selectedSummary.adjustmentsNet > 0
                        ? 'text-emerald-700'
                        : selectedSummary.adjustmentsNet < 0
                          ? 'text-rose-700'
                          : 'text-zinc-900'
                    }`}
                  >
                    {selectedSummary.adjustmentsNet > 0 ? '+' : ''}
                    {brl(selectedSummary.adjustmentsNet)}
                  </p>
                </div>
              </div>

              {selectedSummary.awaitingPaymentTotal > 0 && (
                <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs text-zinc-700">
                  <strong>{brl(selectedSummary.awaitingPaymentTotal)}</strong> em {selectedSummary.awaitingPaymentCount}{' '}
                  lançamento(s) aguardando pagamento do cliente no caixa antes de liberar comissão.
                </div>
              )}

              {/* Sub-abas internas da ficha */}
              <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 pb-3">
                {[
                  {
                    id: 'history' as const,
                    label: `Histórico de lançamentos (${employeeAllRows.length})`,
                    icon: History,
                  },
                  {
                    id: 'adjustments' as const,
                    label: `Ajustes & Estornos (${employeeAdjustments.length})`,
                    icon: RotateCcw,
                  },
                  {
                    id: 'rules' as const,
                    label: `Regras & Valores de ${selectedSummary.name} (${employeeSpecificRules.length})`,
                    icon: Coins,
                  },
                ].map(tab => {
                  const Icon = tab.icon;
                  const active = subTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setSubTab(tab.id)}
                      className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition cursor-pointer ${
                        active
                          ? 'bg-zinc-900 text-white shadow-2xs'
                          : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                      }`}
                    >
                      <Icon size={14} />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* SUB-ABA 1: HISTÓRICO DE LANÇAMENTOS */}
              {subTab === 'history' && (
                <div className="space-y-4">
                  {/* Resumo por serviço */}
                  {employeeServiceBreakdown.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-100 bg-zinc-50/70 p-3">
                      <span className="text-[11px] font-bold uppercase tracking-wide text-zinc-500 mr-1">
                        Por serviço:
                      </span>
                      {employeeServiceBreakdown.map(svc => (
                        <span
                          key={svc.serviceId}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-700"
                        >
                          <Scissors size={11} className="text-[#0d6e5a]" />
                          <span className="font-semibold text-zinc-900">{svc.serviceName}</span>
                          <span className="text-zinc-400">({svc.procedures}x)</span>
                          <strong className="text-[#0d6e5a] tabular-nums">{brl(svc.netAmount)}</strong>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Filtros internos do histórico */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <SearchField
                      value={rowSearch}
                      onChange={setRowSearch}
                      placeholder="Buscar pet, tutor, serviço ou #atendimento..."
                      label="Filtrar histórico do funcionário"
                    />
                    <select
                      aria-label="Filtrar lançamentos por estado"
                      value={rowStateFilter}
                      onChange={e => setRowStateFilter(e.target.value)}
                      className="h-11 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-semibold text-zinc-700 outline-none focus:border-[#0d6e5a]"
                    >
                      <option value="">Todos os estados</option>
                      <option value="PENDING">Pendente</option>
                      <option value="AWAITING_PAYMENT">Aguardando cobrança</option>
                      <option value="APPROVED">Aprovado</option>
                      <option value="PAID">Pago</option>
                      <option value="REVERSED">Estornado</option>
                    </select>
                    <select
                      aria-label="Filtrar lançamentos por etapa"
                      value={rowStageFilter}
                      onChange={e => setRowStageFilter(e.target.value)}
                      className="h-11 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-semibold text-zinc-700 outline-none focus:border-[#0d6e5a]"
                    >
                      <option value="">Todas as etapas</option>
                      {stages.map(s => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                      <option value="service_added">Serviço Extra Adicionado</option>
                    </select>
                  </div>

                  {employeeFilteredRows.length === 0 ? (
                    <EmptyState
                      icon={FileText}
                      title="Nenhum lançamento encontrado"
                      description="Ajuste o período acima ou os filtros de busca para ver lançamentos deste funcionário."
                    />
                  ) : (
                    <>
                      {/* Tabela Desktop */}
                      <div className="hidden overflow-x-auto md:block">
                        <table className="w-full min-w-[940px] text-left text-sm">
                          <thead>
                            <tr className="border-b border-zinc-200 text-xs font-semibold text-zinc-500">
                              <th className="p-2.5">Data / Hora</th>
                              <th className="p-2.5">Pet / Tutor</th>
                              <th className="p-2.5">Serviço / Etapa</th>
                              <th className="p-2.5">Base</th>
                              <th className="p-2.5">Regra</th>
                              <th className="p-2.5 text-right">Comissão Líquida</th>
                              <th className="p-2.5">Estado</th>
                              <th className="p-2.5 text-right">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100">
                            {employeeFilteredRows.map(r => {
                              const calc = computeCommissionRowNet(r);
                              const canRecalcRow =
                                (r.state === 'PENDING' || r.state === 'AWAITING_PAYMENT') &&
                                !r.closingId &&
                                r.stageKey !== 'service_added';
                              return (
                                <tr key={r.id} className="align-top hover:bg-zinc-50/70">
                                  <td className="p-2.5 whitespace-nowrap text-xs text-zinc-600">
                                    {new Date(r.executedAt).toLocaleString('pt-BR')}
                                  </td>
                                  <td className="p-2.5 text-xs">
                                    <div className="font-semibold text-zinc-900">
                                      {r.appointment.pet.name}
                                      {r.appointment.pet.size && (
                                        <span className="ml-1.5 rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-800">
                                          {sizeLabelMap[r.appointment.pet.size.toLowerCase()] || r.appointment.pet.size}
                                        </span>
                                      )}
                                    </div>
                                    {r.appointment.customer?.name && (
                                      <div className="text-[11px] text-zinc-500">{r.appointment.customer.name}</div>
                                    )}
                                    <Link
                                      className="font-mono text-[11px] text-[#0d6e5a] underline hover:text-[#0b5c4b]"
                                      to={`/petshop/agenda?appointment=${r.appointment.id}&date=${String(r.appointment.startsAt).slice(0, 10)}`}
                                    >
                                      #{r.appointment.id.slice(0, 8)}
                                    </Link>
                                  </td>
                                  <td className="p-2.5 text-xs">
                                    <div className="font-medium text-zinc-900">{r.appointmentService.nameSnapshot}</div>
                                    <div className="text-zinc-500">{resolveStageLabel(r.stageKey, stages)}</div>
                                  </td>
                                  <td className="p-2.5 whitespace-nowrap text-xs text-zinc-600 tabular-nums">
                                    {brl(r.baseAmount)}
                                  </td>
                                  <td className="p-2.5 whitespace-nowrap text-xs text-zinc-600">
                                    {formatRuleValue(r.ruleKind, r.ruleValue)}
                                  </td>
                                  <td className="p-2.5 text-right whitespace-nowrap">
                                    <div
                                      className={`font-extrabold tabular-nums ${
                                        r.state === 'REVERSED' ? 'line-through text-zinc-400' : 'text-zinc-900'
                                      }`}
                                    >
                                      {r.state === 'REVERSED' ? brl(calc.baseCommission) : brl(calc.netAmount)}
                                    </div>
                                    {Math.abs(calc.adjustmentsSum) >= 0.01 && r.state !== 'REVERSED' && (
                                      <div className="text-[10px] font-semibold text-zinc-500 tabular-nums">
                                        Base {brl(calc.baseCommission)}{' '}
                                        <span className={calc.adjustmentsSum >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                                          ({calc.adjustmentsSum >= 0 ? '+' : ''}
                                          {brl(calc.adjustmentsSum)})
                                        </span>
                                      </div>
                                    )}
                                  </td>
                                  <td className="p-2.5 whitespace-nowrap">{renderStateBadge(r.state)}</td>
                                  <td className="p-2.5 text-right whitespace-nowrap">
                                    {r.state !== 'REVERSED' ? (
                                      <div className="inline-flex items-center justify-end gap-2">
                                        <button
                                          type="button"
                                          onClick={() => setAdjustRow(r)}
                                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[#0d6e5a]/30 bg-[#e6f4ef]/70 px-2 text-xs font-bold text-[#0d6e5a] hover:bg-[#d5ede5]"
                                        >
                                          <Edit3 size={11} />
                                          <span>Ajustar</span>
                                        </button>
                                        {canRecalcRow && (
                                          <button
                                            type="button"
                                            disabled={recalculating}
                                            onClick={() => void handleRecalculatePending(r.id)}
                                            title="Recalcular este lançamento pela regra vigente"
                                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                                          >
                                            <RefreshCw size={11} />
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => setReverseRow(r)}
                                          className="cursor-pointer text-xs font-semibold text-rose-600 hover:underline"
                                        >
                                          Estornar
                                        </button>
                                      </div>
                                    ) : (
                                      <span className="text-[11px] text-zinc-400">Estornado</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Cards Mobile */}
                      <div className="space-y-2.5 md:hidden">
                        {employeeFilteredRows.map(r => {
                          const calc = computeCommissionRowNet(r);
                          const canRecalcRow =
                            (r.state === 'PENDING' || r.state === 'AWAITING_PAYMENT') &&
                            !r.closingId &&
                            r.stageKey !== 'service_added';
                          return (
                            <div
                              key={r.id}
                              className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-3.5 space-y-2"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="text-sm font-bold text-zinc-900">
                                    {r.appointment.pet.name}
                                    {r.appointment.customer?.name ? ` · ${r.appointment.customer.name}` : ''}
                                  </p>
                                  <p className="text-xs text-zinc-600">
                                    {r.appointmentService.nameSnapshot} · {resolveStageLabel(r.stageKey, stages)}
                                  </p>
                                  <p className="text-[11px] text-zinc-400">
                                    {new Date(r.executedAt).toLocaleString('pt-BR')} ·{' '}
                                    <Link
                                      to={`/petshop/agenda?appointment=${r.appointment.id}&date=${String(r.appointment.startsAt).slice(0, 10)}`}
                                      className="font-mono text-[#0d6e5a] underline"
                                    >
                                      #{r.appointment.id.slice(0, 8)}
                                    </Link>
                                  </p>
                                </div>
                                <div className="text-right">
                                  <p className="text-sm font-extrabold text-zinc-900 tabular-nums">
                                    {r.state === 'REVERSED' ? brl(0) : brl(calc.netAmount)}
                                  </p>
                                  {renderStateBadge(r.state)}
                                </div>
                              </div>

                              {r.state !== 'REVERSED' && (
                                <div className="flex flex-wrap items-center gap-2 border-t border-zinc-200/70 pt-2">
                                  <button
                                    type="button"
                                    onClick={() => setAdjustRow(r)}
                                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-[#0d6e5a] px-3 text-xs font-bold text-white"
                                  >
                                    <Edit3 size={12} /> Ajustar valor
                                  </button>
                                  {canRecalcRow && (
                                    <button
                                      type="button"
                                      disabled={recalculating}
                                      onClick={() => void handleRecalculatePending(r.id)}
                                      className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-900"
                                    >
                                      <RefreshCw size={12} /> Recalcular
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setReverseRow(r)}
                                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs font-semibold text-rose-700 ml-auto"
                                  >
                                    Estornar
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* SUB-ABA 2: AJUSTES & ESTORNOS */}
              {subTab === 'adjustments' && (
                <div>
                  {employeeAdjustments.length === 0 ? (
                    <EmptyState
                      icon={RotateCcw}
                      title="Nenhum ajuste manual neste período"
                      description="Ajustes ou estornos aplicados nos lançamentos deste funcionário ficam registrados aqui com data e motivo."
                    />
                  ) : (
                    <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200/80 text-xs">
                      {employeeAdjustments.map(adj => (
                        <div
                          key={adj.id}
                          className="flex flex-wrap items-center justify-between gap-3 p-3.5"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <p className="font-bold text-zinc-900">
                              {adj.commission?.appointment?.pet?.name || 'Pet'} ·{' '}
                              {adj.commission?.appointmentService?.nameSnapshot}
                            </p>
                            <p className="italic text-zinc-600">&ldquo;{adj.reason}&rdquo;</p>
                            <p className="text-[11px] text-zinc-400">
                              {new Date(adj.createdAt).toLocaleString('pt-BR')} · Atendimento #
                              {String(adj.commission?.appointment?.id || '').slice(0, 8)}
                            </p>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            <span
                              className={`text-sm font-extrabold tabular-nums ${
                                Number(adj.amount) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {Number(adj.amount) >= 0 ? '+' : ''}
                              {brl(adj.amount)}
                            </span>
                            {renderStateBadge(adj.state)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* SUB-ABA 3: REGRAS & VALORES DO PROFISSIONAL */}
              {subTab === 'rules' && (
                <div className="space-y-5">
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-zinc-900">
                          Regras exclusivas de {selectedSummary.name}
                        </h3>
                        <p className="text-xs text-zinc-500">
                          Estas regras têm prioridade máxima quando {selectedSummary.name} executa o serviço/etapa.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openCreateEmployeeRule()}
                        className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-[#0d6e5a] px-3.5 text-xs font-bold text-white hover:bg-[#0b5c4b]"
                      >
                        <Plus size={14} /> Nova regra exclusiva
                      </button>
                    </div>

                    {employeeSpecificRules.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 p-4 text-center text-xs text-zinc-600">
                        Nenhuma regra exclusiva para {selectedSummary.name}. Atualmente ela(e) recebe conforme as regras gerais abaixo.
                      </div>
                    ) : (
                      <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white">
                        {employeeSpecificRules.map(r => {
                          const serviceName =
                            services.find(s => s.id === r.serviceId)?.name || 'Todos os serviços';
                          const sizeText = sizeLabelMap[r.size || 'all'] || 'Todos os portes';
                          return (
                            <div
                              key={r.id}
                              className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-zinc-900">
                                  {resolveStageLabel(r.stageKey, stages)}
                                </span>
                                <span className="rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-800">
                                  {sizeText}
                                </span>
                                <span className="text-zinc-700">{serviceName}</span>
                              </div>
                              <div className="flex flex-wrap items-center gap-3">
                                <strong className="text-sm font-extrabold text-[#0d6e5a] tabular-nums">
                                  {formatRuleValue(r.kind, r.value)}
                                </strong>
                                {r.serviceId && (
                                  <button
                                    type="button"
                                    onClick={() => openApplyRuleToServices(r)}
                                    className="inline-flex cursor-pointer items-center gap-1 font-semibold text-teal-700 hover:underline"
                                  >
                                    <Copy size={12} /> Aplicar em serviços
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openEditEmployeeRule(r)}
                                  className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[#0d6e5a] hover:underline"
                                >
                                  <Edit3 size={12} /> Editar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteRule(r.id)}
                                  className="inline-flex cursor-pointer items-center gap-1 font-semibold text-rose-600 hover:underline"
                                >
                                  <Trash2 size={12} /> Remover
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Quanto este colaborador ganha hoje por serviço */}
                  <div className="space-y-3 border-t border-zinc-200 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-zinc-900">
                          Simulação real por serviço para {selectedSummary.name}
                        </h3>
                        <p className="text-xs text-zinc-500">
                          Veja a regra efetiva que vale hoje para {selectedSummary.name} em cada serviço e clique para personalizar se precisar.
                        </p>
                      </div>
                      <div className="w-full sm:w-64">
                        <SearchField
                          value={serviceRuleSearch}
                          onChange={setServiceRuleSearch}
                          placeholder="Filtrar serviço..."
                          label="Filtrar serviço"
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      {simulatedServiceTable
                        .filter(svc => svc.serviceType !== 'COMBO')
                        .map(svc => (
                          <div
                            key={svc.serviceId}
                            className="rounded-xl border border-zinc-200/90 bg-zinc-50/40 overflow-hidden"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-white px-3.5 py-2.5">
                              <span className="text-xs font-bold text-zinc-900">{svc.serviceName}</span>
                              <span className="text-[11px] font-medium text-zinc-500">{svc.priceLabel}</span>
                            </div>
                            <div className="divide-y divide-zinc-100">
                              {svc.stageEntries
                                .filter(entry => !entry.isAddonBonus)
                                .map(entry => {
                                  const eff = entry.effectiveRule;
                                  const isExclusive = Boolean(eff?.operatorId === selectedSummary.id);
                                  return (
                                    <div
                                      key={entry.stageKey}
                                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                                    >
                                      <span className="font-semibold text-zinc-700">{entry.stageLabel}</span>
                                      <div className="flex flex-wrap items-center gap-2.5">
                                        {eff ? (
                                          <>
                                            <span
                                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                                isExclusive
                                                  ? 'bg-[#e6f4ef] text-[#0d6e5a]'
                                                  : 'bg-zinc-100 text-zinc-600'
                                              }`}
                                            >
                                              {isExclusive ? `Exclusiva de ${selectedSummary.name}` : eff.scopeLabel}
                                            </span>
                                            <strong className="font-extrabold text-zinc-900 tabular-nums">
                                              {eff.formattedValue}
                                            </strong>
                                          </>
                                        ) : (
                                          <span className="text-zinc-400">Sem comissão configurada</span>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            openCreateEmployeeRule({
                                              stageKey: entry.stageKey,
                                              serviceId: svc.serviceId,
                                            })
                                          }
                                          className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[#0d6e5a] hover:underline"
                                        >
                                          <Plus size={11} /> Personalizar
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}

      <AdjustCommissionLaunchModal
        row={adjustRow}
        stages={stages}
        onClose={() => setAdjustRow(null)}
        onSaved={() => loadData(false)}
      />

      <ReverseCommissionLaunchModal
        row={reverseRow}
        stages={stages}
        onClose={() => setReverseRow(null)}
        onReversed={() => loadData(false)}
      />

      <EmployeeRuleEditorModal
        draft={ruleDraft}
        operator={selectedSummary}
        services={services}
        stages={stages}
        onClose={() => setRuleDraft(null)}
        onSaved={() => loadData(false)}
      />

      <ApplyCommissionToServicesModal
        source={applySource}
        services={services}
        rules={rules}
        operators={operators.map(o => ({ id: o.id, name: o.name }))}
        stages={stages}
        onClose={() => setApplySource(null)}
        onApplied={() => loadData(false)}
      />
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Copy,
  Layers,
  Pencil,
  Plus,
  Scissors,
  Search,
  Table2,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { PetService, PetshopStageItem } from './types';
import {
  buildServiceCommissionTable,
  COMMISSION_SIZE_OPTIONS,
  formatBrl,
  type CommissionOperatorRef,
  type CommissionRuleRecord,
  type MappedRuleMatch,
  type ServiceStageCommissionEntry,
} from './commission-service-table';
import type { ApplyCommissionSourcePayload } from './ApplyCommissionToServicesModal';

interface CommissionServiceTableModuleProps {
  services: PetService[];
  rules: CommissionRuleRecord[];
  operators: CommissionOperatorRef[];
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>;
  dedicatedMode?: boolean;
  onPrefillRule?: (draft: {
    stageKey: string;
    serviceId: string;
    operatorId?: string;
    size?: string;
  }) => void;
  onApplyToOthers?: (source: ApplyCommissionSourcePayload) => void;
  onEditRule?: (ruleId: string) => void;
  onDeleteRule?: (ruleId: string) => void;
}

function formatPayoutEstimate(rule: MappedRuleMatch): string | null {
  if (!rule.isActivePositive || rule.kind !== 'PERCENT') return null;
  if (rule.estimatedPayoutMin === null || rule.estimatedPayoutMax === null) return null;
  if (Math.abs(rule.estimatedPayoutMax - rule.estimatedPayoutMin) < 0.01) {
    return `~${formatBrl(rule.estimatedPayoutMin)}`;
  }
  return `~${formatBrl(rule.estimatedPayoutMin)} a ${formatBrl(rule.estimatedPayoutMax)}`;
}

function RuleChipRow({
  rule,
  highlighted = false,
  onEditRule,
  onDeleteRule,
}: {
  rule: MappedRuleMatch;
  highlighted?: boolean;
  onEditRule?: (ruleId: string) => void;
  onDeleteRule?: (ruleId: string) => void;
}) {
  const est = formatPayoutEstimate(rule);
  const canMutateRule = !rule.ruleId.startsWith('addon-setting-');
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
        highlighted
          ? rule.isActivePositive
            ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
            : 'border-zinc-200 bg-zinc-50 text-zinc-600'
          : rule.isServiceSpecific
          ? 'border-[#0d6e5a]/25 bg-[#e6f4ef]/55 text-zinc-900'
          : 'border-zinc-200/80 bg-zinc-50/70 text-zinc-700'
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
        <span className="font-semibold text-zinc-900">{rule.operatorName}</span>
        <span className="text-zinc-400">·</span>
        <span className="rounded bg-white px-1.5 py-0.5 text-[11px] font-medium text-zinc-700 border border-zinc-200/70">
          {rule.sizeLabel}
        </span>
        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-600">
          {rule.scopeLabel}
        </span>
        {rule.kind === 'FIXED' && rule.isActivePositive && (
          <span className="rounded bg-emerald-50 border border-emerald-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
            Valor fixo
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <span
          className={`font-extrabold tabular-nums ${
            rule.isActivePositive ? 'text-[#0d6e5a]' : 'text-zinc-500'
          }`}
        >
          {rule.formattedValue}
        </span>
        {est && (
          <span className="text-[11px] font-semibold text-zinc-500 tabular-nums">({est})</span>
        )}
        {canMutateRule && onEditRule && (
          <button
            type="button"
            onClick={() => onEditRule(rule.ruleId)}
            title="Editar esta regra"
            className="rounded p-1 text-zinc-500 hover:bg-white hover:text-[#0d6e5a] transition cursor-pointer"
          >
            <Pencil size={12} />
          </button>
        )}
        {canMutateRule && onDeleteRule && (
          <button
            type="button"
            onClick={() => onDeleteRule(rule.ruleId)}
            title="Remover esta regra"
            className="rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 transition cursor-pointer"
          >
            <Trash2 size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

function StageCommissionRows({
  entries,
  targetServiceId,
  simulationActive,
  selectedOperatorId,
  selectedSize,
  onPrefillRule,
  onApplyToOthers,
  onEditRule,
  onDeleteRule,
}: {
  entries: ServiceStageCommissionEntry[];
  targetServiceId: string;
  simulationActive: boolean;
  selectedOperatorId: string;
  selectedSize: string;
  onPrefillRule?: CommissionServiceTableModuleProps['onPrefillRule'];
  onApplyToOthers?: CommissionServiceTableModuleProps['onApplyToOthers'];
  onEditRule?: (ruleId: string) => void;
  onDeleteRule?: (ruleId: string) => void;
}) {
  if (entries.length === 0) {
    return (
      <p className="px-3.5 py-2.5 text-xs text-zinc-500">
        Nenhuma etapa com rastreamento profissional ativo para este serviço.
      </p>
    );
  }

  return (
    <div className="divide-y divide-zinc-100">
      {entries.map(entry => {
        const displayList = simulationActive
          ? entry.effectiveRule
            ? [entry.effectiveRule]
            : []
          : entry.applicableRules;
        const ownPositiveRules = entry.applicableRules.filter(
          r => r.isServiceSpecific && r.isActivePositive,
        );
        const preferredOperatorId = selectedOperatorId || null;
        let applyGroupRules = ownPositiveRules.filter(
          r => (r.operatorId || null) === preferredOperatorId,
        );
        if (applyGroupRules.length === 0 && !selectedOperatorId && ownPositiveRules.length > 0) {
          const firstOp = ownPositiveRules[0].operatorId || null;
          applyGroupRules = ownPositiveRules.filter(r => (r.operatorId || null) === firstOp);
        }

        return (
          <div
            key={entry.stageKey}
            className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="flex items-center justify-between gap-2 sm:w-52 sm:shrink-0 sm:flex-col sm:items-start sm:gap-1">
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    entry.isAddonBonus ? 'bg-sky-500' : 'bg-[#0d6e5a]'
                  }`}
                />
                <span className="text-xs font-bold text-zinc-800">{entry.stageLabel}</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {onPrefillRule && (
                  <button
                    type="button"
                    onClick={() =>
                      onPrefillRule({
                        stageKey: entry.stageKey,
                        serviceId: targetServiceId,
                        operatorId: entry.isAddonBonus ? '' : selectedOperatorId,
                        size: entry.isAddonBonus ? 'all' : selectedSize,
                      })
                    }
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[#0d6e5a] hover:underline"
                  >
                    <Plus size={11} />
                    Ajustar regra
                  </button>
                )}
                {onApplyToOthers && !entry.isAddonBonus && applyGroupRules.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const opId = applyGroupRules[0].operatorId || null;
                      const opName = applyGroupRules[0].operatorName;
                      const summaryText = applyGroupRules
                        .map(r => {
                          const shortSize =
                            COMMISSION_SIZE_OPTIONS.find(o => o.value === r.size)?.short ||
                            r.sizeLabel;
                          return `${shortSize}: ${r.formattedValue}`;
                        })
                        .join(' · ');
                      onApplyToOthers({
                        stageKey: entry.stageKey,
                        stageLabel: entry.stageLabel,
                        operatorId: opId,
                        operatorName: opName,
                        summaryText,
                        templateRules: applyGroupRules.map(r => ({
                          size: r.size,
                          kind: r.kind,
                          value: r.value,
                        })),
                        sourceServiceIds: [targetServiceId],
                      });
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-teal-700 hover:text-teal-900 hover:underline"
                  >
                    <Copy size={11} />
                    Aplicar nos demais
                  </button>
                )}
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              {displayList.length > 0 ? (
                displayList.map(rule => (
                  <RuleChipRow
                    key={rule.ruleId}
                    rule={rule}
                    highlighted={simulationActive}
                    onEditRule={onEditRule}
                    onDeleteRule={onDeleteRule}
                  />
                ))
              ) : (
                <div className="rounded-lg border border-dashed border-zinc-200 bg-zinc-50/50 px-2.5 py-1.5 text-xs text-zinc-500">
                  {simulationActive
                    ? 'Sem comissão configurada para esta combinação selecionada.'
                    : 'Etapa ativa neste serviço, porém sem comissão configurada (nem regra deste serviço nem padrão geral da etapa).'}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Módulo adicional de consulta visual: exibe todos os serviços empilhados e suas comissões efetivas por etapa, porte e profissional. */
export function CommissionServiceTableModule({
  services,
  rules,
  operators,
  stages,
  dedicatedMode = false,
  onPrefillRule,
  onApplyToOthers,
  onEditRule,
  onDeleteRule,
}: CommissionServiceTableModuleProps) {
  const [expanded, setExpanded] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedOperatorId, setSelectedOperatorId] = useState('');
  const [selectedSize, setSelectedSize] = useState('all');
  const [onlyWithCommission, setOnlyWithCommission] = useState(false);

  const rows = useMemo(
    () =>
      buildServiceCommissionTable({
        services,
        rules,
        operators,
        stages,
        searchTerm,
        operatorId: selectedOperatorId,
        size: selectedSize,
        onlyWithCommission,
      }),
    [services, rules, operators, stages, searchTerm, selectedOperatorId, selectedSize, onlyWithCommission],
  );

  const activeServicesTotal = useMemo(
    () => services.filter(s => s.active !== false).length,
    [services],
  );
  const simulationActive = Boolean(selectedOperatorId || selectedSize !== 'all');

  return (
    <section
      className="overflow-hidden rounded-2xl border border-[#0d6e5a]/25 bg-white shadow-2xs"
      aria-label="Tabela de comissões por serviço"
    >
      {!dedicatedMode && (
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="flex w-full cursor-pointer items-center justify-between gap-3 bg-[#e6f4ef]/45 px-4 py-3.5 text-left transition hover:bg-[#e6f4ef]/70"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0d6e5a] text-white shadow-2xs">
              <Table2 size={17} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-zinc-900">
                  Tabela de Comissões por Serviço
                </h3>
                <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-[#0d6e5a] border border-[#0d6e5a]/20">
                  {rows.length} {rows.length === 1 ? 'serviço' : 'serviços'}
                </span>
              </div>
              <p className="text-xs text-zinc-600 truncate">
                Veja cada serviço um abaixo do outro com as comissões que valem em cada etapa, porte e profissional.
              </p>
            </div>
          </div>
          <ChevronDown
            size={18}
            className={`shrink-0 text-zinc-500 transition ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
      )}

      {(dedicatedMode || expanded) && (
        <div className={`${dedicatedMode ? '' : 'border-t border-zinc-200/80'} p-4 space-y-4`}>
          {/* Controles rápidos de visualização da tabelinha */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative">
              <Search
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
              />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Buscar serviço, etapa ou profissional..."
                className="h-10 w-full rounded-xl border border-zinc-200 bg-white pr-8 pl-9 text-xs text-zinc-800 outline-none focus:border-[#0d6e5a] focus:ring-2 focus:ring-[#0d6e5a]/15"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  aria-label="Limpar busca"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <div className="relative">
              <User
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
              />
              <select
                aria-label="Simular profissional na tabela"
                value={selectedOperatorId}
                onChange={e => setSelectedOperatorId(e.target.value)}
                className="h-10 w-full rounded-xl border border-zinc-200 bg-white pr-3 pl-9 text-xs text-zinc-800 outline-none focus:border-[#0d6e5a] focus:ring-2 focus:ring-[#0d6e5a]/15"
              >
                <option value="">Todos os profissionais (ver todas as regras)</option>
                {operators.map(op => (
                  <option key={op.id} value={op.id}>
                    Profissional: {op.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="relative">
              <Layers
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
              />
              <select
                aria-label="Simular porte na tabela"
                value={selectedSize}
                onChange={e => setSelectedSize(e.target.value)}
                className="h-10 w-full rounded-xl border border-zinc-200 bg-white pr-3 pl-9 text-xs text-zinc-800 outline-none focus:border-[#0d6e5a] focus:ring-2 focus:ring-[#0d6e5a]/15"
              >
                {COMMISSION_SIZE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    Porte: {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 text-xs font-medium text-zinc-700">
              <input
                type="checkbox"
                checked={onlyWithCommission}
                onChange={e => setOnlyWithCommission(e.target.checked)}
                className="h-4 w-4 accent-[#0d6e5a]"
              />
              <span>Só serviços com comissão</span>
            </label>
          </div>

          {simulationActive && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950">
              <span>
                Modo simulação ativo: exibindo a <strong>regra exata que vence</strong> para{' '}
                <strong>
                  {selectedOperatorId
                    ? operators.find(o => o.id === selectedOperatorId)?.name || 'Profissional'
                    : 'regra geral'}
                </strong>{' '}
                ·{' '}
                <strong>
                  {COMMISSION_SIZE_OPTIONS.find(o => o.value === selectedSize)?.label || 'Todos os portes'}
                </strong>
                .
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedOperatorId('');
                  setSelectedSize('all');
                }}
                className="font-bold text-[#0d6e5a] underline cursor-pointer"
              >
                Voltar para visão completa
              </button>
            </div>
          )}

          {/* Lista empilhada: um serviço abaixo do outro */}
          <div className="space-y-3">
            {rows.map(row => (
              <article
                key={row.serviceId}
                className="overflow-hidden rounded-xl border border-zinc-200/90 bg-white"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 bg-zinc-50/90 px-3.5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <Scissors size={14} className="shrink-0 text-[#0d6e5a]" />
                    <h4 className="text-sm font-bold text-zinc-900">{row.serviceName}</h4>
                    <span
                      className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
                        row.serviceType === 'COMBO'
                          ? 'border-purple-200 bg-purple-50 text-purple-800'
                          : 'border-zinc-200 bg-white text-zinc-600'
                      }`}
                    >
                      {row.serviceType === 'COMBO' ? 'Combo' : 'Avulso'}
                    </span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                        row.hasAnyPositiveRule
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {row.hasAnyPositiveRule ? 'Com comissão' : 'Sem comissão ativa'}
                    </span>
                  </div>

                  <div className="text-xs font-bold text-zinc-800 tabular-nums">
                    Valor no catálogo: <span className="text-[#0d6e5a]">{row.priceLabel}</span>
                  </div>
                </div>

                {row.serviceType === 'COMBO' ? (
                  <div className="divide-y divide-zinc-200/70">
                    <div className="bg-purple-50/40 px-3.5 py-2 text-[11px] text-purple-950">
                      Nos atendimentos de <strong>Combo</strong>, o sistema divide o valor proporcionalmente pelos serviços internos abaixo e aplica a comissão de cada componente:
                    </div>

                    {row.directRulesOnCombo.length > 0 && (
                      <div className="flex items-start gap-2 bg-amber-50/80 px-3.5 py-2 text-[11px] text-amber-900">
                        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-600" />
                        <span>
                          Atenção: existem <strong>{row.directRulesOnCombo.length}</strong> regra(s) vinculada(s) diretamente ao nome deste Combo, mas no cálculo real o sistema consulta os componentes abaixo.
                        </span>
                      </div>
                    )}

                    {row.comboComponents.map(comp => (
                      <div key={comp.componentId} className="bg-white">
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-50/50 px-3.5 py-1.5 text-xs border-b border-zinc-100">
                          <span className="font-semibold text-zinc-800">
                            ↳ Item do combo: <strong>{comp.componentName}</strong>
                            {comp.quantity > 1 ? ` (${comp.quantity}x)` : ''}
                          </span>
                          <span className="text-[11px] font-medium text-zinc-600 tabular-nums">
                            Peso no rateio: <strong>{comp.sharePercent}%</strong> (
                            {Math.abs(comp.allocatedMaxPrice - comp.allocatedMinPrice) < 0.01
                              ? formatBrl(comp.allocatedMinPrice)
                              : `${formatBrl(comp.allocatedMinPrice)} – ${formatBrl(comp.allocatedMaxPrice)}`}
                            )
                          </span>
                        </div>
                        <StageCommissionRows
                          entries={comp.stageEntries}
                          targetServiceId={comp.componentId}
                          simulationActive={simulationActive}
                          selectedOperatorId={selectedOperatorId}
                          selectedSize={selectedSize}
                          onPrefillRule={onPrefillRule}
                          onApplyToOthers={onApplyToOthers}
                          onEditRule={onEditRule}
                          onDeleteRule={onDeleteRule}
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <StageCommissionRows
                    entries={row.stageEntries}
                    targetServiceId={row.serviceId}
                    simulationActive={simulationActive}
                    selectedOperatorId={selectedOperatorId}
                    selectedSize={selectedSize}
                    onPrefillRule={onPrefillRule}
                    onApplyToOthers={onApplyToOthers}
                    onEditRule={onEditRule}
                    onDeleteRule={onDeleteRule}
                  />
                )}
              </article>
            ))}

            {rows.length === 0 && (
              <div className="rounded-xl border border-dashed border-zinc-200 p-6 text-center text-xs text-zinc-500">
                {activeServicesTotal === 0
                  ? 'Nenhum serviço ativo cadastrado no Pet Care ainda.'
                  : 'Nenhum serviço encontrado com esses filtros na tabela.'}
              </div>
            )}
          </div>

          <p className="text-[11px] text-zinc-500">
            <strong>Como o sistema escolhe a regra no atendimento:</strong> a regra mais específica sempre vence nessa ordem:{' '}
            <span className="text-zinc-700 font-medium">
              Profissional + Serviço + Porte &gt; Profissional + Serviço &gt; Profissional + Porte &gt; Profissional &gt; Serviço + Porte &gt; Serviço &gt; Porte &gt; Padrão da Etapa
            </span>
            .
          </p>
        </div>
      )}
    </section>
  );
}

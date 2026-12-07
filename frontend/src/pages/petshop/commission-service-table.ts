import type { PetService, PetshopStageItem } from './types';

export type CommissionRuleRecord = {
  id: string;
  stageKey: string;
  serviceId: string | null;
  operatorId: string | null;
  size?: string;
  kind: string;
  value: string | number;
  version: number;
};

export type CommissionOperatorRef = {
  id: string;
  name: string;
};

export type CommissionSizeKey = 'all' | 'mini' | 'small' | 'medium' | 'large' | 'giant';

export const COMMISSION_SIZE_OPTIONS: Array<{ value: CommissionSizeKey; label: string; short: string }> = [
  { value: 'all', label: 'Todos os portes', short: 'Todos' },
  { value: 'mini', label: 'Mini', short: 'Mini' },
  { value: 'small', label: 'Pequeno (P)', short: 'P' },
  { value: 'medium', label: 'Médio (M)', short: 'M' },
  { value: 'large', label: 'Grande (G)', short: 'G' },
  { value: 'giant', label: 'Gigante (GG)', short: 'GG' },
];

const SIZE_LABEL_MAP: Record<string, string> = Object.fromEntries(
  COMMISSION_SIZE_OPTIONS.map(o => [o.value, o.label]),
);

const SIZE_SORT_ORDER: Record<string, number> = {
  all: 0,
  mini: 1,
  small: 2,
  medium: 3,
  large: 4,
  giant: 5,
};

const DEFAULT_STAGE_LABELS: Record<string, string> = {
  checked_in: 'Check-in',
  bathing: 'Banho',
  grooming: 'Tosa',
  finishing: 'Finalização',
  ready: 'Pronto',
  service_added: 'Serviço Extra Adicionado',
};

const SYSTEM_STAGE_KEYS = new Set([
  'requested',
  'scheduled',
  'confirmed',
  'checked_in',
  'ready',
  'delivered',
  'cancelled',
  'no_show',
]);

export type MappedRuleMatch = {
  ruleId: string;
  stageKey: string;
  stageLabel: string;
  serviceId: string | null;
  operatorId: string | null;
  operatorName: string;
  size: string;
  sizeLabel: string;
  kind: string;
  value: number;
  formattedValue: string;
  scopeLabel: string;
  score: number;
  isServiceSpecific: boolean;
  isGeneralFallback: boolean;
  isActivePositive: boolean;
  estimatedPayoutMin: number | null;
  estimatedPayoutMax: number | null;
};

export type ServiceStageCommissionEntry = {
  stageKey: string;
  stageLabel: string;
  isAddonBonus: boolean;
  applicableRules: MappedRuleMatch[];
  effectiveRule: MappedRuleMatch | null;
};

export type ComboComponentCommissionBlock = {
  componentId: string;
  componentName: string;
  quantity: number;
  sharePercent: number;
  allocatedMinPrice: number;
  allocatedMaxPrice: number;
  stageEntries: ServiceStageCommissionEntry[];
};

export type ServiceCommissionOverviewRow = {
  serviceId: string;
  serviceName: string;
  category: string;
  serviceType: 'INDIVIDUAL' | 'COMBO';
  active: boolean;
  minPrice: number;
  maxPrice: number;
  priceLabel: string;
  stageEntries: ServiceStageCommissionEntry[];
  comboComponents: ComboComponentCommissionBlock[];
  directRulesOnCombo: MappedRuleMatch[];
  hasAnyPositiveRule: boolean;
  configuredRuleCount: number;
};

export type BuildServiceCommissionTableInput = {
  services: PetService[];
  rules: CommissionRuleRecord[];
  operators: CommissionOperatorRef[];
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>;
  searchTerm?: string;
  operatorId?: string;
  size?: string;
  onlyWithCommission?: boolean;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function formatBrl(value: number | string | null | undefined): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value || 0));
}

export function formatCommissionRuleValue(kind?: string | null, value?: string | number | null): string {
  const num = Number(value || 0);
  if (kind === 'PERCENT') {
    return `${num.toLocaleString('pt-BR', { maximumFractionDigits: 4 })}%`;
  }
  if (kind === 'FIXED') {
    return formatBrl(num);
  }
  return 'Sem comissão';
}

function getStageDisplayLabel(stageKey: string, stages: Array<{ key: string; label: string }>): string {
  if (stageKey === 'service_added') return DEFAULT_STAGE_LABELS.service_added;
  const found = stages.find(s => s.key === stageKey);
  if (found?.label) return found.label;
  if (DEFAULT_STAGE_LABELS[stageKey]) return DEFAULT_STAGE_LABELS[stageKey];
  if (stageKey.startsWith('custom_')) return stageKey.replace(/^custom_/, '').replace(/[_-]/g, ' ');
  return stageKey;
}

function suggestServiceStageKeys(name?: string | null, category?: string | null): string[] {
  const norm = `${name || ''} ${category || ''}`.toLowerCase();
  const hasBanho =
    norm.includes('banho') || norm.includes('hidrata') || norm.includes('spa') || norm.includes('ozon');
  const hasTosa = norm.includes('tosa');
  if (hasBanho && hasTosa) return ['checked_in', 'bathing', 'grooming', 'finishing', 'ready'];
  if (hasTosa && !hasBanho) return ['checked_in', 'grooming', 'finishing', 'ready'];
  if (hasBanho && !hasTosa) return ['checked_in', 'bathing', 'finishing', 'ready'];
  if (
    norm.includes('unha') ||
    norm.includes('ouvido') ||
    norm.includes('dente') ||
    norm.includes('escova') ||
    norm.includes('pentead') ||
    norm.includes('higi') ||
    norm.includes('rapido') ||
    norm.includes('rápido') ||
    norm.includes('express') ||
    norm.includes('limpeza')
  ) {
    return ['checked_in', 'finishing', 'ready'];
  }
  return ['checked_in', 'bathing', 'finishing', 'ready'];
}

function normalizeSize(size?: string | null): string {
  const clean = String(size || 'all').trim().toLowerCase();
  if (!clean || clean === 'all') return 'all';
  if (clean.includes('mini')) return 'mini';
  if (clean.includes('pequeno') || clean === 'small' || clean === 'p') return 'small';
  if (clean.includes('médio') || clean.includes('medio') || clean === 'medium' || clean === 'm') return 'medium';
  if (clean.includes('grande') || clean === 'large' || clean === 'g') return 'large';
  if (clean.includes('gigante') || clean === 'giant' || clean === 'gg') return 'giant';
  return SIZE_LABEL_MAP[clean] ? clean : 'all';
}

function scoreRule(rule: Pick<CommissionRuleRecord, 'operatorId' | 'serviceId' | 'size'>): number {
  const s = normalizeSize(rule.size);
  return (
    Number(Boolean(rule.operatorId)) * 4 +
    Number(Boolean(rule.serviceId)) * 2 +
    Number(s !== 'all') * 1
  );
}

function describeRuleScope(rule: Pick<CommissionRuleRecord, 'stageKey' | 'operatorId' | 'serviceId' | 'size'>): string {
  if (rule.stageKey === 'service_added') return 'Bônus de Inclusão';
  const parts: string[] = [];
  if (rule.operatorId) parts.push('Profissional');
  if (rule.serviceId) parts.push('Serviço');
  if (normalizeSize(rule.size) !== 'all') parts.push('Porte');
  return parts.length ? parts.join(' + ') : 'Padrão da Etapa';
}

export function resolveEffectiveCommissionRule(
  rules: CommissionRuleRecord[],
  stageKey: string,
  serviceId?: string | null,
  operatorId?: string | null,
  petSize?: string | null,
): CommissionRuleRecord | undefined {
  const normSize = normalizeSize(petSize);
  return rules
    .filter(r => {
      if (r.stageKey !== stageKey) return false;
      if (stageKey === 'service_added') {
        return Boolean(serviceId) && r.serviceId === serviceId;
      }
      const rSize = normalizeSize(r.size);
      const matchService = !r.serviceId || r.serviceId === serviceId;
      const matchOperator = operatorId ? !r.operatorId || r.operatorId === operatorId : !r.operatorId;
      const matchSize = rSize === 'all' || rSize === normSize;
      return matchService && matchOperator && matchSize;
    })
    .sort((a, b) => scoreRule(b) - scoreRule(a))[0];
}

function estimatePayoutRange(
  kind: string,
  value: number,
  minBase: number,
  maxBase: number,
): { min: number | null; max: number | null } {
  if (kind === 'NONE' || value <= 0) return { min: 0, max: 0 };
  if (kind === 'FIXED') {
    const fixed = round2(value);
    return { min: fixed, max: fixed };
  }
  if (kind === 'PERCENT') {
    return {
      min: round2((minBase * value) / 100),
      max: round2((maxBase * value) / 100),
    };
  }
  return { min: null, max: null };
}

function mapRuleToMatch(
  rule: CommissionRuleRecord,
  targetServiceId: string,
  minBase: number,
  maxBase: number,
  operators: CommissionOperatorRef[],
  stages: Array<{ key: string; label: string }>,
): MappedRuleMatch {
  const size = normalizeSize(rule.size);
  const value = Number(rule.value || 0);
  const kind = String(rule.kind || 'NONE').toUpperCase();
  const est = estimatePayoutRange(kind, value, minBase, maxBase);
  const opName = rule.operatorId
    ? operators.find(o => o.id === rule.operatorId)?.name || 'Profissional removido'
    : 'Todos os profissionais';

  return {
    ruleId: rule.id,
    stageKey: rule.stageKey,
    stageLabel: getStageDisplayLabel(rule.stageKey, stages),
    serviceId: rule.serviceId,
    operatorId: rule.operatorId,
    operatorName: opName,
    size,
    sizeLabel: SIZE_LABEL_MAP[size] || 'Todos os portes',
    kind,
    value,
    formattedValue: formatCommissionRuleValue(kind, value),
    scopeLabel: describeRuleScope(rule),
    score: scoreRule(rule),
    isServiceSpecific: rule.serviceId === targetServiceId,
    isGeneralFallback: !rule.serviceId && !rule.operatorId && size === 'all',
    isActivePositive: kind !== 'NONE' && value > 0,
    estimatedPayoutMin: est.min,
    estimatedPayoutMax: est.max,
  };
}

function resolveServicePriceRangeForSize(
  svc: PetService,
  sizeFilter: string,
): { minPrice: number; maxPrice: number; priceLabel: string } {
  const base = Number(svc.price || 0);
  const rules = Array.isArray(svc.pricingRules) ? svc.pricingRules : [];

  if (sizeFilter !== 'all') {
    const exactSize = rules.find(r => normalizeSize(r.size) === sizeFilter);
    const allSize = rules.find(r => normalizeSize(r.size) === 'all');
    const resolved = exactSize ? Number(exactSize.price) : allSize ? Number(allSize.price) : base;
    return {
      minPrice: round2(resolved),
      maxPrice: round2(resolved),
      priceLabel: `${formatBrl(resolved)} (${SIZE_LABEL_MAP[sizeFilter] || sizeFilter})`,
    };
  }

  if (
    svc.priceRange &&
    Number.isFinite(Number(svc.priceRange.minPrice)) &&
    Number.isFinite(Number(svc.priceRange.maxPrice))
  ) {
    const min = round2(Number(svc.priceRange.minPrice));
    const max = round2(Number(svc.priceRange.maxPrice));
    return {
      minPrice: min,
      maxPrice: max,
      priceLabel: svc.priceRange.formattedRange || (min === max ? formatBrl(min) : `${formatBrl(min)} – ${formatBrl(max)}`),
    };
  }

  if (rules.length > 0) {
    const vals = rules.map(r => Number(r.price)).filter(v => Number.isFinite(v) && v >= 0);
    if (vals.length > 0) {
      const min = round2(Math.min(...vals));
      const max = round2(Math.max(...vals));
      return {
        minPrice: min,
        maxPrice: max,
        priceLabel: min === max ? formatBrl(min) : `${formatBrl(min)} – ${formatBrl(max)}`,
      };
    }
  }

  return {
    minPrice: round2(base),
    maxPrice: round2(base),
    priceLabel: formatBrl(base),
  };
}

export function getServiceCommissionStageKeys(
  svc: PetService,
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>,
  rules: CommissionRuleRecord[],
): string[] {
  const hasTrackMetadata = stages.some(st => typeof st.trackProfessional === 'boolean');
  const trackedKeys =
    stages.length > 0 && hasTrackMetadata
      ? new Set(stages.filter(st => st.trackProfessional).map(st => st.key))
      : new Set(['bathing', 'grooming', 'finishing']);

  const configuredStages =
    Array.isArray(svc.customStages) && svc.customStages.length > 0
      ? svc.customStages.map(st => (typeof st === 'string' ? st : st?.key)).filter(Boolean)
      : suggestServiceStageKeys(svc.name, svc.category);

  const stageSet = new Set(configuredStages);
  // No backend (recordExecution L278), nome contendo "banho" pode pontuar bathing se a etapa existir no histórico;
  // aqui só exibimos essa etapa implícita quando houver regra ativa vinculada a ela para não poluir serviços "Somente Tosa".
  const hasExplicitBathingRule =
    !stageSet.has('bathing') &&
    String(svc.name || '').toLowerCase().includes('banho') &&
    rules.some(
      r =>
        r.stageKey === 'bathing' &&
        r.serviceId === svc.id &&
        r.kind !== 'NONE' &&
        Number(r.value || 0) > 0,
    );
  if (hasExplicitBathingRule) {
    stageSet.add('bathing');
  }

  const ordered: string[] = [];
  for (const st of stages) {
    if (!SYSTEM_STAGE_KEYS.has(st.key) && trackedKeys.has(st.key) && stageSet.has(st.key)) {
      ordered.push(st.key);
    }
  }
  for (const key of stageSet) {
    if (!SYSTEM_STAGE_KEYS.has(key) && trackedKeys.has(key) && !ordered.includes(key)) {
      ordered.push(key);
    }
  }

  const hasAddonRule = rules.some(r => r.stageKey === 'service_added' && r.serviceId === svc.id);
  if (svc.commissionOnAdd || hasAddonRule) {
    ordered.push('service_added');
  }

  return ordered;
}

function buildStageEntriesForService(
  svc: PetService,
  minBase: number,
  maxBase: number,
  rules: CommissionRuleRecord[],
  operators: CommissionOperatorRef[],
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>,
  operatorFilter: string,
  sizeFilter: string,
): ServiceStageCommissionEntry[] {
  const stageKeys = getServiceCommissionStageKeys(svc, stages, rules);
  return stageKeys.map(stageKey => {
    const isAddonBonus = stageKey === 'service_added';

    if (isAddonBonus) {
      const addonRules = rules
        .filter(r => r.stageKey === 'service_added' && r.serviceId === svc.id)
        .map(r => mapRuleToMatch(r, svc.id, minBase, maxBase, operators, stages));

      const syntheticFromSetting: MappedRuleMatch | null =
        addonRules.length === 0 && svc.commissionOnAdd && Number(svc.commissionAmount || 0) > 0
          ? {
              ruleId: `addon-setting-${svc.id}`,
              stageKey: 'service_added',
              stageLabel: DEFAULT_STAGE_LABELS.service_added,
              serviceId: svc.id,
              operatorId: null,
              operatorName: 'Quem adicionou o extra',
              size: 'all',
              sizeLabel: 'Todos os portes',
              kind: 'FIXED',
              value: Number(svc.commissionAmount || 0),
              formattedValue: formatBrl(svc.commissionAmount || 0),
              scopeLabel: 'Bônus de Inclusão',
              score: 2,
              isServiceSpecific: true,
              isGeneralFallback: false,
              isActivePositive: true,
              estimatedPayoutMin: round2(Number(svc.commissionAmount || 0)),
              estimatedPayoutMax: round2(Number(svc.commissionAmount || 0)),
            }
          : null;

      const list = syntheticFromSetting ? [syntheticFromSetting] : addonRules;
      return {
        stageKey,
        stageLabel: DEFAULT_STAGE_LABELS.service_added,
        isAddonBonus: true,
        applicableRules: list,
        effectiveRule: list[0] || null,
      };
    }

    const candidates = rules
      .filter(r => {
        if (r.stageKey !== stageKey) return false;
        if (r.serviceId && r.serviceId !== svc.id) return false;
        if (operatorFilter && r.operatorId && r.operatorId !== operatorFilter) return false;
        const rSize = normalizeSize(r.size);
        if (sizeFilter !== 'all' && rSize !== 'all' && rSize !== sizeFilter) return false;
        return true;
      })
      .map(r => mapRuleToMatch(r, svc.id, minBase, maxBase, operators, stages))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const opCmp = a.operatorName.localeCompare(b.operatorName, 'pt-BR');
        if (opCmp !== 0) return opCmp;
        return (SIZE_SORT_ORDER[a.size] ?? 99) - (SIZE_SORT_ORDER[b.size] ?? 99);
      });

    const winnerRaw = resolveEffectiveCommissionRule(
      rules,
      stageKey,
      svc.id,
      operatorFilter || null,
      sizeFilter,
    );
    const effectiveRule = winnerRaw
      ? mapRuleToMatch(winnerRaw, svc.id, minBase, maxBase, operators, stages)
      : null;

    return {
      stageKey,
      stageLabel: getStageDisplayLabel(stageKey, stages),
      isAddonBonus: false,
      applicableRules: candidates,
      effectiveRule,
    };
  });
}

/** Constrói a visão completa "serviço por serviço" espelhando a precedência e rateio real do backend. */
export function buildServiceCommissionTable({
  services,
  rules,
  operators,
  stages,
  searchTerm = '',
  operatorId = '',
  size = 'all',
  onlyWithCommission = false,
}: BuildServiceCommissionTableInput): ServiceCommissionOverviewRow[] {
  const normSize = normalizeSize(size);
  const q = searchTerm.trim().toLowerCase();

  const rows: ServiceCommissionOverviewRow[] = services
    .filter(svc => svc.active !== false)
    .map(svc => {
      const priceInfo = resolveServicePriceRangeForSize(svc, normSize);
      const isCombo = svc.serviceType === 'COMBO';

      let stageEntries: ServiceStageCommissionEntry[] = [];
      let comboComponents: ComboComponentCommissionBlock[] = [];

      if (!isCombo) {
        stageEntries = buildStageEntriesForService(
          svc,
          priceInfo.minPrice,
          priceInfo.maxPrice,
          rules,
          operators,
          stages,
          operatorId,
          normSize,
        );
      } else {
        const items = Array.isArray(svc.comboItems) ? svc.comboItems : [];
        const unitInfos = items.map(ci => {
          const compSvc = ci.componentService;
          const qty = Math.max(1, Number(ci.quantity || 1));
          const compPrice = compSvc
            ? resolveServicePriceRangeForSize(compSvc, normSize)
            : { minPrice: 0, maxPrice: 0, priceLabel: 'R$ 0,00' };
          return { ci, compSvc, qty, unitWeight: compPrice.minPrice };
        });

        const totalWeight = unitInfos.reduce((sum, u) => sum + u.unitWeight * u.qty, 0);
        const totalUnits = unitInfos.reduce((sum, u) => sum + u.qty, 0);

        comboComponents = unitInfos
          .filter(u => Boolean(u.compSvc))
          .map(u => {
            const compSvc = u.compSvc!;
            const shareRatio =
              totalWeight > 0
                ? (u.unitWeight * u.qty) / totalWeight
                : totalUnits > 0
                ? u.qty / totalUnits
                : 0;
            const allocatedMinPrice = round2(priceInfo.minPrice * shareRatio);
            const allocatedMaxPrice = round2(priceInfo.maxPrice * shareRatio);

            return {
              componentId: compSvc.id,
              componentName: compSvc.name,
              quantity: u.qty,
              sharePercent: Math.round(shareRatio * 100),
              allocatedMinPrice,
              allocatedMaxPrice,
              stageEntries: buildStageEntriesForService(
                compSvc,
                allocatedMinPrice,
                allocatedMaxPrice,
                rules,
                operators,
                stages,
                operatorId,
                normSize,
              ),
            };
          });
      }

      const directRulesOnCombo = isCombo
        ? rules
            .filter(r => r.serviceId === svc.id)
            .map(r => mapRuleToMatch(r, svc.id, priceInfo.minPrice, priceInfo.maxPrice, operators, stages))
        : [];

      const allStageEntries = isCombo
        ? comboComponents.flatMap(c => c.stageEntries)
        : stageEntries;

      const positiveRules = allStageEntries.flatMap(entry =>
        (operatorId || normSize !== 'all'
          ? entry.effectiveRule
            ? [entry.effectiveRule]
            : []
          : entry.applicableRules
        ).filter(r => r.isActivePositive),
      );

      return {
        serviceId: svc.id,
        serviceName: svc.name,
        category: svc.category,
        serviceType: isCombo ? ('COMBO' as const) : ('INDIVIDUAL' as const),
        active: svc.active,
        minPrice: priceInfo.minPrice,
        maxPrice: priceInfo.maxPrice,
        priceLabel: priceInfo.priceLabel,
        stageEntries,
        comboComponents,
        directRulesOnCombo,
        hasAnyPositiveRule: positiveRules.length > 0,
        configuredRuleCount: allStageEntries.reduce((acc, e) => acc + e.applicableRules.length, 0),
      };
    })
    .filter(row => {
      if (onlyWithCommission && !row.hasAnyPositiveRule) return false;
      if (!q) return true;
      const inName = row.serviceName.toLowerCase().includes(q) || row.category.toLowerCase().includes(q);
      if (inName) return true;
      const allEntries =
        row.serviceType === 'COMBO'
          ? row.comboComponents.flatMap(c => [...c.stageEntries])
          : row.stageEntries;
      const inComponents = row.comboComponents.some(c => c.componentName.toLowerCase().includes(q));
      const inRules = allEntries.some(
        e =>
          e.stageLabel.toLowerCase().includes(q) ||
          e.applicableRules.some(
            r =>
              r.operatorName.toLowerCase().includes(q) ||
              r.sizeLabel.toLowerCase().includes(q) ||
              r.formattedValue.toLowerCase().includes(q),
          ),
      );
      return inComponents || inRules;
    })
    .sort((a, b) => a.serviceName.localeCompare(b.serviceName, 'pt-BR'));

  return rows;
}

export type StageLinkedServiceGroup = {
  serviceId: string | null;
  serviceName: string;
  operatorId: string | null;
  operatorName: string;
  entriesCount: number;
  summaryText: string;
  rules: MappedRuleMatch[];
};

export type StageCommissionProfileServiceRef = {
  serviceId: string | null;
  serviceName: string;
  ruleIds: string[];
};

export type StageCommissionTemplateRule = {
  size: string;
  kind: string;
  value: number;
};

export type StageCommissionProfile = {
  profileKey: string;
  isGlobalScope: boolean;
  operatorId: string | null;
  operatorName: string;
  summaryText: string;
  templateRules: StageCommissionTemplateRule[];
  rules: MappedRuleMatch[];
  explicitServices: StageCommissionProfileServiceRef[];
  effectiveServices: Array<{ id: string; name: string }>;
  remainingStageServicesCount: number;
};

export type StageCommissionSummary = {
  stageKey: string;
  stageLabel: string;
  generalRule: MappedRuleMatch | null;
  specificRulesCount: number;
  serviceGroups: StageLinkedServiceGroup[];
  commissionProfiles: StageCommissionProfile[];
  eligibleStageServices: Array<{ id: string; name: string }>;
  generalFallbackServices: Array<{ id: string; name: string }>;
  uncoveredStageServices: Array<{ id: string; name: string }>;
};

export type ApplyCommissionTargetRow = {
  serviceId: string;
  serviceName: string;
  category: string;
  usesStage: boolean;
  isSourceService: boolean;
  hasSamePattern: boolean;
  alreadyAppliesPattern: boolean;
  hasOwnSpecificRule: boolean;
  usesGeneralFallback: boolean;
  currentStatusLabel: string;
  defaultSelected: boolean;
};

function buildTemplateSignature(
  items: Array<{ size?: string | null; kind?: string | null; value?: string | number | null }>,
): string {
  return [...items]
    .map(r => ({
      size: normalizeSize(r.size),
      kind: String(r.kind || 'NONE').toUpperCase(),
      value: round2(Number(r.value || 0)),
    }))
    .sort((a, b) => (SIZE_SORT_ORDER[a.size] ?? 99) - (SIZE_SORT_ORDER[b.size] ?? 99))
    .map(r => `${r.size}:${r.kind}:${r.value.toFixed(4)}`)
    .join('|');
}

/** Lista serviços individuais elegíveis e o impacto atual antes da aplicação/remoção em lote. */
export function buildApplyTargetsForStage(params: {
  services: Array<PetService | { id: string; name: string; active?: boolean; serviceType?: string; category?: string; customStages?: any[] }>;
  rules: CommissionRuleRecord[];
  operators: CommissionOperatorRef[];
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>;
  stageKey: string;
  operatorId: string | null;
  templateRules: StageCommissionTemplateRule[];
  sourceServiceIds?: string[];
}): ApplyCommissionTargetRow[] {
  const { services, rules, operators, stages, stageKey, operatorId, templateRules, sourceServiceIds = [] } = params;
  const sourceSet = new Set(sourceServiceIds);
  const templateSig = buildTemplateSignature(templateRules);

  return services
    .filter(svc => (svc as PetService).active !== false && (svc as PetService).serviceType !== 'COMBO')
    .map(svc => {
      const fullSvc = svc as PetService;
      const usesStage = getServiceCommissionStageKeys(fullSvc, stages, rules).includes(stageKey);
      const isSourceService = sourceSet.has(svc.id);
      const ownRules = rules
        .filter(
          r =>
            r.stageKey === stageKey &&
            r.serviceId === svc.id &&
            (operatorId ? r.operatorId === operatorId : !r.operatorId) &&
            (r.kind !== 'NONE' || Number(r.value || 0) > 0),
        )
        .map(r => mapRuleToMatch(r, svc.id, 0, 0, operators, stages))
        .sort((a, b) => (SIZE_SORT_ORDER[a.size] ?? 99) - (SIZE_SORT_ORDER[b.size] ?? 99));

      const ownPositiveRules = ownRules.filter(r => r.isActivePositive);
      const hasSamePattern =
        ownPositiveRules.length > 0 && buildTemplateSignature(ownRules) === templateSig;
      const alreadyAppliesPattern = isSourceService || hasSamePattern;
      const hasOwnSpecificRule = ownPositiveRules.length > 0 && !hasSamePattern;

      const effectiveGeneral = resolveEffectiveCommissionRule(rules, stageKey, svc.id, operatorId, 'all');
      const usesGeneralFallback =
        !hasSamePattern &&
        !hasOwnSpecificRule &&
        Boolean(effectiveGeneral && !effectiveGeneral.serviceId && effectiveGeneral.kind !== 'NONE' && Number(effectiveGeneral.value || 0) > 0);

      let currentStatusLabel = 'Sem comissão nesta etapa';
      if (!usesStage) {
        currentStatusLabel = 'Etapa desmarcada neste serviço';
      } else if (alreadyAppliesPattern) {
        currentStatusLabel = 'Comissão ativa neste serviço (desmarque para remover)';
      } else if (hasOwnSpecificRule) {
        const ownPreview = ownRules
          .map(r => {
            const shortSize = COMMISSION_SIZE_OPTIONS.find(o => o.value === r.size)?.short || r.sizeLabel;
            return `${shortSize}: ${r.formattedValue}`;
          })
          .join(' · ');
        currentStatusLabel = `Possui outra regra própria (${ownPreview})`;
      } else if (usesGeneralFallback && effectiveGeneral) {
        currentStatusLabel = `Usa padrão geral (${formatCommissionRuleValue(effectiveGeneral.kind, effectiveGeneral.value)})`;
      }

      return {
        serviceId: svc.id,
        serviceName: svc.name,
        category: fullSvc.category || '',
        usesStage,
        isSourceService,
        hasSamePattern,
        alreadyAppliesPattern,
        hasOwnSpecificRule,
        usesGeneralFallback,
        currentStatusLabel,
        defaultSelected: alreadyAppliesPattern,
      };
    })
    .sort((a, b) => {
      if (a.usesStage !== b.usesStage) return a.usesStage ? -1 : 1;
      if (a.alreadyAppliesPattern !== b.alreadyAppliesPattern) return a.alreadyAppliesPattern ? -1 : 1;
      return a.serviceName.localeCompare(b.serviceName, 'pt-BR');
    });
}

/** Resume todas as regras ativas agrupadas por etapa e por padrão de comissão para vincular Etapas da Loja e Tabela de Comissões. */
export function summarizeCommissionRulesByStage(params: {
  rules: CommissionRuleRecord[];
  services: Array<PetService | { id: string; name: string; active?: boolean; serviceType?: string; category?: string; customStages?: any[] }>;
  operators: CommissionOperatorRef[];
  stages: Array<PetshopStageItem & { trackProfessional?: boolean }>;
}): Record<string, StageCommissionSummary> {
  const { rules, services, operators, stages } = params;
  const byStage = new Map<string, CommissionRuleRecord[]>();
  for (const r of rules) {
    const arr = byStage.get(r.stageKey) || [];
    arr.push(r);
    byStage.set(r.stageKey, arr);
  }

  const stageKeys = new Set<string>([
    ...stages.map(s => s.key),
    ...byStage.keys(),
  ]);

  const activeIndividualServices = services
    .filter(s => (s as PetService).active !== false && (s as PetService).serviceType !== 'COMBO')
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const result: Record<string, StageCommissionSummary> = {};
  for (const stageKey of stageKeys) {
    const stageRules = byStage.get(stageKey) || [];
    const generalRaw =
      stageRules.find(r => !r.serviceId && !r.operatorId && normalizeSize(r.size) === 'all') || null;
    const generalRule = generalRaw
      ? mapRuleToMatch(generalRaw, generalRaw.serviceId || '', 0, 0, operators, stages)
      : null;

    const specificRaw = stageRules.filter(
      r => r.id !== generalRaw?.id && (r.kind !== 'NONE' || Number(r.value || 0) > 0),
    );

    const groupMap = new Map<string, StageLinkedServiceGroup>();
    for (const raw of specificRaw) {
      const size = normalizeSize(raw.size);
      const svcName = raw.serviceId
        ? services.find(s => s.id === raw.serviceId)?.name || 'Serviço removido'
        : 'Todos os serviços';
      const opName = raw.operatorId
        ? operators.find(o => o.id === raw.operatorId)?.name || 'Profissional removido'
        : 'Todos os profissionais';
      const mapped = mapRuleToMatch(raw, raw.serviceId || '', 0, 0, operators, stages);
      const groupKey = `${raw.serviceId || '*'}::${raw.operatorId || '*'}`;
      const existing = groupMap.get(groupKey);
      if (existing) {
        existing.rules.push(mapped);
        existing.entriesCount += 1;
      } else {
        groupMap.set(groupKey, {
          serviceId: raw.serviceId,
          serviceName: svcName,
          operatorId: raw.operatorId,
          operatorName: opName,
          entriesCount: 1,
          summaryText: '',
          rules: [mapped],
        });
      }
      void size;
    }

    const serviceGroups = Array.from(groupMap.values())
      .map(group => {
        group.rules.sort((a, b) => (SIZE_SORT_ORDER[a.size] ?? 99) - (SIZE_SORT_ORDER[b.size] ?? 99));
        const parts = group.rules.map(r => {
          const shortSize =
            COMMISSION_SIZE_OPTIONS.find(o => o.value === r.size)?.short || r.sizeLabel;
          return `${shortSize}: ${r.formattedValue}`;
        });
        return {
          ...group,
          summaryText: parts.join(' · '),
        };
      })
      .sort((a, b) => {
        const svcCmp = a.serviceName.localeCompare(b.serviceName, 'pt-BR');
        if (svcCmp !== 0) return svcCmp;
        return a.operatorName.localeCompare(b.operatorName, 'pt-BR');
      });

    const eligibleStageServices = activeIndividualServices
      .filter(svc => getServiceCommissionStageKeys(svc as PetService, stages, rules).includes(stageKey))
      .map(svc => ({ id: svc.id, name: svc.name }));

    // Agrupa serviços com exatamente a mesma assinatura de comissão nesta etapa para visualizar onde ela está sendo aplicada
    const profileMap = new Map<string, StageCommissionProfile>();
    for (const grp of serviceGroups) {
      const isGlobalScope = grp.serviceId === null;
      const sig = buildTemplateSignature(grp.rules);
      const profileKey = `${isGlobalScope ? 'global' : 'service'}::${grp.operatorId || '*'}::${sig}`;
      const existingProfile = profileMap.get(profileKey);
      const serviceRef: StageCommissionProfileServiceRef = {
        serviceId: grp.serviceId,
        serviceName: grp.serviceName,
        ruleIds: grp.rules.map(r => r.ruleId),
      };

      if (existingProfile) {
        existingProfile.explicitServices.push(serviceRef);
      } else {
        profileMap.set(profileKey, {
          profileKey,
          isGlobalScope,
          operatorId: grp.operatorId,
          operatorName: grp.operatorName,
          summaryText: grp.summaryText,
          templateRules: grp.rules.map(r => ({
            size: r.size,
            kind: r.kind,
            value: round2(Number(r.value || 0)),
          })),
          rules: grp.rules,
          explicitServices: [serviceRef],
          effectiveServices: [],
          remainingStageServicesCount: 0,
        });
      }
    }

    const commissionProfiles = Array.from(profileMap.values())
      .map(profile => {
        profile.explicitServices.sort((a, b) => a.serviceName.localeCompare(b.serviceName, 'pt-BR'));
        let effectiveServices: Array<{ id: string; name: string }>;

        if (profile.isGlobalScope) {
          effectiveServices = eligibleStageServices.filter(
            svc =>
              !stageRules.some(
                r =>
                  r.serviceId === svc.id &&
                  (profile.operatorId ? r.operatorId === profile.operatorId : !r.operatorId) &&
                  r.kind !== 'NONE' &&
                  Number(r.value || 0) > 0,
              ),
          );
        } else {
          effectiveServices = profile.explicitServices
            .filter(ref => Boolean(ref.serviceId))
            .map(ref => ({ id: ref.serviceId as string, name: ref.serviceName }));
        }

        const explicitIds = new Set(profile.explicitServices.map(ref => ref.serviceId).filter(Boolean));
        const remainingStageServicesCount = eligibleStageServices.filter(svc => !explicitIds.has(svc.id)).length;

        return {
          ...profile,
          effectiveServices,
          remainingStageServicesCount,
        };
      })
      .sort((a, b) => {
        if (b.effectiveServices.length !== a.effectiveServices.length) {
          return b.effectiveServices.length - a.effectiveServices.length;
        }
        return a.summaryText.localeCompare(b.summaryText, 'pt-BR');
      });

    const generalFallbackServices =
      generalRule && generalRule.isActivePositive
        ? eligibleStageServices.filter(svc => {
            const winner = resolveEffectiveCommissionRule(rules, stageKey, svc.id, null, 'all');
            return winner?.id === generalRule.ruleId;
          })
        : [];

    const hasGlobalPositiveRule = stageRules.some(
      r => !r.serviceId && r.kind !== 'NONE' && Number(r.value || 0) > 0,
    );
    const uncoveredStageServices = eligibleStageServices.filter(svc => {
      if (hasGlobalPositiveRule) return false;
      return !stageRules.some(
        r => r.serviceId === svc.id && r.kind !== 'NONE' && Number(r.value || 0) > 0,
      );
    });

    result[stageKey] = {
      stageKey,
      stageLabel: getStageDisplayLabel(stageKey, stages),
      generalRule,
      specificRulesCount: specificRaw.length,
      serviceGroups,
      commissionProfiles,
      eligibleStageServices,
      generalFallbackServices,
      uncoveredStageServices,
    };
  }

  return result;
}

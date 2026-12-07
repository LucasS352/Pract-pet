import type { CommissionRuleRecord } from './commission-service-table';
import type { PetshopStageItem } from './types';

const DEFAULT_STAGE_NAMES: Record<string, string> = {
  checked_in: 'Check-in',
  bathing: 'Banho',
  grooming: 'Tosa',
  finishing: 'Finalização',
  ready: 'Pronto',
  service_added: 'Serviço Extra Adicionado',
};

function formatBrlLocal(value: string | number | null | undefined): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(value || 0),
  );
}

function resolveStageName(stageKey: string, stages: PetshopStageItem[] = []): string {
  if (stageKey === 'service_added') return DEFAULT_STAGE_NAMES.service_added;
  return stages.find(s => s.key === stageKey)?.label || DEFAULT_STAGE_NAMES[stageKey] || stageKey;
}

export type CommissionAdjustmentItem = {
  id?: string;
  createdAt?: string;
  amount: string | number;
  reason: string;
  state?: string;
};

export type EmployeeCommissionRow = {
  id: string;
  executedAt: string;
  stageKey: string;
  baseAmount: string | number;
  ruleId?: string;
  ruleVersion?: number;
  ruleKind: string;
  ruleValue: string | number;
  amount: string | number;
  state: string;
  operatorId: string;
  closingId?: string | null;
  paidAt?: string | null;
  reversalReason?: string | null;
  appointment: {
    id: string;
    startsAt: string;
    pet: { name: string; size?: string | null };
    customer?: { name: string } | null;
  };
  appointmentService: {
    serviceId: string;
    nameSnapshot: string;
  };
  operator: { id?: string; name: string };
  adjustments?: CommissionAdjustmentItem[];
};

export type EmployeeCommissionAdjustmentLog = {
  id: string;
  createdAt: string;
  amount: string | number;
  reason: string;
  state: string;
  commission: {
    id?: string;
    operatorId?: string;
    executedAt?: string;
    stageKey?: string;
    appointment: {
      id: string;
      startsAt?: string;
      pet: { name: string; size?: string | null };
      customer?: { name: string } | null;
    };
    operator: { id?: string; name: string };
    appointmentService: { serviceId?: string; nameSnapshot: string };
  };
};

export type EmployeeCommissionReportPayload = {
  period: string;
  totals: Record<string, string | number>;
  procedures: number;
  commissionableProcedures: number;
  byOperator: Array<{ id: string; name: string; procedures: number; amount: string | number }>;
  byService: Array<{ serviceId: string; name: string; procedures: number; amount: string | number }>;
  rows: EmployeeCommissionRow[];
  adjustments: EmployeeCommissionAdjustmentLog[];
  inconsistencies: Array<{ commissionId: string; reason: string }>;
};

export type OperatorDirectoryRecord = {
  id: string;
  name: string;
  jobTitle?: string | null;
  active?: boolean;
  isManager?: boolean;
};

export type OperatorCommissionSummary = {
  id: string;
  name: string;
  jobTitle: string | null;
  active: boolean;
  isManager: boolean;
  proceduresCount: number;
  recalculablePendingCount: number;
  pendingCount: number;
  awaitingPaymentCount: number;
  approvedCount: number;
  paidCount: number;
  reversedCount: number;
  pendingNet: number;
  awaitingPaymentTotal: number;
  approvedNet: number;
  paidNet: number;
  adjustmentsNet: number;
  generatedNet: number;
  specificRulesCount: number;
};

export function roundCommissionMoney(value: number): number {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

export function getRowAdjustmentsSum(row: Pick<EmployeeCommissionRow, 'adjustments'>): number {
  const sum = (row.adjustments || []).reduce((acc, adj) => acc + Number(adj.amount || 0), 0);
  return roundCommissionMoney(sum);
}

/** Pago e depois estornado: o valor foi de fato pago; o débito vem do ajuste negativo do estorno. */
export function isPaidThenReversed(row: Pick<EmployeeCommissionRow, 'state'> & { paidAt?: string | null }): boolean {
  return row.state === 'REVERSED' && Boolean(row.paidAt);
}

/** Valor líquido atual do lançamento (soma ajustes manuais enquanto não estiver estornado). */
export function computeCommissionRowNet(
  row: Pick<EmployeeCommissionRow, 'amount' | 'state' | 'adjustments'> & { paidAt?: string | null },
): {
  baseCommission: number;
  adjustmentsSum: number;
  netAmount: number;
} {
  const baseCommission = roundCommissionMoney(Number(row.amount || 0));
  const adjustmentsSum = getRowAdjustmentsSum(row);
  if (row.state === 'REVERSED' && !isPaidThenReversed(row)) {
    return { baseCommission, adjustmentsSum, netAmount: 0 };
  }
  return {
    baseCommission,
    adjustmentsSum,
    netAmount: roundCommissionMoney(baseCommission + adjustmentsSum),
  };
}

/** Calcula o delta necessário para atingir um valor final desejado no lançamento (para POST /correct). */
export function calculateDesiredFinalDelta(
  row: Pick<EmployeeCommissionRow, 'amount' | 'state' | 'adjustments'>,
  desiredFinalAmount: number,
): number {
  if (!Number.isFinite(desiredFinalAmount) || desiredFinalAmount < 0) {
    return 0;
  }
  const { netAmount } = computeCommissionRowNet(row);
  return roundCommissionMoney(desiredFinalAmount - netAmount);
}

export function buildOperatorDirectorySummaries(input: {
  operators: OperatorDirectoryRecord[];
  rows: EmployeeCommissionRow[];
  adjustments: EmployeeCommissionAdjustmentLog[];
  rules: CommissionRuleRecord[];
}): OperatorCommissionSummary[] {
  const { operators, rows, adjustments, rules } = input;
  const byId = new Map<string, OperatorCommissionSummary>();

  const ensureOperator = (op: OperatorDirectoryRecord) => {
    const existing = byId.get(op.id);
    if (existing) return existing;
    const created: OperatorCommissionSummary = {
      id: op.id,
      name: op.name,
      jobTitle: op.jobTitle || null,
      active: op.active !== false,
      isManager: Boolean(op.isManager),
      proceduresCount: 0,
      recalculablePendingCount: 0,
      pendingCount: 0,
      awaitingPaymentCount: 0,
      approvedCount: 0,
      paidCount: 0,
      reversedCount: 0,
      pendingNet: 0,
      awaitingPaymentTotal: 0,
      approvedNet: 0,
      paidNet: 0,
      adjustmentsNet: 0,
      generatedNet: 0,
      specificRulesCount: 0,
    };
    byId.set(op.id, created);
    return created;
  };

  for (const op of operators) {
    ensureOperator(op);
  }

  for (const rule of rules) {
    if (!rule.operatorId) continue;
    const summary = byId.get(rule.operatorId);
    if (summary) {
      summary.specificRulesCount += 1;
    }
  }

  for (const row of rows) {
    const summary = ensureOperator({
      id: row.operatorId,
      name: row.operator?.name || 'Profissional',
    });
    const amt = roundCommissionMoney(Number(row.amount || 0));
    summary.proceduresCount += 1;

    if (row.state === 'PENDING') {
      summary.pendingCount += 1;
      summary.pendingNet = roundCommissionMoney(summary.pendingNet + amt);
      summary.generatedNet = roundCommissionMoney(summary.generatedNet + amt);
      if (!row.closingId && row.stageKey !== 'service_added') {
        summary.recalculablePendingCount += 1;
      }
    } else if (row.state === 'AWAITING_PAYMENT') {
      summary.awaitingPaymentCount += 1;
      summary.awaitingPaymentTotal = roundCommissionMoney(summary.awaitingPaymentTotal + amt);
      if (!row.closingId && row.stageKey !== 'service_added') {
        summary.recalculablePendingCount += 1;
      }
    } else if (row.state === 'APPROVED') {
      summary.approvedCount += 1;
      summary.approvedNet = roundCommissionMoney(summary.approvedNet + amt);
      summary.generatedNet = roundCommissionMoney(summary.generatedNet + amt);
    } else if (row.state === 'PAID') {
      summary.paidCount += 1;
      summary.paidNet = roundCommissionMoney(summary.paidNet + amt);
      summary.generatedNet = roundCommissionMoney(summary.generatedNet + amt);
    } else if (row.state === 'REVERSED') {
      summary.reversedCount += 1;
      // Mesmo critério do backend (report): o pago estornado segue como pago e o ajuste negativo
      // (listado em adjustments) faz o débito. Assim pago + estorno somam zero, sem dupla contagem.
      if (isPaidThenReversed(row)) {
        summary.paidNet = roundCommissionMoney(summary.paidNet + amt);
        summary.generatedNet = roundCommissionMoney(summary.generatedNet + amt);
      }
    }
  }

  for (const adj of adjustments) {
    const opId = adj.commission?.operatorId || adj.commission?.operator?.id;
    if (!opId) continue;
    const summary = ensureOperator({
      id: opId,
      name: adj.commission?.operator?.name || 'Profissional',
    });
    const amt = roundCommissionMoney(Number(adj.amount || 0));
    summary.adjustmentsNet = roundCommissionMoney(summary.adjustmentsNet + amt);
    summary.generatedNet = roundCommissionMoney(summary.generatedNet + amt);

    if (adj.state === 'PENDING') {
      summary.pendingNet = roundCommissionMoney(summary.pendingNet + amt);
    } else if (adj.state === 'APPROVED') {
      summary.approvedNet = roundCommissionMoney(summary.approvedNet + amt);
    } else if (adj.state === 'PAID') {
      summary.paidNet = roundCommissionMoney(summary.paidNet + amt);
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (b.generatedNet !== a.generatedNet) return b.generatedNet - a.generatedNet;
    if (b.proceduresCount !== a.proceduresCount) return b.proceduresCount - a.proceduresCount;
    return a.name.localeCompare(b.name, 'pt-BR');
  });
}

export function filterEmployeeRows(
  rows: EmployeeCommissionRow[],
  criteria: {
    searchTerm?: string;
    stateFilter?: string;
    stageKeyFilter?: string;
    stages?: PetshopStageItem[];
  },
): EmployeeCommissionRow[] {
  const q = (criteria.searchTerm || '').trim().toLowerCase();
  const stateFilter = criteria.stateFilter || '';
  const stageFilter = criteria.stageKeyFilter || '';
  const stages = criteria.stages || [];

  return rows.filter(row => {
    if (stateFilter && row.state !== stateFilter) return false;
    if (stageFilter && row.stageKey !== stageFilter) return false;
    if (!q) return true;

    const petName = (row.appointment?.pet?.name || '').toLowerCase();
    const tutorName = (row.appointment?.customer?.name || '').toLowerCase();
    const serviceName = (row.appointmentService?.nameSnapshot || '').toLowerCase();
    const stageName = resolveStageName(row.stageKey, stages).toLowerCase();
    const shortId = (row.appointment?.id || '').toLowerCase();
    return (
      petName.includes(q) ||
      tutorName.includes(q) ||
      serviceName.includes(q) ||
      stageName.includes(q) ||
      shortId.includes(q)
    );
  });
}

export type EmployeeServiceBreakdownItem = {
  serviceId: string;
  serviceName: string;
  procedures: number;
  netAmount: number;
};

export function summarizeEmployeeServices(
  rows: EmployeeCommissionRow[],
): EmployeeServiceBreakdownItem[] {
  const map = new Map<string, EmployeeServiceBreakdownItem>();
  for (const row of rows) {
    const sid = row.appointmentService?.serviceId || 'unknown';
    const current = map.get(sid) || {
      serviceId: sid,
      serviceName: row.appointmentService?.nameSnapshot || 'Serviço',
      procedures: 0,
      netAmount: 0,
    };
    current.procedures += 1;
    if ((row.state !== 'REVERSED' || isPaidThenReversed(row)) && row.state !== 'AWAITING_PAYMENT') {
      current.netAmount = roundCommissionMoney(
        current.netAmount + computeCommissionRowNet(row).netAmount,
      );
    }
    map.set(sid, current);
  }
  return Array.from(map.values()).sort((a, b) => {
    if (b.netAmount !== a.netAmount) return b.netAmount - a.netAmount;
    return b.procedures - a.procedures;
  });
}

export function buildEmployeeCommissionCsv(input: {
  operatorName: string;
  rows: EmployeeCommissionRow[];
  adjustments: EmployeeCommissionAdjustmentLog[];
  stages: PetshopStageItem[];
  stateLabels: Record<string, string>;
}): string {
  const header = [
    'Data',
    'Funcionário',
    'Pet',
    'Tutor',
    'Atendimento',
    'Serviço',
    'Etapa',
    'Base',
    'Regra',
    'Comissão Base',
    'Ajustes',
    'Valor Líquido',
    'Estado',
    'Justificativa',
  ];

  const lines = input.rows.map(r => {
    const calc = computeCommissionRowNet(r);
    const ruleText =
      r.ruleKind === 'PERCENT'
        ? `${r.ruleValue}%`
        : r.ruleKind === 'FIXED'
          ? formatBrlLocal(r.ruleValue)
          : 'Sem comissão';
    return [
      new Date(r.executedAt).toLocaleString('pt-BR'),
      r.operator?.name || input.operatorName,
      r.appointment?.pet?.name || '',
      r.appointment?.customer?.name || '',
      r.appointment?.id || '',
      r.appointmentService?.nameSnapshot || '',
      resolveStageName(r.stageKey, input.stages),
      String(r.baseAmount),
      ruleText,
      String(calc.baseCommission.toFixed(2)),
      String(calc.adjustmentsSum.toFixed(2)),
      String(calc.netAmount.toFixed(2)),
      input.stateLabels[r.state] || r.state,
      r.reversalReason || '',
    ];
  });

  for (const adj of input.adjustments) {
    lines.push([
      new Date(adj.createdAt).toLocaleString('pt-BR'),
      adj.commission?.operator?.name || input.operatorName,
      adj.commission?.appointment?.pet?.name || '',
      adj.commission?.appointment?.customer?.name || '',
      adj.commission?.appointment?.id || '',
      adj.commission?.appointmentService?.nameSnapshot || '',
      'Ajuste manual',
      '',
      '',
      '',
      String(Number(adj.amount || 0).toFixed(2)),
      String(Number(adj.amount || 0).toFixed(2)),
      input.stateLabels[adj.state] || adj.state,
      adj.reason,
    ]);
  }

  return [header, ...lines]
    .map(line =>
      line
        .map(val => {
          const safe = /^[=+@\-]/.test(String(val)) ? `'${val}` : String(val);
          return `"${safe.replaceAll('"', '""')}"`;
        })
        .join(';'),
    )
    .join('\r\n');
}

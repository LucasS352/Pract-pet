import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  Car,
  CheckCircle2,
  Coins,
  CreditCard,
  Loader2,
  PackageCheck,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import {
  amountToCharge,
  isPackageCoveredAppointment,
  isPendingStandalonePayment,
  resolveDirectChargeFlags,
} from './agenda-filters';
import { dateTime, formatSwapText, money, summarizeAppointmentServices, type Appointment } from './types';
import { Modal } from './ui';

type PendingReceivablesModalProps = {
  open: boolean;
  isRestrictedStaff?: boolean;
  chargingId?: string;
  onClose: () => void;
  onOpenAppointment: (appointment: Appointment) => void;
  onChargeAppointment: (
    appointment: Appointment,
    prepay?: boolean,
    addonOnly?: boolean,
  ) => void | Promise<void>;
};

type ScopePreset = 30 | 60 | 90;
type ListBucketFilter = 'all' | 'ready_or_delivered' | 'pure_standalone' | 'package_extra';

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  delivered: { label: 'Concluído', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  ready: { label: 'Pronto', cls: 'border-teal-200 bg-teal-50 text-teal-800' },
  scheduled: { label: 'Agendado', cls: 'border-sky-200 bg-sky-50 text-sky-800' },
  confirmed: { label: 'Agendado', cls: 'border-sky-200 bg-sky-50 text-sky-800' },
  requested: { label: 'Confirm. pendente', cls: 'border-rose-200 bg-rose-50 text-rose-800' },
  checked_in: { label: 'Check-in', cls: 'border-amber-200 bg-amber-50 text-amber-800' },
  bathing: { label: 'Em banho', cls: 'border-amber-200 bg-amber-50 text-amber-800' },
  grooming: { label: 'Em tosa', cls: 'border-amber-200 bg-amber-50 text-amber-800' },
  finishing: { label: 'Finalização', cls: 'border-amber-200 bg-amber-50 text-amber-800' },
};

export function PendingReceivablesModal({
  open,
  isRestrictedStaff = false,
  chargingId = '',
  onClose,
  onOpenAppointment,
  onChargeAppointment,
}: PendingReceivablesModalProps) {
  const [daysBack, setDaysBack] = useState<ScopePreset>(60);
  const [bucket, setBucket] = useState<ListBucketFilter>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [rows, setRows] = useState<Appointment[]>([]);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    const now = new Date();
    const from = new Date(now.getTime() - daysBack * 86_400_000);
    from.setHours(0, 0, 0, 0);
    const to = new Date(now.getTime() + 30 * 86_400_000);
    to.setHours(23, 59, 59, 999);

    api
      .get<Appointment[]>('/petshop/appointments', {
        params: { from: from.toISOString(), to: to.toISOString() },
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(data) ? data : [];
        const pending = list
          .filter(isPendingStandalonePayment)
          .sort((a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime());
        setRows(pending);
      })
      .catch(err => {
        if (controller.signal.aborted || err?.name === 'CanceledError') return;
        setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [open, daysBack, reloadSeq]);

  const counts = useMemo(() => {
    let totalAmount = 0;
    let readyOrDelivered = 0;
    let readyOrDeliveredAmount = 0;
    let pureStandalone = 0;
    let packageExtra = 0;

    for (const apt of rows) {
      const due = amountToCharge(apt);
      totalAmount += due;
      if (apt.status === 'ready' || apt.status === 'delivered') {
        readyOrDelivered += 1;
        readyOrDeliveredAmount += due;
      }
      if (isPackageCoveredAppointment(apt)) packageExtra += 1;
      else pureStandalone += 1;
    }

    return {
      all: rows.length,
      totalAmount: Math.round(totalAmount * 100) / 100,
      readyOrDelivered,
      readyOrDeliveredAmount: Math.round(readyOrDeliveredAmount * 100) / 100,
      pureStandalone,
      packageExtra,
    };
  }, [rows]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(apt => {
      if (bucket === 'ready_or_delivered' && !['ready', 'delivered'].includes(apt.status)) {
        return false;
      }
      if (bucket === 'pure_standalone' && isPackageCoveredAppointment(apt)) {
        return false;
      }
      if (bucket === 'package_extra' && !isPackageCoveredAppointment(apt)) {
        return false;
      }
      if (!q) return true;
      const petName = (apt.pet?.name || '').toLowerCase();
      const tutorName = (apt.customer?.name || '').toLowerCase();
      const profName = (apt.professional?.name || '').toLowerCase();
      const svcNames = (apt.services || []).map(s => (s.nameSnapshot || '').toLowerCase()).join(' ');
      return (
        petName.includes(q) ||
        tutorName.includes(q) ||
        profName.includes(q) ||
        svcNames.includes(q)
      );
    });
  }, [rows, bucket, query]);

  const visibleTotal = useMemo(
    () => Math.round(visibleRows.reduce((s, r) => s + amountToCharge(r), 0) * 100) / 100,
    [visibleRows],
  );

  if (!open) return null;

  return (
    <Modal
      title="Pagamentos avulsos pendentes"
      subtitle={`Serviços avulsos, adicionais e Táxi Dog em aberto (últimos ${daysBack} dias e próximos 30 dias)`}
      onClose={onClose}
      maxWidth="sm:max-w-4xl"
    >
      <div className="space-y-4">
        {/* Resumo e seletor de janela */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-3.5">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2.5">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-amber-100 text-amber-800">
                <Coins size={20} aria-hidden="true" />
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">
                  Total avulso a receber
                </p>
                <p className="text-lg font-black tabular-nums text-zinc-900">
                  {money(counts.totalAmount)}{' '}
                  <span className="text-xs font-semibold text-zinc-600">
                    ({counts.all} atendimento{counts.all !== 1 ? 's' : ''})
                  </span>
                </p>
              </div>
            </div>

            {counts.readyOrDelivered > 0 && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wide text-rose-800">
                  Prontos / Concluídos em aberto
                </p>
                <p className="text-xs font-extrabold tabular-nums text-rose-900">
                  {counts.readyOrDelivered} · {money(counts.readyOrDeliveredAmount)}
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {([30, 60, 90] as ScopePreset[]).map(preset => (
              <button
                key={preset}
                type="button"
                onClick={() => setDaysBack(preset)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-bold transition cursor-pointer ${
                  daysBack === preset
                    ? 'bg-teal-700 text-white shadow-2xs'
                    : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                {preset} dias
              </button>
            ))}
            <button
              type="button"
              onClick={() => setReloadSeq(n => n + 1)}
              disabled={loading}
              title="Atualizar lista"
              aria-label="Atualizar lista de pendentes"
              className="grid h-8 w-8 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Busca + Filtros do modal */}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { key: 'all' as const, label: `Todos (${counts.all})` },
              {
                key: 'ready_or_delivered' as const,
                label: `Prontos / Concluídos (${counts.readyOrDelivered})`,
              },
              { key: 'pure_standalone' as const, label: `Somente Avulsos (${counts.pureStandalone})` },
              { key: 'package_extra' as const, label: `Extras em Pacote (${counts.packageExtra})` },
            ].map(tab => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setBucket(tab.key)}
                className={`rounded-full px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                  bucket === tab.key
                    ? 'bg-teal-700 text-white shadow-2xs'
                    : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Filtrar por pet, tutor ou serviço..."
              className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-8 pr-7 text-xs text-zinc-800 placeholder-zinc-400 outline-none focus:border-teal-600 focus:bg-white"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Limpar busca"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Lista */}
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs font-semibold text-zinc-500">
            <Loader2 size={18} className="animate-spin text-teal-700" aria-hidden="true" />
            Consultando atendimentos avulsos em aberto...
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-center space-y-2">
            <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-800">
              <AlertCircle size={15} aria-hidden="true" /> Não foi possível carregar os pagamentos pendentes.
            </p>
            <div>
              <button
                type="button"
                onClick={() => setReloadSeq(n => n + 1)}
                className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-8 text-center space-y-1.5">
            <CheckCircle2 size={28} className="mx-auto text-emerald-600" aria-hidden="true" />
            <p className="text-sm font-bold text-zinc-800">Nenhum pagamento avulso pendente neste filtro</p>
            <p className="text-xs text-zinc-500">
              Todos os serviços avulsos, adicionais e corridas de Táxi Dog filtrados estão quitados.
            </p>
          </div>
        ) : (
          <div className="max-h-[420px] overflow-y-auto divide-y divide-zinc-200 rounded-2xl border border-zinc-200 bg-white">
            {visibleRows.map(apt => {
              const due = amountToCharge(apt);
              const hasPkg = isPackageCoveredAppointment(apt);
              const { displayServices } = summarizeAppointmentServices(apt.services, apt.stageHistory);
              const badge = STATUS_BADGE[apt.status] || {
                label: apt.status,
                cls: 'border-zinc-200 bg-zinc-50 text-zinc-700',
              };
              const chargeFlags = resolveDirectChargeFlags(apt);

              return (
                <div
                  key={apt.id}
                  className="flex flex-col gap-2.5 p-3.5 hover:bg-zinc-50/80 transition sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-zinc-900 tabular-nums">
                        <CalendarDays size={12} className="text-zinc-400" aria-hidden="true" />
                        {dateTime(apt.startsAt)}
                      </span>
                      <span className="text-xs font-extrabold text-teal-900">{apt.pet?.name || 'Pet'}</span>
                      <span className="text-xs text-zinc-500">· {apt.customer?.name || 'Tutor'}</span>
                      <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      {hasPkg && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                          <PackageCheck size={10} aria-hidden="true" /> Pacote + extra avulso
                        </span>
                      )}
                      {apt.transport?.enabled && !apt.transport.coveredByPackage && Number(apt.transport.fee || 0) > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                          <Car size={10} aria-hidden="true" /> Táxi {money(Number(apt.transport.fee || 0))}
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-zinc-600 break-words">
                      {displayServices.map(s => formatSwapText(s.nameSnapshot)).join(' + ') || 'Atendimento'}
                      {apt.professional?.name ? ` · ${apt.professional.name}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 shrink-0 sm:justify-end">
                    <span
                      className={`text-sm font-black tabular-nums ${
                        apt.status === 'ready' || apt.status === 'delivered'
                          ? 'text-rose-700'
                          : 'text-amber-800'
                      }`}
                    >
                      {money(due)}
                    </span>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenAppointment(apt);
                        }}
                        className="h-9 rounded-xl border border-zinc-200 bg-white px-3 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 transition cursor-pointer"
                      >
                        Abrir
                      </button>
                      {!isRestrictedStaff && chargeFlags.canCharge && (
                        <button
                          type="button"
                          disabled={chargingId === apt.id}
                          onClick={() => {
                            onClose();
                            void onChargeAppointment(apt, chargeFlags.prepay, chargeFlags.addonOnly);
                          }}
                          className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold text-white transition cursor-pointer disabled:opacity-50 ${
                            apt.status === 'ready' || apt.status === 'delivered'
                              ? 'bg-rose-700 hover:bg-rose-800'
                              : 'bg-teal-700 hover:bg-teal-800'
                          }`}
                        >
                          <CreditCard size={13} aria-hidden="true" />
                          <span>Cobrar</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Rodapé */}
        <div className="flex items-center justify-between gap-2 border-t border-zinc-200 pt-3">
          <p className="text-xs text-zinc-500">
            Exibindo <strong className="text-zinc-800">{visibleRows.length}</strong> registro(s) · Soma filtrada:{' '}
            <strong className="tabular-nums text-zinc-900">{money(visibleTotal)}</strong>
          </p>
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-xl border border-zinc-200 bg-white px-4 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 cursor-pointer"
          >
            Fechar
          </button>
        </div>
      </div>
    </Modal>
  );
}

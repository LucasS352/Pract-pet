import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, CalendarOff, Clock3, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import {
  addDaysToDateKey,
  formatDateKeyShort,
  getLocalDateKey,
  isDateClosedBySchedule,
  type BlockedDateRangeLite,
  type WeekdayHoursLite,
} from './portal-booking-utils';

interface SlotOption {
  time: string;
  startsAt: string;
  endsAt: string;
  occupied: number;
  remainingSpots: number;
  available: boolean;
}

interface BookingConfigLite {
  maxAdvanceDays?: number;
  businessHours?: Record<string, WeekdayHoursLite>;
  blockedDates?: BlockedDateRangeLite[];
  slotIntervalMinutes?: number;
  maxConcurrentPerSlot?: number;
}

interface Props {
  shopId: string;
  durationMinutes: number;
  valueIso: string;
  onChangeIso: (iso: string) => void;
  bookingConfig?: BookingConfigLite | null;
  initialDateKey?: string;
}

export function PortalSlotPicker({
  shopId,
  durationMinutes,
  valueIso,
  onChangeIso,
  bookingConfig,
  initialDateKey,
}: Props) {
  const todayKey = useMemo(() => getLocalDateKey(new Date()), []);
  const maxDays = Math.max(1, Number(bookingConfig?.maxAdvanceDays) || 60);
  const maxDateKey = useMemo(() => addDaysToDateKey(todayKey, maxDays), [todayKey, maxDays]);

  const initialSuggestedDate = useMemo(() => {
    if (initialDateKey && /^\d{4}-\d{2}-\d{2}$/.test(initialDateKey) && initialDateKey >= todayKey) {
      return initialDateKey;
    }
    for (let offset = 0; offset <= Math.min(maxDays, 30); offset++) {
      const candidate = addDaysToDateKey(todayKey, offset);
      if (!isDateClosedBySchedule(candidate, bookingConfig?.businessHours, bookingConfig?.blockedDates)) {
        return candidate;
      }
    }
    return todayKey;
  }, [initialDateKey, todayKey, maxDays, bookingConfig]);

  const [selectedDate, setSelectedDate] = useState(initialSuggestedDate);
  const [slotsData, setSlotsData] = useState<{
    closed: boolean;
    closedReason?: string | null;
    slots: SlotOption[];
  } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialDateKey && /^\d{4}-\d{2}-\d{2}$/.test(initialDateKey)) {
      setSelectedDate(initialDateKey);
    }
  }, [initialDateKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const dur = Math.max(15, Number(durationMinutes) || 60);
    api
      .get(`/petshop/public/${shopId}/slots`, {
        params: { date: selectedDate, durationMinutes: dur },
        skipAuthRedirect: true,
      } as any)
      .then(res => {
        if (!cancelled) {
          setSlotsData({
            closed: Boolean(res.data?.closed),
            closedReason: res.data?.closedReason || null,
            slots: Array.isArray(res.data?.slots) ? res.data.slots : [],
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSlotsData({ closed: false, closedReason: null, slots: [] });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [shopId, selectedDate, durationMinutes]);

  const quickDays = useMemo(() => {
    const list: Array<{ dateKey: string; label: string; closed: boolean }> = [];
    for (let offset = 0; list.length < 7 && offset <= Math.min(maxDays, 30); offset++) {
      const dk = addDaysToDateKey(todayKey, offset);
      const closed = isDateClosedBySchedule(dk, bookingConfig?.businessHours, bookingConfig?.blockedDates);
      const label = offset === 0 ? 'Hoje' : offset === 1 ? 'Amanhã' : formatDateKeyShort(dk);
      list.push({ dateKey: dk, label, closed });
    }
    return list;
  }, [todayKey, maxDays, bookingConfig]);

  const availableSlotsCount = useMemo(
    () => (slotsData?.slots || []).filter(s => s.available).length,
    [slotsData],
  );

  return (
    <div className="space-y-3">
      {/* Atalhos rápidos de data */}
      <div className="flex flex-wrap gap-1.5">
        {quickDays.map(day => {
          const isSelected = selectedDate === day.dateKey;
          return (
            <button
              key={day.dateKey}
              type="button"
              onClick={() => {
                setSelectedDate(day.dateKey);
                onChangeIso('');
              }}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                isSelected
                  ? 'border-teal-800 bg-teal-800 text-white shadow-2xs'
                  : day.closed
                  ? 'border-zinc-200 bg-zinc-100/70 text-zinc-400 hover:bg-zinc-100'
                  : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'
              }`}
            >
              {day.label}
              {day.closed ? ' · Fechado' : ''}
            </button>
          );
        })}
      </div>

      {/* Seletor livre de qualquer data no calendário */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <label className="flex items-center gap-2 text-xs font-semibold text-zinc-700">
          <CalendarDays size={15} className="text-teal-700 shrink-0" />
          Ou escolha outra data:
        </label>
        <input
          type="date"
          min={todayKey}
          max={maxDateKey}
          value={selectedDate}
          onChange={e => {
            if (!e.target.value) return;
            setSelectedDate(e.target.value);
            onChangeIso('');
          }}
          className="rounded-xl border border-zinc-300 bg-white px-3 py-2 text-xs font-semibold text-zinc-900 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 outline-none max-w-[200px]"
        />
      </div>

      {/* Grade de horários do dia selecionado */}
      {loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 text-xs text-zinc-500">
          <Loader2 size={15} className="animate-spin text-teal-700" />
          Consultando horários disponíveis...
        </div>
      ) : slotsData?.closed ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 flex items-center gap-2">
          <CalendarOff size={16} className="text-amber-700 shrink-0" />
          <span>{slotsData.closedReason || 'Não há atendimento nesta data. Selecione outro dia.'}</span>
        </div>
      ) : (slotsData?.slots || []).length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-500">
          Nenhum horário disponível para esta data. Experimente selecionar outro dia no calendário.
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span className="flex items-center gap-1 font-semibold text-zinc-700">
              <Clock3 size={13} className="text-teal-700" />
              Horários em {selectedDate.split('-').reverse().join('/')}:
            </span>
            <span>
              {availableSlotsCount > 0 ? `${availableSlotsCount} horário(s) livre(s)` : 'Sem vagas nesta data'}
            </span>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
            {slotsData!.slots.map(slot => {
              const isSelected = Boolean(valueIso) && new Date(valueIso).getTime() === new Date(slot.startsAt).getTime();
              return (
                <button
                  key={slot.startsAt}
                  type="button"
                  disabled={!slot.available}
                  onClick={() => onChangeIso(slot.startsAt)}
                  className={`flex flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition ${
                    !slot.available
                      ? 'border-zinc-100 bg-zinc-100 text-zinc-400 cursor-not-allowed line-through'
                      : isSelected
                      ? 'border-teal-800 bg-teal-800 text-white shadow-xs cursor-pointer'
                      : 'border-zinc-200 bg-white text-zinc-800 hover:border-teal-500 hover:bg-teal-50/50 cursor-pointer'
                  }`}
                >
                  <span className="text-xs font-extrabold">{slot.time}</span>
                  <span className={`text-[10px] ${isSelected ? 'text-teal-100' : slot.available ? 'text-emerald-700' : 'text-zinc-400'}`}>
                    {slot.available ? `${slot.remainingSpots} vaga${slot.remainingSpots > 1 ? 's' : ''}` : 'Lotado'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

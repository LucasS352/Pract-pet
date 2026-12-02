import type { PetPackagePlan } from './types';

export type RecurringSession = {
  date: string;
  time: string;
  serviceId: string;
  petId?: string;
  customDate?: boolean;
  customTime?: boolean;
  completed?: boolean;
  stageOperators?: { bathing?: string; grooming?: string; finishing?: string };
};

export function localYmd(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function addDaysYmd(ymd: string, days: number): string {
  const date = new Date(`${ymd}T12:00:00`);
  date.setDate(date.getDate() + days);
  return localYmd(date);
}

export function inferRecurrenceDays(plan: PetPackagePlan | null | undefined): number {
  const text = `${plan?.name || ''} ${plan?.description || ''}`.toLocaleLowerCase('pt-BR');
  if (text.includes('quinzenal') || text.includes('quinzena')) return 14;
  if (text.includes('mensal')) return 30;
  return 7;
}

export function generateRecurringSessions({
  plan,
  firstDate,
  weekday,
  time,
  intervalDays,
  previous,
  defaultPastOperators,
  today = localYmd(),
}: {
  plan: PetPackagePlan | null;
  firstDate: string;
  weekday: number;
  time: string;
  intervalDays: number;
  previous: RecurringSession[];
  defaultPastOperators: RecurringSession['stageOperators'];
  today?: string;
}): RecurringSession[] {
  if (!plan?.items?.length || !firstDate) return [];
  const base = new Date(`${firstDate}T12:00:00`);
  if (Number.isNaN(base.getTime())) return [];
  const offset = (weekday - base.getDay() + 7) % 7;
  const first = addDaysYmd(firstDate, offset);
  const serviceIds = plan.items.flatMap(item => Array.from({ length: item.quantity }, () => item.serviceId)).slice(0, 24);
  const result: RecurringSession[] = [];
  for (let index = 0; index < serviceIds.length; index++) {
    const old = previous[index];
    const prior = result[index - 1];
    const generatedDate = prior ? addDaysYmd(prior.date, intervalDays) : first;
    const allowsSameDayForDifferentPet = Boolean(prior?.petId && old?.petId && prior.petId !== old.petId);
    const keepsDate = Boolean(old?.customDate && old.date && (index === 0 || old.date > prior.date || (allowsSameDayForDifferentPet && old.date === prior.date)));
    const date = keepsDate ? old.date : generatedDate;
    result.push({
      date,
      time: old?.customTime ? old.time : (time || '15:00'),
      serviceId: serviceIds[index],
      petId: old?.petId,
      customDate: keepsDate,
      customTime: Boolean(old?.customTime),
      completed: date < today,
      stageOperators: old?.stageOperators || { ...defaultPastOperators },
    });
  }
  return result;
}

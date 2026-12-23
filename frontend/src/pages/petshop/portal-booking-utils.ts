export interface BlockedDateRangeLite {
  id?: string;
  startDate: string;
  endDate: string;
  reason?: string | null;
}

export interface WeekdayHoursLite {
  enabled: boolean;
  start: string;
  end: string;
}

/**
 * Returns local calendar date formatted as YYYY-MM-DD without UTC rollover bugs.
 */
export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + days, 12, 0, 0, 0);
  return getLocalDateKey(dt);
}

export function formatDateKeyShort(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
  return dt.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
}

/**
 * Checks whether a YYYY-MM-DD date falls within any store vacation / block range.
 */
export function findBlockedDateReason(
  dateKey: string,
  blockedDates: BlockedDateRangeLite[] | undefined | null,
): string | null {
  if (!dateKey || !Array.isArray(blockedDates)) return null;
  for (const range of blockedDates) {
    if (!range?.startDate) continue;
    const end = range.endDate || range.startDate;
    if (dateKey >= range.startDate && dateKey <= end) {
      return range.reason?.trim() || 'Data indisponível na agenda da loja.';
    }
  }
  return null;
}

export function isDateClosedBySchedule(
  dateKey: string,
  businessHours: Record<string, WeekdayHoursLite> | undefined | null,
  blockedDates?: BlockedDateRangeLite[] | null,
): boolean {
  if (findBlockedDateReason(dateKey, blockedDates)) return true;
  if (!businessHours) return false;
  const [y, m, d] = dateKey.split('-').map(Number);
  const weekday = String(new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0).getDay());
  const rule = businessHours[weekday];
  return rule ? !rule.enabled : false;
}

export function getPortalAuthStorageKey(shopId?: string): string {
  return `practpet_portal_token_${String(shopId || '').trim() || 'default'}`;
}

export function resolvePostBookingFeedback(autoConfirm?: boolean) {
  if (autoConfirm) {
    return {
      title: 'Agendamento Confirmado!',
      description:
        'Seu horário foi confirmado automaticamente na agenda do pet shop. Nos vemos em breve!',
    };
  }
  return {
    title: 'Solicitação Enviada com Sucesso!',
    description:
      'Recebemos seu pedido de agendamento. Nossa equipe irá confirmar a disponibilidade e você receberá uma notificação!',
  };
}

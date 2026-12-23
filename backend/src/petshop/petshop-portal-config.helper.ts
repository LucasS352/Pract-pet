import { BadRequestException } from '@nestjs/common';

export const PORTAL_CONFIG_SETTINGS_ID = 'petshop_portal_config';

export interface PortalWeekdayHours {
  enabled: boolean;
  start: string;
  end: string;
  breakStart?: string | null;
  breakEnd?: string | null;
}

export interface PortalBlockedDateRange {
  id: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  reason?: string | null;
}

export interface PortalBookingConfig {
  enabled: boolean;
  allowNewCustomers: boolean;
  autoConfirm: boolean;
  allowTaxiDog: boolean;
  slotIntervalMinutes: 30 | 60;
  maxConcurrentPerSlot: number;
  minAdvanceMinutes: number;
  maxAdvanceDays: number;
  welcomeMessage: string;
  closedNotice: string;
  businessHours: Record<string, PortalWeekdayHours>;
  blockedDates: PortalBlockedDateRange[];
}

export const DEFAULT_WEEKDAY_HOURS: Record<string, PortalWeekdayHours> = {
  '0': { enabled: false, start: '09:00', end: '13:00', breakStart: null, breakEnd: null },
  '1': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '2': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '3': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '4': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '5': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '6': { enabled: true, start: '08:00', end: '17:00', breakStart: null, breakEnd: null },
};

export const DEFAULT_PORTAL_CONFIG: PortalBookingConfig = {
  enabled: true,
  allowNewCustomers: true,
  autoConfirm: false,
  allowTaxiDog: true,
  slotIntervalMinutes: 30,
  maxConcurrentPerSlot: 2,
  minAdvanceMinutes: 60,
  maxAdvanceDays: 60,
  welcomeMessage: '',
  closedNotice: '',
  businessHours: DEFAULT_WEEKDAY_HOURS,
  blockedDates: [],
};

export function toBrtDateKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(date);
}

export function brtMinutesOfDay(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find(p => p.type === 'hour')?.value ?? '0') % 24;
  const minute = Number(parts.find(p => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

export function brtWeekday(dateKey: string): number {
  return new Date(`${dateKey}T12:00:00-03:00`).getUTCDay();
}

export function brtDateTime(dateKey: string, hhmm: string): Date {
  return new Date(`${dateKey}T${hhmm}:00-03:00`);
}

function isValidTimeHHMM(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return false;
  const d = new Date(`${value.trim()}T12:00:00-03:00`);
  return !Number.isNaN(d.getTime()) && toBrtDateKey(d) === value.trim();
}

function parseHHMMToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function formatMinutesToHHMM(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function sanitizePortalConfig(raw: any): PortalBookingConfig {
  const input = raw && typeof raw === 'object' ? raw : {};
  const businessHours: Record<string, PortalWeekdayHours> = {};

  for (let d = 0; d <= 6; d++) {
    const key = String(d);
    const def = DEFAULT_WEEKDAY_HOURS[key];
    const src = input.businessHours?.[key];
    if (!src || typeof src !== 'object') {
      businessHours[key] = { ...def };
      continue;
    }

    const enabled = src.enabled === undefined ? def.enabled : Boolean(src.enabled);
    const start = isValidTimeHHMM(src.start) ? src.start.trim() : def.start;
    const end = isValidTimeHHMM(src.end) ? src.end.trim() : def.end;
    if (enabled && parseHHMMToMinutes(start) >= parseHHMMToMinutes(end)) {
      throw new BadRequestException('Horário de abertura deve ser anterior ao de fechamento.');
    }

    let breakStart: string | null = null;
    let breakEnd: string | null = null;
    if (src.breakStart && src.breakEnd) {
      if (!isValidTimeHHMM(src.breakStart) || !isValidTimeHHMM(src.breakEnd)) {
        throw new BadRequestException('Horário de intervalo inválido.');
      }
      const cleanBreakStart = src.breakStart.trim();
      const cleanBreakEnd = src.breakEnd.trim();
      if (parseHHMMToMinutes(cleanBreakStart) >= parseHHMMToMinutes(cleanBreakEnd)) {
        throw new BadRequestException('Início do intervalo deve ser anterior ao fim.');
      }
      breakStart = cleanBreakStart;
      breakEnd = cleanBreakEnd;
    }

    businessHours[key] = { enabled, start, end, breakStart, breakEnd };
  }

  const rawBlocked = Array.isArray(input.blockedDates) ? input.blockedDates : [];
  const blockedDates: PortalBlockedDateRange[] = [];
  for (let i = 0; i < rawBlocked.length && blockedDates.length < 30; i++) {
    const item = rawBlocked[i];
    if (!item || typeof item !== 'object') continue;
    const startDate = String(item.startDate || '').trim();
    const endDate = String(item.endDate || startDate).trim();
    if (!isValidDateKey(startDate) || !isValidDateKey(endDate)) {
      throw new BadRequestException('Período de bloqueio/férias deve usar datas válidas (AAAA-MM-DD).');
    }
    if (startDate > endDate) {
      throw new BadRequestException('A data inicial do bloqueio não pode ser posterior à data final.');
    }
    blockedDates.push({
      id: String(item.id || `blk_${i + 1}_${startDate}`).slice(0, 64),
      startDate,
      endDate,
      reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 140) || null : null,
    });
  }

  const rawInterval = Number(input.slotIntervalMinutes);
  const slotIntervalMinutes: 30 | 60 = rawInterval === 60 ? 60 : 30;
  const maxConcurrentRaw = Number(input.maxConcurrentPerSlot);
  const maxConcurrentPerSlot = Number.isFinite(maxConcurrentRaw)
    ? Math.max(1, Math.min(20, Math.round(maxConcurrentRaw)))
    : DEFAULT_PORTAL_CONFIG.maxConcurrentPerSlot;
  const minAdvanceRaw = Number(input.minAdvanceMinutes);
  const minAdvanceMinutes = Number.isFinite(minAdvanceRaw)
    ? Math.max(0, Math.min(10080, Math.round(minAdvanceRaw)))
    : DEFAULT_PORTAL_CONFIG.minAdvanceMinutes;
  const maxAdvanceRaw = Number(input.maxAdvanceDays);
  const maxAdvanceDays = Number.isFinite(maxAdvanceRaw)
    ? Math.max(1, Math.min(180, Math.round(maxAdvanceRaw)))
    : DEFAULT_PORTAL_CONFIG.maxAdvanceDays;

  return {
    enabled: input.enabled === undefined ? DEFAULT_PORTAL_CONFIG.enabled : Boolean(input.enabled),
    allowNewCustomers: input.allowNewCustomers === undefined ? DEFAULT_PORTAL_CONFIG.allowNewCustomers : Boolean(input.allowNewCustomers),
    autoConfirm: Boolean(input.autoConfirm),
    allowTaxiDog: input.allowTaxiDog === undefined ? DEFAULT_PORTAL_CONFIG.allowTaxiDog : Boolean(input.allowTaxiDog),
    slotIntervalMinutes,
    maxConcurrentPerSlot,
    minAdvanceMinutes,
    maxAdvanceDays,
    welcomeMessage: typeof input.welcomeMessage === 'string' ? input.welcomeMessage.trim().slice(0, 300) : '',
    closedNotice: typeof input.closedNotice === 'string' ? input.closedNotice.trim().slice(0, 300) : '',
    businessHours,
    blockedDates,
  };
}

export function hydratePortalConfig(settingsRow: { paymentMethodsConfig?: any } | null | undefined): {
  configured: boolean;
  config: PortalBookingConfig;
} {
  const raw = settingsRow?.paymentMethodsConfig;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.portalConfig !== true) {
    return {
      configured: false,
      config: { ...DEFAULT_PORTAL_CONFIG, businessHours: { ...DEFAULT_WEEKDAY_HOURS }, blockedDates: [] },
    };
  }
  return {
    configured: true,
    config: sanitizePortalConfig(raw),
  };
}

export function serializePortalConfig(config: PortalBookingConfig) {
  return {
    portalConfig: true,
    ...config,
  };
}

export function findBlockedRangeForDate(
  config: PortalBookingConfig,
  dateKey: string,
): PortalBlockedDateRange | null {
  for (const item of config.blockedDates) {
    if (dateKey >= item.startDate && dateKey <= item.endDate) {
      return item;
    }
  }
  return null;
}

export interface ComputedPortalSlot {
  time: string;
  startsAt: string;
  endsAt: string;
  occupied: number;
  remainingSpots: number;
  available: boolean;
}

export function computePortalSlots(params: {
  config: PortalBookingConfig;
  dateKey: string;
  durationMinutes: number;
  existingAppointments: Array<{ startsAt: Date; endsAt: Date }>;
  now?: Date;
}): {
  date: string;
  closed: boolean;
  closedReason: string | null;
  slots: ComputedPortalSlot[];
} {
  const { config, dateKey, existingAppointments } = params;
  const durationMinutes = Math.max(15, Math.min(480, Math.round(Number(params.durationMinutes) || 60)));
  const now = params.now ?? new Date();

  if (!isValidDateKey(dateKey)) {
    throw new BadRequestException('Informe uma data válida (AAAA-MM-DD).');
  }
  if (!config.enabled) {
    return {
      date: dateKey,
      closed: true,
      closedReason: config.closedNotice || 'O agendamento online está temporariamente desativado pela loja.',
      slots: [],
    };
  }

  const todayKey = toBrtDateKey(now);
  const maxDate = new Date(now.getTime() + config.maxAdvanceDays * 86_400_000);
  const maxDateKey = toBrtDateKey(maxDate);
  if (dateKey < todayKey) {
    return { date: dateKey, closed: true, closedReason: 'Data anterior a hoje.', slots: [] };
  }
  if (dateKey > maxDateKey) {
    return {
      date: dateKey,
      closed: true,
      closedReason: `Agendamentos online disponíveis com até ${config.maxAdvanceDays} dias de antecedência.`,
      slots: [],
    };
  }

  const blocked = findBlockedRangeForDate(config, dateKey);
  if (blocked) {
    return {
      date: dateKey,
      closed: true,
      closedReason: blocked.reason || 'Agenda fechada nesta data (recesso / feriado).',
      slots: [],
    };
  }

  const weekday = String(brtWeekday(dateKey));
  const dayRule = config.businessHours[weekday] || DEFAULT_WEEKDAY_HOURS[weekday];
  if (!dayRule || !dayRule.enabled) {
    return {
      date: dateKey,
      closed: true,
      closedReason: 'A loja não realiza atendimentos neste dia da semana.',
      slots: [],
    };
  }

  const openMin = parseHHMMToMinutes(dayRule.start);
  const closeMin = parseHHMMToMinutes(dayRule.end);
  const breakStartMin = dayRule.breakStart ? parseHHMMToMinutes(dayRule.breakStart) : null;
  const breakEndMin = dayRule.breakEnd ? parseHHMMToMinutes(dayRule.breakEnd) : null;
  const minCutoffMs = now.getTime() + config.minAdvanceMinutes * 60_000;
  const step = config.slotIntervalMinutes;

  const slots: ComputedPortalSlot[] = [];
  for (let startMin = openMin; startMin + durationMinutes <= closeMin; startMin += step) {
    const endMin = startMin + durationMinutes;
    if (breakStartMin !== null && breakEndMin !== null && startMin < breakEndMin && endMin > breakStartMin) {
      continue;
    }

    const hhmm = formatMinutesToHHMM(startMin);
    const slotStart = brtDateTime(dateKey, hhmm);
    const slotEnd = new Date(slotStart.getTime() + durationMinutes * 60_000);
    if (slotStart.getTime() < minCutoffMs) {
      continue;
    }

    const occupied = existingAppointments.filter(
      apt => apt.startsAt.getTime() < slotEnd.getTime() && apt.endsAt.getTime() > slotStart.getTime(),
    ).length;
    const remainingSpots = Math.max(0, config.maxConcurrentPerSlot - occupied);

    slots.push({
      time: hhmm,
      startsAt: slotStart.toISOString(),
      endsAt: slotEnd.toISOString(),
      occupied,
      remainingSpots,
      available: remainingSpots > 0,
    });
  }

  return {
    date: dateKey,
    closed: slots.length === 0,
    closedReason:
      slots.length === 0
        ? 'Não há horários disponíveis para a duração selecionada nesta data.'
        : null,
    slots,
  };
}

export function validatePortalBookingWindow(params: {
  config: PortalBookingConfig;
  enforceSchedule: boolean;
  startsAt: Date;
  endsAt: Date;
  now?: Date;
}) {
  const { config, enforceSchedule, startsAt, endsAt } = params;
  const now = params.now ?? new Date();

  if (!config.enabled) {
    throw new BadRequestException(config.closedNotice || 'O agendamento online está temporariamente desativado.');
  }
  if (!enforceSchedule) return;

  if (startsAt.getTime() < now.getTime() + config.minAdvanceMinutes * 60_000) {
    const hoursHint = config.minAdvanceMinutes >= 60
      ? `${Math.ceil(config.minAdvanceMinutes / 60)}h`
      : `${config.minAdvanceMinutes} min`;
    throw new BadRequestException(`Escolha um horário com pelo menos ${hoursHint} de antecedência.`);
  }

  const maxMs = now.getTime() + config.maxAdvanceDays * 86_400_000;
  if (startsAt.getTime() > maxMs) {
    throw new BadRequestException(`Agendamentos online estão disponíveis para os próximos ${config.maxAdvanceDays} dias.`);
  }

  const dateKey = toBrtDateKey(startsAt);
  const endKey = toBrtDateKey(new Date(endsAt.getTime() - 1));
  if (dateKey !== endKey) {
    throw new BadRequestException('O atendimento deve iniciar e terminar dentro do expediente do mesmo dia.');
  }

  const blocked = findBlockedRangeForDate(config, dateKey);
  if (blocked) {
    throw new BadRequestException(blocked.reason || `Agenda bloqueada na data ${dateKey.split('-').reverse().join('/')}.`);
  }

  const dayRule = config.businessHours[String(brtWeekday(dateKey))];
  if (!dayRule || !dayRule.enabled) {
    throw new BadRequestException('Não há atendimento online para este dia da semana.');
  }

  const startMin = brtMinutesOfDay(startsAt);
  const endMin = brtMinutesOfDay(endsAt);
  const openMin = parseHHMMToMinutes(dayRule.start);
  const closeMin = parseHHMMToMinutes(dayRule.end);
  if (startMin < openMin || endMin > closeMin) {
    throw new BadRequestException(`Escolha um horário dentro do expediente (${dayRule.start} às ${dayRule.end}).`);
  }

  if (dayRule.breakStart && dayRule.breakEnd) {
    const bStart = parseHHMMToMinutes(dayRule.breakStart);
    const bEnd = parseHHMMToMinutes(dayRule.breakEnd);
    if (startMin < bEnd && endMin > bStart) {
      throw new BadRequestException(`Horário indisponível durante o intervalo (${dayRule.breakStart} às ${dayRule.breakEnd}).`);
    }
  }
}

export function normalizePortalPhoneDigits(raw: unknown): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    return digits.slice(2);
  }
  return digits;
}

export function portalPhonesMatch(a: string, b: string): boolean {
  const na = normalizePortalPhoneDigits(a);
  const nb = normalizePortalPhoneDigits(b);
  if (na.length < 8 || nb.length < 8) return false;
  if (na === nb) return true;
  // Tolera variação de 9º dígito no mesmo DDD brasileiro
  if ((na.length === 10 || na.length === 11) && (nb.length === 10 || nb.length === 11)) {
    return na.slice(0, 2) === nb.slice(0, 2) && na.slice(-8) === nb.slice(-8);
  }
  return false;
}

export function normalizePortalLookupText(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

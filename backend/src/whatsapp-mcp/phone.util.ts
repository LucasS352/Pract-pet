export interface ParsedWhatsappJid {
  isGroup: boolean;
  isBroadcast: boolean;
  isLid: boolean;
  digits: string;
}

/**
 * Extrai informações e dígitos de telefone de um JID da Evolution API / WhatsApp
 * (ex: "5514999999999:12@s.whatsapp.net" -> digits "5514999999999").
 */
export function parseWhatsappJid(rawJid: string | null | undefined): ParsedWhatsappJid {
  const jid = String(rawJid || '').trim();
  const lower = jid.toLowerCase();
  const isGroup = lower.endsWith('@g.us');
  const isBroadcast = lower === 'status@broadcast' || lower.endsWith('@broadcast');
  const isLid = lower.endsWith('@lid');

  const localPart = jid.split('@')[0]?.split(':')[0] ?? '';
  const digits = localPart.replace(/\D/g, '');

  return { isGroup, isBroadcast, isLid, digits };
}

/**
 * Normaliza telefone brasileiro/WhatsApp para dígitos (adiciona DDI 55 quando vier com 10 ou 11 dígitos).
 */
export function normalizeWhatsappPhone(raw: string | null | undefined): string {
  const digits = String(raw || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/\D/g, '');

  if (!digits) return '';
  if ((digits.length === 10 || digits.length === 11) && !digits.startsWith('55')) {
    return `55${digits}`;
  }
  return digits;
}

/**
 * Compara dois números de WhatsApp tolerando a variação do 9º dígito no Brasil (55 + DDD + 8/9 dígitos).
 */
export function whatsappPhonesMatch(phoneA: string | null | undefined, phoneB: string | null | undefined): boolean {
  const a = normalizeWhatsappPhone(phoneA);
  const b = normalizeWhatsappPhone(phoneB);

  if (a.length < 10 || b.length < 10) return false;
  if (a === b) return true;

  if (
    a.startsWith('55') &&
    b.startsWith('55') &&
    (a.length === 12 || a.length === 13) &&
    (b.length === 12 || b.length === 13)
  ) {
    return a.slice(0, 4) === b.slice(0, 4) && a.slice(-8) === b.slice(-8);
  }

  return false;
}

/**
 * Sanitiza e valida lista de telefones autorizados vindos do formulário.
 */
export function sanitizeOwnerPhones(input: unknown): string[] {
  const list = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\n,;]+/)
      : [];

  const unique = new Set<string>();
  for (const item of list) {
    const normalized = normalizeWhatsappPhone(String(item || ''));
    if (normalized.length >= 10 && normalized.length <= 15) {
      unique.add(normalized);
    }
  }
  return [...unique];
}

/**
 * Sanitiza nome da instância Evolution para [a-z0-9_-].
 */
export function sanitizeInstanceName(raw: string | null | undefined, fallbackDatabaseName: string): string {
  const candidate = String(raw || '').trim() || `practpet_${fallbackDatabaseName}`;
  const clean = candidate
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 64);

  return clean || 'practpet_whatsapp';
}

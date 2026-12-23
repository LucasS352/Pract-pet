import { useEffect, useMemo, useState } from 'react';
import {
  CalendarOff,
  Check,
  Clock3,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  MessageCircle,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { inputClass, labelClass, Modal, primaryButton, secondaryButton } from './ui';

export interface PortalWeekdayHours {
  enabled: boolean;
  start: string;
  end: string;
  breakStart?: string | null;
  breakEnd?: string | null;
}

export interface PortalBlockedDateRange {
  id: string;
  startDate: string;
  endDate: string;
  reason?: string | null;
}

export interface PortalBookingConfigPayload {
  configured?: boolean;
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
  tvPublicId?: string;
  publicBookingPath?: string;
}

const WEEKDAY_LABELS: Array<{ key: string; label: string }> = [
  { key: '1', label: 'Segunda-feira' },
  { key: '2', label: 'Terça-feira' },
  { key: '3', label: 'Quarta-feira' },
  { key: '4', label: 'Quinta-feira' },
  { key: '5', label: 'Sexta-feira' },
  { key: '6', label: 'Sábado' },
  { key: '0', label: 'Domingo' },
];

const DEFAULT_HOURS: Record<string, PortalWeekdayHours> = {
  '0': { enabled: false, start: '09:00', end: '13:00', breakStart: null, breakEnd: null },
  '1': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '2': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '3': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '4': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '5': { enabled: true, start: '08:00', end: '18:00', breakStart: null, breakEnd: null },
  '6': { enabled: true, start: '08:00', end: '17:00', breakStart: null, breakEnd: null },
};

const EMPTY_CONFIG: PortalBookingConfigPayload = {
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
  businessHours: DEFAULT_HOURS,
  blockedDates: [],
};

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved?: (config: PortalBookingConfigPayload) => void;
}

export function PortalBookingConfigModal({ open, onClose, onSaved }: Props) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedReply, setCopiedReply] = useState(false);
  const [config, setConfig] = useState<PortalBookingConfigPayload>(EMPTY_CONFIG);
  const [newBlockStart, setNewBlockStart] = useState('');
  const [newBlockEnd, setNewBlockEnd] = useState('');
  const [newBlockReason, setNewBlockReason] = useState('Férias da equipe');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    api
      .get<PortalBookingConfigPayload>('/petshop/portal-config')
      .then(({ data }) => {
        if (cancelled) return;
        setConfig({
          ...EMPTY_CONFIG,
          ...data,
          businessHours: { ...DEFAULT_HOURS, ...(data.businessHours || {}) },
          blockedDates: Array.isArray(data.blockedDates) ? data.blockedDates : [],
        });
      })
      .catch(err => {
        if (!cancelled) {
          toast.error(err.response?.data?.message || 'Erro ao carregar configurações do portal.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const publicUrl = useMemo(() => {
    if (!config.publicBookingPath && !config.tvPublicId) return '';
    const path = config.publicBookingPath || `/agendar/${config.tvPublicId}`;
    return `${window.location.origin}${path}`;
  }, [config.publicBookingPath, config.tvPublicId]);

  const copyText = async (text: string, type: 'link' | 'reply') => {
    try {
      await navigator.clipboard.writeText(text);
      if (type === 'link') {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2000);
        toast.success('Link público copiado!');
      } else {
        setCopiedReply(true);
        setTimeout(() => setCopiedReply(false), 2000);
        toast.success('Mensagem de resposta copiada para o WhatsApp!');
      }
    } catch {
      toast.error('Não foi possível copiar automaticamente.');
    }
  };

  const whatsappAbsenceMessage = publicUrl
    ? `Olá! Para agilizar o seu atendimento e garantir seu horário mesmo fora do nosso expediente, você já pode escolher a data e agendar direto pelo nosso portal online:\n\n${publicUrl}\n\nBasta informar seu WhatsApp e escolher os serviços do seu pet! 🐾`
    : '';

  const updateHour = (dayKey: string, patch: Partial<PortalWeekdayHours>) => {
    setConfig(prev => ({
      ...prev,
      businessHours: {
        ...prev.businessHours,
        [dayKey]: {
          ...(prev.businessHours[dayKey] || DEFAULT_HOURS[dayKey]),
          ...patch,
        },
      },
    }));
  };

  const handleAddBlock = () => {
    if (!newBlockStart) {
      toast.error('Informe a data inicial do bloqueio.');
      return;
    }
    const end = newBlockEnd || newBlockStart;
    if (newBlockStart > end) {
      toast.error('A data inicial não pode ser maior que a data final.');
      return;
    }
    setConfig(prev => ({
      ...prev,
      blockedDates: [
        ...prev.blockedDates,
        {
          id: `blk_${Date.now()}`,
          startDate: newBlockStart,
          endDate: end,
          reason: newBlockReason.trim() || null,
        },
      ],
    }));
    setNewBlockStart('');
    setNewBlockEnd('');
    toast.success('Período bloqueado adicionado (clique em Salvar para aplicar).');
  };

  const handleRemoveBlock = (id: string) => {
    setConfig(prev => ({
      ...prev,
      blockedDates: prev.blockedDates.filter(b => b.id !== id),
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const { data } = await api.put<PortalBookingConfigPayload>('/petshop/portal-config', {
        enabled: config.enabled,
        allowNewCustomers: config.allowNewCustomers,
        autoConfirm: config.autoConfirm,
        allowTaxiDog: config.allowTaxiDog,
        slotIntervalMinutes: config.slotIntervalMinutes,
        maxConcurrentPerSlot: config.maxConcurrentPerSlot,
        minAdvanceMinutes: config.minAdvanceMinutes,
        maxAdvanceDays: config.maxAdvanceDays,
        welcomeMessage: config.welcomeMessage,
        closedNotice: config.closedNotice,
        businessHours: config.businessHours,
        blockedDates: config.blockedDates,
      });
      setConfig(prev => ({ ...prev, ...data }));
      toast.success('Agendamento online atualizado com sucesso!');
      onSaved?.(data);
      onClose();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Erro ao salvar configuração do agendamento online.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Modal
      title="Agendamento Online pelos Clientes"
      onClose={onClose}
      maxWidth="sm:max-w-3xl"
    >
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500">
          <Loader2 size={18} className="animate-spin text-teal-700" />
          Carregando configurações do portal...
        </div>
      ) : (
        <div className="space-y-5">
          {/* Bloco 1: Link Público da Loja */}
          <section className="rounded-2xl border border-teal-200 bg-teal-50/70 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-teal-950 flex items-center gap-1.5">
                  <Globe size={16} className="text-teal-700" />
                  Link Público de Agendamento da Loja
                </h3>
                <p className="text-xs text-teal-800/85 mt-0.5">
                  Compartilhe na bio do Instagram ou na mensagem de ausência do WhatsApp. Clientes antigos entram com WhatsApp + nome do pet; novos fazem cadastro rápido.
                </p>
              </div>
              {publicUrl && (
                <a
                  href={publicUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-teal-300 bg-white px-3 py-1.5 text-xs font-bold text-teal-800 hover:bg-teal-100/60"
                >
                  Abrir <ExternalLink size={12} />
                </a>
              )}
            </div>

            {publicUrl && (
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  value={publicUrl}
                  onClick={e => e.currentTarget.select()}
                  className="flex-1 rounded-xl border border-teal-200 bg-white px-3 py-2 text-xs font-mono text-zinc-800 outline-none"
                />
                <button
                  type="button"
                  onClick={() => void copyText(publicUrl, 'link')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-800 cursor-pointer shrink-0"
                >
                  {copiedLink ? <Check size={14} /> : <Copy size={14} />}
                  {copiedLink ? 'Copiado!' : 'Copiar Link'}
                </button>
                <button
                  type="button"
                  onClick={() => void copyText(whatsappAbsenceMessage, 'reply')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3.5 py-2 text-xs font-bold text-teal-900 hover:bg-teal-100/50 cursor-pointer shrink-0"
                >
                  {copiedReply ? <Check size={14} /> : <MessageCircle size={14} />}
                  {copiedReply ? 'Texto Copiado!' : 'Copiar Msg Ausência'}
                </button>
              </div>
            )}
          </section>

          {/* Bloco 2: Chaves de Operação */}
          <section className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-zinc-500">Regras de Funcionamento</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200 p-3 cursor-pointer hover:bg-zinc-50">
                <input
                  type="checkbox"
                  checked={config.enabled}
                  onChange={e => setConfig(prev => ({ ...prev, enabled: e.target.checked }))}
                  className="mt-0.5 h-4 w-4 rounded text-teal-700 focus:ring-teal-600"
                />
                <div>
                  <p className="text-xs font-bold text-zinc-900">Portal ativo para clientes</p>
                  <p className="text-[11px] text-zinc-500">Permite novos agendamentos e consulta pelo link público.</p>
                </div>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200 p-3 cursor-pointer hover:bg-zinc-50">
                <input
                  type="checkbox"
                  checked={config.autoConfirm}
                  onChange={e => setConfig(prev => ({ ...prev, autoConfirm: e.target.checked }))}
                  className="mt-0.5 h-4 w-4 rounded text-teal-700 focus:ring-teal-600"
                />
                <div>
                  <p className="text-xs font-bold text-zinc-900">Confirmar horário automaticamente</p>
                  <p className="text-[11px] text-zinc-500">
                    {config.autoConfirm
                      ? 'Entra direto na Agenda como "Agendado".'
                      : 'Entra em "Confirm. pendente" para sua equipe aprovar.'}
                  </p>
                </div>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200 p-3 cursor-pointer hover:bg-zinc-50">
                <input
                  type="checkbox"
                  checked={config.allowNewCustomers}
                  onChange={e => setConfig(prev => ({ ...prev, allowNewCustomers: e.target.checked }))}
                  className="mt-0.5 h-4 w-4 rounded text-teal-700 focus:ring-teal-600"
                />
                <div>
                  <p className="text-xs font-bold text-zinc-900">Permitir novos tutores</p>
                  <p className="text-[11px] text-zinc-500">Clientes sem cadastro criam conta com nome, WhatsApp e dados do pet.</p>
                </div>
              </label>

              <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200 p-3 cursor-pointer hover:bg-zinc-50">
                <input
                  type="checkbox"
                  checked={config.allowTaxiDog}
                  onChange={e => setConfig(prev => ({ ...prev, allowTaxiDog: e.target.checked }))}
                  className="mt-0.5 h-4 w-4 rounded text-teal-700 focus:ring-teal-600"
                />
                <div>
                  <p className="text-xs font-bold text-zinc-900">Permitir pedir Táxi Dog online</p>
                  <p className="text-[11px] text-zinc-500">Exibe opção de busca/entrega no formulário do cliente.</p>
                </div>
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-4 pt-1">
              <div>
                <label className={labelClass}>Intervalo da grade</label>
                <select
                  value={config.slotIntervalMinutes}
                  onChange={e =>
                    setConfig(prev => ({ ...prev, slotIntervalMinutes: Number(e.target.value) === 60 ? 60 : 30 }))
                  }
                  className={inputClass}
                >
                  <option value={30}>A cada 30 min</option>
                  <option value={60}>A cada 1 hora</option>
                </select>
              </div>
              <div>
                <label className={labelClass}>Vagas por horário</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={config.maxConcurrentPerSlot}
                  onChange={e =>
                    setConfig(prev => ({ ...prev, maxConcurrentPerSlot: Math.max(1, Number(e.target.value) || 1) }))
                  }
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Antecedência mín. (min)</label>
                <input
                  type="number"
                  min={0}
                  max={10080}
                  step={30}
                  value={config.minAdvanceMinutes}
                  onChange={e =>
                    setConfig(prev => ({ ...prev, minAdvanceMinutes: Math.max(0, Number(e.target.value) || 0) }))
                  }
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Abrir até (dias)</label>
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={config.maxAdvanceDays}
                  onChange={e =>
                    setConfig(prev => ({ ...prev, maxAdvanceDays: Math.max(1, Number(e.target.value) || 60) }))
                  }
                  className={inputClass}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass}>Mensagem de boas-vindas (opcional)</label>
                <input
                  type="text"
                  maxLength={300}
                  placeholder="Ex: Voltamos das férias dia 10! Já garanta seu horário."
                  value={config.welcomeMessage}
                  onChange={e => setConfig(prev => ({ ...prev, welcomeMessage: e.target.value }))}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Aviso se portal pausado (opcional)</label>
                <input
                  type="text"
                  maxLength={300}
                  placeholder="Ex: Agenda em manutenção. Fale conosco pelo WhatsApp."
                  value={config.closedNotice}
                  onChange={e => setConfig(prev => ({ ...prev, closedNotice: e.target.value }))}
                  className={inputClass}
                />
              </div>
            </div>
          </section>

          {/* Bloco 3: Dias e Horários de Atendimento */}
          <section className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wide text-zinc-500 flex items-center gap-1.5">
              <Clock3 size={14} className="text-teal-700" />
              Horários de Atendimento na Agenda Online
            </h3>
            <div className="space-y-2">
              {WEEKDAY_LABELS.map(({ key, label }) => {
                const row = config.businessHours[key] || DEFAULT_HOURS[key];
                return (
                  <div
                    key={key}
                    className={`grid grid-cols-1 sm:grid-cols-[150px_auto_auto_auto] items-center gap-2 rounded-xl border p-2.5 text-xs ${
                      row.enabled ? 'border-zinc-200 bg-zinc-50/60' : 'border-zinc-100 bg-zinc-50/20 opacity-70'
                    }`}
                  >
                    <label className="flex items-center gap-2 font-semibold text-zinc-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        onChange={e => updateHour(key, { enabled: e.target.checked })}
                        className="h-4 w-4 rounded text-teal-700"
                      />
                      {label}
                    </label>

                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-zinc-500">Das</span>
                      <input
                        type="time"
                        disabled={!row.enabled}
                        value={row.start}
                        onChange={e => updateHour(key, { start: e.target.value })}
                        className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs disabled:opacity-50"
                      />
                      <span className="text-[11px] text-zinc-500">às</span>
                      <input
                        type="time"
                        disabled={!row.enabled}
                        value={row.end}
                        onChange={e => updateHour(key, { end: e.target.value })}
                        className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs disabled:opacity-50"
                      />
                    </div>

                    <div className="flex items-center gap-1.5 sm:col-span-2">
                      <span className="text-[11px] text-zinc-500">Almoço (opcional):</span>
                      <input
                        type="time"
                        disabled={!row.enabled}
                        value={row.breakStart || ''}
                        onChange={e =>
                          updateHour(key, {
                            breakStart: e.target.value || null,
                            breakEnd: e.target.value ? row.breakEnd || '13:00' : null,
                          })
                        }
                        className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs disabled:opacity-50"
                      />
                      <span className="text-[11px] text-zinc-400">–</span>
                      <input
                        type="time"
                        disabled={!row.enabled}
                        value={row.breakEnd || ''}
                        onChange={e =>
                          updateHour(key, {
                            breakStart: e.target.value ? row.breakStart || '12:00' : null,
                            breakEnd: e.target.value || null,
                          })
                        }
                        className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs disabled:opacity-50"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Bloco 4: Férias / Dias Bloqueados */}
          <section className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4 space-y-3">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wide text-amber-900 flex items-center gap-1.5">
                <CalendarOff size={14} className="text-amber-700" />
                Férias, Feriados & Datas Bloqueadas
              </h3>
              <p className="text-[11px] text-amber-900/80 mt-0.5">
                Ex: Bloqueie de 01 a 09 para férias e deixe a partir do dia 10 liberado para os clientes escolherem horário.
              </p>
            </div>

            <div className="grid gap-2 sm:grid-cols-[140px_140px_1fr_auto] items-end">
              <div>
                <label className={labelClass}>De (Início)</label>
                <input
                  type="date"
                  value={newBlockStart}
                  onChange={e => {
                    setNewBlockStart(e.target.value);
                    if (!newBlockEnd || newBlockEnd < e.target.value) setNewBlockEnd(e.target.value);
                  }}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Até (Fim)</label>
                <input
                  type="date"
                  value={newBlockEnd}
                  onChange={e => setNewBlockEnd(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>Motivo</label>
                <input
                  type="text"
                  placeholder="Ex: Férias da equipe"
                  value={newBlockReason}
                  onChange={e => setNewBlockReason(e.target.value)}
                  className={inputClass}
                />
              </div>
              <button
                type="button"
                onClick={handleAddBlock}
                className="inline-flex h-10 items-center justify-center gap-1 rounded-xl bg-amber-700 px-3.5 text-xs font-bold text-white hover:bg-amber-800 cursor-pointer"
              >
                <Plus size={14} /> Bloquear
              </button>
            </div>

            {config.blockedDates.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {config.blockedDates.map(blk => (
                  <div
                    key={blk.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-bold text-zinc-900">
                        {blk.startDate.split('-').reverse().join('/')}
                        {blk.endDate !== blk.startDate ? ` até ${blk.endDate.split('-').reverse().join('/')}` : ''}
                      </span>
                      {blk.reason && <span className="ml-2 text-zinc-600">· {blk.reason}</span>}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveBlock(blk.id)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-rose-600 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 size={13} /> Remover
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-200">
            <button type="button" onClick={onClose} className={secondaryButton} disabled={saving}>
              Cancelar
            </button>
            <button type="button" onClick={() => void handleSave()} className={primaryButton} disabled={saving}>
              {saving ? <Loader2 size={15} className="animate-spin inline mr-1.5" /> : <Save size={15} className="inline mr-1.5" />}
              {saving ? 'Salvando...' : 'Salvar configurações'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

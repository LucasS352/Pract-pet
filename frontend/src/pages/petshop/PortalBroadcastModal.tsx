import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock3,
  Loader2,
  Megaphone,
  MessageCircle,
  PauseCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { inputClass, labelClass, Modal, primaryButton, secondaryButton } from './ui';

interface BroadcastRecipient {
  id: string;
  name: string;
  firstName: string;
  phone: string;
  petNames: string;
  hasActivePackage: boolean;
  recentSentAt: string | null;
}

interface BroadcastPreviewResponse {
  connected: boolean;
  sessionStatus: string;
  connectedPhone: string | null;
  shopName: string;
  address: string;
  publicBookingUrl: string;
  portalEnabled: boolean;
  pendingBroadcastJobs: number;
  sentRecentCount: number;
  counts: {
    totalCustomers: number;
    eligibleCount: number;
    optedOutCount: number;
    invalidPhoneCount: number;
    duplicatePhoneCount: number;
    recentlySentSkippedCount: number;
    pendingSkippedCount: number;
    packageCustomersCount: number;
    standaloneCustomersCount: number;
  };
  defaultMessage: string;
  recipients: BroadcastRecipient[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  onDispatched?: () => void;
}

const BROADCAST_VARS = [
  { tag: '{nome_tutor}', label: 'Nome do Tutor' },
  { tag: '{nome_pet}', label: 'Nome(s) do(s) Pet(s)' },
  { tag: '{nome_loja}', label: 'Nome da Loja' },
  { tag: '{link_loja}', label: 'Link Público (/agendar)' },
  { tag: '{link_portal}', label: 'Link Direto c/ Token' },
];

export function PortalBroadcastModal({ open, onClose, onDispatched }: Props) {
  const [audience, setAudience] = useState<'all' | 'with_package' | 'without_package'>('all');
  const [skipRecent, setSkipRecent] = useState(true);
  const [intervalSeconds, setIntervalSeconds] = useState<number>(15);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [preview, setPreview] = useState<BroadcastPreviewResponse | null>(null);
  const [message, setMessage] = useState('');
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [showList, setShowList] = useState(false);
  const [recipientSearch, setRecipientSearch] = useState('');
  const [confirmReady, setConfirmReady] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const loadPreview = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get<BroadcastPreviewResponse>('/petshop/whatsapp/broadcast/preview', {
        params: { audience, skipRecentHours: skipRecent ? 24 : 0 },
      });
      setPreview(data);
      setMessage(prev => prev || data.defaultMessage || '');
      setExcludedIds(new Set());
      setConfirmReady(false);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao carregar destinatários do disparo.');
    } finally {
      setLoading(false);
    }
  }, [audience, skipRecent]);

  useEffect(() => {
    if (!open) return;
    void loadPreview();
  }, [open, loadPreview]);

  const selectedRecipients = useMemo(() => {
    if (!preview?.recipients) return [];
    return preview.recipients.filter(r => !excludedIds.has(r.id));
  }, [preview, excludedIds]);

  const filteredRecipients = useMemo(() => {
    if (!preview?.recipients) return [];
    const q = recipientSearch.trim().toLowerCase();
    if (!q) return preview.recipients;
    return preview.recipients.filter(
      r => r.name.toLowerCase().includes(q) || r.phone.includes(q) || r.petNames.toLowerCase().includes(q),
    );
  }, [preview, recipientSearch]);

  const sampleRecipient = selectedRecipients[0] || preview?.recipients?.[0] || null;
  const renderedSample = useMemo(() => {
    const raw = message || '';
    const tutor = sampleRecipient?.firstName || 'Maria';
    const pet = sampleRecipient?.petNames || 'Meg e Thor';
    const shop = preview?.shopName || 'Pet Shop';
    const link = preview?.publicBookingUrl || 'https://practpet.teltech.com.br/agendar/LOJA';
    return raw
      .split('{nome_tutor}')
      .join(tutor)
      .split('{nome_pet}')
      .join(pet)
      .split('{nome_loja}')
      .join(shop)
      .split('{link_loja}')
      .join(link)
      .split('{link_portal}')
      .join(`${link.replace('/agendar/', '/cliente-pet/')}#token=exclusivo`)
      .trim();
  }, [message, preview, sampleRecipient]);

  const estimatedMinutes = useMemo(() => {
    if (selectedRecipients.length === 0) return 0;
    return Math.max(1, Math.ceil((selectedRecipients.length * intervalSeconds) / 60));
  }, [selectedRecipients.length, intervalSeconds]);

  const insertVariable = (tag: string) => {
    const el = textareaRef.current;
    if (!el) {
      setMessage(curr => `${curr}${curr.endsWith(' ') || !curr ? '' : ' '}${tag}`);
      return;
    }
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const next = message.slice(0, start) + tag + message.slice(end);
    setMessage(next);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    }, 10);
  };

  const toggleRecipient = (id: string) => {
    setConfirmReady(false);
    setExcludedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCancelPending = async () => {
    setCancelling(true);
    try {
      const { data } = await api.post<{ cancelledCount: number }>('/petshop/whatsapp/broadcast/cancel');
      toast.success(`${data.cancelledCount} envio(s) pendente(s) cancelado(s).`);
      await loadPreview();
      onDispatched?.();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao cancelar envios pendentes.');
    } finally {
      setCancelling(false);
    }
  };

  const handleSend = async () => {
    if (!preview?.connected) {
      toast.error('Conecte o WhatsApp da loja primeiro em Central WhatsApp → Conexão.');
      return;
    }
    if (!message.trim()) {
      toast.error('Escreva a mensagem antes de iniciar o disparo.');
      return;
    }
    if (selectedRecipients.length === 0) {
      toast.error('Selecione pelo menos um cliente para receber a mensagem.');
      return;
    }
    if (!confirmReady) {
      setConfirmReady(true);
      return;
    }

    setSending(true);
    try {
      const payload = {
        messageTemplate: message.trim(),
        audience: excludedIds.size > 0 ? 'selected' : audience,
        customerIds: excludedIds.size > 0 ? selectedRecipients.map(r => r.id) : undefined,
        intervalSeconds,
        skipRecentHours: skipRecent ? 24 : 0,
      };
      const { data } = await api.post<{
        enqueuedCount: number;
        estimatedMinutes: number;
        intervalSeconds: number;
      }>('/petshop/whatsapp/broadcast/send', payload);

      toast.success(
        `Disparo iniciado para ${data.enqueuedCount} cliente(s)! Envio gradual (~${data.estimatedMinutes} min) em andamento no plano de fundo.`,
      );
      setConfirmReady(false);
      onDispatched?.();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Não foi possível iniciar o disparo.');
      setConfirmReady(false);
    } finally {
      setSending(false);
    }
  };

  if (!open) return null;

  return (
    <Modal title="Divulgar Agendamento Online no WhatsApp" onClose={onClose} maxWidth="sm:max-w-3xl">
      {loading && !preview ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500">
          <Loader2 size={18} className="animate-spin text-teal-700" />
          Carregando lista de tutores e status do WhatsApp...
        </div>
      ) : (
        <div className="space-y-4">
          {/* Banner de conexão & avisos */}
          {!preview?.connected ? (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-rose-900">
                <AlertTriangle size={18} className="text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">WhatsApp da loja desconectado</p>
                  <p className="text-rose-800 mt-0.5">
                    Conecte seu WhatsApp lendo o QR Code em <strong>WhatsApp → Conexão &amp; QR</strong> antes de disparar para os clientes.
                  </p>
                </div>
              </div>
              <Link
                to="/petshop/whatsapp"
                onClick={onClose}
                className="rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-800"
              >
                Conectar WhatsApp
              </Link>
            </div>
          ) : (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
              <span className="flex items-center gap-2 font-semibold">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                WhatsApp conectado {preview.connectedPhone ? `(${preview.connectedPhone})` : ''} · Pronto para disparo gradual
              </span>
              <button
                type="button"
                onClick={() => void loadPreview()}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-50 cursor-pointer"
              >
                <RefreshCw size={12} /> Atualizar fila
              </button>
            </div>
          )}

          {preview && !preview.portalEnabled && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-center gap-2">
              <AlertTriangle size={16} className="text-amber-700 shrink-0" />
              <span>
                <strong>Aviso:</strong> o Agendamento Online está pausado no momento. Ative-o em{' '}
                <strong>Agendamento Online</strong> antes dos clientes acessarem o link.
              </span>
            </div>
          )}

          {preview && preview.pendingBroadcastJobs > 0 && (
            <div className="rounded-2xl border border-sky-200 bg-sky-50 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-sky-950">
                <Clock3 size={16} className="text-sky-700 shrink-0" />
                <span>
                  Existe uma campanha em andamento com <strong>{preview.pendingBroadcastJobs}</strong> envio(s) pendente(s) na fila.
                </span>
              </div>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void handleCancelPending()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                <PauseCircle size={14} />
                {cancelling ? 'Cancelando...' : 'Cancelar envios pendentes'}
              </button>
            </div>
          )}

          {/* Público + Proteção Anti-bloqueio */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wide text-zinc-500 flex items-center gap-1.5">
                <Users size={14} className="text-teal-700" />
                1. Quem vai receber
              </h3>
              <div className="space-y-1.5">
                {[
                  { id: 'all' as const, label: 'Todos os clientes com WhatsApp', count: preview ? preview.counts.packageCustomersCount + preview.counts.standaloneCustomersCount : 0 },
                  { id: 'with_package' as const, label: 'Somente clientes com pacote ativo', count: preview?.counts.packageCustomersCount ?? 0 },
                  { id: 'without_package' as const, label: 'Somente clientes avulsos (sem pacote)', count: preview?.counts.standaloneCustomersCount ?? 0 },
                ].map(opt => (
                  <label
                    key={opt.id}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs cursor-pointer transition ${
                      audience === opt.id
                        ? 'border-teal-700 bg-teal-50/70 font-bold text-teal-950'
                        : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="broadcastAudience"
                        checked={audience === opt.id}
                        onChange={() => setAudience(opt.id)}
                        className="text-teal-700"
                      />
                      {opt.label}
                    </span>
                    <span className="rounded-md bg-white px-2 py-0.5 text-[11px] font-bold text-zinc-600 border border-zinc-200">
                      {opt.count}
                    </span>
                  </label>
                ))}
              </div>

              <label className="flex items-start gap-2 pt-1 text-xs text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={skipRecent}
                  onChange={e => setSkipRecent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded text-teal-700"
                />
                <span>Não reenviar para quem já recebeu divulgação nas últimas 24h</span>
              </label>

              {preview && (
                <p className="text-[11px] text-zinc-500 leading-relaxed">
                  Elegíveis agora: <strong className="text-teal-800">{selectedRecipients.length}</strong> · Ignorados por opt-out/inválido/duplicado/recente:{' '}
                  <strong>
                    {preview.counts.optedOutCount +
                      preview.counts.invalidPhoneCount +
                      preview.counts.duplicatePhoneCount +
                      preview.counts.recentlySentSkippedCount +
                      preview.counts.pendingSkippedCount}
                  </strong>
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-zinc-200 bg-white p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wide text-zinc-500 flex items-center gap-1.5">
                <ShieldCheck size={14} className="text-teal-700" />
                2. Ritmo Anti-Bloqueio
              </h3>
              <div>
                <label className={labelClass}>Intervalo entre mensagens</label>
                <select
                  value={intervalSeconds}
                  onChange={e => {
                    setIntervalSeconds(Number(e.target.value) || 15);
                    setConfirmReady(false);
                  }}
                  className={inputClass}
                >
                  <option value={12}>12 segundos (~5 clientes/min)</option>
                  <option value={15}>15 segundos (~4 clientes/min · Recomendado)</option>
                  <option value={20}>20 segundos (~3 clientes/min)</option>
                  <option value={30}>30 segundos (~2 clientes/min · Ultra seguro)</option>
                </select>
              </div>
              <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3 text-xs text-teal-950 space-y-1">
                <p className="font-bold">Envio gradual em segundo plano</p>
                <p className="text-[11px] text-teal-800 leading-relaxed">
                  {selectedRecipients.length > 0 ? (
                    <>
                      Os <strong>{selectedRecipients.length}</strong> envios levarão cerca de{' '}
                      <strong>{estimatedMinutes} minuto(s)</strong>, sempre priorizando confirmações de agendamentos e Táxi Dog na fila.
                    </>
                  ) : (
                    'Nenhum destinatário selecionado no filtro atual.'
                  )}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setShowList(v => !v)}
                className="text-xs font-bold text-teal-800 hover:underline cursor-pointer"
              >
                {showList ? 'Ocultar lista de clientes' : `Revisar / desmarcar clientes (${preview?.recipients.length || 0})`}
              </button>
            </div>
          </div>

          {/* Lista expansível para desmarcar específicos */}
          {showList && preview && (
            <div className="rounded-2xl border border-zinc-200 bg-zinc-50/60 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    placeholder="Filtrar tutor, pet ou telefone..."
                    value={recipientSearch}
                    onChange={e => setRecipientSearch(e.target.value)}
                    className="w-full rounded-xl border border-zinc-200 bg-white pl-8 pr-3 py-1.5 text-xs outline-none focus:border-teal-700"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setExcludedIds(new Set());
                      setConfirmReady(false);
                    }}
                    className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    Marcar todos
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExcludedIds(new Set(preview.recipients.map(r => r.id)));
                      setConfirmReady(false);
                    }}
                    className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                  >
                    Limpar seleção
                  </button>
                </div>
              </div>

              <div className="max-h-48 overflow-y-auto divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white">
                {filteredRecipients.length === 0 ? (
                  <p className="p-4 text-center text-xs text-zinc-400">Nenhum cliente encontrado.</p>
                ) : (
                  filteredRecipients.map(r => {
                    const checked = !excludedIds.has(r.id);
                    return (
                      <label
                        key={r.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-zinc-50 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleRecipient(r.id)}
                            className="h-4 w-4 rounded text-teal-700"
                          />
                          <div className="min-w-0">
                            <p className="font-semibold text-zinc-900 truncate">{r.name}</p>
                            <p className="text-[11px] text-zinc-500 truncate">
                              {r.phone} · Pet(s): {r.petNames}
                            </p>
                          </div>
                        </div>
                        {r.hasActivePackage && (
                          <span className="shrink-0 rounded-md bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-800 border border-teal-200">
                            Pacote ativo
                          </span>
                        )}
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Editor de mensagem + Pré-visualização */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label className={labelClass}>3. Mensagem personalizada</label>
              <textarea
                ref={textareaRef}
                rows={7}
                value={message}
                onChange={e => {
                  setMessage(e.target.value);
                  setConfirmReady(false);
                }}
                placeholder="Escreva a mensagem convidando os clientes para o agendamento online..."
                className="w-full rounded-xl border border-zinc-300 bg-white p-3 text-xs leading-relaxed text-zinc-900 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/15 outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {BROADCAST_VARS.map(v => (
                  <button
                    key={v.tag}
                    type="button"
                    onClick={() => insertVariable(v.tag)}
                    title={`Inserir ${v.label}`}
                    className="rounded-lg border border-teal-200 bg-teal-50/70 px-2 py-1 text-[11px] font-semibold text-teal-900 hover:bg-teal-100 cursor-pointer"
                  >
                    + {v.tag}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <label className={`${labelClass} flex items-center gap-1.5`}>
                <MessageCircle size={13} className="text-emerald-700" />
                Pré-visualização ({sampleRecipient ? sampleRecipient.name : 'Exemplo'})
              </label>
              <div className="rounded-2xl border border-emerald-200 bg-[#efeae2] p-3.5 min-h-[175px]">
                <div className="rounded-xl bg-[#d9fdd3] p-3 text-xs text-zinc-900 whitespace-pre-wrap shadow-2xs leading-relaxed">
                  {renderedSample || 'Digite a mensagem ao lado para visualizar aqui...'}
                </div>
              </div>
            </div>
          </div>

          {confirmReady && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 flex items-center justify-between gap-2">
              <span>
                Confirma iniciar o disparo gradual no WhatsApp para <strong>{selectedRecipients.length} cliente(s)</strong> (~{estimatedMinutes} min)?
              </span>
              <button
                type="button"
                onClick={() => setConfirmReady(false)}
                className="text-xs font-bold text-amber-900 underline cursor-pointer shrink-0"
              >
                Revisar
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-zinc-200">
            <button type="button" onClick={onClose} className={secondaryButton} disabled={sending}>
              Fechar
            </button>
            <button
              type="button"
              disabled={sending || !preview?.connected || selectedRecipients.length === 0 || !message.trim()}
              onClick={() => void handleSend()}
              className={`${primaryButton} flex items-center gap-2`}
            >
              {sending ? (
                <>
                  <Loader2 size={15} className="animate-spin" /> Enfileirando...
                </>
              ) : confirmReady ? (
                <>
                  <Check size={15} /> Confirmar e Disparar Agora ({selectedRecipients.length})
                </>
              ) : (
                <>
                  <Megaphone size={15} /> Disparar para {selectedRecipients.length} cliente(s)
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

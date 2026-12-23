import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  MessageSquare,
  Power,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Wifi,
  WifiOff,
  Wrench,
} from 'lucide-react';

const api = axios.create({ baseURL: '/api' });

interface WhatsappMcpPanelProps {
  pin: string;
  tenant: any;
  onBack: () => void;
  onOpenModules: () => void;
}

function normalizeQrSrc(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:image/')) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

export function WhatsappMcpPanel({ pin, tenant, onBack, onOpenModules }: WhatsappMcpPanelProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [serverStatus, setServerStatus] = useState<any>(null);
  const [config, setConfig] = useState<any>(null);

  // Form states
  const [instanceName, setInstanceName] = useState('');
  const [ownerPhonesText, setOwnerPhonesText] = useState('');
  const [allowCustomerCatalog, setAllowCustomerCatalog] = useState(false);
  const [allowOwnerWriteTools, setAllowOwnerWriteTools] = useState(false);
  const [allowPortalWrites, setAllowPortalWrites] = useState(false);
  const [allowCommissionWrites, setAllowCommissionWrites] = useState(false);
  const [storePromptContext, setStorePromptContext] = useState('');
  const [active, setActive] = useState(true);

  // Evolution connection states
  const [evoLoading, setEvoLoading] = useState(false);
  const [evoState, setEvoState] = useState<{ state: string; connected: boolean } | null>(null);
  const [qrImage, setQrImage] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [testPhone, setTestPhone] = useState('');
  const [sendingTestMsg, setSendingTestMsg] = useState(false);

  // AI simulator states
  const [simQuestion, setSimQuestion] = useState('Puxe a agenda de hoje mostrando quem é pacote e quem é avulso');
  const [simScope, setSimScope] = useState<'owner' | 'public_catalog'>('owner');
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] = useState<{ answer: string; toolsUsed: string[]; scope: string } | null>(null);

  // MCP Token states
  const [generatingToken, setGeneratingToken] = useState(false);
  const [revealedToken, setRevealedToken] = useState<{ token: string; mcpEndpoint: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setRevealedToken(null);
    setCopiedKey(null);
    setLoading(true);
    try {
      const headers = { 'x-setup-pin': pin };
      const [statusRes, cfgRes] = await Promise.all([
        api.get('/tenants/setup/whatsapp-ai/status', { headers }),
        api.get(`/tenants/setup/whatsapp-ai/${tenant.id}`, { headers }),
      ]);
      setServerStatus(statusRes.data);
      setConfig(cfgRes.data);

      setInstanceName(cfgRes.data.instanceName || '');
      const phones: string[] = Array.isArray(cfgRes.data.ownerPhones) ? cfgRes.data.ownerPhones : [];
      setOwnerPhonesText(phones.join('\n'));
      setAllowCustomerCatalog(Boolean(cfgRes.data.allowCustomerCatalog));
      setAllowOwnerWriteTools(cfgRes.data.allowOwnerWriteTools === true);
      setAllowPortalWrites(cfgRes.data.allowPortalWrites === true);
      setAllowCommissionWrites(cfgRes.data.allowCommissionWrites === true);
      setStorePromptContext(cfgRes.data.storePromptContext || '');
      setActive(cfgRes.data.integrationStatus !== 'paused');
      if (phones[0]) setTestPhone(phones[0]);

      if (statusRes.data?.evolutionConfigured) {
        try {
          const st = await api.get(`/tenants/setup/whatsapp-ai/${tenant.id}/evolution/status`, { headers });
          setEvoState(st.data);
        } catch {
          setEvoState(null);
        }
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao carregar configuração de WhatsApp IA & MCP.');
    } finally {
      setLoading(false);
    }
  }, [pin, tenant.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const headers = { 'x-setup-pin': pin };
      const res = await api.put(
        `/tenants/setup/whatsapp-ai/${tenant.id}`,
        {
          instanceName,
          ownerPhones: ownerPhonesText,
          allowCustomerCatalog,
          allowOwnerWriteTools, allowPortalWrites, allowCommissionWrites,
          storePromptContext,
          active,
        },
        { headers },
      );
      setInstanceName(res.data.instanceName);
      setOwnerPhonesText((res.data.ownerPhones || []).join('\n'));
      if (res.data.ownerPhones?.[0] && !testPhone) {
        setTestPhone(res.data.ownerPhones[0]);
      }
      toast.success('Configurações de WhatsApp IA & MCP (Muse) salvas!');
      await loadData();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao salvar configuração.');
    } finally {
      setSaving(false);
    }
  };

  const handleConnectEvolution = async () => {
    setEvoLoading(true);
    setQrImage(null);
    setPairingCode(null);
    try {
      const headers = { 'x-setup-pin': pin };
      await api.put(
        `/tenants/setup/whatsapp-ai/${tenant.id}`,
        { instanceName, ownerPhones: ownerPhonesText, allowCustomerCatalog, allowOwnerWriteTools, allowPortalWrites, allowCommissionWrites, storePromptContext, active },
        { headers },
      );
      const res = await api.post(`/tenants/setup/whatsapp-ai/${tenant.id}/evolution/connect`, { instanceName }, { headers });
      setEvoState({ state: res.data.state, connected: Boolean(res.data.connected) });
      setQrImage(normalizeQrSrc(res.data.qrcodeBase64));
      setPairingCode(res.data.pairingCode || null);

      if (res.data.connected) {
        toast.success('WhatsApp já está conectado!');
      } else if (res.data.qrcodeBase64) {
        toast.info('Escaneie o QR Code com o WhatsApp da loja.');
      } else {
        toast.info(`Status da instância: ${res.data.state}`);
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao conectar na Evolution API.');
    } finally {
      setEvoLoading(false);
    }
  };

  const handleCheckEvolutionStatus = async () => {
    setEvoLoading(true);
    try {
      const headers = { 'x-setup-pin': pin };
      const res = await api.get(`/tenants/setup/whatsapp-ai/${tenant.id}/evolution/status`, { headers });
      setEvoState(res.data);
      if (res.data.connected) {
        setQrImage(null);
        setPairingCode(null);
        toast.success('WhatsApp conectado!');
      } else {
        toast.info(`Status atual: ${res.data.state}`);
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao verificar status.');
    } finally {
      setEvoLoading(false);
    }
  };

  const handleDisconnectEvolution = async () => {
    if (!window.confirm('Deseja desconectar o WhatsApp desta loja?')) return;
    setEvoLoading(true);
    try {
      const headers = { 'x-setup-pin': pin };
      await api.post(`/tenants/setup/whatsapp-ai/${tenant.id}/evolution/disconnect`, {}, { headers });
      setEvoState({ state: 'close', connected: false });
      setQrImage(null);
      setPairingCode(null);
      toast.success('WhatsApp desconectado.');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao desconectar.');
    } finally {
      setEvoLoading(false);
    }
  };

  const handleSendTestMessage = async () => {
    setSendingTestMsg(true);
    try {
      const headers = { 'x-setup-pin': pin };
      const res = await api.post(
        `/tenants/setup/whatsapp-ai/${tenant.id}/evolution/test-message`,
        { phone: testPhone },
        { headers },
      );
      toast.success(`Mensagem de teste enviada para ${res.data.to}!`);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao enviar mensagem de teste.');
    } finally {
      setSendingTestMsg(false);
    }
  };

  const handleTestQuery = async () => {
    if (!simQuestion.trim()) {
      toast.error('Digite uma pergunta para testar.');
      return;
    }
    setSimLoading(true);
    setSimResult(null);
    try {
      const headers = { 'x-setup-pin': pin };
      const res = await api.post(
        `/tenants/setup/whatsapp-ai/${tenant.id}/test-query`,
        { question: simQuestion, scope: simScope },
        { headers },
      );
      setSimResult(res.data);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao consultar IA.');
    } finally {
      setSimLoading(false);
    }
  };

  const handleGenerateToken = async () => {
    if (config?.hasMcpToken && !window.confirm('Gerar um novo token invalidará o token MCP anterior desta loja. Continuar?')) {
      return;
    }
    setGeneratingToken(true);
    try {
      const headers = { 'x-setup-pin': pin };
      const res = await api.post(`/tenants/setup/whatsapp-ai/${tenant.id}/mcp-token`, {}, { headers });
      await loadData();
      setRevealedToken({ token: res.data.token, mcpEndpoint: res.data.mcpEndpoint });
      toast.success('Token MCP gerado! Copie e guarde em local seguro (ele não será exibido novamente).');
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Erro ao gerar token MCP.');
    } finally {
      setGeneratingToken(false);
    }
  };

  const revokeToken = async () => {
    if (!window.confirm('Revogar o acesso do Muse a esta empresa imediatamente?')) return;
    setGeneratingToken(true);
    setRevealedToken(null);
    try {
      await api.post(`/tenants/setup/whatsapp-ai/${tenant.id}/mcp-token/revoke`, {}, { headers: { 'x-setup-pin': pin } });
      toast.success('Acesso revogado.');
      await loadData();
    } catch {
      toast.error('Não foi possível confirmar a revogação. Atualize o painel.');
    } finally {
      setGeneratingToken(false);
    }
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setCopiedKey(null);
      toast.error('Cópia bloqueada pelo navegador. Selecione e copie manualmente.');
      return;
    }
    setCopiedKey(key);
    toast.success('Copiado!');
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const resolvedMcpEndpoint =
    revealedToken?.mcpEndpoint && !revealedToken.mcpEndpoint.startsWith('/')
      ? revealedToken.mcpEndpoint
      : typeof window !== 'undefined'
        ? `${window.location.origin}/api/mcp`
        : '/api/mcp';

  if (loading) {
    return (
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-8 flex items-center justify-center text-zinc-400">
        <Loader2 className="animate-spin mr-2" size={20} /> Carregando assistente WhatsApp IA &amp; MCP (Muse)...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-4">
          <button onClick={onBack} className="p-2 bg-zinc-900 hover:bg-zinc-800 rounded-lg text-zinc-400 transition-colors">
            <ArrowRight className="rotate-180" size={20} />
          </button>
          <div className="w-12 h-12 bg-emerald-600 rounded-xl flex items-center justify-center text-white shadow-lg">
            <Bot size={26} />
          </div>
          <div>
            <h3 className="font-bold text-white text-lg">WhatsApp IA &amp; Servidor MCP (Muse · Pract Pet)</h3>
            <p className="text-xs text-zinc-400">
              Conexão exclusiva para o dono gerenciar agenda, pacotes, histórico, comissões, férias e vendas via MCP ou WhatsApp.
            </p>
          </div>
        </div>
        <button
          onClick={loadData}
          className="px-3 py-2 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded-xl text-xs font-semibold text-zinc-300 flex items-center gap-1.5"
        >
          <RefreshCw size={14} /> Atualizar
        </button>
      </div>

      {/* Aviso se módulo da loja estiver desligado */}
      {config && !config.moduleEnabled && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3 text-amber-200 text-sm">
            <AlertTriangle className="text-amber-400 shrink-0" size={20} />
            <div>
              <p className="font-bold">Módulo "WhatsApp IA &amp; MCP (Muse)" está desativado para esta empresa</p>
              <p className="text-xs text-amber-200/80">
                Você já pode configurar e testar por aqui, mas o WhatsApp ao vivo e o endpoint MCP só respondem após ativar na aba Módulos e salvar a empresa.
              </p>
            </div>
          </div>
          <button
            onClick={onOpenModules}
            className="px-3 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs rounded-xl shrink-0"
          >
            Ir para Módulos
          </button>
        </div>
      )}

      {/* Checklist de Servidor (.env) */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5">
        <p className="text-xs font-bold uppercase tracking-wider text-zinc-400 mb-3">Status da Infraestrutura do Servidor (.env)</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className={`p-3 rounded-xl border flex items-center gap-2.5 ${serverStatus?.geminiConfigured ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' : 'bg-rose-500/10 border-rose-500/30 text-rose-300'}`}>
            <Sparkles size={16} />
            <div>
              <p className="font-bold">IA Gemini ({serverStatus?.geminiModel || 'gemini-2.5-flash'})</p>
              <p className="opacity-80">{serverStatus?.geminiConfigured ? 'Chave configurada' : 'Defina GEMINI_API_KEY no .env'}</p>
            </div>
          </div>
          <div className={`p-3 rounded-xl border flex items-center gap-2.5 ${serverStatus?.evolutionConfigured ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' : 'bg-amber-500/10 border-amber-500/30 text-amber-300'}`}>
            <MessageSquare size={16} />
            <div>
              <p className="font-bold">Evolution API</p>
              <p className="opacity-80">{serverStatus?.evolutionConfigured ? 'Conectada no servidor' : 'Defina EVOLUTION_API_URL e KEY'}</p>
            </div>
          </div>
          <div className={`p-3 rounded-xl border flex items-center gap-2.5 ${serverStatus?.webhookSecretConfigured ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' : 'bg-amber-500/10 border-amber-500/30 text-amber-300'}`}>
            <ShieldCheck size={16} />
            <div>
              <p className="font-bold">Segredo Webhook</p>
              <p className="opacity-80">{serverStatus?.webhookSecretConfigured ? 'Protegido' : 'Defina EVOLUTION_WEBHOOK_SECRET'}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Configuração de Permissões & Instância */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-4">
        <h4 className="font-bold text-white text-sm flex items-center gap-2">
          <ShieldCheck className="text-emerald-400" size={18} /> Permissões do Muse e números autorizados
        </h4>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-zinc-400 uppercase tracking-wider mb-1 block">Nome da Instância Evolution</label>
            <input
              type="text"
              value={instanceName}
              onChange={e => setInstanceName(e.target.value)}
              placeholder={`practpet_${tenant.databaseName}`}
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-xl text-white text-sm font-mono focus:border-emerald-500 outline-none"
            />
          </div>

          <div className="flex items-center justify-between p-3 bg-zinc-900 border border-zinc-800 rounded-xl">
            <div>
              <p className="text-sm font-semibold text-white">Integração Ativa</p>
              <p className="text-xs text-zinc-500">Pausa ou ativa esta loja no WhatsApp IA e MCP.</p>
            </div>
            <input
              type="checkbox"
              checked={active}
              onChange={e => setActive(e.target.checked)}
              className="h-5 w-5 accent-emerald-500"
            />
          </div>
        </div>

        <div className="flex items-center justify-between p-3.5 bg-emerald-500/10 border border-emerald-500/30 rounded-xl gap-4">
          <div>
            <p className="text-sm font-bold text-emerald-200 flex items-center gap-1.5">
              <Wrench size={15} className="text-emerald-400" /> Alterar agenda pelo Muse
            </p>
            <p className="text-xs text-emerald-100/75 mt-0.5">
              Criar, editar e cancelar agendamentos. Cada alteração exige confirmação.
            </p>
          </div>
          <input
            type="checkbox"
            checked={allowOwnerWriteTools}
            onChange={e => setAllowOwnerWriteTools(e.target.checked)}
            className="h-5 w-5 accent-emerald-500 shrink-0"
          />
        </div>

        <label className="flex items-center justify-between gap-3 text-sm text-zinc-200">
          Alterar horários e bloqueios do portal pelo Muse
          <input className="h-5 w-5 shrink-0 accent-emerald-500" type="checkbox" checked={allowPortalWrites} onChange={e => setAllowPortalWrites(e.target.checked)} />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm text-amber-200">
          Alterar regras, recalcular, aprovar, estornar e registrar pagamentos de comissões pelo Muse
          <input className="h-5 w-5 shrink-0 accent-amber-500" type="checkbox" checked={allowCommissionWrites} onChange={e => setAllowCommissionWrites(e.target.checked)} />
        </label>

        <div>
          <label className="text-xs text-zinc-400 uppercase tracking-wider mb-1 block">
            Telefones dos Donos / Gerentes Autorizados (um por linha ou separados por vírgula)
          </label>
          <textarea
            rows={3}
            value={ownerPhonesText}
            onChange={e => setOwnerPhonesText(e.target.value)}
            placeholder={'5514999999999\n14988887777'}
            className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-xl text-white text-sm font-mono focus:border-emerald-500 outline-none"
          />
          <p className="text-[11px] text-zinc-500 mt-1">
            Somente estes números podem operar o assistente gerencial pelo WhatsApp. Grupos do WhatsApp são sempre ignorados.
          </p>
        </div>

        <div className="flex items-center justify-between p-3 bg-zinc-900 border border-zinc-800 rounded-xl gap-4">
          <div>
            <p className="text-sm font-semibold text-white">Responder Clientes Finais (Somente Catálogo &amp; Serviços)</p>
            <p className="text-xs text-zinc-500">
              Se ativado, outros números podem consultar apenas catálogo público de produtos e serviços. Histórico, agenda e comissões seguem bloqueados.
            </p>
          </div>
          <input
            type="checkbox"
            checked={allowCustomerCatalog}
            onChange={e => setAllowCustomerCatalog(e.target.checked)}
            className="h-5 w-5 accent-emerald-500 shrink-0"
          />
        </div>

        <div>
          <label className="text-xs text-zinc-400 uppercase tracking-wider mb-1 block">
            Instruções Extras da Loja (opcional)
          </label>
          <input
            type="text"
            value={storePromptContext}
            onChange={e => setStorePromptContext(e.target.value)}
            placeholder="Ex: Aberto seg a sáb das 08h às 18h. Férias de 01 a 09/01."
            className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-xl text-white text-sm focus:border-emerald-500 outline-none"
          />
        </div>

        <button
          onClick={handleSave}
          disabled={saving}
          className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold py-3 rounded-xl transition flex items-center justify-center gap-2"
        >
          {saving ? <Loader2 className="animate-spin" size={18} /> : <CheckCircle2 size={18} />}
          {saving ? 'Salvando...' : 'Salvar Configurações WhatsApp IA & MCP'}
        </button>
      </div>

      {/* Token MCP Externo (Muse, Claude, Cursor) */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h4 className="font-bold text-white text-sm flex items-center gap-2">
              <KeyRound className="text-blue-400" size={18} /> Credencial do Muse • validade de 90 dias
            </h4>
            <p className="text-xs text-zinc-500 mt-0.5">
              Acesso exclusivo desta empresa ({Array.isArray(config?.toolsAvailable) ? config.toolsAvailable.length : 0} ferramentas ativas para o dono).
              {config?.hasMcpToken && config?.mcpTokenPrefix ? ` Token atual: ${config.mcpTokenPrefix}` : config?.mcpTokenRevokedAt ? ' Acesso revogado.' : ' Sem credencial.'}
            </p>
          </div>
          {config?.hasMcpToken && <>
            <span className="text-xs text-zinc-300">
              {Date.parse(config.mcpTokenExpiresAt) > Date.now() ? 'Válido até ' + new Date(config.mcpTokenExpiresAt).toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo'}) + ' (Brasília)' : 'Acesso expirado. Renove para reconectar.'}
            </span>
            <button type="button" onClick={revokeToken} disabled={generatingToken}
              className="text-xs text-red-300 border border-red-400/40 rounded-xl px-4 py-2">Revogar acesso</button>
          </>}
          <button
            onClick={handleGenerateToken}
            disabled={generatingToken}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl flex items-center gap-2"
          >
            {generatingToken ? <Loader2 className="animate-spin" size={14} /> : <KeyRound size={14} />}
            {config?.hasMcpToken ? 'Rotacionar Token MCP' : 'Gerar Token MCP'}
          </button>
        </div>

        <p className="text-xs text-zinc-400">
          URL do Endpoint: <code className="text-zinc-200 break-all">{resolvedMcpEndpoint}</code> (header <code>Authorization: Bearer &lt;token&gt;</code>)
        </p>

        {revealedToken && (
          <div className="bg-blue-500/10 border border-blue-500/30 rounded-xl p-4 space-y-2 text-xs">
            <p className="text-blue-200 font-bold">Copie agora! Por segurança, o token completo não é exibido novamente.</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 p-2 bg-zinc-950 rounded-lg text-blue-300 font-mono break-all">{revealedToken.token}</code>
              <button
                onClick={() => copyValue('token', revealedToken.token)}
                className="p-2 bg-zinc-900 hover:bg-zinc-800 rounded-lg text-zinc-200"
              >
                {copiedKey === 'token' ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
          </div>
        )}

        {Array.isArray(config?.toolsAvailable) && config.toolsAvailable.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {config.toolsAvailable.map((tool: any) => (
              <span
                key={tool.name}
                title={tool.description}
                className={`px-2 py-0.5 rounded-md text-[10px] font-mono border ${
                  tool.isWrite
                    ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                    : 'bg-zinc-900 text-zinc-300 border-zinc-800'
                }`}
              >
                {tool.name}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Conexão Evolution API + QR Code */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h4 className="font-bold text-white text-sm flex items-center gap-2">
            <QrCode className="text-emerald-400" size={18} /> Conexão WhatsApp IA (Evolution API)
          </h4>
          {evoState && (
            <span className={`px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 border ${evoState.connected ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-zinc-900 text-zinc-400 border-zinc-700'}`}>
              {evoState.connected ? <Wifi size={14} /> : <WifiOff size={14} />}
              {evoState.connected ? 'Conectado' : `Status: ${evoState.state}`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleConnectEvolution}
            disabled={evoLoading || !serverStatus?.evolutionConfigured}
            className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl flex items-center gap-2"
          >
            {evoLoading ? <Loader2 className="animate-spin" size={14} /> : <QrCode size={14} />}
            Conectar / Gerar QR Code
          </button>
          <button
            onClick={handleCheckEvolutionStatus}
            disabled={evoLoading || !serverStatus?.evolutionConfigured}
            className="px-4 py-2.5 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 border border-zinc-700 text-zinc-200 font-semibold text-xs rounded-xl flex items-center gap-2"
          >
            <RefreshCw size={14} /> Verificar Status
          </button>
          {evoState?.connected && (
            <button
              onClick={handleDisconnectEvolution}
              disabled={evoLoading}
              className="px-4 py-2.5 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 font-semibold text-xs rounded-xl flex items-center gap-2"
            >
              <Power size={14} /> Desconectar
            </button>
          )}
        </div>

        {qrImage && (
          <div className="p-4 bg-white rounded-2xl w-fit mx-auto text-center space-y-2">
            <img src={qrImage} alt="QR Code WhatsApp" className="w-56 h-56 mx-auto object-contain" />
            <p className="text-xs font-semibold text-zinc-800">Escaneie com o WhatsApp da loja</p>
            {pairingCode && <p className="text-xs font-mono text-zinc-600">Código: {pairingCode}</p>}
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-zinc-800">
          <input
            type="text"
            value={testPhone}
            onChange={e => setTestPhone(e.target.value)}
            placeholder="Telefone para teste (ex: 5514999999999)"
            className="flex-1 p-2.5 bg-zinc-900 border border-zinc-800 rounded-xl text-white text-xs font-mono outline-none focus:border-emerald-500"
          />
          <button
            onClick={handleSendTestMessage}
            disabled={sendingTestMsg || !serverStatus?.evolutionConfigured}
            className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-white font-semibold text-xs rounded-xl flex items-center justify-center gap-2"
          >
            {sendingTestMsg ? <Loader2 className="animate-spin" size={14} /> : <Send size={14} />}
            Enviar Teste WhatsApp
          </button>
        </div>
      </div>

      {/* Simulador IA & MCP ao vivo */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h4 className="font-bold text-white text-sm flex items-center gap-2">
            <Sparkles className="text-violet-400" size={18} /> Simular consulta • somente leitura
          </h4>
          <select
            style={{maxWidth:"100%", minWidth:0}}
            value={simScope}
            onChange={e => setSimScope(e.target.value as 'owner' | 'public_catalog')}
            className="bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-1.5 text-xs text-zinc-200 outline-none"
          >
            <option value="owner">Visão do Dono (Agenda, Pacotes, Histórico &amp; Comissões)</option>
            <option value="public_catalog">Visão Cliente Final (Catálogo Público)</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-2">
          {[
            'Puxe a agenda de hoje mostrando quem é pacote e quem é avulso',
            'Quais agendamentos estão aguardando confirmação?',
            'Resumo de comissões deste mês por colaborador',
            'Quanto faturei hoje e como está o caixa?',
          ].map(preset => (
            <button
              key={preset}
              type="button"
              onClick={() => setSimQuestion(preset)}
              className="text-[11px] px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300"
            >
              {preset}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={simQuestion}
            onChange={e => setSimQuestion(e.target.value)}
            placeholder="Digite uma pergunta para consultar/organizar os dados reais desta loja..."
            className="flex-1 p-3 bg-zinc-900 border border-zinc-800 rounded-xl text-white text-sm outline-none focus:border-violet-500"
          />
          <button
            onClick={handleTestQuery}
            disabled={simLoading || !serverStatus?.geminiConfigured}
            className="px-5 py-3 bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white font-bold text-xs rounded-xl flex items-center gap-2"
          >
            {simLoading ? <Loader2 className="animate-spin" size={16} /> : <Send size={16} />}
            Consultar
          </button>
        </div>

        {simResult && (
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>Escopo: <strong className="text-zinc-200">{simResult.scope}</strong></span>
              <span>
                Tools MCP usadas:{' '}
                <strong className="text-violet-300">
                  {simResult.toolsUsed.length > 0 ? [...new Set(simResult.toolsUsed)].join(', ') : 'nenhuma'}
                </strong>
              </span>
            </div>
            <pre className="whitespace-pre-wrap font-sans text-sm text-zinc-100 leading-relaxed">{simResult.answer}</pre>
          </div>
        )}
      </div>
    </div>
  );
}

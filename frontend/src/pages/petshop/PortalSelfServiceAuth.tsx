import { FormEvent, useEffect, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  CalendarOff,
  CheckCircle2,
  Loader2,
  PawPrint,
  Phone,
  Scissors,
  ShieldCheck,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import { api } from '@/lib/api';
import { getFullUrl } from '@/lib/getFullUrl';
import { inputClass, labelClass, primaryButton, secondaryButton } from './ui';
import { stripServiceInternalTags } from './types';

interface Props {
  shopId: string;
  onAuthenticated: (token: string) => void;
}

export function PortalSelfServiceAuth({ shopId, onAuthenticated }: Props) {
  const [info, setInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [mode, setMode] = useState<'returning' | 'new'>('returning');

  // Fluxo "Já sou cliente"
  const [phone, setPhone] = useState('');
  const [petName, setPetName] = useState('');
  const [verifyStep, setVerifyStep] = useState<'phone' | 'verify_pet' | 'not_found'>('phone');
  const [verifyPrompt, setVerifyPrompt] = useState('');
  const [identifying, setIdentifying] = useState(false);

  // Fluxo "Primeiro agendamento"
  const [regName, setRegName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regAddress, setRegAddress] = useState('');
  const [regReference, setRegReference] = useState('');
  const [petRegName, setPetRegName] = useState('');
  const [petSpecies, setPetSpecies] = useState('dog');
  const [petBreed, setPetBreed] = useState('');
  const [petSize, setPetSize] = useState('small');
  const [petCoat, setPetCoat] = useState('short');
  const [registering, setRegistering] = useState(false);

  const [formError, setFormError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .get(`/petshop/public/${shopId}/booking-info`, { skipAuthRedirect: true } as any)
      .then(res => {
        if (cancelled) return;
        setInfo(res.data);
        setLoadError('');
      })
      .catch(err => {
        if (cancelled) return;
        setLoadError(err.response?.data?.message || 'Portal de agendamento não encontrado ou indisponível.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [shopId]);

  const handleIdentifySubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');
    setIdentifying(true);
    try {
      const payload = verifyStep === 'verify_pet' ? { phone, petName } : { phone };
      const { data } = await api.post(`/petshop/public/${shopId}/identify`, payload, {
        skipAuthRedirect: true,
      } as any);

      if (data.status === 'authenticated' && data.token) {
        onAuthenticated(data.token);
        return;
      }
      if (data.status === 'verify_pet') {
        setVerifyStep('verify_pet');
        setVerifyPrompt(data.message || 'Digite o nome de um dos seus pets para confirmar.');
        return;
      }
      if (data.status === 'not_found') {
        setVerifyStep('not_found');
        setVerifyPrompt(data.message || 'Cadastro não encontrado.');
      }
    } catch (err: any) {
      setFormError(err.response?.data?.message || 'Não foi possível validar seus dados.');
    } finally {
      setIdentifying(false);
    }
  };

  const handleRegisterSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');
    setRegistering(true);
    try {
      const { data } = await api.post(
        `/petshop/public/${shopId}/register`,
        {
          name: regName.trim(),
          phone: regPhone.trim(),
          address: regAddress.trim() || undefined,
          reference: regReference.trim() || undefined,
          pet: {
            name: petRegName.trim(),
            species: petSpecies,
            breed: petBreed.trim() || undefined,
            size: petSize,
            coatType: petCoat,
          },
        },
        { skipAuthRedirect: true } as any,
      );
      if (data?.token) {
        onAuthenticated(data.token);
      }
    } catch (err: any) {
      setFormError(err.response?.data?.message || 'Não foi possível concluir seu cadastro.');
    } finally {
      setRegistering(false);
    }
  };

  if (loading) {
    return (
      <div className="petcare-shell grid min-h-screen place-items-center" role="status">
        <div className="flex items-center gap-3 text-sm font-medium text-zinc-600">
          <Loader2 size={18} className="animate-spin text-teal-700" />
          Carregando agendamento online...
        </div>
      </div>
    );
  }

  if (loadError || !info) {
    return (
      <div className="petcare-shell grid min-h-screen place-items-center p-6 text-center">
        <div className="pc-panel max-w-md p-7">
          <PawPrint aria-hidden="true" className="mx-auto mb-4 text-zinc-400" size={38} />
          <h1 className="text-xl font-bold text-zinc-900">Link indisponível</h1>
          <p className="mt-2 text-sm text-zinc-600">{loadError || 'Este portal não está disponível no momento.'}</p>
        </div>
      </div>
    );
  }

  const bookingConfig = info.bookingConfig || {};
  const blockedDates: any[] = Array.isArray(bookingConfig.blockedDates) ? bookingConfig.blockedDates : [];
  const allowNew = bookingConfig.allowNewCustomers !== false;

  return (
    <div className="petcare-shell min-h-screen pb-12">
      <header className="border-b border-zinc-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            {info.shop?.logoUrl ? (
              <img
                src={getFullUrl(info.shop.logoUrl)}
                alt={info.shop.name}
                className="h-11 w-11 rounded-xl border border-zinc-200 object-contain"
              />
            ) : (
              <div className="grid h-11 w-11 place-items-center rounded-xl bg-teal-800 text-white">
                <PawPrint size={22} />
              </div>
            )}
            <div>
              <h1 className="text-base font-bold text-zinc-900">{info.shop?.name}</h1>
              <p className="flex items-center gap-1.5 text-xs font-medium text-teal-700">
                <CalendarDays size={13} /> Agendamento Online 24h
              </p>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pt-6 sm:px-6 space-y-5">
        {!bookingConfig.enabled ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center space-y-2 shadow-xs">
            <CalendarOff size={32} className="mx-auto text-amber-700" />
            <h2 className="text-lg font-bold text-amber-950">Agendamento Online Pausado</h2>
            <p className="text-sm text-amber-900">
              {bookingConfig.closedNotice ||
                'No momento estamos ajustando a agenda. Entre em contato pelo WhatsApp do pet shop.'}
            </p>
          </div>
        ) : (
          <>
            {bookingConfig.welcomeMessage && (
              <div className="rounded-2xl border border-teal-200 bg-teal-50/80 p-4 text-sm text-teal-950 flex items-start gap-2.5 shadow-2xs">
                <Sparkles size={18} className="text-teal-700 shrink-0 mt-0.5" />
                <p>{bookingConfig.welcomeMessage}</p>
              </div>
            )}

            {blockedDates.length > 0 && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-3.5 text-xs text-amber-900 flex items-start gap-2">
                <CalendarOff size={16} className="text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">Datas sem atendimento:</span>{' '}
                  {blockedDates
                    .map(
                      b =>
                        `${b.startDate.split('-').reverse().join('/')}${
                          b.endDate && b.endDate !== b.startDate ? ` a ${b.endDate.split('-').reverse().join('/')}` : ''
                        }${b.reason ? ` (${b.reason})` : ''}`,
                    )
                    .join(' · ')}
                  . Os demais dias estão abertos normalmente!
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-zinc-200 bg-white p-5 sm:p-6 shadow-xs space-y-5">
              {/* Abas: Já sou cliente | Primeiro agendamento */}
              {allowNew && (
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-zinc-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('returning');
                      setFormError('');
                    }}
                    className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 px-3 text-xs font-bold transition cursor-pointer ${
                      mode === 'returning' ? 'bg-teal-800 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
                    }`}
                  >
                    <Phone size={14} /> Já sou cliente
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('new');
                      setFormError('');
                      if (phone && !regPhone) setRegPhone(phone);
                    }}
                    className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 px-3 text-xs font-bold transition cursor-pointer ${
                      mode === 'new' ? 'bg-teal-800 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
                    }`}
                  >
                    <UserPlus size={14} /> Primeiro agendamento
                  </button>
                </div>
              )}

              {mode === 'returning' ? (
                <form onSubmit={handleIdentifySubmit} className="space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-zinc-900">Acesse seus pets e horários</h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Informe seu WhatsApp cadastrado para agendar, consultar pacotes ou acompanhar o banho em tempo real.
                    </p>
                  </div>

                  <div>
                    <label className={labelClass}>WhatsApp com DDD *</label>
                    <input
                      type="tel"
                      required
                      disabled={verifyStep === 'verify_pet'}
                      placeholder="(14) 99999-9999"
                      value={phone}
                      onChange={e => setPhone(e.target.value)}
                      className={inputClass}
                    />
                  </div>

                  {verifyStep === 'verify_pet' && (
                    <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-3.5 space-y-2.5">
                      <p className="text-xs font-semibold text-teal-900 flex items-center gap-1.5">
                        <ShieldCheck size={15} className="text-teal-700 shrink-0" />
                        {verifyPrompt}
                      </p>
                      <input
                        type="text"
                        required
                        autoFocus
                        placeholder="Digite o nome de um pet seu (ex: Thor)"
                        value={petName}
                        onChange={e => setPetName(e.target.value)}
                        className={inputClass}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setVerifyStep('phone');
                          setPetName('');
                          setFormError('');
                        }}
                        className="text-[11px] font-semibold text-teal-800 hover:underline cursor-pointer"
                      >
                        Trocar telefone
                      </button>
                    </div>
                  )}

                  {verifyStep === 'not_found' && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2">
                      <p className="font-medium">{verifyPrompt}</p>
                      <div className="flex flex-wrap gap-2">
                        {allowNew && (
                          <button
                            type="button"
                            onClick={() => {
                              setRegPhone(phone);
                              setMode('new');
                              setVerifyStep('phone');
                              setFormError('');
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-teal-800 cursor-pointer"
                          >
                            <UserPlus size={14} /> Fazer cadastro rápido agora
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setVerifyStep('phone');
                            setFormError('');
                          }}
                          className={secondaryButton}
                        >
                          Tentar outro número
                        </button>
                      </div>
                    </div>
                  )}

                  {formError && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800 flex items-center gap-2">
                      <AlertCircle size={15} className="shrink-0" />
                      {formError}
                    </div>
                  )}

                  {verifyStep !== 'not_found' && (
                    <button type="submit" disabled={identifying} className={`${primaryButton} w-full py-3 text-sm`}>
                      {identifying ? (
                        <span className="inline-flex items-center gap-2">
                          <Loader2 size={15} className="animate-spin" /> Verificando...
                        </span>
                      ) : verifyStep === 'verify_pet' ? (
                        'Confirmar e Entrar'
                      ) : (
                        'Continuar'
                      )}
                    </button>
                  )}
                </form>
              ) : (
                <form onSubmit={handleRegisterSubmit} className="space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-zinc-900">Cadastro Rápido (Novo Cliente)</h2>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Preencha seus dados e os do seu pet em menos de 1 minuto para escolher seu horário.
                    </p>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass}>Seu nome completo *</label>
                      <input
                        type="text"
                        required
                        placeholder="Ex: Maria Silva"
                        value={regName}
                        onChange={e => setRegName(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className={labelClass}>WhatsApp com DDD *</label>
                      <input
                        type="tel"
                        required
                        placeholder="(14) 99999-9999"
                        value={regPhone}
                        onChange={e => setRegPhone(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className={labelClass}>Endereço (para Táxi Dog, se precisar)</label>
                      <input
                        type="text"
                        placeholder="Rua, número e bairro"
                        value={regAddress}
                        onChange={e => setRegAddress(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className={labelClass}>Ponto de referência</label>
                      <input
                        type="text"
                        placeholder="Ex: Portão branco, apto 12"
                        value={regReference}
                        onChange={e => setRegReference(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </div>

                  <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 space-y-3">
                    <p className="text-xs font-bold text-zinc-800 flex items-center gap-1.5">
                      <PawPrint size={14} className="text-teal-700" /> Dados do Pet
                    </p>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label className={labelClass}>Nome do pet *</label>
                        <input
                          type="text"
                          required
                          placeholder="Ex: Luna"
                          value={petRegName}
                          onChange={e => setPetRegName(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                      <div>
                        <label className={labelClass}>Espécie *</label>
                        <select value={petSpecies} onChange={e => setPetSpecies(e.target.value)} className={inputClass}>
                          <option value="dog">Cachorro</option>
                          <option value="cat">Gato</option>
                          <option value="other">Outro</option>
                        </select>
                      </div>
                      <div>
                        <label className={labelClass}>Raça (opcional)</label>
                        <input
                          type="text"
                          placeholder="Ex: Shih Tzu, SRD"
                          value={petBreed}
                          onChange={e => setPetBreed(e.target.value)}
                          className={inputClass}
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className={labelClass}>Porte do pet *</label>
                        <select value={petSize} onChange={e => setPetSize(e.target.value)} className={inputClass}>
                          <option value="mini">Mini (até 5 kg)</option>
                          <option value="small">Pequeno (5 a 10 kg)</option>
                          <option value="medium">Médio (10 a 22 kg)</option>
                          <option value="large">Grande (22 a 40 kg)</option>
                          <option value="giant">Gigante (+40 kg)</option>
                        </select>
                      </div>
                      <div>
                        <label className={labelClass}>Tipo de pelagem *</label>
                        <select value={petCoat} onChange={e => setPetCoat(e.target.value)} className={inputClass}>
                          <option value="short">Curta</option>
                          <option value="long">Longa / Lisa</option>
                          <option value="curly">Cacheada / Enrolada</option>
                          <option value="double">Dupla / Subpelo</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {formError && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800 flex items-center gap-2">
                      <AlertCircle size={15} className="shrink-0" />
                      {formError}
                    </div>
                  )}

                  <button type="submit" disabled={registering} className={`${primaryButton} w-full py-3 text-sm`}>
                    {registering ? (
                      <span className="inline-flex items-center gap-2">
                        <Loader2 size={15} className="animate-spin" /> Criando cadastro...
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        <CheckCircle2 size={16} /> Cadastrar e Escolher Horário
                      </span>
                    )}
                  </button>
                </form>
              )}
            </div>

            {Array.isArray(info.services) && info.services.length > 0 && (
              <div className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5 shadow-xs space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                  <Scissors size={14} className="text-teal-700" /> Serviços disponíveis na loja
                </h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {info.services.slice(0, 8).map((svc: any) => (
                    <div key={svc.id} className="flex items-center justify-between rounded-xl border border-zinc-100 bg-zinc-50/70 px-3 py-2 text-xs">
                      <span className="font-semibold text-zinc-800 truncate pr-2">{stripServiceInternalTags(svc.name)}</span>
                      <span className="font-bold text-teal-800 shrink-0">
                        {svc.priceRange?.hasVariation
                          ? `R$ ${Number(svc.priceRange.minPrice || 0).toFixed(2).replace('.', ',')}+`
                          : `R$ ${Number(svc.price || 0).toFixed(2).replace('.', ',')}`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

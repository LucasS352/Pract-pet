import { ReceptionRegistrationModal } from './ReceptionRegistrationModal';
import { PaymentModal } from '@/components/PaymentModal';
import { CancelAppointmentModal } from './CancelAppointmentModal';
import { RescheduleAppointmentModal } from './RescheduleAppointmentModal';
import { ExchangePackageServiceModal, type ExchangePackageServiceTarget } from './ExchangePackageServiceModal';
import {
  SwapStandaloneServiceModal,
  type SwapStandaloneServiceTarget,
} from './SwapStandaloneServiceModal';
import {
  EditAppointmentServicePriceModal,
  type EditAppointmentServicePriceTarget,
} from './EditAppointmentServicePriceModal';
import { PendingReceivablesModal } from './PendingReceivablesModal';
import { PortalBookingConfigModal } from './PortalBookingConfigModal';
import {
  type AgendaPaymentFilter,
  type AgendaTaxiFilter,
  type AgendaTypeFilter,
  amountToCharge,
  canChargeExtraEarly,
  filterAgendaAppointments,
  getPendingPackageContract,
  isExtraServiceEntry,
  isPackageCoveredAppointment,
  normalizeSizeKey,
  payableServiceAmount,
  payableTaxiAmount,
  summarizeAgendaFilters,
} from './agenda-filters';
import { buildWhatsAppMessage } from './appointment-media';
import { usePetshopContext } from '@/layouts/PetshopLayout';
import { useAuthStore } from '@/store/auth';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  ArrowUp,
  BarChart3,
  BellRing,
  Building2,
  CalendarDays,
  Car,
  MapPin,
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Clock3,
  Coins,
  MessageSquare,
  CreditCard,
  Filter,
  Globe,
  History,
  Loader2,
  Lock,
  MessageCircle,
  PackageCheck,
  PawPrint,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { getFullUrl } from '@/lib/getFullUrl';


import type { Appointment, CustomerPetPackage, Pet, PetService, PetshopStageItem, StageHistoryEntry, Tutor } from './types';
import {
  coatLabels,
  dateTime,
  extractStageOperatorsSummary,
  formatSwapText,
  getHistoryEntryBadge,
  getPackageStatusMeta,
  getStageLabel,
  isPackageSwapDiffService,
  money,
  PACKAGE_EVENT_TYPE_LABELS,
  PACKAGE_UPGRADE_SERVICE_ID,
  resolveAppointmentStages,
  resolveAppointmentSteps,
  resolveEffectivePetServicePrice,
  summarizeAppointmentServices,
} from './types';
import {
  EmptyState,
  inputClass,
  labelClass,
  ListSkeleton,
  Modal,
  PageHeader,
  PetAvatar,
  primaryButton,
  secondaryButton,
} from './ui';
import { PhotoUploadField } from './PhotoUploadField';
import { TaxiDogWidget } from './TaxiDogWidget';
import { MultiPetBookingSection } from './MultiPetBookingSection';
import {
  detectProfessionalConflicts,
  pickFirstAvailablePackageForService,
  reconcileMultiPetPackageSelections,
  resolveMultiPetTransport,
  type MultiPetDraft,
  type MultiPetTransportConfig,
  type TaxiSplitMode,
} from './multi-pet-booking';
import {
  extractCustomerTaxiAddress,
  packageTransportCovers,
  packageTransportUiMode,
  parseTaxiAddressParts as parseAddressParts,
  resolveReceptionBookingSelection,
} from './taxi-operations';

type ViewMode = 'day' | 'week' | 'timeline' | 'professionals';
type FrequentBookingTutor = Pick<Tutor, 'id' | 'name' | 'phone'> & {
  pet: Pick<Pet, 'id' | 'name' | 'species' | 'photoUrl'> | null;
  appointmentsCount: number;
  lastVisitAt: string;
};
type BookingTutorDirectory = { items: Array<Pick<Tutor, 'id' | 'name' | 'phone'>>; page: number; hasMore: boolean };

const statuses = [
  ['requested', 'Solicitado'],
  ['scheduled', 'Agendado'],
  ['checked_in', 'Check-in'],
  ['bathing', 'No banho'],
  ['grooming', 'Na tosa'],
  ['finishing', 'Finalização'],
  ['ready', 'Pronto p/ buscar'],
  ['delivered', 'Concluído'],
  ['cancelled', 'Cancelado'],
  ['no_show', 'Não compareceu'],
] as const;

const statusLabelMap: Record<string, string> = Object.fromEntries(statuses);

const stageProgressSteps = [
  { key: 'checked_in', label: 'Check-in' },
  { key: 'bathing', label: 'Banho' },
  { key: 'grooming', label: 'Tosa' },
  { key: 'finishing', label: 'Finalização' },
  { key: 'ready', label: 'Pronto' },
] as const;

const STAGE_LABELS: Record<string, string> = {
  checked_in: 'Check-in',
  bathing: 'Banho',
  grooming: 'Tosa',
  finishing: 'Finalização',
  ready: 'Pronto',
};

function getAppointmentSteps(apt: Appointment) {
  return resolveAppointmentSteps(apt);
}

function canAddServiceAndChargeNow(appointment: Appointment): boolean {
  if (['requested', 'scheduled', 'ready', 'delivered'].includes(appointment.status)) return true;
  if (['cancelled', 'no_show'].includes(appointment.status)) return false;
  return (appointment.services || []).every(service => {
    if (service.comboParentId) return true;
    if (service.coverageStatus === 'reserved' || service.coverageStatus === 'consumed') return true;
    if (Number(service.coveredAmount || 0) >= Number(service.priceSnapshot || 0) - 0.009) return true;
    if (service.chargedSaleId) return true;
    return appointment.paidAmount != null && !isExtraServiceEntry(appointment, service);
  });
}

function keepPaymentStatus(updated: Appointment, previous: Appointment): Appointment {
  return {
    ...updated,
    isPaid: updated.isPaid ?? previous.isPaid,
    paidAmount: updated.paidAmount === undefined ? previous.paidAmount : updated.paidAmount,
    paidAt: updated.paidAt === undefined ? previous.paidAt : updated.paidAt,
  };
}

function hasTaxiDogReturn(apt: Appointment) {
  return Boolean(apt.transport?.enabled && ['round_trip', 'both', 'dropoff_only', 'dropoff'].includes(apt.transport.mode));
}

function sizeLabel(size?: string | null): string {
  if (!size) return 'Não informado';
  const s = normalizeSizeKey(size);
  const map: Record<string, string> = {
    mini: 'Mini (< 5kg)',
    small: 'Pequeno (5-10kg)',
    medium: 'Médio (10-20kg)',
    large: 'Grande (20-35kg)',
    giant: 'Gigante (> 35kg)',
  };
  return map[s] || size;
}

function getEffectiveServicePrice(svc: PetService, pet?: Pet | null): { price: number; duration: number; variantLabel?: string } {
  return resolveEffectivePetServicePrice(svc, pet);
}

// Helpers de data e semana
function getMonday(d: Date): Date {
  const date = new Date(d);
  const day = date.getDay();
  const diff = date.getDate() - day + (day === 0 ? -6 : 1);
  const mon = new Date(date.setDate(diff));
  mon.setHours(0, 0, 0, 0);
  return mon;
}

function addDays(d: Date, days: number): Date {
  const res = new Date(d);
  res.setDate(res.getDate() + days);
  return res;
}

function formatISOYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatShortDate(d: Date): string {
  const day = d.getDate();
  const monthName = d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  return `${day} ${monthName.charAt(0).toUpperCase() + monthName.slice(1)}`;
}

function formatDayOfWeek(d: Date): string {
  const map: Record<number, string> = {
    0: 'Dom',
    1: 'Seg',
    2: 'Ter',
    3: 'Qua',
    4: 'Qui',
    5: 'Sex',
    6: 'Sáb',
  };
  return map[d.getDay()] || '';
}

function formatWeekRange(monday: Date): string {
  const sunday = addDays(monday, 6);
  const monDay = monday.getDate();
  const sunDay = sunday.getDate();
  const monMonth = monday.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  const sunMonth = sunday.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
  const year = sunday.getFullYear();

  if (monday.getMonth() === sunday.getMonth()) {
    return `${monDay} - ${sunDay} ${sunMonth.charAt(0).toUpperCase() + sunMonth.slice(1)} ${year}`;
  }
  return `${monDay} ${monMonth} - ${sunDay} ${sunMonth} ${year}`;
}

const timeStr = (value: string) => {
  try {
    return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(new Date(value));
  } catch {
    return value.slice(11, 16);
  }
};

export default function PetshopAgendaPage() {
  const user = useAuthStore(state => state.user);
  const navigate = useNavigate();
  const { tenant, isRestrictedStaff, isOperatorAccount, operator, openOperatorModal } = usePetshopContext();
  const [searchParams, setSearchParams] = useSearchParams();

  // Estados principais
  const [viewMode, setViewMode] = useState<ViewMode>('week');
  const [showAllWeekMobile, setShowAllWeekMobile] = useState(false);
  const [anchorDate, setAnchorDate] = useState<Date>(() => {
    const linkedDate = searchParams.get('date');
    if (linkedDate && /^\d{4}-\d{2}-\d{2}$/.test(linkedDate)) return new Date(`${linkedDate}T12:00:00`);
    // Se a data do sistema for 2026, usa a data atual, se não, 24 Outubro 2026
    const now = new Date();
    return now;
  });

  const [items, setItems] = useState<Appointment[]>([]);
  const [pets, setPets] = useState<Pet[]>([]);
  const [selectedTutor, setSelectedTutor] = useState<Pick<Tutor, 'id' | 'name' | 'phone' | 'address' | 'reference'> | null>(null);
  const [tutorQuery, setTutorQuery] = useState('');
  const [tutorResults, setTutorResults] = useState<Array<Pick<Tutor, 'id' | 'name' | 'phone'>>>([]);
  const [searchingTutors, setSearchingTutors] = useState(false);
  const [searchedTutorQuery, setSearchedTutorQuery] = useState('');
  const [tutorSearchError, setTutorSearchError] = useState(false);
  const [frequentTutors, setFrequentTutors] = useState<FrequentBookingTutor[]>([]);
  const [loadingFrequentTutors, setLoadingFrequentTutors] = useState(false);
  const [frequentTutorsError, setFrequentTutorsError] = useState(false);
  const [frequentRetry, setFrequentRetry] = useState(0);
  const [showTutorDirectory, setShowTutorDirectory] = useState(false);
  const [directoryTutors, setDirectoryTutors] = useState<BookingTutorDirectory['items']>([]);
  const [directoryPage, setDirectoryPage] = useState(0);
  const [directoryHasMore, setDirectoryHasMore] = useState(false);
  const [loadingDirectory, setLoadingDirectory] = useState(false);
  const [directoryError, setDirectoryError] = useState(false);
  const [loadingBookingPets, setLoadingBookingPets] = useState(false);
  const [bookingPetsError, setBookingPetsError] = useState(false);
  const petsRequest = useRef(0);
  const bookingPetsController = useRef<AbortController | null>(null);
  const directoryController = useRef<AbortController | null>(null);
  const directoryRequest = useRef(0);
  const transportEdited = useRef(false);
  const [taxiDefaultFee, setTaxiDefaultFee] = useState('40');
  useEffect(() => {
    api.get<{ fee: number }>('/petshop/taxi-default-fee')
      .then(({ data }) => {
        const fee = String(data.fee);
        setTaxiDefaultFee(fee);
        if (!transportEdited.current) setForm(current => ({ ...current, transportFee: fee }));
      })
      .catch(() => toast.error('Não foi possível carregar o preço padrão do Táxi Dog.'));
  }, []);
  const [services, setServices] = useState<PetService[]>([]);
  const [operators, setOperators] = useState<any[]>([]);
  const [trackedStageKeys, setTrackedStageKeys] = useState<Set<string>>(new Set(['bathing', 'grooming', 'finishing']));
  const canManageCommissions = ['admin', 'superadmin', 'operator'].includes(user?.role || '') &&
    Boolean(operator && operators.some(op => op.id === operator.id && op.active && op.canManageAppointmentCommissions));
  const [loading, setLoading] = useState(true);
  const appointmentsRequest = useRef(0);

  // Filtros
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedProfessional, setSelectedProfessional] = useState('all');
  const [selectedService, setSelectedService] = useState('all');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [selectedType, setSelectedType] = useState<AgendaTypeFilter>(() => {
    const param = searchParams.get('type');
    return param === 'package' || param === 'standalone' ? param : 'all';
  });
  const [selectedPayment, setSelectedPayment] = useState<AgendaPaymentFilter>(() => {
    const param = searchParams.get('payment');
    return param === 'pending_any' ||
      param === 'pending_standalone' ||
      param === 'pending_package' ||
      param === 'paid'
      ? param
      : 'all';
  });
  const [selectedTaxi, setSelectedTaxi] = useState<AgendaTaxiFilter>('all');
  const [selectedSex, setSelectedSex] = useState('all');
  const [selectedSize, setSelectedSize] = useState('all');
  const [hideCompleted, setHideCompleted] = useState(false);
  const [openPendingReceivables, setOpenPendingReceivables] = useState(false);
  const [openPortalConfig, setOpenPortalConfig] = useState(false);

  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
      selectedProfessional !== 'all' ||
      selectedService !== 'all' ||
      selectedStatus !== 'all' ||
      selectedType !== 'all' ||
      selectedPayment !== 'all' ||
      selectedTaxi !== 'all' ||
      selectedSex !== 'all' ||
      selectedSize !== 'all',
  );

  const clearAllFilters = () => {
    setSearchTerm('');
    setSelectedProfessional('all');
    setSelectedService('all');
    setSelectedStatus('all');
    setSelectedType('all');
    setSelectedPayment('all');
    setSelectedTaxi('all');
    setSelectedSex('all');
    setSelectedSize('all');
  };

  // Modais e ações
  const [openReception, setOpenReception] = useState(false);
  const [openNew, setOpenNew] = useState(searchParams.get('new') === '1');
  useEffect(() => {
    if (openNew) return;
    ++petsRequest.current;
    bookingPetsController.current?.abort();
    ++directoryRequest.current;
    directoryController.current?.abort();
    setLoadingBookingPets(false);
    setLoadingDirectory(false);
    setShowTutorDirectory(false);
    setDirectoryTutors([]);
    setDirectoryPage(0);
    setDirectoryHasMore(false);
  }, [openNew]);

  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [stageAssignment, setStageAssignment] = useState<{
    appointment: Appointment;
    key: string;
    label: string;
    advance: boolean;
    appointmentServiceId?: string;
    previousOperatorId?: string | null;
    previousOperatorName?: string | null;
    fromHistory?: boolean;
  } | null>(null);
  const [stageAssigneeId, setStageAssigneeId] = useState('');
  const [savingStageAssignment, setSavingStageAssignment] = useState(false);
  const [editingTaxi, setEditingTaxi] = useState(false);
  const [savingTaxi, setSavingTaxi] = useState(false);
  const [taxiForm, setTaxiForm] = useState({ mode: 'round_trip', fee: '', street: '', neighborhood: '', reference: '', notes: '' });
  useEffect(() => {
    setEditingTaxi(false);
    if (!selectedAppointment) return;
    const transport = selectedAppointment.transport;
    const address = selectedAppointment.customer?.address || '';
    const parts = address.split(' - ');
    setTaxiForm({
      mode: transport?.mode || 'round_trip',
      fee: String(transport?.fee ?? taxiDefaultFee),
      street: transport?.street || parts[0] || '',
      neighborhood: transport?.neighborhood || parts.slice(1).join(' - ') || '',
      reference: transport?.reference || selectedAppointment.customer?.reference || '',
      notes: transport?.notes || '',
    });
  }, [selectedAppointment?.id, taxiDefaultFee]);
  const [appointmentPayment, setAppointmentPayment] = useState<{ saleId: string; total: number; paidAt: string; nfceStatus?: string | null } | null>(null);
  const [linkedPackageContracts, setLinkedPackageContracts] = useState<CustomerPetPackage[]>([]);
  const [loadingLinkedPackages, setLoadingLinkedPackages] = useState(false);
  const [linkedPackageRefreshSeq, setLinkedPackageRefreshSeq] = useState(0);
  const [reversePaymentOpen, setReversePaymentOpen] = useState(false);
  const [reverseReason, setReverseReason] = useState('');
  const [reversingPayment, setReversingPayment] = useState(false);
  const [reopenModalTarget, setReopenModalTarget] = useState<Appointment | null>(null);
  const prevPaymentAppointmentIdRef = useRef<string | null>(null);
  const prevPkgAppointmentIdRef = useRef<string | null>(null);
  useEffect(() => {
    const nextId = selectedAppointment?.id ?? null;
    if (prevPaymentAppointmentIdRef.current !== nextId) {
      prevPaymentAppointmentIdRef.current = nextId;
      setAppointmentPayment(null);
    }
    if (!nextId || isRestrictedStaff) {
      if (!nextId) setAppointmentPayment(null);
      return;
    }
    const controller = new AbortController();
    api.get(`/petshop/appointments/${nextId}/payment`, { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setAppointmentPayment(data?.saleId ? data : null); })
      .catch(() => { if (!controller.signal.aborted) setAppointmentPayment(null); });
    return () => controller.abort();
  }, [selectedAppointment?.id, selectedAppointment?.isPaid, selectedAppointment?.status, isRestrictedStaff]);

  useEffect(() => {
    const pkgIds = Array.from(
      new Set(
        (selectedAppointment?.services || [])
          .map(s => s.customerPackageId)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const nextId = selectedAppointment?.id ?? null;
    if (!nextId || pkgIds.length === 0) {
      prevPkgAppointmentIdRef.current = nextId;
      setLinkedPackageContracts([]);
      setLoadingLinkedPackages(false);
      return;
    }
    const isNewAppointment = prevPkgAppointmentIdRef.current !== nextId;
    prevPkgAppointmentIdRef.current = nextId;
    if (isNewAppointment) {
      setLinkedPackageContracts([]);
      setLoadingLinkedPackages(true);
    }
    const controller = new AbortController();
    Promise.all(
      pkgIds.map(pkgId =>
        api
          .get<CustomerPetPackage>(`/petshop/packages/contracts/${pkgId}`, { signal: controller.signal })
          .then(res => res.data)
          .catch(() => null),
      ),
    )
      .then(results => {
        if (!controller.signal.aborted) {
          setLinkedPackageContracts(results.filter((c): c is CustomerPetPackage => Boolean(c)));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingLinkedPackages(false);
      });
    return () => controller.abort();
  }, [selectedAppointment?.id, selectedAppointment?.status, linkedPackageRefreshSeq]);
  const [updatingId, setUpdatingId] = useState('');
  const [notifyingId, setNotifyingId] = useState('');
  const [paymentItem, setPaymentItem] = useState<{ appointment: Appointment; total: number; prepay?: boolean; addonOnly?: boolean } | null>(null);
  const [exchangeTarget, setExchangeTarget] = useState<ExchangePackageServiceTarget | null>(null);
  const [swapStandaloneTarget, setSwapStandaloneTarget] = useState<SwapStandaloneServiceTarget | null>(null);
  const [chargeNow, setChargeNow] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('pix');
  const [receiving, setReceiving] = useState(false);
  const [chargingId, setChargingId] = useState('');
  const [saving, setSaving] = useState(false);

  // Modais de cancelamento e reagendamento fácil
  const [appointmentToCancel, setAppointmentToCancel] = useState<Appointment | null>(null);
  const [appointmentToReschedule, setAppointmentToReschedule] = useState<Appointment | null>(null);

  // Atribuição de profissional, reagendamento e adição de serviços no meio do atendimento
  const [editingProfessional, setEditingProfessional] = useState(false);
  const [selectedProfId, setSelectedProfId] = useState('');
  const [savingProfessional, setSavingProfessional] = useState(false);

  const [editingReschedule, setEditingReschedule] = useState(false);
  const [rescheduleStartsAt, setRescheduleStartsAt] = useState('');
  const [savingReschedule, setSavingReschedule] = useState(false);

  const [addingExtraService, setAddingExtraService] = useState(false);
  const [extraServiceId, setExtraServiceId] = useState('');
  const [extraServicePrice, setExtraServicePrice] = useState('');
  const [extraServiceRecipientId, setExtraServiceRecipientId] = useState('');
  const [extraServiceChargeMode, setExtraServiceChargeMode] = useState<'charge_at_checkout' | 'charge_now' | 'add_to_package'>('charge_at_checkout');
  const [savingExtraService, setSavingExtraService] = useState(false);
  const [editPriceTarget, setEditPriceTarget] = useState<EditAppointmentServicePriceTarget | null>(null);
  const [expandedManagementId, setExpandedManagementId] = useState<string | null>(null);
  const [managementTab, setManagementTab] = useState<'service' | 'commissions'>('service');
  const [reopenReason, setReopenReason] = useState('');
  const [reopeningId, setReopeningId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedAppointment) {
      setSelectedProfId(selectedAppointment.professional?.id || selectedAppointment.professionalId || '');
      setEditingProfessional(false);
      setEditingReschedule(false);
      setAddingExtraService(false);
      setExtraServiceId('');
      setExtraServicePrice('');
      setExtraServiceRecipientId('');
      setExtraServiceChargeMode('charge_at_checkout');
      try {
        const dt = new Date(selectedAppointment.startsAt);
        const pad = (n: number) => String(n).padStart(2, '0');
        setRescheduleStartsAt(`${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`);
      } catch {
        setRescheduleStartsAt('');
      }
    }
  }, [selectedAppointment]);

  // Modal Foto / Recado da Etapa
  const [stageModalItem, setStageModalItem] = useState<Appointment | null>(null);
  const [stageForm, setStageForm] = useState({
    status: 'bathing',
    stagePhotoUrl: '',
    stageNotes: '',
    notifyTutor: false,
  });
  const [stagePhotoAssigneeId, setStagePhotoAssigneeId] = useState('');
  const [savingStage, setSavingStage] = useState(false);

  // Formulário de novo agendamento
  const [form, setForm] = useState({
    petId: '',
    startsAt: '',
    professionalId: '',
    serviceIds: [] as string[],
    notes: '',
    transportEnabled: false,
    transportMode: 'both' as 'pickup' | 'dropoff' | 'both',
    transportFee: taxiDefaultFee,
    transportCoveredByPackage: false,
    customerStreet: '',
    customerNeighborhood: '',
    customerReference: '',
    transportNotes: '',
    saveAddressToCustomer: true,
  });
  const [availablePackages, setAvailablePackages] = useState<CustomerPetPackage[]>([]);
  const [loadingPackages, setLoadingPackages] = useState(false);
  const [packagesError, setPackagesError] = useState(false);
  const [packagesRequest, retryPackages] = useState(0);
  const coveredServiceIds = useMemo(() => new Set(availablePackages.flatMap(pkg => pkg.items.filter(item => Number(item.availableQuantity) > 0).map(item => item.serviceId))), [availablePackages]);
  const [packageSelections, setPackageSelections] = useState<Record<string, string>>({});
  const [selectedPetIds, setSelectedPetIds] = useState<string[]>([]);
  const [petDrafts, setPetDrafts] = useState<MultiPetDraft[]>([]);
  const [multiPackagesByPet, setMultiPackagesByPet] = useState<Record<string, CustomerPetPackage[]>>({});
  const [loadingMultiPackagesByPet, setLoadingMultiPackagesByPet] = useState<Record<string, boolean>>({});
  const [multiPackagesErrorByPet, setMultiPackagesErrorByPet] = useState<Record<string, boolean>>({});
  const [taxiSplitMode, setTaxiSplitMode] = useState<TaxiSplitMode>('single_fee');
  const [taxiChargePetId, setTaxiChargePetId] = useState<string>('');
  const [pendingChargeQueue, setPendingChargeQueue] = useState<Appointment[]>([]);
  const paymentSucceededRef = useRef(false);
  const isMultiPetMode = selectedPetIds.length >= 2;
  const selectedBookingPets = useMemo(
    () => selectedPetIds.map(id => pets.find(p => p.id === id)).filter((p): p is Pet => Boolean(p)),
    [selectedPetIds, pets],
  );
  const multiPackageLookupKey = useMemo(
    () => (isMultiPetMode ? petDrafts.map(d => `${d.petId}@${d.startsAt.slice(0, 10)}`).join('|') : ''),
    [isMultiPetMode, petDrafts],
  );
  const selectedTransportPackages = useMemo(() => availablePackages.filter(pkg =>
    pkg.transport?.enabled && form.serviceIds.some(serviceId => packageSelections[serviceId] === pkg.id),
  ), [availablePackages, form.serviceIds, packageSelections]);

  const resetMultiPetState = () => {
    setSelectedPetIds([]);
    setPetDrafts([]);
    setMultiPackagesByPet({});
    setLoadingMultiPackagesByPet({});
    setMultiPackagesErrorByPet({});
    setTaxiSplitMode('single_fee');
    setTaxiChargePetId('');
  };

  // A troca de pet/data invalida a consulta anterior e sua cobertura.
  useEffect(() => {
    setAvailablePackages([]);
    setPackageSelections({});
    setPackagesError(false);
    if (!openNew || !form.petId || isMultiPetMode) { setLoadingPackages(false); return; }
    const controller = new AbortController();
    setLoadingPackages(true);
    const date = new Date(form.startsAt);
    const dateParam = Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
    api.get(`/petshop/packages/available/${form.petId}`, { params: { date: dateParam }, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const pkgs: CustomerPetPackage[] = (Array.isArray(data) ? data : []).filter((pkg: CustomerPetPackage) => pkg.status === 'active' && pkg.paymentStatus === 'paid' && pkg.items?.some(item => Number(item.availableQuantity) > 0));
        setAvailablePackages(pkgs);
        const selections: Record<string, string> = {};
        for (const serviceId of form.serviceIds) {
          const pkg = pkgs.find(p => p.items.some(item => item.serviceId === serviceId && Number(item.availableQuantity) > 0));
          if (pkg) selections[serviceId] = pkg.id;
        }
        setPackageSelections(selections);
      })
      .catch(() => { if (!controller.signal.aborted) setPackagesError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoadingPackages(false); });
    return () => controller.abort();
  }, [openNew, form.petId, form.startsAt, packagesRequest, isMultiPetMode]);

  useEffect(() => {
    if (!openNew || isMultiPetMode) return;
    const first = selectedTransportPackages[0]?.transport;
    setForm(prev => {
      if (!first) {
        return prev.transportCoveredByPackage
          ? { ...prev, transportCoveredByPackage: false, transportFee: prev.transportFee === '0' ? taxiDefaultFee : prev.transportFee }
          : prev;
      }
      const mode = transportEdited.current ? prev.transportMode : packageTransportUiMode(first.mode);
      const covered = selectedTransportPackages.some(pkg => packageTransportCovers(mode, pkg.transport?.mode));
      const parsed = parseAddressParts(first.address);
      return {
        ...prev,
        transportEnabled: transportEdited.current ? prev.transportEnabled : true,
        transportMode: mode as typeof prev.transportMode,
        transportCoveredByPackage: Boolean(covered),
        transportFee: covered ? '0' : prev.transportFee === '0' ? taxiDefaultFee : prev.transportFee,
        customerStreet: prev.customerStreet || first.street || parsed.street || '',
        customerNeighborhood: prev.customerNeighborhood || first.neighborhood || parsed.neighborhood || '',
        customerReference: prev.customerReference || first.reference || '',
        transportNotes: prev.transportNotes || first.notes || '',
      };
    });
  }, [openNew, isMultiPetMode, selectedTransportPackages, form.transportMode, taxiDefaultFee]);

  useEffect(() => {
    if (!openNew || !isMultiPetMode || !petDrafts.length) return;
    const controller = new AbortController();
    const loadingMap: Record<string, boolean> = {};
    const errorMap: Record<string, boolean> = {};
    for (const draft of petDrafts) {
      loadingMap[draft.petId] = true;
      errorMap[draft.petId] = false;
    }
    setLoadingMultiPackagesByPet(loadingMap);
    setMultiPackagesErrorByPet(errorMap);

    Promise.all(
      petDrafts.map(async draft => {
        const d = new Date(draft.startsAt || form.startsAt);
        const dateParam = Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
        try {
          const { data } = await api.get(`/petshop/packages/available/${draft.petId}`, {
            params: { date: dateParam },
            signal: controller.signal,
          });
          const pkgs: CustomerPetPackage[] = (Array.isArray(data) ? data : []).filter(
            (pkg: CustomerPetPackage) =>
              pkg.status === 'active' &&
              pkg.paymentStatus === 'paid' &&
              pkg.items?.some(item => Number(item.availableQuantity) > 0),
          );
          return { petId: draft.petId, pkgs, failed: false };
        } catch {
          return { petId: draft.petId, pkgs: [] as CustomerPetPackage[], failed: !controller.signal.aborted };
        }
      }),
    ).then(results => {
      if (controller.signal.aborted) return;
      const nextPackagesByPet: Record<string, CustomerPetPackage[]> = {};
      const nextLoading: Record<string, boolean> = {};
      const nextError: Record<string, boolean> = {};
      for (const r of results) {
        nextPackagesByPet[r.petId] = r.pkgs;
        nextLoading[r.petId] = false;
        nextError[r.petId] = r.failed;
      }
      setMultiPackagesByPet(nextPackagesByPet);
      setLoadingMultiPackagesByPet(nextLoading);
      setMultiPackagesErrorByPet(nextError);

      setPetDrafts(prev => {
        const cleaned = reconcileMultiPetPackageSelections(prev, nextPackagesByPet);
        const autoFilled = cleaned.map(draft => {
          const nextSel = { ...draft.packageSelections };
          for (const svcId of draft.serviceIds) {
            if (!nextSel[svcId]) {
              const pkgId = pickFirstAvailablePackageForService(cleaned, nextPackagesByPet, draft.petId, svcId);
              if (pkgId) nextSel[svcId] = pkgId;
            }
          }
          return { ...draft, packageSelections: nextSel };
        });
        return reconcileMultiPetPackageSelections(autoFilled, nextPackagesByPet);
      });
    });

    return () => controller.abort();
  }, [openNew, isMultiPetMode, multiPackageLookupKey, packagesRequest]);

  useEffect(() => {
    if (!openNew || !isMultiPetMode || transportEdited.current) return;
    const selectedTransportPkg = petDrafts
      .flatMap(draft =>
        (multiPackagesByPet[draft.petId] || []).filter(
          pkg => pkg.transport?.enabled && draft.serviceIds.some(svcId => draft.packageSelections[svcId] === pkg.id),
        ),
      )
      .find(Boolean);
    const first = selectedTransportPkg?.transport;
    if (!first) return;
    const mode = packageTransportUiMode(first.mode);
    const parsed = parseAddressParts(first.address);
    setForm(prev => ({
      ...prev,
      transportEnabled: true,
      transportMode: mode as typeof prev.transportMode,
      customerStreet: prev.customerStreet || first.street || parsed.street || '',
      customerNeighborhood: prev.customerNeighborhood || first.neighborhood || parsed.neighborhood || '',
      customerReference: prev.customerReference || first.reference || '',
      transportNotes: prev.transportNotes || first.notes || '',
    }));
  }, [openNew, isMultiPetMode, petDrafts, multiPackagesByPet]);

  // Cálculo da semana ativa
  const monday = useMemo(() => getMonday(anchorDate), [anchorDate]);
  const weekDays = useMemo(() => [0, 1, 2, 3, 4, 5, 6].map(i => addDays(monday, i)), [monday]);

  // Carregar dados de apoio
  useEffect(() => {
    Promise.all([
      api.get('/petshop/services'),
      api.get('/operators'),
    ])
      .then(([svcRes, opRes]) => {
        setServices(Array.isArray(svcRes.data) ? svcRes.data : []);
        setOperators(Array.isArray(opRes.data) ? opRes.data : []);
      })
      .catch(() => toast.error('Erro ao carregar dados auxiliares.'));
    api.get<PetshopStageItem[]>('/petshop/stages')
      .then(({ data }) => setTrackedStageKeys(new Set(data.filter(stage => stage.trackProfessional).map(stage => stage.key))))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!openNew) return;
    const controller = new AbortController();
    setLoadingFrequentTutors(true);
    setFrequentTutorsError(false);
    api.get<FrequentBookingTutor[]>('/petshop/tutors/booking-frequent', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setFrequentTutors(Array.isArray(data) ? data.slice(0, 8) : []); })
      .catch(() => { if (!controller.signal.aborted) setFrequentTutorsError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoadingFrequentTutors(false); });
    return () => controller.abort();
  }, [openNew, frequentRetry]);

  const loadBookingTutorDirectory = async (page: number) => {
    const request = ++directoryRequest.current;
    directoryController.current?.abort();
    const controller = new AbortController();
    directoryController.current = controller;
    setLoadingDirectory(true);
    setDirectoryError(false);
    if (page === 1) {
      setDirectoryTutors([]);
      setDirectoryPage(0);
      setDirectoryHasMore(false);
    }
    try {
      const { data } = await api.get<BookingTutorDirectory>('/petshop/tutors/booking-directory', { params: { page }, signal: controller.signal });
      if (request !== directoryRequest.current || controller.signal.aborted) return;
      const items = Array.isArray(data.items) ? data.items : [];
      setDirectoryTutors(current => page === 1 ? items : [...current, ...items.filter(item => !current.some(existing => existing.id === item.id))]);
      setDirectoryPage(page);
      setDirectoryHasMore(Boolean(data.hasMore));
    } catch {
      if (request === directoryRequest.current && !controller.signal.aborted) setDirectoryError(true);
    } finally {
      if (request === directoryRequest.current) setLoadingDirectory(false);
    }
  };

  useEffect(() => {
    if (!openNew || selectedTutor || tutorQuery.trim().length < 2) {
      setTutorResults([]);
      setSearchingTutors(false);
      return;
    }
    const controller = new AbortController();
    const query = tutorQuery.trim();
    setSearchingTutors(true);
    setTutorSearchError(false);
    const timer = window.setTimeout(() => {
      api.get('/petshop/tutors/booking-search', { params: { search: query }, signal: controller.signal })
        .then(({ data }) => {
          if (controller.signal.aborted) return;
          setTutorResults(Array.isArray(data) ? data : []);
          setSearchedTutorQuery(query);
        })
        .catch(() => { if (!controller.signal.aborted) setTutorSearchError(true); })
        .finally(() => { if (!controller.signal.aborted) setSearchingTutors(false); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [openNew, selectedTutor, tutorQuery]);

  const chooseTutor = async (tutor: Pick<Tutor, 'id' | 'name' | 'phone' | 'address' | 'reference'>) => {
    const request = ++petsRequest.current;
    bookingPetsController.current?.abort();
    const controller = new AbortController();
    bookingPetsController.current = controller;
    const tutorAddressFields = extractCustomerTaxiAddress(tutor);
    transportEdited.current = false;
    setSelectedTutor(tutor);
    setShowTutorDirectory(false);
    setTutorResults([]);
    setPets([]);
    setLoadingBookingPets(true);
    setBookingPetsError(false);
    setAvailablePackages([]);
    setPackageSelections({});
    resetMultiPetState();
    setForm(current => ({
      ...current,
      petId: '',
      serviceIds: [],
      transportEnabled: false,
      transportMode: 'both',
      transportFee: taxiDefaultFee,
      transportCoveredByPackage: false,
      ...tutorAddressFields,
      transportNotes: '',
    }));
    try {
      const { data } = await api.get<Pet[]>('/petshop/pets', { params: { customerId: tutor.id }, signal: controller.signal });
      if (request === petsRequest.current && !controller.signal.aborted) setPets(Array.isArray(data) ? data.filter(pet => pet.customerId === tutor.id) : []);
    } catch {
      if (request === petsRequest.current && !controller.signal.aborted) setBookingPetsError(true);
    } finally {
      if (request === petsRequest.current) setLoadingBookingPets(false);
    }
  };

  const toggleBookingPet = (pet: Pet) => {
    if (pet.customerId !== selectedTutor?.id) return;
    const alreadySelected = selectedPetIds.includes(pet.id);
    const addressFields = extractCustomerTaxiAddress(pet.customer || selectedTutor);

    if (!alreadySelected && selectedPetIds.length === 0) {
      transportEdited.current = false;
      setAvailablePackages([]);
      setPackageSelections({});
      setSelectedPetIds([pet.id]);
      setPetDrafts([]);
      setForm(current => ({
        ...current,
        petId: pet.id,
        serviceIds: [],
        transportEnabled: false,
        transportMode: 'both',
        transportFee: taxiDefaultFee,
        transportCoveredByPackage: false,
        ...addressFields,
        transportNotes: '',
      }));
      return;
    }

    if (alreadySelected && selectedPetIds.length === 1) {
      setSelectedPetIds([]);
      setPetDrafts([]);
      setAvailablePackages([]);
      setPackageSelections({});
      setForm(current => ({
        ...current,
        petId: '',
        serviceIds: [],
      }));
      return;
    }

    if (!alreadySelected && selectedPetIds.length === 1) {
      const firstId = selectedPetIds[0];
      const firstDraft: MultiPetDraft = {
        petId: firstId,
        startsAt: form.startsAt,
        startsAtCustomized: false,
        professionalId: form.professionalId,
        professionalCustomized: false,
        serviceIds: [...form.serviceIds],
        packageSelections: { ...packageSelections },
        notes: form.notes,
        taxiIncluded: true,
        taxiFee: form.transportFee || taxiDefaultFee,
      };
      const secondDraft: MultiPetDraft = {
        petId: pet.id,
        startsAt: form.startsAt,
        startsAtCustomized: false,
        professionalId: form.professionalId,
        professionalCustomized: false,
        serviceIds: [],
        packageSelections: {},
        notes: '',
        taxiIncluded: true,
        taxiFee: '0',
      };
      setMultiPackagesByPet(prev => ({ ...prev, [firstId]: availablePackages }));
      setTaxiSplitMode('single_fee');
      setTaxiChargePetId(firstId);
      setSelectedPetIds([firstId, pet.id]);
      setPetDrafts([firstDraft, secondDraft]);
      setForm(current => ({
        ...current,
        customerStreet: current.customerStreet || addressFields.customerStreet,
        customerNeighborhood: current.customerNeighborhood || addressFields.customerNeighborhood,
        customerReference: current.customerReference || addressFields.customerReference,
        saveAddressToCustomer: current.saveAddressToCustomer && addressFields.saveAddressToCustomer,
      }));
      return;
    }

    if (!alreadySelected && selectedPetIds.length >= 2) {
      setSelectedPetIds(prev => [...prev, pet.id]);
      setPetDrafts(prev => [
        ...prev,
        {
          petId: pet.id,
          startsAt: form.startsAt,
          startsAtCustomized: false,
          professionalId: form.professionalId,
          professionalCustomized: false,
          serviceIds: [],
          packageSelections: {},
          notes: '',
          taxiIncluded: true,
          taxiFee: '0',
        },
      ]);
      return;
    }

    if (alreadySelected && selectedPetIds.length >= 2) {
      const nextIds = selectedPetIds.filter(id => id !== pet.id);
      const remainingDrafts = petDrafts.filter(d => d.petId !== pet.id);
      if (nextIds.length === 1 && remainingDrafts[0]) {
        const rem = remainingDrafts[0];
        const remPackages = multiPackagesByPet[rem.petId] || [];
        setSelectedPetIds(nextIds);
        setPetDrafts([]);
        setAvailablePackages(remPackages);
        setPackageSelections(rem.packageSelections);
        setForm(current => ({
          ...current,
          petId: rem.petId,
          startsAt: rem.startsAt || current.startsAt,
          professionalId: rem.professionalId,
          serviceIds: rem.serviceIds,
          notes: rem.notes,
          transportEnabled: rem.taxiIncluded ? current.transportEnabled : false,
          transportFee: taxiSplitMode === 'per_pet' ? rem.taxiFee : current.transportFee,
        }));
      } else {
        setSelectedPetIds(nextIds);
        setPetDrafts(remainingDrafts);
        if (taxiChargePetId === pet.id) setTaxiChargePetId(nextIds[0] || '');
      }
    }
  };

  const selectAllBookingPets = () => {
    if (pets.length < 2) return;
    if (selectedPetIds.length === pets.length) {
      resetMultiPetState();
      setAvailablePackages([]);
      setPackageSelections({});
      setForm(current => ({ ...current, petId: '', serviceIds: [] }));
      return;
    }
    const existingByPet = new Map(petDrafts.map(d => [d.petId, d]));
    const firstSelectedId = selectedPetIds[0];
    if (firstSelectedId && !existingByPet.has(firstSelectedId)) {
      existingByPet.set(firstSelectedId, {
        petId: firstSelectedId,
        startsAt: form.startsAt,
        startsAtCustomized: false,
        professionalId: form.professionalId,
        professionalCustomized: false,
        serviceIds: [...form.serviceIds],
        packageSelections: { ...packageSelections },
        notes: form.notes,
        taxiIncluded: true,
        taxiFee: form.transportFee || taxiDefaultFee,
      });
      setMultiPackagesByPet(prev => ({ ...prev, [firstSelectedId]: availablePackages }));
    }
    const allIds = pets.map(p => p.id);
    const nextDrafts = allIds.map((pid, idx) =>
      existingByPet.get(pid) || {
        petId: pid,
        startsAt: form.startsAt,
        startsAtCustomized: false,
        professionalId: form.professionalId,
        professionalCustomized: false,
        serviceIds: [],
        packageSelections: {},
        notes: '',
        taxiIncluded: true,
        taxiFee: idx === 0 ? (form.transportFee || taxiDefaultFee) : '0',
      },
    );
    setSelectedPetIds(allIds);
    setPetDrafts(nextDrafts);
    setTaxiSplitMode('single_fee');
    setTaxiChargePetId(curr => (curr && allIds.includes(curr) ? curr : allIds[0]));
    setForm(current => ({ ...current, petId: allIds[0] }));
  };

  // Carregar atendimentos do período
  const loadAppointments = (showLoading = true): Promise<Appointment[] | null> => {
    const request = ++appointmentsRequest.current;
    if (showLoading) setLoading(true);

    let from: Date;
    let to: Date;

    if (viewMode === 'day') {
      from = new Date(anchorDate);
      from.setHours(0, 0, 0, 0);
      to = new Date(anchorDate);
      to.setHours(23, 59, 59, 999);
    } else {
      // Semana completa
      from = new Date(monday);
      from.setHours(0, 0, 0, 0);
      to = addDays(monday, 6);
      to.setHours(23, 59, 59, 999);
    }

    return api
      .get('/petshop/appointments', {
        params: { from: from.toISOString(), to: to.toISOString() },
      })
      .then(response => {
        const list = Array.isArray(response.data) ? response.data : [];
        if (request === appointmentsRequest.current) setItems(list);
        return list;
      })
      .catch(() => {
        if (request === appointmentsRequest.current) toast.error('Erro ao carregar agendamentos.');
        return null;
      })
      .finally(() => { if (request === appointmentsRequest.current) setLoading(false); });
  };

  useEffect(() => {
    loadAppointments();
  }, [monday, anchorDate, viewMode]);

  useEffect(() => {
    const refreshSilently = () => {
      if (document.visibilityState === 'visible') {
        void loadAppointments(false);
      }
    };
    const interval = setInterval(refreshSilently, 30_000);
    document.addEventListener('visibilitychange', refreshSilently);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshSilently);
    };
  }, [monday, anchorDate, viewMode]);

  useEffect(() => {
    const targetId = searchParams.get('appointment');
    const found = targetId && items.find(item => item.id === targetId);
    if (found) { setSelectedAppointment(found); const next = new URLSearchParams(searchParams); next.delete('appointment'); setSearchParams(next, { replace: true }); }
  }, [items, searchParams]);

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      bookingPetsController.current?.abort();
      setLoadingBookingPets(false);
      setBookingPetsError(false);
      setSelectedTutor(null);
      setTutorQuery('');
      setPets([]);
      transportEdited.current = false;
      const pid = searchParams.get('petId') || '';
      if (pid) {
        const request = ++petsRequest.current;
        api.get<Pet>(`/petshop/pets/${pid}`).then(({ data: pet }) => {
          if (request !== petsRequest.current) return;
          setPets([pet]);
          setSelectedTutor({
            id: pet.customer.id,
            name: pet.customer.name,
            phone: pet.customer.phone,
            address: pet.customer.address ?? null,
            reference: pet.customer.reference ?? null,
          });
          const addressFields = extractCustomerTaxiAddress(pet.customer);
          setForm(current => current.petId === pid ? {
            ...current,
            ...addressFields,
          } : current);
        }).catch(() => { if (request === petsRequest.current) toast.error('Não foi possível carregar o pet do agendamento.'); });
      }
      const petObj = pets.find(p => p.id === pid);
      const parsedAddr = parseAddressParts(petObj?.customer?.address);
      const hasAddr = Boolean(petObj?.customer?.address && petObj.customer.address.trim().length > 0);
      setForm({
        petId: pid,
        startsAt: `${formatISOYMD(new Date())}T09:00`,
        professionalId: '',
        serviceIds: [],
        notes: '',
        transportEnabled: false,
        transportMode: 'both',
        transportFee: taxiDefaultFee,
        transportCoveredByPackage: false,
        customerStreet: parsedAddr.street,
        customerNeighborhood: parsedAddr.neighborhood,
        customerReference: petObj?.customer?.reference || '',
        transportNotes: '',
        saveAddressToCustomer: !hasAddr,
      });
      setSelectedPetIds(pid ? [pid] : []);
      setPetDrafts([]);
      setOpenNew(true);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // Navegação de datas
  const handlePrev = () => {
    if (viewMode === 'day') {
      setAnchorDate(prev => addDays(prev, -1));
    } else {
      setAnchorDate(prev => addDays(prev, -7));
    }
  };

  const handleNext = () => {
    if (viewMode === 'day') {
      setAnchorDate(prev => addDays(prev, 1));
    } else {
      setAnchorDate(prev => addDays(prev, 7));
    }
  };

  const handleToday = () => {
    const now = new Date();
    setAnchorDate(now);
  };

  // Filtragem dos atendimentos
  const filterCriteria = useMemo(
    () => ({
      searchTerm,
      selectedProfessional,
      selectedService,
      selectedStatus,
      selectedType,
      selectedPayment,
      selectedTaxi,
      selectedSex,
      selectedSize,
      hideCompleted,
    }),
    [
      searchTerm,
      selectedProfessional,
      selectedService,
      selectedStatus,
      selectedType,
      selectedPayment,
      selectedTaxi,
      selectedSex,
      selectedSize,
      hideCompleted,
    ],
  );

  const filteredItems = useMemo(
    () => filterAgendaAppointments(items, filterCriteria),
    [items, filterCriteria],
  );

  const filterSummary = useMemo(
    () => summarizeAgendaFilters(items, filterCriteria),
    [items, filterCriteria],
  );

  // Agrupamento por dia (para visualização em colunas na semana)
  const completedCount = useMemo(
    () => items.filter(i => i.status === 'delivered').length,
    [items],
  );
  const cancelledCount = useMemo(
    () => items.filter(i => i.status === 'cancelled').length,
    [items],
  );
  const nonCancelledCount = useMemo(
    () => items.filter(i => i.status !== 'cancelled').length,
    [items],
  );

  const appointmentsByDay = useMemo(() => {
    const map = new Map<string, Appointment[]>();
    for (const d of weekDays) {
      map.set(formatISOYMD(d), []);
    }
    for (const item of filteredItems) {
      const dayKey = formatISOYMD(new Date(item.startsAt));
      if (map.has(dayKey)) {
        map.get(dayKey)!.push(item);
      }
    }
    // Ordenar cada dia por horário
    for (const [key, list] of map.entries()) {
      list.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
    }
    return map;
  }, [weekDays, filteredItems]);

  // Indicadores (KPIs)
  const metrics = useMemo(() => {
    const total = nonCancelledCount;
    const inCare = items.filter(i => ['checked_in', 'bathing', 'grooming', 'finishing'].includes(i.status)).length;
    const pending = items.filter(i => i.status === 'requested').length;
    const ready = items.filter(i => i.status === 'ready').length;

    return { total, inCare, pending, ready };
  }, [items, nonCancelledCount]);

  // Dia mais movimentado
  const busiestDayInsight = useMemo(() => {
    let maxDay = weekDays[4] || weekDays[0]; // fallback sexta
    let maxCount = 0;
    for (const d of weekDays) {
      const count = appointmentsByDay.get(formatISOYMD(d))?.length || 0;
      if (count > maxCount) {
        maxCount = count;
        maxDay = d;
      }
    }
    const dayNames = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
    return {
      dayName: dayNames[maxDay.getDay()],
      count: maxCount,

    };
  }, [weekDays, appointmentsByDay]);

  // Abertura do modal de criação pré-preenchendo data e horário
  const handleOpenNewForDay = (day: Date, timeStrPrefill = '09:00') => {
    ++petsRequest.current;
    bookingPetsController.current?.abort();
    transportEdited.current = false;
    setSelectedTutor(null);
    setChargeNow(false);
    setPendingChargeQueue([]);
    setTutorQuery('');
    setPets([]);
    setLoadingBookingPets(false);
    setBookingPetsError(false);
    resetMultiPetState();
    const dStr = formatISOYMD(day);
    setForm({
      petId: '',
      startsAt: `${dStr}T${timeStrPrefill}`,
      professionalId: '',
      serviceIds: [],
      notes: '',
      transportEnabled: false,
      transportMode: 'both',
      transportFee: taxiDefaultFee,
      transportCoveredByPackage: false,
      customerStreet: '',
      customerNeighborhood: '',
      customerReference: '',
      transportNotes: '',
      saveAddressToCustomer: true,
    });
    setOpenNew(true);
  };

  const resetFormAfterBooking = () => {
    setOpenNew(false);
    setChargeNow(false);
    transportEdited.current = false;
    resetMultiPetState();
    setForm({
      petId: '',
      startsAt: '',
      professionalId: '',
      serviceIds: [],
      notes: '',
      transportEnabled: false,
      transportMode: 'both',
      transportFee: taxiDefaultFee,
      transportCoveredByPackage: false,
      customerStreet: '',
      customerNeighborhood: '',
      customerReference: '',
      transportNotes: '',
      saveAddressToCustomer: true,
    });
    setPackageSelections({});
  };

  const startChargeQueue = async (appointmentsToCharge: Appointment[]) => {
    const queue = [...appointmentsToCharge];
    while (queue.length > 0) {
      const next = queue.shift()!;
      const openedModal = await handleChargeAppointment(next, true);
      if (openedModal) {
        setPendingChargeQueue(queue);
        return;
      }
    }
    setPendingChargeQueue([]);
  };

  // Submissão do novo agendamento
  const submitNew = async (event: FormEvent) => {
    event.preventDefault();
    const street = form.customerStreet.trim();
    const neighborhood = form.customerNeighborhood.trim();
    const fullAddress = [street, neighborhood].filter(Boolean).join(' - ');

    if (isMultiPetMode) {
      const orderedDrafts = selectedPetIds
        .map(id => petDrafts.find(d => d.petId === id))
        .filter((d): d is MultiPetDraft => Boolean(d));
      if (orderedDrafts.length < 2) {
        toast.error('Selecione os pets e configure os serviços antes de confirmar.');
        return;
      }
      const anyLoadingPkg = orderedDrafts.some(d => loadingMultiPackagesByPet[d.petId]);
      const anyErrorPkg = orderedDrafts.some(d => multiPackagesErrorByPet[d.petId]);
      if (anyLoadingPkg || anyErrorPkg) {
        toast.error('Aguarde a consulta dos pacotes de todos os pets selecionados.');
        return;
      }
      for (const draft of orderedDrafts) {
        const petObj = selectedBookingPets.find(p => p.id === draft.petId);
        const petLabel = petObj?.name || 'pet selecionado';
        if (!draft.startsAt) {
          toast.error(`Informe data e hora para ${petLabel}.`);
          return;
        }
        if (!draft.serviceIds.length) {
          toast.error(`Selecione pelo menos um serviço para ${petLabel}.`);
          return;
        }
      }

      const conflicts = detectProfessionalConflicts(
        orderedDrafts,
        selectedBookingPets,
        services,
        (svc, pet) => getEffectiveServicePrice(svc, pet).duration,
      );
      if (conflicts.length > 0) {
        const pair = conflicts[0].petNames.join(' e ');
        toast.error(
          `Conflito de profissional entre ${pair} no mesmo horário. Ajuste o horário de um dos pets ou selecione "Definir depois".`,
        );
        return;
      }

      const reconciledDrafts = reconcileMultiPetPackageSelections(orderedDrafts, multiPackagesByPet);
      const anyTaxiIncluded = form.transportEnabled && reconciledDrafts.some(d => d.taxiIncluded);
      if (anyTaxiIncluded && !street) {
        toast.error('Informe a rua e número do cliente para o transporte (Táxi Dog).');
        return;
      }
      if (anyTaxiIncluded && !neighborhood) {
        toast.error('Informe o bairro do cliente para o transporte (Táxi Dog).');
        return;
      }

      const transportConfig: MultiPetTransportConfig = {
        enabled: form.transportEnabled,
        mode: form.transportMode,
        singleFee: form.transportFee,
        splitMode: taxiSplitMode,
        chargePetId: taxiChargePetId,
        street,
        neighborhood,
        reference: form.customerReference,
        notes: form.transportNotes,
      };
      const { results: resolvedTransport } = resolveMultiPetTransport(
        reconciledDrafts,
        selectedBookingPets,
        multiPackagesByPet,
        transportConfig,
      );

      setSaving(true);
      try {
        const batchItems = reconciledDrafts.map((draft, idx) => {
          const activeSelections: Record<string, string> = {};
          for (const svcId of draft.serviceIds) {
            if (draft.packageSelections[svcId]) {
              activeSelections[svcId] = draft.packageSelections[svcId];
            }
          }
          const taxiPayload = resolvedTransport[idx]?.payload;
          return {
            petId: draft.petId,
            startsAt: new Date(draft.startsAt).toISOString(),
            professionalId: draft.professionalId || undefined,
            serviceIds: draft.serviceIds,
            notes: draft.notes,
            packageSelections: Object.keys(activeSelections).length > 0 ? activeSelections : undefined,
            saveAddressToCustomer: form.saveAddressToCustomer,
            customerAddress: fullAddress || undefined,
            customerReference: form.customerReference.trim() || undefined,
            transport: taxiPayload,
          };
        });

        const { data: batchRes } = await api.post<{ count: number; appointments: Appointment[] }>(
          '/petshop/appointments/batch',
          { items: batchItems },
        );

        if (form.saveAddressToCustomer && fullAddress) {
          const selectedSet = new Set(selectedPetIds);
          setPets(curr =>
            curr.map(p =>
              selectedSet.has(p.id) && p.customer
                ? { ...p, customer: { ...p.customer, address: fullAddress, reference: form.customerReference.trim() } }
                : p,
            ),
          );
        }

        const createdList = Array.isArray(batchRes?.appointments) ? batchRes.appointments : [];
        toast.success(`${batchRes?.count || batchItems.length} agendamentos criados com sucesso!`, {
          description: selectedBookingPets.map(p => p.name).join(' · '),
        });
        const shouldCharge = chargeNow;
        resetFormAfterBooking();
        loadAppointments(false);
        if (shouldCharge && createdList.length > 0) {
          void startChargeQueue(createdList);
        }
      } catch (error: any) {
        toast.error(error.response?.data?.message || 'Erro ao criar agendamentos em lote.');
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!form.serviceIds.length || loadingPackages || packagesError) { toast.error('Selecione os serviços e aguarde a consulta dos pacotes.'); return; }

    if (form.transportEnabled && !street) {
      toast.error('Informe a rua e número do cliente para o transporte (Táxi Dog).');
      return;
    }
    if (form.transportEnabled && !neighborhood) {
      toast.error('Informe o bairro do cliente para o transporte (Táxi Dog).');
      return;
    }

    setSaving(true);
    try {
      const activeSelections: Record<string, string> = {};
      for (const svcId of form.serviceIds) {
        if (packageSelections[svcId]) {
          activeSelections[svcId] = packageSelections[svcId];
        }
      }
      const { data: created } = await api.post<Appointment>('/petshop/appointments', {
        petId: form.petId,
        startsAt: new Date(form.startsAt).toISOString(),
        professionalId: form.professionalId || undefined,
        serviceIds: form.serviceIds,
        notes: form.notes,
        packageSelections: Object.keys(activeSelections).length > 0 ? activeSelections : undefined,
        saveAddressToCustomer: form.saveAddressToCustomer,
        customerAddress: fullAddress || undefined,
        customerReference: form.customerReference.trim() || undefined,
        transport: form.transportEnabled
          ? {
              enabled: true,
              mode: form.transportMode,
              fee: form.transportCoveredByPackage ? 0 : Math.max(0, Number(form.transportFee || 0)),
              coveredByPackage: form.transportCoveredByPackage,
              street,
              neighborhood,
              reference: form.customerReference.trim() || undefined,
              notes: form.transportNotes.trim() || undefined,
              address: fullAddress,
            }
          : undefined,
      });
      if (form.saveAddressToCustomer && fullAddress) {
        setPets(curr =>
          curr.map(p =>
            p.id === form.petId && p.customer
              ? { ...p, customer: { ...p.customer, address: fullAddress, reference: form.customerReference.trim() } }
              : p,
          ),
        );
      }
      toast.success('Agendamento criado com sucesso!');
      const shouldCharge = chargeNow;
      resetFormAfterBooking();
      if (shouldCharge && created) void handleChargeAppointment(created, true);
      loadAppointments(false);
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Erro ao criar agendamento.');
    } finally {
      setSaving(false);
    }
  };

  // Reagendar atendimento (data e hora)
  const handleSaveReschedule = async () => {
    if (!selectedAppointment || !rescheduleStartsAt) return;
    setSavingReschedule(true);
    try {
      const { data: updated } = await api.patch(`/petshop/appointments/${selectedAppointment.id}`, {
        startsAt: new Date(rescheduleStartsAt).toISOString(),
      });
      setItems(curr => curr.map(row => (row.id === selectedAppointment.id ? updated : row)));
      setSelectedAppointment(updated);
      setEditingReschedule(false);
      toast.success('Atendimento reagendado com sucesso!');
      loadAppointments(false);
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Erro ao reagendar atendimento.');
    } finally {
      setSavingReschedule(false);
    }
  };

  const handleSaveTaxi = async () => {
    if (!selectedAppointment || savingTaxi) return;
    const street = taxiForm.street.trim();
    const neighborhood = taxiForm.neighborhood.trim();
    const fee = Number(taxiForm.fee.replace(',', '.'));
    if (!street || !neighborhood) { toast.error('Informe rua, número e bairro para o Táxi Dog.'); return; }
    if (!Number.isFinite(fee) || fee < 0 || Math.abs(Math.round(fee * 100) - fee * 100) > 0.00001) { toast.error('Informe uma taxa válida, com até duas casas decimais.'); return; }
    setSavingTaxi(true);
    try {
      const { data: updated } = await api.patch<Appointment>(`/petshop/appointments/${selectedAppointment.id}`, { transport: {
        enabled: true, mode: taxiForm.mode, fee, coveredByPackage: false,
        street, neighborhood, address: `${street} - ${neighborhood}`,
        reference: taxiForm.reference.trim(), notes: taxiForm.notes.trim(),
      } });
      const visibleUpdate = keepPaymentStatus(updated, selectedAppointment);
      setItems(curr => curr.map(row => row.id === updated.id ? visibleUpdate : row));
      setSelectedAppointment(visibleUpdate);
      setEditingTaxi(false);
      toast.success('Táxi Dog incluído no atendimento. A taxa será cobrada separadamente.');
      loadAppointments(false);
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Não foi possível incluir o Táxi Dog.');
    } finally { setSavingTaxi(false); }
  };

  // Adicionar serviço extra no meio do atendimento (ex: banho anti-pulgas, desembolo, hidratação)
  const handleAddExtraService = async (appointment: Appointment | null = selectedAppointment) => {
    if (!appointment || !extraServiceId) {
      toast.error('Selecione o serviço a ser adicionado.');
      return;
    }
    const selectedService = services.find(service => service.id === extraServiceId);
    if (canManageCommissions && selectedService?.commissionOnAdd && !extraServiceRecipientId) {
      toast.error('Escolha o funcionário que receberá a comissão.');
      return;
    }
    setSavingExtraService(true);
    try {
      const pendingPackage = getPendingPackageContract(appointment);
      const allowImmediateCharge = canAddServiceAndChargeNow(appointment);
      const effectiveChargeMode =
        extraServiceChargeMode === 'add_to_package' && !pendingPackage
          ? 'charge_at_checkout'
          : extraServiceChargeMode === 'charge_now' && !allowImmediateCharge
          ? 'charge_at_checkout'
          : extraServiceChargeMode;
      const customPriceNum = extraServicePrice.trim() !== '' ? Number(extraServicePrice) : undefined;
      const { data: updated } = await api.patch<Appointment>(`/petshop/appointments/${appointment.id}`, {
        addServices: [
          {
            serviceId: extraServiceId,
            priceSnapshot: Number.isFinite(customPriceNum) ? customPriceNum : undefined,
            ...(canManageCommissions && extraServiceRecipientId ? { commissionRecipientId: extraServiceRecipientId } : {}),
            chargeMode: effectiveChargeMode,
          },
        ],
      });
      const visibleUpdate = keepPaymentStatus(updated, appointment);
      setItems(curr => curr.map(row => (row.id === appointment.id ? visibleUpdate : row)));
      setSelectedAppointment(current => current?.id === appointment.id ? visibleUpdate : current);
      setAddingExtraService(false);
      setExtraServiceId('');
      setExtraServicePrice('');
      setExtraServiceRecipientId('');
      setExtraServiceChargeMode('charge_at_checkout');
      toast.success(
        effectiveChargeMode === 'add_to_package'
          ? 'Serviço incluído e somado ao pagamento pendente do pacote!'
          : 'Serviço adicional incluído no atendimento!',
      );
      if (effectiveChargeMode === 'charge_now' && amountToCharge(visibleUpdate) > 0) {
        const useAddonOnly =
          canChargeExtraEarly(visibleUpdate) &&
          (visibleUpdate.services.some(s => s.coverageStatus === 'reserved' || s.coverageStatus === 'consumed' || Boolean(s.chargedSaleId)) ||
            visibleUpdate.paidAmount != null);
        const usePrepay = !useAddonOnly && ['requested', 'scheduled'].includes(visibleUpdate.status);
        void handleChargeAppointment(visibleUpdate, usePrepay, useAddonOnly);
      } else if (visibleUpdate.status === 'delivered' && amountToCharge(visibleUpdate) > 0) {
        void handleChargeAppointment(visibleUpdate, false, false);
      }
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Erro ao adicionar serviço.');
    } finally {
      setSavingExtraService(false);
    }
  };

  // Remover serviço extra avulso
  const handleRemoveAppointmentService = async (appointmentServiceId: string) => {
    if (!selectedAppointment) return;
    setSavingExtraService(true);
    try {
      const { data: updated } = await api.patch(`/petshop/appointments/${selectedAppointment.id}`, {
        removeAppointmentServiceId: appointmentServiceId,
      });
      setItems(curr => curr.map(row => (row.id === selectedAppointment.id ? updated : row)));
      setSelectedAppointment(updated);
      toast.success('Serviço removido do atendimento.');
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Erro ao remover serviço.');
    } finally {
      setSavingExtraService(false);
    }
  };

  // Atribuir profissional responsável ao atendimento
  const handleSaveProfessional = async () => {
    if (!selectedAppointment) return;
    setSavingProfessional(true);
    try {
      const payload = {
        professionalId: selectedProfId ? selectedProfId : null,
      };
      const { data: updated } = await api.patch(`/petshop/appointments/${selectedAppointment.id}`, payload);
      setItems(curr => curr.map(row => (row.id === selectedAppointment.id ? updated : row)));
      setSelectedAppointment(updated);
      setEditingProfessional(false);
      const profName = updated.professional?.name;
      if (profName) {
        toast.success(`Profissional atribuído: ${profName}`);
      } else {
        toast.success('Atendimento mantido sem profissional atribuído.');
      }
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Erro ao atribuir profissional.');
    } finally {
      setSavingProfessional(false);
    }
  };

  // Cobrar Atendimento (Valida caixa aberto e carrega no PDV)
  const handleChargeAppointment = async (item: Appointment, prepay = false, addonOnly = false): Promise<boolean> => {
    if (item.status === 'delivered' && amountToCharge(item) <= 0) {
      toast.info('Atendimento já foi cobrado e concluído!', {
        description: `O atendimento de ${item.pet?.name} já foi finalizado. Não é permitida cobrança em duplicidade.`,
      });
      return false;
    }
    setChargingId(item.id);
    try {
      // Filtra apenas os serviços que NÃO estão cobertos por pacote (avulsos/extras)
      const billableServices = (item.services || []).filter(s => payableServiceAmount(item, s) > 0);
      const hasCoveredServices = (item.services || []).some(
        s => s.coverageStatus === 'reserved' || s.coverageStatus === 'consumed',
      );

      const transportExtra = payableTaxiAmount(item);

      // Se TODOS os serviços do agendamento são cobertos por pacote e não há taxa avulsa de transporte:
      if (billableServices.length === 0 && hasCoveredServices && transportExtra === 0) {
        if (prepay || addonOnly) { toast.info('Este agendamento já está coberto pelo pacote; não há valor avulso para cobrar agora.'); return false; }
        const { data: completed } = await api.patch(`/petshop/appointments/${item.id}/status`, { status: 'delivered' });
        setItems(curr => curr.map(row => row.id === item.id ? completed : row));
        setSelectedAppointment(completed);
        toast.success('Atendimento concluído via pacote!', {
          description: `Sessão abatida do pacote de ${item.pet?.name}. Nenhum valor avulso adicional a cobrar.`,
        });
        return false;
      }

      const { data: comanda } = await api.post(`/petshop/appointments/${item.id}/checkout`, { prepay, addonOnly });
      if (comanda?.prepaid) {
        if (!prepay && !addonOnly) {
          await api.patch(`/petshop/appointments/${item.id}/status`, { status: 'delivered' });
          setSelectedAppointment(null);
          loadAppointments(false);
          toast.success('Entrega concluída. Pagamento antecipado já registrado.');
        }
        return false;
      }
      if (!comanda || Number(comanda.total) <= 0) {
        toast.error('Não foi encontrado valor avulso para este atendimento.');
        return false;
      }
      setSelectedAppointment(null);
      setPaymentItem({ appointment: item, total: Number(comanda.total), prepay, addonOnly });
      setPaymentMethod('pix');
      return true;
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Erro ao preparar cobrança no caixa.');
      return false;
    } finally {
      setChargingId('');
    }
  };

  //Alterar etapa / status
  const changeStatus = async (item: Appointment, newStatus: string) => {
    if (isOperatorAccount && !operator) {
      openOperatorModal(() => {
        void changeStatus(item, newStatus);
      });
      return;
    }

    setUpdatingId(item.id);
    try {
      const { data: updated } = await api.patch<Appointment>(`/petshop/appointments/${item.id}/status`, { status: newStatus });
      const visibleUpdate = keepPaymentStatus(updated, item);
      setItems(curr => curr.map(row => (row.id === item.id ? visibleUpdate : row)));
      if (selectedAppointment?.id === item.id) {
        setSelectedAppointment(visibleUpdate);
      }

      if (newStatus === 'ready') {
        toast.success(`${item.pet.name} está pronto(a) para retirada!`, {
          description: `Clique em "Avisar Tutor" para preparar a mensagem. Automações dependem da configuração da loja.`,
          duration: 5000,
        });
      } else {
        toast.success(`Etapa de ${item.pet.name} atualizada para "${newStatus === 'ready' && hasTaxiDogReturn(item) ? 'Pronto p/ levar' : statusLabelMap[newStatus] || newStatus}".`);
      }
    } catch (error: any) {
      const msg = error.response?.data?.message || 'Erro ao atualizar etapa.';
      if (msg.includes('Identifique o colaborador') || msg.includes('PIN') || error.response?.status === 403) {
        openOperatorModal(() => {
          void changeStatus(item, newStatus);
        });
        return;
      }
      toast.error(msg);
    } finally {
      setUpdatingId('');
    }
  };

  const reopenAppointment = async (item: Appointment) => {
    if (reopenReason.trim().length < 10) {
      toast.error('Informe o motivo da reabertura com pelo menos 10 caracteres.');
      return;
    }
    if (!canManageCommissions) {
      openOperatorModal(loggedOp => {
        if (loggedOp?.canManageAppointmentCommissions) void reopenAppointmentWithPin(item, reopenReason.trim());
        else toast.error('Apenas administradores com PIN autorizado podem reabrir atendimentos.');
      });
      return;
    }
    await reopenAppointmentWithPin(item, reopenReason.trim());
  };

  const reopenAppointmentWithPin = async (item: Appointment, reason: string) => {
    setReopeningId(item.id);
    try {
      const { data: updated } = await api.patch<Appointment>(`/petshop/appointments/${item.id}/status`, {
        status: 'ready', reopen: true, reopenReason: reason,
      });
      const visibleUpdate = keepPaymentStatus(updated, item);
      setItems(current => current.map(row => row.id === item.id ? visibleUpdate : row));
      setSelectedAppointment(visibleUpdate);
      setExpandedManagementId(null);
      setReopenModalTarget(null);
      setReopenReason('');
      toast.success(`${item.pet.name} reaberto para correção. O histórico e os pagamentos anteriores foram preservados.`);
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Não foi possível reabrir o atendimento.');
    } finally {
      setReopeningId(null);
    }
  };

  const handleStageClick = (item: Appointment, key: string, label: string) => {
    if (!canManageCommissions || !trackedStageKeys.has(key) || ['cancelled', 'no_show'].includes(item.status)) {
      void changeStatus(item, key);
      return;
    }
    const steps = getAppointmentSteps(item);
    const currentIndex = item.status === 'delivered' ? steps.length : steps.findIndex(step => step.key === item.status);
    const stageIndex = steps.findIndex(step => step.key === key);
    const prior = [...(item.stageHistory || [])].reverse().find(entry => entry.status === key && entry.operatorId && !entry.skipped);
    setStageAssigneeId(prior?.operatorId || '');
    setStageAssignment({
      appointment: item,
      key,
      label,
      advance: item.status !== 'delivered' && stageIndex > currentIndex,
      previousOperatorId: prior?.operatorId || null,
      previousOperatorName: prior?.operatorName || prior?.userName || null,
    });
  };

  const openHistoryCommissionCorrection = (item: Appointment, entry: StageHistoryEntry, displayLabel: string) => {
    if (['cancelled', 'no_show'].includes(item.status)) return;
    const isServiceAdded = entry.kind === 'service_added';
    const targetKey = isServiceAdded ? 'service_added' : entry.status;
    const prevOpId = entry.operatorId || null;
    const prevOpName = isServiceAdded
      ? entry.commissionRecipientName || entry.operatorName || entry.userName || null
      : entry.operatorName || entry.userName || null;

    const launchModal = () => {
      setStageAssigneeId(prevOpId || '');
      setStageAssignment({
        appointment: item,
        key: targetKey,
        label: displayLabel,
        advance: false,
        appointmentServiceId: entry.appointmentServiceId,
        previousOperatorId: prevOpId,
        previousOperatorName: prevOpName,
        fromHistory: true,
      });
    };

    if (!canManageCommissions) {
      toast.info('Informe o PIN administrativo do Pet Shop para corrigir a comissão.');
      openOperatorModal(loggedOp => {
        if (loggedOp?.canManageAppointmentCommissions) {
          launchModal();
        } else {
          toast.error('Apenas colaboradores com PIN administrativo do Pet Shop podem corrigir comissões.');
        }
      });
      return;
    }

    launchModal();
  };

  const saveStageAssignment = async () => {
    if (!stageAssignment || !stageAssigneeId) return;
    const { appointment, key, label, advance, appointmentServiceId, previousOperatorName, fromHistory } = stageAssignment;
    setSavingStageAssignment(true);
    try {
      const url = advance
        ? `/petshop/appointments/${appointment.id}/status`
        : `/petshop/appointments/${appointment.id}/stages/${encodeURIComponent(key)}/assignee`;
      const payload = advance
        ? { status: key, commissionOperatorId: stageAssigneeId }
        : { operatorId: stageAssigneeId, ...(appointmentServiceId ? { appointmentServiceId } : {}) };
      const { data: updated } = await api.patch<Appointment>(url, payload);
      const visibleUpdate = keepPaymentStatus(updated, appointment);
      setItems(current => current.map(item => item.id === appointment.id ? visibleUpdate : item));
      setSelectedAppointment(current => current?.id === appointment.id ? visibleUpdate : current);
      setStageAssignment(null);
      const newOpName = operators.find(op => op.id === stageAssigneeId)?.name || 'funcionário';
      if (fromHistory && previousOperatorName && previousOperatorName !== newOpName) {
        toast.success(`Comissão de "${label}" removida de ${previousOperatorName} e transferida para ${newOpName}.`);
      } else {
        toast.success(`${label}: ${newOpName} apontado(a).`);
      }
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Não foi possível apontar o funcionário nesta etapa.');
      if ([401, 403].includes(error.response?.status)) openOperatorModal();
    } finally {
      setSavingStageAssignment(false);
    }
  };

  // Notificar tutor via WhatsApp
  const notifyTutorWhatsApp = async (item: Appointment, customNotes?: string | null) => {
    setNotifyingId(item.id);
    try {
      const cleanPhone = (item.customer.phone || '').replace(/\D/g, '');
      const fullPhone = cleanPhone.startsWith('55') ? cleanPhone : `55${cleanPhone}`;
      const message = buildWhatsAppMessage(item, null, customNotes ?? item.stageNotes);

      const whatsappUrl = `https://wa.me/${fullPhone}?text=${encodeURIComponent(message)}`;
      window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
      toast.success(
        item.status === 'ready'
          ? `Aviso "${hasTaxiDogReturn(item) ? 'Pronto para entrega' : 'Pronto para buscar'}" preparado para ${item.customer.name}!`
          : `Mensagem WhatsApp preparada para ${item.customer.name}!`,
      );
    } catch {
      toast.error('Não foi possível abrir o WhatsApp para este tutor.');
    } finally {
      setNotifyingId('');
    }
  };

  // Modal Foto / Recado
  const openStageModal = (item: Appointment) => {
    setStageModalItem(item);
    setStagePhotoAssigneeId('');
    setStageForm({
      status: item.status === 'scheduled' || item.status === 'confirmed' || item.status === 'requested' ? 'bathing' : item.status,
      stagePhotoUrl: item.stagePhotoUrl || '',
      stageNotes: item.stageNotes || '',
      notifyTutor: false,
    });
  };

  const submitStageModal = async (event: FormEvent) => {
    event.preventDefault();
    if (!stageModalItem) return;
    if (canManageCommissions && stageForm.status !== stageModalItem.status && trackedStageKeys.has(stageForm.status) && !stagePhotoAssigneeId) {
      toast.error('Selecione quem executou esta etapa para registrar a comissão corretamente.');
      return;
    }

    if (isOperatorAccount && !operator) {
      openOperatorModal(() => {
        void submitStageModal(event);
      });
      return;
    }

    setSavingStage(true);
    try {
      const { data: updated } = await api.patch<Appointment>(`/petshop/appointments/${stageModalItem.id}/status`, {
        status: stageForm.status,
        ...(canManageCommissions && stageForm.status !== stageModalItem.status && trackedStageKeys.has(stageForm.status)
          ? { commissionOperatorId: stagePhotoAssigneeId } : {}),
        stagePhotoUrl: stageForm.stagePhotoUrl || null,
        stageNotes: stageForm.stageNotes || null,
        notifyTutor: stageForm.notifyTutor && Boolean(stageForm.stagePhotoUrl),
      });
      const visibleUpdate = keepPaymentStatus(updated, stageModalItem);
      setItems(curr => curr.map(row => (row.id === stageModalItem.id ? visibleUpdate : row)));
      if (selectedAppointment?.id === stageModalItem.id) {
        setSelectedAppointment(visibleUpdate);
      }
      toast.success('Foto e etapa salvas no painel do cliente!');
      setStageModalItem(null);
      if (stageForm.notifyTutor && stageForm.stagePhotoUrl) toast.success('Foto colocada na fila do WhatsApp do tutor.');
    } catch (error: any) {
      const msg = error.response?.data?.message || 'Erro ao salvar foto.';
      if (msg.includes('Identifique o colaborador') || msg.includes('PIN') || error.response?.status === 403) {
        openOperatorModal(() => {
          void submitStageModal(event);
        });
        return;
      }
      toast.error(msg);
    } finally {
      setSavingStage(false);
    }
  };

  // Badge visual de pagamento confirmado nos cards
  const renderPaidBadge = (appointment?: Appointment, compact = true) => {
    if (!appointment?.isPaid) return null;
    const paidTitle =
      appointment.paidAmount != null
        ? `Pagamento registrado: ${money(appointment.paidAmount)}`
        : 'Pagamento registrado';
    return (
      <span
        title={paidTitle}
        className={`inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 font-semibold text-emerald-700 whitespace-nowrap shrink-0 ${
          compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[10px]'
        }`}
      >
        <Check size={10} strokeWidth={2.5} aria-hidden="true" />
        {amountToCharge(appointment) > 0 ? 'Pago anterior' : 'Pago'}
      </span>
    );
  };

  const renderChargeBadge = (appointment: Appointment) => {
    const amount = amountToCharge(appointment);
    if (amount <= 0 || ['cancelled', 'no_show'].includes(appointment.status)) return null;
    const readyToCharge = ['ready', 'delivered'].includes(appointment.status);
    return (
      <span title={readyToCharge ? 'Pagamento pendente para este atendimento' : 'Valor a cobrar quando o atendimento estiver pronto'}
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
          readyToCharge ? 'border-rose-300 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-800'
        }`}>
        <CreditCard size={10} aria-hidden="true" /> {readyToCharge ? 'A cobrar' : 'Pendente'} {money(amount)}
      </span>
    );
  };

  const renderPackageBadge = (appointment: Appointment, compact = true) => {
    if (!isPackageCoveredAppointment(appointment)) return null;
    const pendingPkg = getPendingPackageContract(appointment);
    if (pendingPkg) {
      return (
        <span
          title={`Pacote com pagamento pendente no caixa: ${pendingPkg.planNameSnapshot}`}
          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-amber-200 bg-amber-50/90 font-semibold text-amber-800 ${
            compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
          }`}
        >
          <PackageCheck size={compact ? 10 : 11} className="text-amber-600" aria-hidden="true" />
          <span>Pacote pendente</span>
        </span>
      );
    }
    return (
      <span
        title="Serviço coberto por pacote de cliente"
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-zinc-200 bg-zinc-50 font-medium text-zinc-700 ${
          compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
        }`}
      >
        <PackageCheck size={compact ? 10 : 11} className="text-zinc-500" aria-hidden="true" />
        <span>Pacote</span>
      </span>
    );
  };

  const quickFilterPills = (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => {
          setSelectedType('all');
          setSelectedPayment('all');
          setSelectedTaxi('all');
        }}
        className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
          selectedType === 'all' && selectedPayment === 'all' && selectedTaxi === 'all'
            ? 'bg-teal-700 text-white shadow-2xs'
            : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
        }`}
      >
        <span>Todos</span>
        <span className="opacity-80 tabular-nums">({filterSummary.allCount})</span>
      </button>

      <button
        type="button"
        onClick={() => setSelectedType(curr => (curr === 'standalone' ? 'all' : 'standalone'))}
        aria-pressed={selectedType === 'standalone'}
        className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
          selectedType === 'standalone'
            ? 'bg-teal-700 text-white shadow-2xs'
            : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
        }`}
      >
        <span>Somente Avulsos</span>
        <span className="opacity-80 tabular-nums">({filterSummary.standaloneCount})</span>
      </button>

      <button
        type="button"
        onClick={() => setSelectedType(curr => (curr === 'package' ? 'all' : 'package'))}
        aria-pressed={selectedType === 'package'}
        className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
          selectedType === 'package'
            ? 'bg-teal-700 text-white shadow-2xs'
            : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
        }`}
      >
        <PackageCheck size={12} aria-hidden="true" />
        <span>Somente Pacotes</span>
        <span className="opacity-80 tabular-nums">({filterSummary.packageCount})</span>
      </button>

      <button
        type="button"
        onClick={() => setSelectedPayment(curr => (curr === 'paid' ? 'all' : 'paid'))}
        aria-pressed={selectedPayment === 'paid'}
        className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
          selectedPayment === 'paid'
            ? 'bg-emerald-700 text-white shadow-2xs'
            : 'border border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/70'
        }`}
      >
        <Check size={12} strokeWidth={2.5} aria-hidden="true" />
        <span>Pagos</span>
        <span className="opacity-85 tabular-nums">({filterSummary.paidCount})</span>
      </button>

      <button
        type="button"
        onClick={() =>
          setSelectedPayment(curr => (curr === 'pending_standalone' ? 'all' : 'pending_standalone'))
        }
        aria-pressed={selectedPayment === 'pending_standalone'}
        title="Ver serviços e adicionais avulsos ainda não pagos no período"
        className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
          selectedPayment === 'pending_standalone'
            ? 'bg-amber-600 text-white shadow-2xs'
            : 'border border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
        }`}
      >
        <CreditCard size={12} aria-hidden="true" />
        <span>Avulsos pendentes</span>
        <span className="opacity-90 tabular-nums">
          ({filterSummary.pendingStandaloneCount}
          {filterSummary.pendingStandaloneTotal > 0 ? ` · ${money(filterSummary.pendingStandaloneTotal)}` : ''})
        </span>
      </button>

      <button
        type="button"
        onClick={() => setSelectedPayment(curr => (curr === 'pending_any' ? 'all' : 'pending_any'))}
        aria-pressed={selectedPayment === 'pending_any'}
        title="Ver todos com pagamento pendente (avulsos ou pacotes pendentes)"
        className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
          selectedPayment === 'pending_any'
            ? 'bg-rose-700 text-white shadow-2xs'
            : 'border border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100/70'
        }`}
      >
        <span>Todos pendentes</span>
        <span className="opacity-85 tabular-nums">({filterSummary.pendingAnyCount})</span>
      </button>

      {(filterSummary.pendingPackageCount > 0 || selectedPayment === 'pending_package') && (
        <button
          type="button"
          onClick={() =>
            setSelectedPayment(curr => (curr === 'pending_package' ? 'all' : 'pending_package'))
          }
          aria-pressed={selectedPayment === 'pending_package'}
          className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
            selectedPayment === 'pending_package'
              ? 'bg-amber-700 text-white shadow-2xs'
              : 'border border-amber-200 bg-white text-amber-800 hover:bg-amber-50'
          }`}
        >
          <span>Pacote pendente</span>
          <span className="opacity-85 tabular-nums">({filterSummary.pendingPackageCount})</span>
        </button>
      )}

      <button
        type="button"
        onClick={() => setSelectedTaxi(curr => (curr === 'with_taxi' ? 'all' : 'with_taxi'))}
        aria-pressed={selectedTaxi === 'with_taxi'}
        className={`inline-flex h-8 items-center gap-1 rounded-full px-3 text-[11px] font-bold transition cursor-pointer whitespace-nowrap ${
          selectedTaxi === 'with_taxi'
            ? 'bg-amber-600 text-white shadow-2xs'
            : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
        }`}
      >
        <Car size={12} aria-hidden="true" />
        <span>Táxi Dog</span>
        <span className="opacity-80 tabular-nums">({filterSummary.withTaxiCount})</span>
      </button>
    </div>
  );

  // Badge visual de status dos cards
  const renderStatusBadge = (status: string, appointment?: Appointment, compact = false) => {
    switch (status) {
      case 'ready':
        return (
          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 whitespace-nowrap shrink-0">
            <Sparkles size={10} aria-hidden="true" />
            {compact
              ? 'Pronto'
              : appointment && hasTaxiDogReturn(appointment)
              ? 'Pronto p/ levar'
              : 'Pronto p/ buscar'}
          </span>
        );
      case 'checked_in':
      case 'bath':
      case 'bathing':
      case 'drying':
      case 'grooming':
      case 'finishing':
        return (
          <span className="inline-block rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 whitespace-nowrap shrink-0">
            {compact
              ? 'Em atend.'
              : status === 'checked_in'
              ? 'Check-in'
              : status === 'bath' || status === 'bathing'
              ? 'No Banho'
              : status === 'drying'
              ? 'Secagem'
              : status === 'grooming'
              ? 'Na Tosa'
              : status === 'finishing'
              ? 'Finalização'
              : 'Em atendimento'}
          </span>
        );
      case 'requested':
        return (
          <span className="inline-block rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 whitespace-nowrap shrink-0">
            Pendente
          </span>
        );
      case 'delivered':
        return (
          <span className="inline-block rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 whitespace-nowrap shrink-0">
            Concluído
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-block rounded-md border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 whitespace-nowrap shrink-0">
            Cancelado
          </span>
        );
      default:
        return (
          <span className="inline-block rounded-md border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 whitespace-nowrap shrink-0">
            Agendado
          </span>
        );
    }
  };

  // Borda lateral do card baseada no status
  const getCardBorderStripe = (status: string) => {
    switch (status) {
      case 'ready':
        return 'border-l-[3px] border-l-emerald-600 ring-1 ring-emerald-200';
      case 'checked_in':
      case 'bath':
      case 'bathing':
      case 'drying':
      case 'grooming':
      case 'finishing':
        return 'border-l-[3px] border-l-amber-500';
      case 'requested':
        return 'border-l-[3px] border-l-rose-400';
      case 'delivered':
        return 'border-l-[3px] border-l-emerald-500';
      case 'cancelled':
        return 'border-l-[3px] border-l-rose-400 opacity-60';
      default:
        return '';
    }
  };

  const isCurrentDay = (d: Date) => {
    const todayStr = formatISOYMD(new Date());
    const dayStr = formatISOYMD(d);
    // Também considera 24 de Outubro de 2026 como destaque caso esteja visualizando aquela semana
    return dayStr === todayStr || dayStr === '2026-10-24';
  };

  return (
    <div className="mx-auto w-full max-w-[1720px] p-3 sm:p-5 lg:p-6 text-zinc-900">
      {/* 1. Hero Banner no Mobile (conforme Imagem 2) */}
      <div className="relative mb-3.5 overflow-hidden rounded-3xl bg-[#0d6e5a] p-4 sm:p-5 text-white shadow-sm md:hidden">
        {/* Marca d'água de patinha decorativa e traços de alegria */}
        <PawPrint
          size={120}
          className="pointer-events-none absolute -right-6 -top-8 text-white/10 rotate-12"
          aria-hidden="true"
        />
        <svg
          className="pointer-events-none absolute right-24 sm:right-28 top-3 h-5 w-7 text-white/30"
          viewBox="0 0 32 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        >
          <line x1="4" y1="20" x2="10" y2="6" />
          <line x1="16" y1="20" x2="16" y2="4" />
          <line x1="28" y1="20" x2="22" y2="6" />
        </svg>

        <div className="flex items-center justify-between gap-1.5">
          {/* Textos à esquerda */}
          <div className="relative z-10 min-w-0 flex-1 pr-1.5">
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-200">
              Operação do Pet Shop
            </span>
            <h1 className="mt-1 text-lg font-bold leading-tight text-white">
              Agenda e etapas dos pets
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-emerald-100/90 max-w-[215px]">
              Visualize, organize e acompanhe os atendimentos da sua equipe em um só lugar.
            </p>
            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleOpenNewForDay(anchorDate)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-bold text-teal-900 shadow-xs transition hover:bg-emerald-50 active:scale-95 cursor-pointer"
              >
                <Plus size={15} className="text-teal-800" strokeWidth={2.5} />
                <span>Novo agendamento</span>
              </button>
              <button
                type="button"
                onClick={() => setOpenPortalConfig(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/30 bg-white/15 px-3 py-2 text-xs font-bold text-white backdrop-blur transition hover:bg-white/25 cursor-pointer"
              >
                <Globe size={14} />
                <span>Link Online</span>
              </button>
            </div>
          </div>

          {/* Imagem do Cão e Gato à direita */}
          <div className="relative shrink-0 w-28 sm:w-32 h-28 sm:h-32 self-end -mb-4 -mr-1 overflow-hidden flex items-end justify-center pointer-events-none">
            <img
              src="/petcare/hero-dog-cat.webp"
              alt="Pets"
              className="h-full w-full object-contain object-bottom drop-shadow-sm"
            />
          </div>
        </div>
      </div>

      {/* Header Desktop (mantido limpo no desktop) */}
      <div className="hidden md:block">
        <PageHeader
          eyebrow="Operação & Acompanhamento Ao Vivo"
          title="Agenda e Etapas dos Pets"
          description="Visualize, organize e acompanhe os atendimentos da sua equipe em um só lugar."
          action={
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setOpenPortalConfig(true)}
                className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-teal-200 bg-white px-4 text-sm font-semibold text-teal-800 shadow-2xs transition hover:bg-teal-50"
              >
                <Globe aria-hidden="true" size={17} />
                Agendamento Online
              </button>
              <button
                type="button"
                onClick={() => handleOpenNewForDay(anchorDate)}
                className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-teal-700 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-800"
              >
                <Plus aria-hidden="true" size={18} />
                Novo agendamento
              </button>
            </div>
          }
        />
      </div>

      {/* 2. Barra de Modos de Visão no Mobile (Dia | Semana | Timeline | Profissionais) — Conforme Imagem 2 */}
      <div className="mb-3 grid grid-cols-4 gap-1.5 rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-2xs md:hidden">
        <button
          type="button"
          onClick={() => setViewMode('day')}
          className={`flex items-center justify-center gap-1 rounded-xl py-2 px-1 text-xs font-bold transition ${
            viewMode === 'day' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <CalendarDays size={14} />
          <span>Dia</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('week')}
          className={`flex items-center justify-center gap-1 rounded-xl py-2 px-1 text-xs font-bold transition ${
            viewMode === 'week' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <CalendarDays size={14} />
          <span>Semana</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('timeline')}
          className={`flex items-center justify-center gap-1 rounded-xl py-2 px-1 text-xs font-bold transition ${
            viewMode === 'timeline' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <BarChart3 size={14} />
          <span>Timeline</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('professionals')}
          className={`flex items-center justify-center gap-1 rounded-xl py-2 px-1 text-xs font-bold transition ${
            viewMode === 'professionals' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
          }`}
        >
          <UserRound size={14} />
          <span>Profissionais</span>
        </button>
      </div>

      {/* 3. Filtros no Mobile (Busca + 2x2 Seletores + Ocultar Concluídos) — Conforme Imagem 2 */}
      <div className="mb-3.5 space-y-2.5 md:hidden">
        {/* Campo de Busca */}
        <div className="relative w-full">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
          <input
            type="text"
            placeholder="Buscar por pet, tutor ou serviço..."
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="h-11 w-full rounded-2xl border border-zinc-200 bg-white pl-9 pr-3 text-xs text-zinc-800 placeholder-zinc-400 outline-none focus:border-teal-600 shadow-2xs"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Dropdowns em Grid 2x2 (Tipo, Pagamento, Status, Profissional, Serviço, Táxi Dog, Porte e Ocultar Concluídos) */}
        <div className="grid grid-cols-2 gap-2">
          <div className="relative">
            <select
              aria-label="Filtrar por tipo de atendimento"
              value={selectedType}
              onChange={e => setSelectedType(e.target.value as AgendaTypeFilter)}
              className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-zinc-200 bg-white px-3 pr-8 text-xs font-medium text-zinc-700 outline-none shadow-2xs"
            >
              <option value="all">Tipo: Todos</option>
              <option value="standalone">Somente Avulsos</option>
              <option value="package">Somente Pacotes</option>
            </select>
            <ChevronRight size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-zinc-400 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              aria-label="Filtrar por situação de pagamento"
              value={selectedPayment}
              onChange={e => setSelectedPayment(e.target.value as AgendaPaymentFilter)}
              className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-zinc-200 bg-white px-3 pr-8 text-xs font-medium text-zinc-700 outline-none shadow-2xs"
            >
              <option value="all">Pagamento: Todos</option>
              <option value="pending_standalone">Avulsos pendentes</option>
              <option value="pending_any">Todos pendentes</option>
              <option value="pending_package">Pacote pendente</option>
              <option value="paid">Pagos</option>
            </select>
            <ChevronRight size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-zinc-400 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              aria-label="Filtrar por profissional"
              value={selectedProfessional}
              onChange={e => setSelectedProfessional(e.target.value)}
              className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-zinc-200 bg-white px-3 pr-8 text-xs font-medium text-zinc-700 outline-none shadow-2xs"
            >
              <option value="all">Profissional</option>
              {operators.map(op => (
                <option key={op.id} value={op.id}>
                  {op.name}
                </option>
              ))}
            </select>
            <ChevronRight size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-zinc-400 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              aria-label="Filtrar por serviço"
              value={selectedService}
              onChange={e => setSelectedService(e.target.value)}
              className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-zinc-200 bg-white px-3 pr-8 text-xs font-medium text-zinc-700 outline-none shadow-2xs"
            >
              <option value="all">Serviço</option>
              {services.map(svc => (
                <option key={svc.id} value={svc.id}>
                  {svc.name}
                </option>
              ))}
            </select>
            <ChevronRight size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-zinc-400 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              aria-label="Filtrar por status operacional"
              value={selectedStatus}
              onChange={e => setSelectedStatus(e.target.value)}
              className={`h-10 w-full cursor-pointer appearance-none rounded-xl border px-3 pr-8 text-xs outline-none shadow-2xs transition ${
                selectedStatus === 'cancelled'
                  ? 'border-rose-300 bg-rose-50 font-semibold text-rose-800'
                  : 'border-zinc-200 bg-white font-medium text-zinc-700'
              }`}
            >
              <option value="all">Status</option>
              <option value="scheduled">Agendado</option>
              <option value="in_progress">Em atendimento</option>
              <option value="ready">Pronto</option>
              <option value="requested">Confirm. pendente</option>
              <option value="delivered">Concluído</option>
              <option value="cancelled">{cancelledCount > 0 ? `Cancelado (${cancelledCount})` : 'Cancelado'}</option>
            </select>
            <ChevronRight size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-zinc-400 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              aria-label="Filtrar por Táxi Dog"
              value={selectedTaxi}
              onChange={e => setSelectedTaxi(e.target.value as AgendaTaxiFilter)}
              className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-zinc-200 bg-white px-3 pr-8 text-xs font-medium text-zinc-700 outline-none shadow-2xs"
            >
              <option value="all">Táxi Dog: Todos</option>
              <option value="with_taxi">Com Táxi Dog</option>
              <option value="without_taxi">Sem Táxi Dog</option>
            </select>
            <ChevronRight size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-zinc-400 pointer-events-none" />
          </div>

          <div className="relative">
            <select
              aria-label="Filtrar por porte do pet"
              value={selectedSize}
              onChange={e => setSelectedSize(e.target.value)}
              className="h-10 w-full cursor-pointer appearance-none rounded-xl border border-zinc-200 bg-white px-3 pr-8 text-xs font-medium text-zinc-700 outline-none shadow-2xs"
            >
              <option value="all">Porte: Todos</option>
              <option value="mini">Mini</option>
              <option value="small">Pequeno (P)</option>
              <option value="medium">Médio (M)</option>
              <option value="large">Grande (G)</option>
              <option value="giant">Gigante (GG)</option>
            </select>
            <ChevronRight size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 rotate-90 text-zinc-400 pointer-events-none" />
          </div>

          <button
            type="button"
            onClick={() => setHideCompleted(prev => !prev)}
            className={`h-10 w-full rounded-xl border px-2.5 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer select-none shadow-2xs whitespace-nowrap ${
              hideCompleted
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
            }`}
          >
            <CheckCircle2 size={14} className={hideCompleted ? 'text-emerald-600 shrink-0' : 'text-zinc-400 shrink-0'} />
            <span className="truncate">{hideCompleted ? 'Concluídos ocultos' : 'Ocultar concluídos'}</span>
            {completedCount > 0 && (
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold shrink-0 ${
                hideCompleted ? 'bg-emerald-200 text-emerald-900' : 'bg-zinc-100 text-zinc-600'
              }`}>
                {completedCount}
              </span>
            )}
          </button>
        </div>

        {/* Pílulas rápidas + Acesso rápido A receber (60 dias) */}
        <div className="space-y-2">
          {quickFilterPills}
          {(hasActiveFilters || !isRestrictedStaff || filterSummary.hiddenDeliveredPendingCount > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              {!isRestrictedStaff && (
                <button
                  type="button"
                  onClick={() => setOpenPendingReceivables(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100 transition cursor-pointer shadow-2xs"
                >
                  <Coins size={14} aria-hidden="true" />
                  <span>Ver avulsos pendentes (60 dias)</span>
                </button>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  title="Limpar todos os filtros"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 text-xs font-semibold text-teal-700 hover:bg-teal-100 transition cursor-pointer shadow-2xs ml-auto"
                >
                  <RotateCcw size={13} />
                  <span>Limpar filtros</span>
                </button>
              )}
            </div>
          )}
          {filterSummary.hiddenDeliveredPendingCount > 0 && (
            <button
              type="button"
              onClick={() => setHideCompleted(false)}
              className="w-full rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-[11px] font-semibold text-amber-900 hover:bg-amber-100 transition cursor-pointer"
            >
              Há {filterSummary.hiddenDeliveredPendingCount} atendimento(s) concluído(s) com saldo avulso pendente oculto(s) por &quot;Ocultar concluídos&quot;. Toque aqui para exibir.
            </button>
          )}
        </div>
      </div>

      {/* 4. Barra de Navegação Desktop (2 linhas alinhadas: Data/Filtros em cima, Visualização/Ocultar concluídos embaixo) */}
      <section
        className="mb-5 hidden md:flex flex-col gap-2.5 rounded-2xl border border-zinc-200/90 bg-white p-3.5 shadow-xs"
        aria-label="Controles da agenda desktop"
      >
        {/* Linha 1: Data + Hoje à esquerda | Busca + Dropdowns de Filtro à direita */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 shrink-0">
            {/* Navegador de Data */}
            <div className="flex items-center rounded-xl border border-zinc-200 bg-white p-1">
              <button
                type="button"
                onClick={handlePrev}
                title="Período anterior"
                className="grid h-8 w-8 place-items-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
              >
                <ChevronLeft size={18} />
              </button>
              <span className="min-w-[130px] px-2 text-center text-xs sm:text-sm font-bold text-zinc-800 tabular-nums">
                {viewMode === 'day'
                  ? anchorDate.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
                  : formatWeekRange(monday)}
              </span>
              <button
                type="button"
                onClick={handleNext}
                title="Próximo período"
                className="grid h-8 w-8 place-items-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
              >
                <ChevronRight size={18} />
              </button>
            </div>

            <button
              type="button"
              onClick={handleToday}
              className="h-10 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 text-xs font-semibold text-zinc-700 transition hover:bg-zinc-100 cursor-pointer"
            >
              Hoje
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
            {/* Busca por Pet, Tutor ou Serviço */}
            <div className="relative min-w-[200px] lg:w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none" />
              <input
                type="text"
                placeholder="Buscar por pet, tutor ou serviço..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 pl-8 pr-7 text-xs text-zinc-800 placeholder-zinc-400 outline-none transition focus:border-teal-600 focus:bg-white"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {/* Profissional */}
            <div className="relative">
              <select
                value={selectedProfessional}
                onChange={e => setSelectedProfessional(e.target.value)}
                className="h-10 max-w-[145px] truncate cursor-pointer rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 outline-none hover:bg-zinc-50"
              >
                <option value="all">Profissional</option>
                {operators.map(op => (
                  <option key={op.id} value={op.id}>
                    {op.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Serviço */}
            <div className="relative">
              <select
                value={selectedService}
                onChange={e => setSelectedService(e.target.value)}
                className="h-10 max-w-[145px] truncate cursor-pointer rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 outline-none hover:bg-zinc-50"
              >
                <option value="all">Serviço</option>
                {services.map(svc => (
                  <option key={svc.id} value={svc.id}>
                    {svc.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Status */}
            <div className="relative">
              <select
                aria-label="Filtrar por status operacional"
                value={selectedStatus}
                onChange={e => setSelectedStatus(e.target.value)}
                className={`h-10 cursor-pointer rounded-xl border px-2.5 text-xs outline-none transition ${
                  selectedStatus === 'cancelled'
                    ? 'border-rose-300 bg-rose-50 font-semibold text-rose-800 hover:bg-rose-100/70'
                    : 'border-zinc-200 bg-white font-medium text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                <option value="all">Status</option>
                <option value="scheduled">Agendado</option>
                <option value="in_progress">Em atendimento</option>
                <option value="ready">Pronto</option>
                <option value="requested">Confirm. pendente</option>
                <option value="delivered">Concluído</option>
                <option value="cancelled">{cancelledCount > 0 ? `Cancelado (${cancelledCount})` : 'Cancelado'}</option>
              </select>
            </div>

            {/* Porte */}
            <div className="relative">
              <select
                aria-label="Filtrar por porte do pet"
                value={selectedSize}
                onChange={e => setSelectedSize(e.target.value)}
                className="h-10 cursor-pointer rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 outline-none hover:bg-zinc-50"
              >
                <option value="all">Porte</option>
                <option value="mini">Mini</option>
                <option value="small">Pequeno (P)</option>
                <option value="medium">Médio (M)</option>
                <option value="large">Grande (G)</option>
                <option value="giant">Gigante (GG)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Linha 2: Modos de Visualização à esquerda | Tipo, Pagamento, Táxi, Ocultar Concluídos + Limpar Filtros à direita */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-zinc-100">
          {/* Seletor Segmentado de Visualização (Dia, Semana, Timeline, Profissionais) */}
          <div className="flex items-center overflow-x-auto no-scrollbar max-w-full rounded-xl border border-zinc-200 bg-zinc-100/80 p-1">
            <button
              type="button"
              onClick={() => setViewMode('day')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                viewMode === 'day' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              Dia
            </button>
            <button
              type="button"
              onClick={() => setViewMode('week')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                viewMode === 'week' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              Semana
            </button>
            <button
              type="button"
              onClick={() => setViewMode('timeline')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                viewMode === 'timeline' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              Timeline
            </button>
            <button
              type="button"
              onClick={() => setViewMode('professionals')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
                viewMode === 'professionals' ? 'bg-teal-700 text-white shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              Profissionais
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            {/* Tipo: Avulso vs Pacote */}
            <select
              aria-label="Filtrar por tipo de atendimento"
              value={selectedType}
              onChange={e => setSelectedType(e.target.value as AgendaTypeFilter)}
              className="h-9 cursor-pointer rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-semibold text-zinc-700 outline-none hover:bg-zinc-50"
            >
              <option value="all">Tipo: Todos</option>
              <option value="standalone">Somente Avulsos</option>
              <option value="package">Somente Pacotes</option>
            </select>

            {/* Pagamento */}
            <select
              aria-label="Filtrar por situação de pagamento"
              value={selectedPayment}
              onChange={e => setSelectedPayment(e.target.value as AgendaPaymentFilter)}
              className="h-9 cursor-pointer rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-semibold text-zinc-700 outline-none hover:bg-zinc-50"
            >
              <option value="all">Pagamento: Todos</option>
              <option value="pending_standalone">Avulsos pendentes</option>
              <option value="pending_any">Todos pendentes</option>
              <option value="pending_package">Pacote pendente</option>
              <option value="paid">Pagos</option>
            </select>

            {/* Táxi Dog */}
            <select
              aria-label="Filtrar por Táxi Dog"
              value={selectedTaxi}
              onChange={e => setSelectedTaxi(e.target.value as AgendaTaxiFilter)}
              className="h-9 cursor-pointer rounded-xl border border-zinc-200 bg-white px-2.5 text-xs font-semibold text-zinc-700 outline-none hover:bg-zinc-50"
            >
              <option value="all">Táxi Dog: Todos</option>
              <option value="with_taxi">Com Táxi Dog</option>
              <option value="without_taxi">Sem Táxi Dog</option>
            </select>

            {/* Alternar Ocultar Concluídos */}
            <button
              type="button"
              onClick={() => setHideCompleted(prev => !prev)}
              className={`h-9 px-3.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer select-none ${
                hideCompleted
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
              }`}
              title="Ocultar atendimentos já entregues/concluídos para despoluir a agenda"
            >
              <CheckCircle2 size={14} className={hideCompleted ? 'text-emerald-600' : 'text-zinc-400'} />
              <span>{hideCompleted ? 'Concluídos ocultos' : 'Ocultar concluídos'}</span>
              {completedCount > 0 && (
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                  hideCompleted ? 'bg-emerald-200/80 text-emerald-900' : 'bg-zinc-100 text-zinc-600'
                }`}>
                  {completedCount}
                </span>
              )}
            </button>

            {!isRestrictedStaff && (
              <button
                type="button"
                onClick={() => setOpenPendingReceivables(true)}
                title="Abrir lista de todos os serviços e extras avulsos não pagos nos últimos 60 dias"
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100 transition cursor-pointer"
              >
                <Coins size={14} aria-hidden="true" />
                <span>A receber (60d)</span>
              </button>
            )}

            {/* Botão de Limpar Filtros */}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                title="Limpar todos os filtros"
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 text-xs font-semibold text-teal-700 hover:bg-teal-100 transition cursor-pointer"
              >
                <RotateCcw size={14} />
                <span>Limpar filtros</span>
              </button>
            )}
          </div>
        </div>

        {/* Linha 3: Pílulas Rápidas de 1 Clique + Contadores Financeiros */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100">
          {quickFilterPills}

          <div className="flex flex-wrap items-center gap-2 ml-auto text-xs">
            {(hasActiveFilters || hideCompleted) && (
              <span className="rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-semibold text-zinc-600 tabular-nums">
                Exibindo <strong className="text-zinc-900">{filteredItems.length}</strong> de{' '}
                <strong className="text-zinc-900">
                  {selectedStatus === 'cancelled' ? cancelledCount : nonCancelledCount}
                </strong>
                {selectedStatus === 'cancelled' ? ' cancelado(s)' : ''}
              </span>
            )}
            {filterSummary.filteredPendingStandaloneTotal > 0 && (
              <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 tabular-nums">
                Saldo avulso exibido: {money(filterSummary.filteredPendingStandaloneTotal)}
              </span>
            )}
            {filterSummary.hiddenDeliveredPendingCount > 0 && (
              <button
                type="button"
                onClick={() => setHideCompleted(false)}
                className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100 transition cursor-pointer"
              >
                {filterSummary.hiddenDeliveredPendingCount} concluído(s) avulso(s) oculto(s) · Exibir
              </button>
            )}
          </div>
        </div>
      </section>

      {/* 5. Cards de Indicadores Operacionais — Conforme Imagem 2 */}
      <section className="mb-5 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-3.5" aria-label="Indicadores operacionais">
        <div className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 sm:p-4 flex items-center gap-3 shadow-2xs">
          <div className="grid h-10 w-10 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100">
            <CalendarDays size={20} />
          </div>
          <div className="min-w-0">
            <strong className="text-xl sm:text-2xl font-black text-zinc-900 tabular-nums">{metrics.total}</strong>
            <p className="text-[11px] sm:text-xs text-zinc-500 font-medium truncate">Agendamentos</p>
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 sm:p-4 flex items-center gap-3 shadow-2xs">
          <div className="grid h-10 w-10 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700 ring-1 ring-amber-100">
            <Clock3 size={20} />
          </div>
          <div className="min-w-0">
            <strong className="text-xl sm:text-2xl font-black text-zinc-900 tabular-nums">{metrics.inCare}</strong>
            <p className="text-[11px] sm:text-xs text-zinc-500 font-medium truncate">Em atendimento</p>
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 sm:p-4 flex items-center gap-3 shadow-2xs">
          <div className="grid h-10 w-10 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-xl bg-rose-50 text-rose-600 ring-1 ring-rose-100">
            <BellRing size={20} />
          </div>
          <div className="min-w-0">
            <strong className="text-xl sm:text-2xl font-black text-zinc-900 tabular-nums">{metrics.pending}</strong>
            <p className="text-[11px] sm:text-xs text-zinc-500 font-medium truncate">Confirmações pendentes</p>
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-200/90 bg-white p-3.5 sm:p-4 flex items-center gap-3 shadow-2xs">
          <div className="grid h-10 w-10 sm:h-11 sm:w-11 shrink-0 place-items-center rounded-xl bg-teal-50 text-teal-700 ring-1 ring-teal-100">
            <CheckCircle2 size={20} />
          </div>
          <div className="min-w-0">
            <strong className="text-xl sm:text-2xl font-black text-zinc-900 tabular-nums">{metrics.ready}</strong>
            <p className="text-[11px] sm:text-xs text-zinc-500 font-medium truncate">Pets prontos</p>
          </div>
        </div>
      </section>

      {/* 6. Conteúdo Principal da Agenda (Semana + Sidebar lateral direita) */}
      {viewMode === 'week' && (
        <div className="flex flex-col 2xl:flex-row gap-4 items-stretch">
          {/* Grade de 7 Colunas (Segunda a Domingo) */}
          <div className="flex-1 min-w-0 w-full flex flex-col overflow-x-auto">
            {/* Seletor Rápido de Dias no Mobile (< md) — Conforme Imagem 2 */}
            <div className="mb-3.5 md:hidden">
              <div className="flex items-center justify-between mb-2 px-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handlePrev}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-700 shadow-2xs cursor-pointer"
                    title="Semana anterior"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={handleToday}
                    className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-bold text-teal-800 shadow-2xs cursor-pointer"
                  >
                    Hoje
                  </button>
                  <button
                    type="button"
                    onClick={handleNext}
                    className="grid h-7 w-7 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-700 shadow-2xs cursor-pointer"
                    title="Próxima semana"
                  >
                    <ChevronRight size={14} />
                  </button>
                  <span className="text-xs font-extrabold text-zinc-800 ml-1">
                    {formatWeekRange(monday)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAllWeekMobile(prev => !prev)}
                  className="text-xs font-bold text-teal-800 hover:text-teal-900 hover:underline flex items-center gap-1 cursor-pointer"
                >
                  {showAllWeekMobile ? 'Só dia →' : 'Semana toda →'}
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 rounded-2xl border border-zinc-200/90 bg-white p-1.5 shadow-2xs">
                {weekDays.map(d => {
                  const dKey = formatISOYMD(d);
                  const isSelected = formatISOYMD(anchorDate) === dKey;
                  return (
                    <button
                      key={`mob-strip-${dKey}`}
                      type="button"
                      onClick={() => setAnchorDate(d)}
                      className={`flex flex-col items-center justify-center rounded-xl py-2 px-1 transition cursor-pointer ${
                        isSelected
                          ? 'bg-teal-800 text-white shadow-xs font-bold'
                          : 'text-zinc-700 hover:bg-zinc-50'
                      }`}
                    >
                      <span className={`text-[10px] font-bold uppercase ${isSelected ? 'text-teal-100' : 'text-zinc-400'}`}>
                        {formatDayOfWeek(d).slice(0, 3)}
                      </span>
                      <strong className="text-sm font-extrabold tabular-nums mt-0.5">{d.getDate()}</strong>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-[repeat(7,minmax(168px,1fr))] gap-2 flex-1 items-stretch md:min-h-[calc(100vh-250px)]">
              {weekDays.map(dayDate => {
                const dayKey = formatISOYMD(dayDate);
                const dayList = appointmentsByDay.get(dayKey) || [];
                const isTodayActive = isCurrentDay(dayDate);
                const isSelected = formatISOYMD(anchorDate) === dayKey;
                const isVisibleOnMobile = showAllWeekMobile || isSelected;

                return (
                  <div
                    key={dayKey}
                    className={`${isVisibleOnMobile ? 'flex' : 'hidden md:flex'} flex-col h-full rounded-2xl border transition-all ${
                      isTodayActive
                        ? 'border-emerald-300 bg-emerald-50/20 shadow-xs'
                        : 'border-zinc-200/90 bg-zinc-50/50'
                    }`}
                  >
                    {/* Cabeçalho do Dia */}
                    <div
                      className={`sticky top-0 z-10 flex items-center justify-between px-2.5 py-2.5 border-b rounded-t-2xl backdrop-blur-xs ${
                        isTodayActive
                          ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                          : 'border-zinc-200/70 bg-white text-zinc-800'
                      }`}
                    >
                      <div>
                        <h3 className={`text-xs font-bold ${isTodayActive ? 'text-emerald-800' : 'text-zinc-800'}`}>
                          {formatDayOfWeek(dayDate)} {dayDate.getDate()} {dayDate.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}
                        </h3>
                        <p className="text-[10px] text-zinc-500 font-medium">
                          {dayList.length} agendamento{dayList.length !== 1 ? 's' : ''}
                        </p>
                      </div>

                      {/* Botão + rápido para adicionar agendamento neste dia */}
                      <button
                        type="button"
                        onClick={() => handleOpenNewForDay(dayDate)}
                        title={`Adicionar agendamento em ${formatShortDate(dayDate)}`}
                        className={`grid h-6 w-6 place-items-center rounded-full border transition cursor-pointer ${
                          isTodayActive
                            ? 'border-emerald-400 bg-white text-emerald-700 hover:bg-emerald-100'
                            : 'border-zinc-300 bg-zinc-50 text-zinc-600 hover:bg-white hover:border-zinc-400'
                        }`}
                      >
                        <Plus size={13} strokeWidth={2.5} />
                      </button>
                    </div>

                    {/* Lista de Atendimentos do Dia */}
                    <div className="p-1.5 flex-1 space-y-2 xl:min-h-[820px] xl:max-h-[1200px] xl:overflow-y-auto xl:overscroll-contain focus:outline-none custom-scrollbar">
                      {loading ? (
                        <div className="space-y-2 py-4">
                          <div className="h-20 bg-zinc-200/60 rounded-xl animate-pulse" />
                          <div className="h-20 bg-zinc-200/40 rounded-xl animate-pulse" />
                        </div>
                      ) : dayList.length === 0 ? (
                        <div className="grid place-items-center h-32 rounded-xl border border-dashed border-zinc-200 text-center p-3">
                          <p className="text-[11px] text-zinc-400 font-medium">Sem agendamentos</p>
                          <button
                            type="button"
                            onClick={() => handleOpenNewForDay(dayDate)}
                            className="mt-1 text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                          >
                            + Agendar
                          </button>
                        </div>
                      ) : (
                        dayList.map(item => {
                          const { displayServices, hasServiceSwap, swapLabel, diffTotal } = summarizeAppointmentServices(
                            item.services,
                            item.stageHistory,
                          );
                          const hasFooterTags = Boolean(item.isPaid || isPackageCoveredAppointment(item) || hasServiceSwap || item.transport?.enabled || amountToCharge(item) > 0);

                          return (
                            <article
                              key={item.id}
                              onClick={() => setSelectedAppointment(item)}
                              className={`group relative rounded-xl border border-zinc-200/90 bg-white px-2.5 py-2 shadow-2xs hover:border-teal-300 hover:shadow-md transition cursor-pointer select-none ${getCardBorderStripe(
                                item.status,
                              )}`}
                            >
                              {/* 1. Topo do Card: Horário + Nome do Pet + Status (sem cortar o nome) */}
                              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
                                <div className="flex min-w-0 items-baseline gap-1">
                                  <span className="shrink-0 text-[11px] font-bold text-zinc-900 tabular-nums">
                                    {timeStr(item.startsAt)}
                                  </span>
                                  <h4 className="text-[12.5px] font-bold leading-tight text-zinc-950 break-words">
                                    {item.pet?.name}
                                  </h4>
                                </div>
                                <div className="ml-auto flex shrink-0 items-center gap-1">
                                  {item.source === 'client_portal' && (
                                    <span
                                      title="Agendado online pelo cliente"
                                      className="inline-flex items-center gap-0.5 rounded-md border border-teal-200 bg-teal-50 px-1 py-0.5 text-[9px] font-bold text-teal-800 whitespace-nowrap"
                                    >
                                      Online
                                    </span>
                                  )}
                                  {renderStatusBadge(item.status, item, true)}
                                </div>
                              </div>

                              {/* 2. Serviços: 1 item por serviço com quebra de linha completa (sem truncar) */}
                              <div className="mb-2 space-y-0.5">
                                {(displayServices.length > 0 ? displayServices.slice(0, 4) : [{ id: 'fallback', nameSnapshot: 'Serviço' }]).map(s => (
                                  <div key={s.id} className="flex min-w-0 items-start gap-1.5 text-[11px] text-zinc-600">
                                    <Scissors size={11} className="mt-0.5 shrink-0 text-zinc-400" aria-hidden="true" />
                                    <span className="min-w-0 flex-1 font-medium leading-snug text-zinc-700 break-words">
                                      {formatSwapText(s.nameSnapshot)}
                                    </span>
                                  </div>
                                ))}
                                {displayServices.length > 4 && (
                                  <p className="pl-4 text-[10px] font-medium text-zinc-400">
                                    +{displayServices.length - 4} serviço(s)
                                  </p>
                                )}
                              </div>

                              {/* 3. Profissional / Avatar compacto + ações rápidas apenas quando visíveis */}
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                  <PetAvatar pet={item.pet} size="xs" />
                                  <span
                                    className="min-w-0 flex-1 text-[11px] font-medium leading-tight text-zinc-600 break-words"
                                    title={item.professional?.name || 'Equipe'}
                                  >
                                    {item.professional?.name || 'Equipe'}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-0.5 sm:hidden sm:group-hover:flex group-focus-within:flex">
                                  {item.stagePhotoUrl && (
                                    <span title="Foto da etapa registrada" className="p-0.5 text-teal-700">
                                      <Camera size={11} />
                                    </span>
                                  )}
                                  {!['cancelled', 'no_show'].includes(item.status) && (
                                    <button
                                      type="button"
                                      onClick={e => {
                                        e.stopPropagation();
                                        setAppointmentToReschedule(item);
                                      }}
                                      title={item.status === 'delivered' ? 'Ajustar data de atendimento concluído' : 'Reagendar horário'}
                                      aria-label={`${item.status === 'delivered' ? 'Ajustar data de' : 'Reagendar'} ${item.pet?.name || 'atendimento'}`}
                                      className="grid h-6 w-6 place-items-center rounded text-zinc-400 hover:bg-teal-50 hover:text-teal-800 transition cursor-pointer"
                                    >
                                      <CalendarDays size={11} />
                                    </button>
                                  )}
                                  {item.status !== 'delivered' && item.status !== 'cancelled' && (
                                    <button
                                      type="button"
                                      onClick={e => {
                                        e.stopPropagation();
                                        setAppointmentToCancel(item);
                                      }}
                                      title="Cancelar agendamento"
                                      aria-label={`Cancelar ${item.pet?.name || 'atendimento'}`}
                                      className="grid h-6 w-6 place-items-center rounded text-zinc-400 hover:bg-rose-50 hover:text-rose-700 transition cursor-pointer"
                                    >
                                      <XCircle size={11} />
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* 4. Rodapé compacto: Pago · Pacote · Táxi Dog sem quebra de linha */}
                              {hasFooterTags && (
                                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-zinc-100 pt-1.5">
                                  {renderPaidBadge(item, true)}
                                  {renderChargeBadge(item)}
                                  {renderPackageBadge(item, true)}
                                  {hasServiceSwap && (
                                    <span
                                      title={swapLabel || 'Serviço do pacote foi trocado neste atendimento'}
                                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800"
                                    >
                                      <RefreshCw size={10} aria-hidden="true" />
                                      <span>{diffTotal > 0 ? `Trocado · +${money(diffTotal)}` : 'Serviço trocado'}</span>
                                    </span>
                                  )}
                                  {item.transport?.enabled && (
                                    <span
                                      title={`Transporte (${item.transport.mode === 'pickup' || item.transport.mode === 'pickup_only' ? 'Apenas Buscar' : item.transport.mode === 'dropoff' || item.transport.mode === 'dropoff_only' ? 'Apenas Levar' : 'Buscar e Levar'})${item.transport.address ? ` · ${item.transport.address}` : ''}`}
                                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                                    >
                                      <Car size={10} className="text-amber-600" aria-hidden="true" />
                                      <span>Táxi Dog</span>
                                    </span>
                                  )}
                                </div>
                              )}
                            </article>
                          );
                        })
                      )}
                      {!loading && dayList.length > 0 && <p className="py-2 text-center text-[10px] text-zinc-500">Exibindo todos os {dayList.length} agendamentos ↕</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Barra Lateral Direita: Insights, Visão da Semana e Horários Livres */}
          <aside className="w-full 2xl:w-72 shrink-0 space-y-4">
            {/* Widget 1: Visão da semana (Mini Gráfico de Barras) */}
            <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs">
              <h3 className="text-xs font-bold text-zinc-800 uppercase tracking-wider mb-3">
                Visão da semana
              </h3>

              <div className="flex items-end justify-between gap-1.5 h-24 pt-2 px-1">
                {weekDays.map(d => {
                  const dayKey = formatISOYMD(d);
                  const count = appointmentsByDay.get(dayKey)?.length || 0;
                  const isPeak = isCurrentDay(d);
                  const heightPct = Math.min(100, (count / (busiestDayInsight.count || 1)) * 100);

                  return (
                    <div key={dayKey} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
                      <div
                        className={`w-full rounded-t-md transition-all ${
                          isPeak ? 'bg-teal-700' : 'bg-teal-100 hover:bg-teal-200'
                        }`}
                        style={{ height: `${heightPct}%` }}
                        title={`${formatDayOfWeek(d)}: ${count} agendamento(s)`}
                      />
                      <span className={`text-[10px] font-semibold ${isPeak ? 'text-teal-900 font-bold' : 'text-zinc-500'}`}>
                        {formatDayOfWeek(d).slice(0, 3)}
                      </span>
                      <span className="text-[9px] text-zinc-400 tabular-nums">{d.getDate()}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Widget 2: Principais Insights */}
            <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs">
              <h3 className="text-xs font-bold text-zinc-800 uppercase tracking-wider mb-3">
                Principais insights
              </h3>

              <div className="space-y-3">
                {/* Item 1: Dia mais movimentado */}
                <div className="flex items-start gap-2.5 p-2 rounded-xl hover:bg-zinc-50 transition cursor-pointer">
                  <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-sky-50 text-sky-700 mt-0.5">
                    <BarChart3 size={14} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-zinc-800 truncate">
                      {busiestDayInsight.dayName} é o dia mais movimentado
                    </p>
                    <p className="text-[11px] text-zinc-500">
                      {busiestDayInsight.count} agendamentos no período selecionado
                    </p>
                  </div>
                  <ChevronRight size={14} className="text-zinc-400 mt-1" />
                </div>

                {/* Item 3: Confirmações pendentes */}
                <div className="flex items-start gap-2.5 p-2 rounded-xl hover:bg-zinc-50 transition cursor-pointer">
                  <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-rose-50 text-rose-700 mt-0.5">
                    <BellRing size={14} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-zinc-800 truncate">
                      {metrics.pending} confirmações pendentes
                    </p>
                    <p className="text-[11px] text-zinc-500">No período selecionado</p>
                  </div>
                  <ChevronRight size={14} className="text-zinc-400 mt-1" />
                </div>

                {/* Item 4: Pets prontos para buscar */}
                <div className="flex items-start gap-2.5 p-2 rounded-xl hover:bg-zinc-50 transition cursor-pointer">
                  <div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-emerald-50 text-emerald-700 mt-0.5">
                    <PawPrint size={14} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-zinc-800 truncate">
                      {metrics.ready} pets prontos
                    </p>
                    <p className="text-[11px] text-zinc-500">{items.filter(i => i.status === 'ready').map(i => i.pet.name).join(', ') || 'Nenhum pet aguardando retirada'}</p>
                  </div>
                  <ChevronRight size={14} className="text-zinc-400 mt-1" />
                </div>

              </div>
            </div>

            <TaxiDogWidget
              appointments={filteredItems}
              onSelectAppointment={setSelectedAppointment}
              onChangeStatus={changeStatus}
              title="Táxi Dog · Coletas & Entregas"
              subtitle="Coletas e entregas agendadas na semana"
            />
          </aside>
        </div>
      )}

      {/* 5. Visualização em Modo DIA */}
      {viewMode === 'day' && (
        <div className="flex flex-col 2xl:flex-row gap-4 items-stretch">
          <section className="@container flex-1 min-w-0 w-full pc-panel overflow-hidden bg-white rounded-2xl border border-zinc-200" aria-label="Atendimentos do dia">
          <div className="px-5 py-4 border-b border-zinc-200 flex flex-wrap items-center justify-between gap-3 bg-white">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <CalendarDays size={17} className="text-teal-700 shrink-0" aria-hidden="true" />
              <h2 className="text-base font-bold text-zinc-900">
                Atendimentos de {anchorDate.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}
              </h2>
              <span className="rounded-md border border-zinc-200 bg-zinc-100 px-2 py-0.5 text-[11px] font-semibold text-zinc-600">
                {filteredItems.length} programado{filteredItems.length !== 1 ? 's' : ''}
              </span>
              {filteredItems.filter(item => ['ready', 'delivered'].includes(item.status) && amountToCharge(item) > 0).length > 0 && (
                <span className="rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                  {filteredItems.filter(item => ['ready', 'delivered'].includes(item.status) && amountToCharge(item) > 0).length} a cobrar
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => handleOpenNewForDay(anchorDate)}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-teal-800 px-4 text-xs font-semibold text-white hover:bg-teal-900 transition cursor-pointer shadow-2xs"
            >
              <Plus size={14} strokeWidth={2.5} /> Novo agendamento
            </button>
          </div>

          {loading ? (
            <ListSkeleton rows={4} />
          ) : filteredItems.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="Nenhum atendimento neste dia"
              description="Não encontramos atendimentos agendados para a data selecionada."
              action={
                <button
                  type="button"
                  onClick={() => handleOpenNewForDay(anchorDate)}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800"
                >
                  <Plus size={14} className="inline mr-1" /> Criar agendamento
                </button>
              }
            />
          ) : (
            <div className="divide-y divide-zinc-200">
              {filteredItems.map(item => {
                const steps = getAppointmentSteps(item);
                const isDelivered = item.status === 'delivered';
                const currentStepIdx = isDelivered ? steps.length : steps.findIndex(s => s.key === item.status);
                const isInCare = currentStepIdx !== -1 && !isDelivered;
                const isPendingArrival = item.status === 'scheduled' || item.status === 'confirmed' || item.status === 'requested';
                const { displayServices, hasServiceSwap, swapLabel, diffTotal } = summarizeAppointmentServices(
                  item.services,
                  item.stageHistory,
                );
                const avulsoTotal = item.services
                  .filter(s => s.coverageStatus !== 'reserved' && s.coverageStatus !== 'consumed' && !isPackageSwapDiffService(s))
                  .reduce((sum, s) => sum + Math.max(0, Number(s.priceSnapshot || 0) - Number(s.coveredAmount || 0)), 0);
                const visibleServicesLabel = displayServices.map(s => formatSwapText(s.nameSnapshot)).join(' + ') || 'Serviço';
                const needsPaymentNow = ['ready', 'delivered'].includes(item.status) && amountToCharge(item) > 0;
                const earlyAddonPayment = !needsPaymentNow && canChargeExtraEarly(item);
                const managementOpen = expandedManagementId === item.id;
                const commissionEntries = (item.stageHistory || []).filter(entry =>
                  !entry.skipped && !entry.rescheduledFrom &&
                  ((entry.kind === 'service_added' &&
                    entry.serviceId !== PACKAGE_UPGRADE_SERVICE_ID &&
                    (Number(entry.commissionAmount || 0) > 0 || Boolean(entry.operatorId) || Boolean(entry.commissionRecipientName))) ||
                    (!entry.kind && trackedStageKeys.has(entry.status))),
                );
                const canAddService = !['cancelled', 'no_show'].includes(item.status) && (item.status !== 'delivered' || canManageCommissions);

                const nextAction = (() => {
                  if (isPendingArrival) {
                    return { status: steps[0]?.key || 'checked_in', label: 'Iniciar Check-in', title: 'Fazer check-in (receber pet)' };
                  }
                  if (isInCare && currentStepIdx < steps.length - 1) {
                    const nextStep = steps[currentStepIdx + 1];
                    return { status: nextStep.key, label: 'Avançar etapa', title: `Avançar para: ${nextStep.label}` };
                  }
                  if (isInCare && currentStepIdx === steps.length - 1) {
                    return { status: 'delivered', label: 'Concluir entrega', title: 'Marcar como Concluído e Entregue' };
                  }
                  return null;
                })();

                return (
                  <article
                    key={item.id}
                    className="px-4 py-3 hover:bg-teal-50/35 transition"
                  >
                    <div className="flex min-h-[84px] flex-col gap-3 @min-[820px]:flex-row @min-[820px]:items-center">
                    {/* Bloco Esquerdo: Horário + Avatar + Dados do Pet */}
                    <div className="flex items-center gap-3 min-w-0 shrink-0 @min-[820px]:w-[250px] @min-[1120px]:w-[300px]">
                      <button
                        type="button"
                        onClick={() => setSelectedAppointment(item)}
                        aria-label={`Abrir atendimento de ${item.pet?.name || 'pet'} às ${timeStr(item.startsAt)}`}
                        className="flex shrink-0 flex-col items-start gap-0.5 rounded-lg px-1 py-1 min-w-[56px] text-left hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-teal-700 cursor-pointer"
                      >
                        <span className="text-base font-bold tabular-nums text-zinc-900">
                          {timeStr(item.startsAt)}
                        </span>
                        <span className="text-xs tabular-nums text-zinc-500">
                          até {timeStr(item.endsAt)}
                        </span>
                      </button>

                      <div className="shrink-0 relative">
                        <button
                          type="button"
                          onClick={() => setSelectedAppointment(item)}
                          className="block rounded-full cursor-pointer focus-visible:outline-2 focus-visible:outline-teal-700"
                          title="Abrir ficha do atendimento"
                        >
                          <PetAvatar pet={item.pet} size="md" />
                        </button>
                        {item.stagePhotoUrl && (
                          <button
                            type="button"
                            onClick={() => openStageModal(item)}
                            title="Ver/trocar foto enviada"
                            className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full border-2 border-white bg-teal-700 text-white shadow-xs cursor-pointer"
                          >
                            <Camera size={10} />
                          </button>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedAppointment(item)}
                            className="text-base font-bold text-zinc-950 hover:text-teal-800 transition cursor-pointer text-left"
                          >
                            {item.pet?.name}
                          </button>
                          {item.pet?.sex === 'male' && (
                            <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-sky-700" title="Macho (gravata/adereço azul)">
                              ♂ Macho
                            </span>
                          )}
                          {item.pet?.sex === 'female' && (
                            <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-rose-700" title="Fêmea (laço/adereço rosa)">
                              ♀ Fêmea
                            </span>
                          )}
                        </div>

                        <p className="text-[13px] text-zinc-600 truncate" title={`Tutor: ${item.customer?.name}`}>
                          Tutor: {item.customer?.name}
                        </p>

                        <p className="flex items-start gap-1.5 text-[13px] text-zinc-700 font-medium leading-snug">
                          <Scissors size={11} className="mt-0.5 shrink-0 text-zinc-400" aria-hidden="true" />
                          <span className="min-w-0 flex-1 break-words">
                            {visibleServicesLabel}
                            {avulsoTotal > 0 && (
                              <strong className="ml-1 font-semibold text-zinc-900">· {money(avulsoTotal)}</strong>
                            )}
                          </span>
                        </p>

                        <p className="flex items-center gap-1.5 text-[13px] text-zinc-600 truncate">
                          <UserRound size={11} className="shrink-0 text-zinc-400" aria-hidden="true" />
                          <span className="truncate">{item.professional?.name || 'Profissional a definir'}</span>
                        </p>

                        {item.stageNotes && (
                          <p className="mt-0.5 rounded bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-700 truncate max-w-full" title={item.stageNotes}>
                            Recado: &quot;{item.stageNotes}&quot;
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Bloco Central: Status + Stepper Horizontal Conectado + Tags Compactas */}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-3 @min-[820px]:flex-nowrap">
                        <div className="flex w-full shrink-0 flex-wrap items-start gap-1.5 @min-[820px]:w-[130px] @min-[1120px]:w-[170px]">
                          {renderStatusBadge(item.status, item, false)}
                          {item.source === 'client_portal' && (
                            <span
                              title="Agendado online pelo cliente"
                              className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-800 whitespace-nowrap"
                            >
                              <Globe size={11} className="text-teal-700" aria-hidden="true" />
                              Online
                            </span>
                          )}
                          {renderChargeBadge(item)}
                          {renderPaidBadge(item, true)}
                          {renderPackageBadge(item, false)}
                          {hasServiceSwap && (
                            <span
                              title={swapLabel || 'Serviço do pacote foi trocado neste atendimento'}
                              className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-800 whitespace-nowrap"
                            >
                              <RefreshCw size={11} className="text-indigo-700" aria-hidden="true" />
                              {diffTotal > 0 ? `Trocado · +${money(diffTotal)}` : 'Serviço trocado'}
                            </span>
                          )}
                          {item.transport?.enabled && (
                            <span title={`Transporte (${item.transport.mode === 'pickup' || item.transport.mode === 'pickup_only' ? 'Apenas Buscar' : item.transport.mode === 'dropoff' || item.transport.mode === 'dropoff_only' ? 'Apenas Levar' : 'Buscar e Levar'})${item.transport.address ? ` · ${item.transport.address}` : ''}`}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap">
                              <Car size={11} className="text-amber-600" aria-hidden="true" /> Táxi Dog
                              {!item.transport.coveredByPackage && item.transport.fee > 0 ? ` · ${money(item.transport.fee)}` : ''}
                            </span>
                          )}
                        </div>

                        {item.status !== 'cancelled' && item.status !== 'no_show' && (
                          <div className="flex flex-1 min-w-[240px] @min-[820px]:min-w-0 items-start">
                            {steps.map((step, idx) => {
                              const done = isDelivered || (currentStepIdx !== -1 && idx <= currentStepIdx);
                              const current = !isDelivered && idx === currentStepIdx;
                              const connectorDone = isDelivered || (currentStepIdx !== -1 && idx < currentStepIdx);
                              const isLast = idx === steps.length - 1;
                              const assignedEntry = [...(item.stageHistory || [])].reverse().find(entry => entry.status === step.key && entry.operatorId && !entry.skipped);
                              const assignedName = assignedEntry?.operatorName || operators.find(op => op.id === assignedEntry?.operatorId)?.name;

                              return (
                                <div key={step.key} className="flex flex-1 items-start last:flex-none min-w-0">
                                  <button
                                    type="button"
                                    disabled={updatingId === item.id || (isDelivered && !(canManageCommissions && trackedStageKeys.has(step.key)))}
                                    onClick={() => handleStageClick(item, step.key, step.label)}
                                    title={canManageCommissions && trackedStageKeys.has(step.key) ? `Apontar funcionário em: ${step.label}` : `Mudar para: ${step.label}`}
                                    className="group/step flex flex-col items-center gap-1.5 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-teal-700"
                                  >
                                    <span
                                      className={`h-3.5 w-3.5 rounded-full transition-all ${
                                        current
                                          ? step.key === 'ready'
                                            ? 'bg-emerald-600 ring-4 ring-emerald-100'
                                            : 'bg-teal-700 ring-4 ring-teal-100'
                                          : done
                                            ? 'bg-teal-700'
                                            : 'border-2 border-zinc-300 bg-white group-hover/step:border-teal-500'
                                      }`}
                                    />
                                    <span
                                      className={`text-xs whitespace-nowrap leading-none ${
                                        current
                                          ? 'font-bold text-zinc-900'
                                          : done
                                            ? 'font-semibold text-teal-800'
                                            : 'font-medium text-zinc-400 group-hover/step:text-zinc-600'
                                      }`}
                                    >
                                      {step.label}
                                    </span>
                                    {assignedName && <span className="max-w-24 truncate text-[10px] font-semibold text-teal-700" title={`Responsável: ${assignedName}`}>{assignedName}</span>}
                                  </button>
                                  {!isLast && (
                                    <div
                                      className={`mt-[6px] h-[1.5px] flex-1 min-w-[12px] mx-1 ${
                                        connectorDone ? 'bg-teal-700' : 'bg-zinc-200'
                                      }`}
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                    </div>

                    {/* Bloco Direito: Foto · Avisar · Avançar etapa > */}
                    <div className="flex shrink-0 items-center gap-3">
                      <div className="flex shrink-0 flex-col gap-1" aria-label="Ações rápidas do atendimento">
                      {!['cancelled', 'no_show'].includes(item.status) && (
                        <button
                          type="button"
                          aria-expanded={managementOpen}
                          aria-controls={`agenda-manage-${item.id}`}
                          aria-label={`Gerenciar atendimento de ${item.pet?.name || 'pet'}`}
                          title="Gerenciar serviços e comissões"
                          onClick={() => {
                            setExpandedManagementId(managementOpen ? null : item.id);
                            setManagementTab('service');
                            setExtraServiceId('');
                            setExtraServicePrice('');
                            setExtraServiceRecipientId('');
                            setExtraServiceChargeMode('charge_at_checkout');
                            setReopenReason('');
                          }}
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${managementOpen ? 'border-teal-300 bg-teal-50 text-teal-900' : 'border-zinc-200 bg-white text-zinc-600 hover:border-teal-300 hover:bg-teal-50'}`}
                        >
                          <SlidersHorizontal size={15} aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openStageModal(item)}
                        aria-label={`${item.stagePhotoUrl ? 'Ver ou trocar' : 'Enviar'} foto de ${item.pet?.name || 'pet'}`}
                        title={item.stagePhotoUrl ? 'Ver ou trocar foto' : 'Enviar foto'}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 hover:border-teal-300 hover:bg-teal-50 transition cursor-pointer focus-visible:outline-2 focus-visible:outline-teal-700"
                      >
                        <Camera size={15} aria-hidden="true" />
                      </button>

                      {!(item.status === 'ready' && hasTaxiDogReturn(item)) && (
                        <button
                          type="button"
                          disabled={notifyingId === item.id}
                          onClick={() => notifyTutorWhatsApp(item)}
                          aria-label={item.status === 'ready' ? `Avisar tutor para buscar ${item.pet?.name || 'pet'}` : `Avisar tutor de ${item.pet?.name || 'pet'}`}
                          title={item.status === 'ready' ? 'Avisar tutor para buscar' : 'Avisar tutor'}
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition cursor-pointer focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-50 ${
                            item.status === 'ready'
                              ? 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs'
                              : 'border-zinc-200 bg-white text-zinc-600 hover:border-teal-300 hover:bg-teal-50'
                          }`}
                        >
                          {notifyingId === item.id ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <BellRing size={15} aria-hidden="true" />}
                        </button>
                      )}
                      </div>

                      {needsPaymentNow ? (
                        <button type="button" disabled={chargingId === item.id}
                          onClick={() => handleChargeAppointment(item, false)}
                          title="Abrir cobrança deste atendimento"
                          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-rose-700 px-3 text-xs font-bold text-white hover:bg-rose-800 transition cursor-pointer disabled:opacity-50">
                          {chargingId === item.id ? <Loader2 size={14} className="animate-spin" /> : <CreditCard size={14} />}
                          Cobrar {money(amountToCharge(item))}
                        </button>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          {earlyAddonPayment && (
                            <button type="button" disabled={chargingId === item.id}
                              onClick={() => handleChargeAppointment(item, false, true)}
                              title="Cobrar serviço extra ou diferença agora"
                              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-amber-600 px-3 text-xs font-bold text-white hover:bg-amber-700 transition cursor-pointer disabled:opacity-50">
                              {chargingId === item.id ? <Loader2 size={14} className="animate-spin" /> : <CreditCard size={14} />}
                              Cobrar {money(amountToCharge(item))}
                            </button>
                          )}
                          {nextAction ? (
                            <button
                              type="button"
                              disabled={updatingId === item.id}
                              onClick={() => handleStageClick(item, nextAction.status, getStageLabel(nextAction.status, item.customStages))}
                              title={nextAction.title}
                              className="inline-flex h-10 items-center gap-1 rounded-xl bg-teal-800 px-3.5 text-xs font-semibold text-white hover:bg-teal-900 transition cursor-pointer shadow-2xs disabled:opacity-50"
                            >
                              <span>{nextAction.label}</span>
                              <ChevronRight size={14} aria-hidden="true" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSelectedAppointment(item)}
                              className="inline-flex h-10 items-center gap-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 transition cursor-pointer"
                            >
                              Ver ficha
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    </div>
                    {managementOpen && (
                      <div id={`agenda-manage-${item.id}`} className="mt-4 overflow-hidden rounded-2xl border border-teal-200 bg-gradient-to-br from-white via-white to-teal-50/60 shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-teal-100 px-4 py-3 sm:px-5">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-zinc-900">Gerenciar atendimento de {item.pet?.name || 'pet'}</p>
                            <p className="text-xs text-zinc-500">Adicione serviços e confira quem recebe cada comissão.</p>
                          </div>
                          <div role="group" aria-label="Ações do atendimento" className="inline-flex rounded-xl border border-zinc-200 bg-zinc-50 p-1">
                            <button type="button" aria-pressed={managementTab === 'service'} onClick={() => setManagementTab('service')}
                              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition ${managementTab === 'service' ? 'bg-teal-700 text-white shadow-sm' : 'text-zinc-600 hover:bg-white'}`}>
                              <Plus size={13} aria-hidden="true" /> Serviço
                            </button>
                            <button type="button" aria-pressed={managementTab === 'commissions'} onClick={() => setManagementTab('commissions')}
                              className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-bold transition ${managementTab === 'commissions' ? 'bg-teal-700 text-white shadow-sm' : 'text-zinc-600 hover:bg-white'}`}>
                              <Coins size={13} aria-hidden="true" /> Comissões
                            </button>
                          </div>
                        </div>
                        <div className="p-4 sm:p-5">
                          {item.status === 'delivered' && (
                            <div className="mb-4 flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 lg:flex-row lg:items-end">
                              <div className="min-w-0 flex-1">
                                <label htmlFor={`reopen-reason-${item.id}`} className="block text-xs font-bold text-amber-950">Reabrir atendimento concluído</label>
                                <p className="mt-0.5 text-xs text-amber-900">Use para corrigir o atendimento ou incluir Táxi Dog. Pagamentos e sessões de pacote permanecem registrados.</p>
                                <input id={`reopen-reason-${item.id}`} value={reopenReason} onChange={event => setReopenReason(event.target.value)}
                                  maxLength={300} placeholder="Informe o motivo da correção (mínimo 10 caracteres)"
                                  className="mt-2 h-10 w-full rounded-lg border border-amber-300 bg-white px-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-100" />
                              </div>
                              <button type="button" disabled={reopeningId === item.id || reopenReason.trim().length < 10} onClick={() => void reopenAppointment(item)}
                                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-amber-900 px-3 text-xs font-bold text-white transition hover:bg-amber-950 disabled:cursor-not-allowed disabled:opacity-50">
                                {reopeningId === item.id ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} Reabrir para corrigir
                              </button>
                            </div>
                          )}
                          {managementTab === 'service' ? (
                            canAddService ? (
                              <form onSubmit={event => { event.preventDefault(); void handleAddExtraService(item); }} className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(130px,1fr)_minmax(200px,1fr)_auto] lg:items-end">
                                <label className="block text-xs font-semibold text-zinc-700">Serviço adicional
                                  <select required value={extraServiceId} onChange={event => {
                                    const nextId = event.target.value;
                                    setExtraServiceId(nextId);
                                    const selected = services.find(service => service.id === nextId);
                                    setExtraServicePrice(selected ? String(getEffectiveServicePrice(selected, item.pet).price) : '');
                                    setExtraServiceRecipientId('');
                                  }} className="mt-1.5 h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm font-normal text-zinc-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-100">
                                    <option value="">Selecione um serviço</option>
                                    {services.filter(service => service.active).map(service => <option key={service.id} value={service.id}>{service.name} · {money(getEffectiveServicePrice(service, item.pet).price)}</option>)}
                                  </select>
                                </label>
                                <label className="block text-xs font-semibold text-zinc-700">Valor a cobrar (R$)
                                  <input type="number" min="0" step="0.01" required value={extraServicePrice} onChange={event => setExtraServicePrice(event.target.value)}
                                    className="mt-1.5 h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm font-normal text-zinc-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-100" />
                                </label>
                                {canManageCommissions && (
                                  <label className="block text-xs font-semibold text-zinc-700">Funcionário da comissão{services.find(service => service.id === extraServiceId)?.commissionOnAdd ? ' *' : ''}
                                    <select value={extraServiceRecipientId} required={Boolean(services.find(service => service.id === extraServiceId)?.commissionOnAdd)} onChange={event => setExtraServiceRecipientId(event.target.value)}
                                      className="mt-1.5 h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 text-sm font-normal text-zinc-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-100">
                                      <option value="">Selecione{services.find(service => service.id === extraServiceId)?.commissionOnAdd ? ' o responsável' : ' (opcional)'}</option>
                                      {operators.filter(op => op.active).map(op => <option key={op.id} value={op.id}>{op.name}</option>)}
                                    </select>
                                  </label>
                                )}
                                <button type="submit" disabled={savingExtraService || !extraServiceId} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 text-xs font-bold text-white transition hover:bg-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-50">
                                  {savingExtraService ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Adicionar serviço
                                </button>
                                {(() => {
                                  const pendingPkg = getPendingPackageContract(item);
                                  const allowImmediateCharge = canAddServiceAndChargeNow(item);
                                  const effectiveMode =
                                    extraServiceChargeMode === 'add_to_package' && !pendingPkg
                                      ? 'charge_at_checkout'
                                      : extraServiceChargeMode === 'charge_now' && !allowImmediateCharge
                                      ? 'charge_at_checkout'
                                      : extraServiceChargeMode;
                                  return (
                                    <div className="lg:col-span-full flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2">
                                      <span className="text-[11px] font-bold text-zinc-700">Como cobrar:</span>
                                      <button
                                        type="button"
                                        onClick={() => setExtraServiceChargeMode('charge_at_checkout')}
                                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${effectiveMode === 'charge_at_checkout' ? 'border-teal-600 bg-teal-50 text-teal-900' : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'}`}
                                      >
                                        Na saída (checkout)
                                      </button>
                                      {allowImmediateCharge && (
                                        <button
                                          type="button"
                                          onClick={() => setExtraServiceChargeMode('charge_now')}
                                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${effectiveMode === 'charge_now' ? 'border-amber-600 bg-amber-50 text-amber-900' : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'}`}
                                        >
                                          Cobrar agora
                                        </button>
                                      )}
                                      {pendingPkg && (
                                        <button
                                          type="button"
                                          onClick={() => setExtraServiceChargeMode('add_to_package')}
                                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${effectiveMode === 'add_to_package' ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'}`}
                                        >
                                          Somar no pacote pendente
                                        </button>
                                      )}
                                      {!allowImmediateCharge && (
                                        <span className="text-[11px] text-zinc-500">Serviço principal em aberto · cobrança conjunta na saída.</span>
                                      )}
                                    </div>
                                  );
                                })()}
                                {services.find(service => service.id === extraServiceId)?.commissionOnAdd && (
                                  <p className="text-xs text-teal-800 lg:col-span-full">Comissão prevista: {money(services.find(service => service.id === extraServiceId)?.commissionAmount || 0)}. O registro ficará no histórico do atendimento.</p>
                                )}
                              </form>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                                <span>Para incluir um serviço após a conclusão, entre com o PIN administrativo.</span>
                                {item.status === 'delivered' && <button type="button" onClick={() => openOperatorModal()} className="rounded-lg bg-amber-900 px-3 py-2 font-bold text-white hover:bg-amber-950">Entrar com PIN</button>}
                              </div>
                            )
                          ) : (
                            <div className="space-y-3">
                              <p className="text-xs text-zinc-600">A correção altera o responsável no histórico e no relatório de comissões. Requer PIN administrativo.</p>
                              {commissionEntries.length > 0 ? (
                                <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                                  {commissionEntries.map((entry, index) => {
                                    const label = entry.kind === 'service_added' ? (entry.label || 'Serviço adicional') : getStageLabel(entry.status, item.customStages);
                                    const recipient = entry.commissionRecipientName || entry.operatorName || operators.find(op => op.id === entry.operatorId)?.name || 'A definir';
                                    return (
                                      <div key={`${entry.appointmentServiceId || entry.status}-${index}`} className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white p-3">
                                        <div className="min-w-0">
                                          <p className="truncate text-xs font-bold text-zinc-900" title={label}>{label}</p>
                                          <p className="mt-1 truncate text-xs text-zinc-600" title={recipient}>Responsável: <strong className="text-teal-800">{recipient}</strong></p>
                                          {entry.commissionAmount != null && Number(entry.commissionAmount) > 0 && <p className="mt-1 text-[11px] font-semibold text-teal-700">{money(entry.commissionAmount)}</p>}
                                        </div>
                                        <button type="button" onClick={() => openHistoryCommissionCorrection(item, entry, label)} aria-label={`Corrigir comissão de ${label}`}
                                          className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 text-xs font-bold text-teal-800 hover:bg-teal-100 focus-visible:outline-2 focus-visible:outline-teal-700">
                                          {canManageCommissions ? <Coins size={13} /> : <Lock size={13} />} Corrigir
                                        </button>
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : (
                                <div className="rounded-xl border border-dashed border-zinc-300 bg-white px-4 py-5 text-center text-xs text-zinc-500">Ainda não há etapas ou serviços com comissão para corrigir.</div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
          </section>
          <aside className="w-full 2xl:w-80 shrink-0">
            <TaxiDogWidget
              appointments={filteredItems}
              onSelectAppointment={setSelectedAppointment}
              onChangeStatus={changeStatus}
              title="Táxi Dog do Dia"
              subtitle={`Coletas e entregas em ${formatShortDate(anchorDate)}`}
              dateLabel={formatShortDate(anchorDate)}
            />
          </aside>
        </div>
      )}

      {/* 6. Visualização em Modo TIMELINE / HORÁRIOS */}
      {viewMode === 'timeline' && (
        <section className="pc-panel bg-white rounded-2xl border border-zinc-200 p-5" aria-label="Linha do tempo">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-bold text-zinc-800">
              Linha do Tempo de Atendimentos ({formatWeekRange(monday)})
            </h2>
            <span className="text-xs text-zinc-500">Visualização de fluxo por horário</span>
          </div>

          <div className="space-y-4">
            {weekDays.map(d => {
              const dayKey = formatISOYMD(d);
              const dayList = appointmentsByDay.get(dayKey) || [];

              return (
                <div key={dayKey} className="border-b border-zinc-100 pb-3 last:border-0">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-xs font-bold text-zinc-800 min-w-[90px]">
                      {formatDayOfWeek(d)} {d.getDate()} {d.toLocaleDateString('pt-BR', { month: 'short' })}
                    </span>
                    <span className="text-[11px] text-zinc-400">({dayList.length} agendamentos)</span>
                  </div>

                  {dayList.length === 0 ? (
                    <div className="text-[11px] text-zinc-400 italic pl-2">Nenhum atendimento</div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {dayList.map(item => {
                        const { displayServices, hasServiceSwap, swapLabel } = summarizeAppointmentServices(
                          item.services,
                          item.stageHistory,
                        );
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setSelectedAppointment(item)}
                            className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50/80 px-3 py-1.5 text-left hover:bg-white hover:border-teal-400 hover:shadow-xs transition cursor-pointer"
                          >
                            <span className="text-xs font-bold text-zinc-900">{timeStr(item.startsAt)}</span>
                            <span className="text-xs font-semibold text-teal-800">{item.pet?.name}</span>
                            <span className="text-[11px] text-zinc-500 truncate max-w-[140px]">
                              {displayServices.map(s => formatSwapText(s.nameSnapshot)).join(' + ')}
                            </span>
                            {hasServiceSwap && (
                              <span title={swapLabel || 'Serviço trocado'} className="inline-flex items-center text-indigo-700">
                                <RefreshCw size={11} aria-hidden="true" />
                              </span>
                            )}
                            {renderStatusBadge(item.status, item)}
                            {renderPaidBadge(item, true)}
                            {renderChargeBadge(item)}
                            {renderPackageBadge(item, true)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 7. Visualização em Modo PROFISSIONAIS */}
      {viewMode === 'professionals' && (
        <section className="pc-panel bg-white rounded-2xl border border-zinc-200 p-5" aria-label="Por profissional">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-bold text-zinc-800">
              Distribuição por Profissional ({formatWeekRange(monday)})
            </h2>
            <span className="text-xs text-zinc-500">Equipe ativa</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {operators.map(op => {
              const opItems = filteredItems.filter(i => i.professional?.id === op.id || i.professionalId === op.id);

              return (
                <div key={op.id} className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3 flex flex-col">
                  <div className="flex items-center justify-between border-b border-zinc-200 pb-2 mb-2">
                    <div>
                      <h3 className="text-xs font-bold text-zinc-900">{op.name}</h3>
                      <p className="text-[11px] text-zinc-500">{op.jobTitle || 'Profissional'}</p>
                    </div>
                    <span className="rounded-full bg-teal-100 text-teal-800 text-[10px] font-bold px-2 py-0.5">
                      {opItems.length}
                    </span>
                  </div>

                  <div className="space-y-2 flex-1">
                    {opItems.length === 0 ? (
                      <p className="text-[11px] text-zinc-400 italic py-4 text-center">Nenhum atendimento</p>
                    ) : (
                      opItems.map(item => {
                        const { displayServices, hasServiceSwap, swapLabel } = summarizeAppointmentServices(
                          item.services,
                          item.stageHistory,
                        );
                        return (
                          <div
                            key={item.id}
                            onClick={() => setSelectedAppointment(item)}
                            className="rounded-lg border border-zinc-200 bg-white p-2 shadow-2xs hover:shadow-xs transition cursor-pointer text-xs"
                          >
                            <div className="flex justify-between items-center mb-1">
                              <span className="font-bold text-zinc-900">{timeStr(item.startsAt)}</span>
                              <span className="font-semibold text-teal-800">{item.pet?.name}</span>
                            </div>
                            <p className="text-[11px] text-zinc-500 truncate mb-1">
                              {displayServices.map(s => formatSwapText(s.nameSnapshot)).join(', ')}
                            </p>
                            <div className="flex flex-wrap items-center gap-1">
                              {renderStatusBadge(item.status, item)}
                              {renderPaidBadge(item, true)}
                              {renderChargeBadge(item)}
                              {renderPackageBadge(item, true)}
                              {hasServiceSwap && (
                                <span
                                  title={swapLabel || 'Serviço trocado'}
                                  className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800"
                                >
                                  <RefreshCw size={9} aria-hidden="true" /> Trocado
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 8. MODAL DE DETALHES DO ATENDIMENTO (Ao Clicar em Qualquer Card) */}
      {selectedAppointment && (
        <Modal
          suspended={Boolean(
            reversePaymentOpen ||
            reopenModalTarget ||
            appointmentToCancel ||
            appointmentToReschedule ||
            exchangeTarget ||
            swapStandaloneTarget ||
            editPriceTarget ||
            stageModalItem ||
            paymentItem,
          )}
          title={`Atendimento · ${selectedAppointment.pet?.name}`}
          onClose={() => setSelectedAppointment(null)}
        >
          <div className="space-y-4">
            {/* Cabeçalho do Pet & Tutor */}
            <div className="flex items-center gap-3.5 rounded-2xl border border-zinc-200 bg-zinc-50 p-4">
              <PetAvatar pet={selectedAppointment.pet} size="lg" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold text-zinc-900">{selectedAppointment.pet?.name}</h3>
                  {renderStatusBadge(selectedAppointment.status, selectedAppointment)}
                  {selectedAppointment.source === 'client_portal' && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-800">
                      <Globe size={11} className="text-teal-700" aria-hidden="true" />
                      Agendado Online
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-600 mt-0.5">
                  Tutor(a): <strong>{selectedAppointment.customer?.name}</strong> ·{' '}
                  <span className="text-teal-700">{selectedAppointment.customer?.phone}</span>
                </p>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  {selectedAppointment.pet?.species === 'cat' ? 'Gato' : 'Cachorro'} · {selectedAppointment.pet?.breed || 'SRD'}
                </p>
              </div>
            </div>
            {appointmentPayment && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm">
                <div>
                  <strong className="text-emerald-900">Pagamento registrado: {money(appointmentPayment.total)}</strong>
                  <p className="text-xs text-emerald-800">Caso tenha marcado como pago por engano, utilize o botão Estornar pago no rodapé.</p>
                </div>
              </div>
            )}

            {/* Barra de Etapas Dinâmicas Configuradas para este Atendimento */}
            {(() => {
              const steps = getAppointmentSteps(selectedAppointment);
              const isDelivered = selectedAppointment.status === 'delivered';
              const isCancelled = selectedAppointment.status === 'cancelled' || selectedAppointment.status === 'no_show';
              const stepIdx = steps.findIndex(s => s.key === selectedAppointment.status);
              const effectiveStepIdx = isDelivered ? steps.length - 1 : stepIdx;
              const historyList = Array.isArray(selectedAppointment.stageHistory) ? selectedAppointment.stageHistory : [];
              const gridColsClass =
                steps.length <= 3
                  ? 'grid-cols-3'
                  : steps.length === 4
                  ? 'grid-cols-4'
                  : steps.length === 5
                  ? 'grid-cols-5'
                  : 'grid-cols-3 sm:grid-cols-6';

              return (
                <div className="rounded-xl border border-zinc-200 bg-white p-3.5">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-bold text-zinc-700 uppercase tracking-wider">
                      Progresso do Atendimento
                    </p>
                    <span className="text-[10px] text-teal-700 font-bold bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-full">
                      {steps.length} etapas para este serviço
                    </span>
                  </div>
                  {(selectedAppointment.status === 'scheduled' || selectedAppointment.status === 'confirmed' || selectedAppointment.status === 'requested') && (
                    <button
                      type="button"
                      disabled={updatingId === selectedAppointment.id}
                      onClick={() => changeStatus(selectedAppointment, 'checked_in')}
                      className="mb-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-teal-700 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-teal-800 disabled:opacity-50"
                    >
                      <CheckCircle2 size={16} /> Fazer Check-in (Receber Pet no Estabelecimento)
                    </button>
                  )}
                  <div className={`grid ${gridColsClass} gap-1.5`}>
                    {steps.map((step, idx) => {
                      const stageEntries = historyList.filter(h => h.status === step.key);
                      const lastStageEntry = stageEntries[stageEntries.length - 1];
                      const wasSkipped = Boolean(lastStageEntry?.skipped && !stageEntries.some(h => !h.skipped));
                      const done = !isCancelled && effectiveStepIdx !== -1 && idx <= effectiveStepIdx;
                      const current = selectedAppointment.status === step.key;
                      const locked = updatingId === selectedAppointment.id || isCancelled ||
                        (isDelivered && !(canManageCommissions && trackedStageKeys.has(step.key)));
                      const assignedEntry = [...historyList].reverse().find(entry => entry.status === step.key && entry.operatorId && !entry.skipped);
                      const assignedName = assignedEntry?.operatorName || operators.find(op => op.id === assignedEntry?.operatorId)?.name;

                      return (
                        <button
                          key={step.key}
                          type="button"
                          disabled={locked}
                          onClick={() => handleStageClick(selectedAppointment, step.key, step.label)}
                          className={`rounded-lg py-2 px-1 text-center text-xs font-semibold transition ${
                            locked ? 'cursor-default' : 'cursor-pointer'
                          } ${
                            current
                              ? step.key === 'ready'
                                ? 'bg-emerald-600 text-white shadow-sm ring-2 ring-emerald-300'
                                : 'bg-teal-700 text-white shadow-sm'
                              : wasSkipped
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : done
                                  ? isDelivered
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-teal-50 text-teal-800 hover:bg-teal-100'
                                  : 'bg-zinc-100 text-zinc-500 hover:bg-zinc-200'
                          }`}
                        >
                          <span className="block text-[10px] opacity-80">
                            {wasSkipped ? 'Pulada' : done ? `✓ ${idx + 1}` : idx + 1}
                          </span>
                          <span className="truncate block">{step.label}</span>
                          {assignedName && <span className="mt-0.5 block truncate text-[10px]" title={`Responsável: ${assignedName}`}>{assignedName}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Serviços e Valores + Adicionar Serviço no Meio do Atendimento */}
            <div className="rounded-xl border border-zinc-200 bg-white p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <p className="text-xs font-bold text-zinc-700 uppercase tracking-wider">
                  Serviços Contratados & Cobertura
                </p>
                {selectedAppointment.status !== 'cancelled' &&
                  (selectedAppointment.status !== 'delivered' || canManageCommissions) &&
                  !addingExtraService && (
                  <button
                    type="button"
                    onClick={() => setAddingExtraService(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-100 transition cursor-pointer"
                    title="Adicionar serviço extra ou diferença durante/após o atendimento (ex: Tosa na Máquina, Banho Anti-Pulgas, Hidratação)"
                  >
                    <Plus size={12} /> {selectedAppointment.status === 'delivered' ? 'Adicionar serviço / diferença' : 'Adicionar serviço ao atendimento'}
                  </button>
                )}
                {selectedAppointment.status === 'delivered' && !canManageCommissions &&
                  ['admin', 'superadmin', 'operator'].includes(user?.role || '') && (
                    <button type="button" onClick={() => openOperatorModal()}
                      className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-100 transition cursor-pointer">
                      <Plus size={12} /> Entrar com PIN administrativo para adicionar serviço
                    </button>
                  )}
              </div>

              {addingExtraService && (
                <div className="mb-3 rounded-xl border border-teal-300 bg-teal-50/70 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-teal-900">
                      Incluir Serviço Adicional (ex: Anti-pulgas, Hidratação, Tosa Higiênica)
                    </span>
                    <button
                      type="button"
                      onClick={() => setAddingExtraService(false)}
                      className="text-[11px] text-zinc-500 hover:text-zinc-800"
                    >
                      Cancelar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] font-bold text-zinc-600 mb-1">Serviço *</label>
                      <select
                        value={extraServiceId}
                        onChange={e => {
                          const sid = e.target.value;
                          setExtraServiceId(sid);
                          const svcObj = services.find(s => s.id === sid);
                          if (svcObj) {
                            const eff = getEffectiveServicePrice(svcObj, selectedAppointment.pet);
                            setExtraServicePrice(String(eff.price));
                          } else {
                            setExtraServicePrice('');
                          }
                        }}
                        className="w-full rounded-lg border border-teal-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800"
                      >
                        <option value="">Selecione o serviço extra...</option>
                        {services.map(svc => {
                          const eff = getEffectiveServicePrice(svc, selectedAppointment.pet);
                          return (
                            <option key={svc.id} value={svc.id}>
                              {svc.name} ({money(eff.price)})
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-zinc-600 mb-1">Valor a cobrar (R$)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={extraServicePrice}
                        onChange={e => setExtraServicePrice(e.target.value)}
                        placeholder="0,00"
                        className="w-full rounded-lg border border-teal-300 bg-white px-2.5 py-1.5 text-xs font-bold text-zinc-900"
                      />
                    </div>
                  </div>
                  {canManageCommissions && (
                    <label className="block text-xs font-semibold text-zinc-700">Funcionário responsável pela comissão
                      <select value={extraServiceRecipientId} onChange={e => setExtraServiceRecipientId(e.target.value)}
                        className="mt-1 h-10 w-full rounded-lg border border-teal-300 bg-white px-2">
                        <option value="">Selecione o funcionário{services.find(s => s.id === extraServiceId)?.commissionOnAdd ? ' *' : ' (opcional)'}</option>
                        {operators.filter(op => op.active).map(op => <option key={op.id} value={op.id}>{op.name}{op.jobTitle ? ` · ${op.jobTitle}` : ''}</option>)}
                      </select>
                      {services.find(s => s.id === extraServiceId)?.commissionOnAdd && (
                        <span className="mt-1 block text-xs text-teal-800">Comissão prevista: {money(services.find(s => s.id === extraServiceId)?.commissionAmount || 0)} · aguardará a cobrança.</span>
                      )}
                    </label>
                  )}
                  {(() => {
                    const pendingPkg = getPendingPackageContract(selectedAppointment);
                    const allowImmediateCharge = canAddServiceAndChargeNow(selectedAppointment);
                    const effectiveMode =
                      extraServiceChargeMode === 'add_to_package' && !pendingPkg
                        ? 'charge_at_checkout'
                        : extraServiceChargeMode === 'charge_now' && !allowImmediateCharge
                        ? 'charge_at_checkout'
                        : extraServiceChargeMode;
                    return (
                      <div className="rounded-lg border border-teal-200 bg-white p-2.5 space-y-1.5">
                        <p className="text-[11px] font-bold text-zinc-700">Como cobrar este serviço adicional?</p>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExtraServiceChargeMode('charge_at_checkout')}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${effectiveMode === 'charge_at_checkout' ? 'border-teal-600 bg-teal-50 text-teal-900' : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'}`}
                          >
                            Cobrar na saída
                          </button>
                          {allowImmediateCharge && (
                            <button
                              type="button"
                              onClick={() => setExtraServiceChargeMode('charge_now')}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${effectiveMode === 'charge_now' ? 'border-amber-600 bg-amber-50 text-amber-900' : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'}`}
                            >
                              Cobrar agora
                            </button>
                          )}
                          {pendingPkg && (
                            <button
                              type="button"
                              onClick={() => setExtraServiceChargeMode('add_to_package')}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${effectiveMode === 'add_to_package' ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100'}`}
                            >
                              Somar no pacote pendente
                            </button>
                          )}
                        </div>
                        {effectiveMode === 'add_to_package' && pendingPkg && (
                          <p className="text-[10px] text-indigo-800">O valor será somado ao contrato &ldquo;{pendingPkg.planNameSnapshot}&rdquo; para pagamento único no pacote.</p>
                        )}
                      </div>
                    );
                  })()}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={savingExtraService || !extraServiceId}
                      onClick={() => void handleAddExtraService()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
                    >
                      {savingExtraService ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                      Confirmar inclusão no atendimento
                    </button>
                  </div>
                </div>
              )}

              <div className="divide-y divide-zinc-100">
                {selectedAppointment.services.map(svc => {
                  const isCovered = svc.coverageStatus === 'reserved' || svc.coverageStatus === 'consumed';
                  const isComboChild = Boolean(svc.comboParentId);
                  const isComboParent = Boolean(svc.isCombo);
                  const isSwapDiff = isPackageSwapDiffService(svc);
                  const coveredValue = Number(svc.coveredAmount || 0);
                  const isBundledIntoPackage =
                    !isCovered && coveredValue > 0 && coveredValue >= Number(svc.priceSnapshot || 0) - 0.009;
                  const pkgMeta =
                    (svc.customerPackageId &&
                      linkedPackageContracts.find(c => c.id === svc.customerPackageId)) ||
                    svc.customerPackage;
                  const isPostPaymentExtra = Boolean(
                    appointmentPayment?.paidAt &&
                      selectedAppointment.stageHistory?.some(
                        h =>
                          h.kind === 'service_added' &&
                          h.appointmentServiceId === svc.id &&
                          new Date(h.at).getTime() > new Date(appointmentPayment.paidAt).getTime(),
                      ),
                  );
                  const canEditPrice =
                    !['cancelled', 'no_show'].includes(selectedAppointment.status) &&
                    !isComboChild &&
                    !isComboParent &&
                    !isCovered &&
                    !svc.chargedSaleId &&
                    (isBundledIntoPackage
                      ? !pkgMeta || (pkgMeta.status === 'active' && pkgMeta.paymentStatus === 'pending')
                      : selectedAppointment.status !== 'delivered' &&
                        ((!appointmentPayment && !selectedAppointment.isPaid) || isPostPaymentExtra));
                  const canExchange =
                    !isComboChild &&
                    !isComboParent &&
                    svc.coverageStatus === 'reserved' &&
                    Boolean(svc.serviceId) &&
                    Boolean(svc.customerPackageId) &&
                    !['ready', 'delivered', 'cancelled', 'no_show'].includes(selectedAppointment.status);
                  const canSwapStandalone =
                    !isRestrictedStaff &&
                    !['delivered', 'cancelled', 'no_show'].includes(selectedAppointment.status) &&
                    !isComboChild &&
                    !isCovered &&
                    !isSwapDiff &&
                    !isBundledIntoPackage &&
                    !svc.chargedSaleId &&
                    svc.serviceId !== PACKAGE_UPGRADE_SERVICE_ID &&
                    ((!appointmentPayment && !selectedAppointment.isPaid) || isPostPaymentExtra);
                  const canRemove =
                    selectedAppointment.status !== 'delivered' &&
                    selectedAppointment.status !== 'cancelled' &&
                    !isCovered &&
                    !isBundledIntoPackage &&
                    !isComboChild &&
                    selectedAppointment.services.filter(s => !s.comboParentId).length > 1;
                  return (
                    <div
                      key={svc.id}
                      className={`py-2 flex items-center justify-between gap-2 text-xs ${
                        isComboChild ? 'pl-4 bg-zinc-50/60 rounded-lg' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isComboChild && <span className="text-zinc-400 font-mono">↳</span>}
                          {isSwapDiff && (
                            <RefreshCw size={12} className="shrink-0 text-indigo-700" aria-hidden="true" />
                          )}
                          <strong className="font-semibold text-zinc-800">{formatSwapText(svc.nameSnapshot)}</strong>
                          {svc.durationMinutes > 0 && <span className="text-zinc-400">({svc.durationMinutes} min)</span>}
                          {isSwapDiff && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                              Diferença da troca
                            </span>
                          )}
                          {selectedAppointment.stageHistory?.find(h => h.kind === 'service_added' && h.appointmentServiceId === svc.id)?.userName && (
                            <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">
                              Incluído por {selectedAppointment.stageHistory.find(h => h.kind === 'service_added' && h.appointmentServiceId === svc.id)?.userName}
                            </span>
                          )}
                          {isComboParent && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-purple-200 bg-purple-50 px-2 py-0.5 text-[10px] font-bold text-purple-800">
                              Combo
                            </span>
                          )}
                          {isComboChild && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">
                              Item do combo
                            </span>
                          )}
                          {svc.coverageStatus === 'reserved' && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-800">
                              <PackageCheck size={10} /> Sessão Reservada no Pacote
                            </span>
                          )}
                          {svc.coverageStatus === 'consumed' && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                              <PackageCheck size={10} /> Sessão Consumida do Pacote
                            </span>
                          )}
                          {isBundledIntoPackage && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-800">
                              Somado ao pacote
                            </span>
                          )}
                        </div>
                        {svc.customerPackage && (
                          <p className="text-[10px] text-teal-700 mt-0.5">
                            Pacote: {svc.customerPackage.planNameSnapshot}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                        <span className={`font-bold tabular-nums ${isCovered || isComboChild || isBundledIntoPackage ? 'text-teal-700' : 'text-zinc-900'}`}>
                          {isCovered
                            ? 'Coberto (R$ 0,00)'
                            : isBundledIntoPackage
                            ? `No pacote (${money(coveredValue)})`
                            : isComboChild
                            ? 'Incluso (R$ 0,00)'
                            : money(Number(svc.priceSnapshot || 0))}
                        </span>
                        {canSwapStandalone && (
                          <button
                            type="button"
                            disabled={savingExtraService}
                            onClick={() =>
                              setSwapStandaloneTarget({
                                appointmentId: selectedAppointment.id,
                                appointmentStatus: selectedAppointment.status,
                                appointmentIsPaid: Boolean(appointmentPayment || selectedAppointment.isPaid),
                                pet: selectedAppointment.pet,
                                serviceRowId: svc.id,
                                oldServiceId: svc.serviceId,
                                oldServiceName: svc.nameSnapshot,
                                oldServicePrice: Number(svc.priceSnapshot || 0),
                                oldDurationMinutes: Number(svc.durationMinutes || 0),
                                isPostPaymentExtra,
                                currentProfessionalId:
                                  selectedAppointment.professional?.id || selectedAppointment.professionalId || null,
                              })
                            }
                            title="Trocar este serviço por outro neste atendimento"
                            aria-label={`Trocar serviço ${formatSwapText(svc.nameSnapshot)}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 transition cursor-pointer"
                          >
                            <RefreshCw size={11} /> Trocar serviço
                          </button>
                        )}
                        {canExchange && (
                          <button
                            type="button"
                            disabled={savingExtraService}
                            onClick={() => {
                              const existingUnpaidDiffTotal = (selectedAppointment.services || [])
                                .filter(item => item.serviceId === PACKAGE_UPGRADE_SERVICE_ID)
                                .reduce((sum, item) => sum + payableServiceAmount(selectedAppointment, item), 0);
                              const otherPendingTotal = Math.max(
                                0,
                                Math.round((amountToCharge(selectedAppointment) - existingUnpaidDiffTotal) * 100) / 100,
                              );
                              setExchangeTarget({
                                mode: 'session',
                                contractId: svc.customerPackageId!,
                                contractName: svc.customerPackage?.planNameSnapshot || 'Pacote',
                                contractPaymentStatus: svc.customerPackage?.paymentStatus,
                                appointmentId: selectedAppointment.id,
                                appointmentStatus: selectedAppointment.status,
                                pet: selectedAppointment.pet,
                                oldAppointmentServiceId: svc.id,
                                oldServiceId: svc.serviceId || '',
                                oldServiceName: svc.nameSnapshot,
                                oldServicePrice: Number(svc.priceSnapshot || 0),
                                packageUnitValue: Number(svc.customerPackageItem?.unitValueSnapshot || 0),
                                existingUnpaidDiffTotal: Math.round(existingUnpaidDiffTotal * 100) / 100,
                                otherPendingTotal,
                                currentProfessionalId: selectedAppointment.professional?.id || selectedAppointment.professionalId || null,
                              });
                            }}
                            title="Trocar este serviço reservado do pacote por outro"
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 transition cursor-pointer"
                          >
                            <RefreshCw size={11} /> Trocar serviço
                          </button>
                        )}
                        {canEditPrice && (
                          <button
                            type="button"
                            disabled={savingExtraService}
                            onClick={() =>
                              setEditPriceTarget({
                                appointmentId: selectedAppointment.id,
                                serviceRowId: svc.id,
                                serviceName: formatSwapText(svc.nameSnapshot),
                                petName: selectedAppointment.pet?.name || 'Pet',
                                currentAmount: isBundledIntoPackage
                                  ? coveredValue
                                  : Number(svc.priceSnapshot || 0),
                                isBundledIntoPackage,
                                packageName: pkgMeta?.planNameSnapshot || null,
                              })
                            }
                            title="Editar valor deste item"
                            aria-label={`Editar valor de ${formatSwapText(svc.nameSnapshot)}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 transition cursor-pointer"
                          >
                            <Pencil size={11} /> Editar valor
                          </button>
                        )}
                        {canRemove && (
                          <button
                            type="button"
                            disabled={savingExtraService}
                            onClick={() => handleRemoveAppointmentService(svc.id)}
                            title="Remover este serviço do atendimento"
                            className="rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 transition cursor-pointer"
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {!appointmentPayment && !selectedAppointment.transport?.coveredByPackage &&
                  !['cancelled', 'no_show', 'delivered'].includes(selectedAppointment.status) && !editingTaxi && (
                  <button type="button" onClick={() => setEditingTaxi(true)}
                    className="mt-2 inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100">
                    <Car size={14} /> {selectedAppointment.transport?.enabled ? 'Editar Táxi Dog' : 'Adicionar Táxi Dog'}
                  </button>
                )}
                {editingTaxi && (
                  <div className="mt-2 space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
                    <p className="font-bold text-amber-950">Táxi Dog neste atendimento</p>
                    <p className="text-xs text-amber-900">A corrida será cobrada separadamente, inclusive quando o banho estiver coberto por pacote.</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1"><span className="text-xs font-semibold">Trajeto</span>
                        <select aria-label="Trajeto do Táxi Dog" value={taxiForm.mode} onChange={e => setTaxiForm(f => ({ ...f, mode: e.target.value }))}
                          className="h-11 w-full rounded-lg border border-amber-300 bg-white px-2">
                          <option value="round_trip">Buscar e levar</option><option value="pickup_only">Apenas buscar</option><option value="dropoff_only">Apenas levar</option>
                        </select>
                      </label>
                      <label className="space-y-1"><span className="text-xs font-semibold">Taxa (R$)</span>
                        <input aria-label="Taxa do Táxi Dog" inputMode="decimal" value={taxiForm.fee} onChange={e => setTaxiForm(f => ({ ...f, fee: e.target.value }))}
                          className="h-11 w-full rounded-lg border border-amber-300 bg-white px-3" />
                      </label>
                      <label className="space-y-1"><span className="text-xs font-semibold">Rua e número</span>
                        <input aria-label="Rua e número do Táxi Dog" value={taxiForm.street} onChange={e => setTaxiForm(f => ({ ...f, street: e.target.value }))}
                          className="h-11 w-full rounded-lg border border-amber-300 bg-white px-3" />
                      </label>
                      <label className="space-y-1"><span className="text-xs font-semibold">Bairro</span>
                        <input aria-label="Bairro do Táxi Dog" value={taxiForm.neighborhood} onChange={e => setTaxiForm(f => ({ ...f, neighborhood: e.target.value }))}
                          className="h-11 w-full rounded-lg border border-amber-300 bg-white px-3" />
                      </label>
                      <label className="space-y-1"><span className="text-xs font-semibold">Referência (opcional)</span>
                        <input value={taxiForm.reference} onChange={e => setTaxiForm(f => ({ ...f, reference: e.target.value }))}
                          className="h-11 w-full rounded-lg border border-amber-300 bg-white px-3" />
                      </label>
                      <label className="space-y-1"><span className="text-xs font-semibold">Observação (opcional)</span>
                        <input value={taxiForm.notes} onChange={e => setTaxiForm(f => ({ ...f, notes: e.target.value }))}
                          className="h-11 w-full rounded-lg border border-amber-300 bg-white px-3" />
                      </label>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setEditingTaxi(false)} className="min-h-10 rounded-lg border border-zinc-300 bg-white px-3">Cancelar</button>
                      <button type="button" disabled={savingTaxi} onClick={handleSaveTaxi} className="min-h-10 rounded-lg bg-amber-700 px-3 font-bold text-white disabled:opacity-50">
                        {savingTaxi ? 'Salvando...' : 'Salvar Táxi Dog'}
                      </button>
                    </div>
                  </div>
                )}
                {selectedAppointment.transport?.enabled && (
                  <div className="py-2.5 px-3 rounded-xl border border-amber-200 bg-amber-50/70 text-xs mt-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-bold text-amber-950">
                        <Car size={14} className="text-amber-700" />
                        <span>
                          Transporte (Táxi Dog · {selectedAppointment.transport.mode === 'pickup' || selectedAppointment.transport.mode === 'pickup_only' ? 'Apenas Buscar' : selectedAppointment.transport.mode === 'dropoff' || selectedAppointment.transport.mode === 'dropoff_only' ? 'Apenas Levar' : 'Buscar e Levar'})
                        </span>
                      </div>
                      <span className="font-extrabold tabular-nums text-amber-900 shrink-0">
                        {selectedAppointment.transport.coveredByPackage
                          ? 'Incluso no Pacote'
                          : money(Number(selectedAppointment.transport.fee || 0))}
                      </span>
                    </div>
                    {(selectedAppointment.transport.address || selectedAppointment.customer?.address) && (
                      <p className="text-[11px] text-amber-900 flex items-start gap-1">
                        <MapPin size={12} className="text-amber-700 shrink-0 mt-0.5" />
                        <span>
                          {selectedAppointment.transport.street || selectedAppointment.transport.address || selectedAppointment.customer?.address}
                          {selectedAppointment.transport.neighborhood ? ` · Bairro ${selectedAppointment.transport.neighborhood}` : ''}
                          {selectedAppointment.transport.reference ? ` (${selectedAppointment.transport.reference})` : ''}
                        </span>
                      </p>
                    )}
                    {selectedAppointment.transport.notes && (
                      <p className="text-[11px] text-amber-800 italic bg-amber-100/70 rounded px-1.5 py-0.5 border border-amber-200 font-medium">
                        Obs: {selectedAppointment.transport.notes}
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="pt-2 border-t border-zinc-200 flex justify-between items-center text-xs">
                <span className="font-bold text-zinc-700">Total adicional a receber:</span>
                <span className="text-sm font-bold text-teal-800 tabular-nums">
                  {money(amountToCharge(selectedAppointment))}
                </span>
              </div>
            </div>

            {/* Profissional e Horários */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-1 mb-1.5">
                  <span className="text-zinc-500 font-medium">Profissional responsável</span>
                  {!editingProfessional && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedProfId(selectedAppointment.professional?.id || selectedAppointment.professionalId || '');
                        setEditingProfessional(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 transition-colors shadow-xs"
                      title="Atribuir ou alterar profissional responsável"
                    >
                      <Plus size={12} />
                      {selectedAppointment.professional ? 'Alterar' : 'Atribuir'}
                    </button>
                  )}
                </div>

                {editingProfessional ? (
                  <div className="space-y-2 mt-1">
                    <select
                      value={selectedProfId}
                      onChange={e => setSelectedProfId(e.target.value)}
                      disabled={savingProfessional}
                      className="w-full rounded-lg border border-teal-300 bg-white px-2.5 py-1.5 text-xs text-zinc-800 shadow-xs outline-none focus:ring-2 focus:ring-teal-500"
                    >
                      <option value="">Sem profissional (Não atribuído)</option>
                      {operators.map(op => (
                        <option key={op.id} value={op.id}>
                          {op.name} {op.jobTitle ? `(${op.jobTitle})` : ''}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={savingProfessional}
                        onClick={() => setEditingProfessional(false)}
                        className="rounded px-2 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-200/60"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={savingProfessional}
                        onClick={handleSaveProfessional}
                        className="inline-flex items-center gap-1 rounded-md bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700 disabled:opacity-50 shadow-xs"
                      >
                        {savingProfessional ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Check size={12} />
                        )}
                        Salvar
                      </button>
                    </div>
                  </div>
                ) : (() => {
                  const stageExecutors = extractStageOperatorsSummary(
                    selectedAppointment.stageHistory,
                    selectedAppointment.customStages,
                  );
                  const mainProfName =
                    selectedAppointment.professional?.name ||
                    (stageExecutors.length > 0 ? stageExecutors.map(s => s.userName).filter((v, i, a) => a.indexOf(v) === i).join(', ') : null);
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <div
                          className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 text-xs font-bold ${
                            mainProfName
                              ? 'bg-teal-100 text-teal-800'
                              : 'bg-zinc-200 text-zinc-500'
                          }`}
                        >
                          {mainProfName ? mainProfName.charAt(0).toUpperCase() : <UserRound size={13} />}
                        </div>
                        <div className="min-w-0">
                          <strong className="font-semibold text-zinc-800 block truncate">
                            {mainProfName || 'Não atribuído'}
                          </strong>
                          <span className="text-[10px] text-zinc-400 block truncate">
                            {selectedAppointment.professional
                              ? 'Responsável pelo atendimento'
                              : stageExecutors.length > 0
                                ? 'Executado por etapa'
                                : 'Opcional / A definir'}
                          </span>
                        </div>
                      </div>
                      {stageExecutors.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {stageExecutors.map(ex => (
                            <span
                              key={ex.status}
                              className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-teal-900"
                            >
                              <span className="text-zinc-500">{ex.label}:</span>
                              <strong>{ex.userName}</strong>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-1 mb-1.5">
                  <span className="text-zinc-500 font-medium">Horário agendado</span>
                  {!['cancelled', 'no_show'].includes(selectedAppointment.status) && !editingReschedule && (
                    <button
                      type="button"
                      onClick={() => {
                        if (['ready', 'delivered'].includes(selectedAppointment.status)) {
                          setAppointmentToReschedule(selectedAppointment);
                        } else {
                          setEditingReschedule(true);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 transition-colors shadow-xs cursor-pointer"
                      title={selectedAppointment.status === 'delivered' ? 'Ajustar data/horário deste atendimento concluído' : 'Reagendar data e horário deste atendimento'}
                    >
                      <CalendarDays size={12} />
                      {selectedAppointment.status === 'delivered' ? 'Ajustar data' : 'Reagendar'}
                    </button>
                  )}
                </div>

                {editingReschedule ? (
                  <div className="space-y-2 mt-1">
                    <input
                      type="datetime-local"
                      value={rescheduleStartsAt}
                      onChange={e => setRescheduleStartsAt(e.target.value)}
                      disabled={savingReschedule}
                      className="w-full rounded-lg border border-teal-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-zinc-800 shadow-xs outline-none focus:ring-2 focus:ring-teal-500"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={savingReschedule}
                        onClick={() => setEditingReschedule(false)}
                        className="rounded px-2 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-200/60"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={savingReschedule || !rescheduleStartsAt}
                        onClick={handleSaveReschedule}
                        className="inline-flex items-center gap-1 rounded-md bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700 disabled:opacity-50 shadow-xs cursor-pointer"
                      >
                        {savingReschedule ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
                        Confirmar data
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <strong className="font-semibold text-zinc-800 block tabular-nums text-sm">
                      {new Date(selectedAppointment.startsAt).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} · {timeStr(selectedAppointment.startsAt)} às {timeStr(selectedAppointment.endsAt)}
                    </strong>
                    <span className="text-[10px] text-zinc-400 block">
                      Duração estimada: {selectedAppointment.services.reduce((acc, s) => acc + (s.durationMinutes || 0), 0)} min
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Recado ou Foto da Etapa */}
            {selectedAppointment.stageNotes && (
              <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3 text-xs text-teal-900">
                <strong className="block mb-1 font-semibold">Último recado enviado:</strong>
                <p>“{selectedAppointment.stageNotes}”</p>
              </div>
            )}

            {selectedAppointment.stagePhotoUrl && (
              <div className="rounded-xl border border-zinc-200 p-3 bg-white flex items-center gap-3">
                <img
                  src={getFullUrl(selectedAppointment.stagePhotoUrl)}
                  alt="Foto da etapa"
                  className="h-16 w-16 rounded-lg object-cover border border-zinc-200"
                />
                <div className="text-xs">
                  <p className="font-semibold text-zinc-800">Foto da etapa enviada ao tutor</p>
                  <p className="text-zinc-500">Registrada no histórico deste atendimento.</p>
                </div>
              </div>
            )}

            {/* Galeria de Fotos de Todas as Etapas */}
            {(() => {
              const historyPhotos = Array.isArray(selectedAppointment.stageHistory)
                ? (selectedAppointment.stageHistory as any[]).filter(h => h.photoUrl)
                : [];
              const allPhotos: Array<{ url: string; label: string }> = [];
              historyPhotos.forEach(h => {
                if (h.photoUrl && !allPhotos.some(p => p.url === h.photoUrl)) {
                  allPhotos.push({
                    url: h.photoUrl,
                    label: h.label || statusLabelMap[h.status] || h.status,
                  });
                }
              });
              if (selectedAppointment.stagePhotoUrl && !allPhotos.some(p => p.url === selectedAppointment.stagePhotoUrl)) {
                allPhotos.push({
                  url: selectedAppointment.stagePhotoUrl,
                  label: 'Foto atual',
                });
              }

              if (allPhotos.length === 0) return null;

              return (
                <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-teal-900 flex items-center gap-1.5">
                      <Camera size={14} className="text-teal-700" />
                      Galeria de Fotos do Atendimento ({allPhotos.length})
                    </span>
                    <span className="text-[10px] text-teal-700 font-medium">Fotos de cada etapa registrada</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {allPhotos.map((photo, pIdx) => (
                      <a
                        key={pIdx}
                        href={getFullUrl(photo.url)}
                        target="_blank"
                        rel="noreferrer"
                        className="group relative rounded-lg overflow-hidden border border-teal-200 bg-white shadow-2xs hover:shadow-md transition"
                        title={`Clique para ampliar foto de ${photo.label}`}
                      >
                        <img
                          src={getFullUrl(photo.url)}
                          alt={`Foto etapa ${photo.label}`}
                          className="h-16 w-16 object-cover group-hover:scale-105 transition"
                        />
                        <span className="absolute bottom-0 inset-x-0 bg-black/65 text-[9px] text-white text-center py-0.5 truncate px-1 font-semibold">
                          {photo.label}
                        </span>
                      </a>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Histórico Completo de Transições & Auditoria */}
            {(() => {
              const historyRows = Array.isArray(selectedAppointment.stageHistory) && selectedAppointment.stageHistory.length > 0
                ? selectedAppointment.stageHistory
                : selectedAppointment.status === 'delivered'
                  ? [
                      {
                        status: 'delivered',
                        label: 'Concluído',
                        at: selectedAppointment.completedAt || selectedAppointment.endsAt || selectedAppointment.startsAt,
                        userName: selectedAppointment.professional?.name || null,
                        notes: 'Atendimento concluído',
                        skipped: false,
                      },
                    ]
                  : [];
              if (historyRows.length === 0) return null;

              return (
                <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3.5">
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="text-xs font-bold text-zinc-700 uppercase tracking-wider flex items-center gap-1.5">
                      <History size={14} className="text-teal-700" />
                      Histórico do Atendimento
                    </span>
                    <span className="text-[10px] text-zinc-500 font-semibold">
                      {historyRows.length} {historyRows.length === 1 ? 'registro' : 'registros'}
                    </span>
                  </div>

                  <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                    {historyRows.map((h, hIdx) => {
                      const stageLabel = formatSwapText(
                        h.label || statusLabelMap[h.status] || getStageLabel(h.status, selectedAppointment.customStages) || h.status,
                      );
                      const timeFormatted = new Date(h.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
                      const dateFormatted = new Date(h.at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
                      const badge = getHistoryEntryBadge(h);
                      const isCorrectableStage =
                        !['cancelled', 'no_show'].includes(selectedAppointment.status) &&
                        !h.skipped &&
                        !h.rescheduledFrom &&
                        ((!h.kind && !['scheduled', 'requested', 'cancelled', 'no_show', 'ready', 'delivered'].includes(h.status)) ||
                          (h.kind === 'service_added' && h.serviceId !== PACKAGE_UPGRADE_SERVICE_ID));

                      return (
                        <div
                          key={hIdx}
                          className={`flex items-start justify-between gap-2 rounded-lg p-2 text-xs border ${
                            h.skipped
                              ? 'bg-amber-50/70 border-amber-200 text-amber-950'
                              : h.kind === 'service_swapped'
                              ? 'bg-indigo-50/40 border-indigo-200 text-zinc-900'
                              : h.kind === 'service_stages_synced' || h.kind === 'pet_profile_synced'
                              ? 'bg-teal-50/40 border-teal-200 text-zinc-900'
                              : h.kind === 'tutor_address_synced'
                              ? 'bg-sky-50/40 border-sky-200 text-zinc-900'
                              : h.kind === 'service_value_updated'
                              ? 'bg-amber-50/50 border-amber-200 text-zinc-900'
                              : 'bg-white border-zinc-200 text-zinc-800'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {h.kind === 'service_swapped' && (
                                <RefreshCw size={13} className="shrink-0 text-indigo-700" aria-hidden="true" />
                              )}
                              {(h.kind === 'service_stages_synced' || h.kind === 'pet_profile_synced') && (
                                <RefreshCw size={13} className="shrink-0 text-teal-700" aria-hidden="true" />
                              )}
                              {h.kind === 'tutor_address_synced' && (
                                <RefreshCw size={13} className="shrink-0 text-sky-700" aria-hidden="true" />
                              )}
                              {h.kind === 'service_value_updated' && (
                                <Pencil size={12} className="shrink-0 text-amber-700" aria-hidden="true" />
                              )}
                              <strong className="font-bold">{stageLabel}</strong>
                              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                                {badge.label}
                              </span>
                              {h.userName && (
                                <span className="text-[11px] text-zinc-500">
                                  por <strong className="text-zinc-700">{h.userName}</strong>
                                </span>
                              )}
                            </div>
                            {h.commissionRecipientName && h.commissionAmount != null && Number(h.commissionAmount) > 0 && (
                              <p className="mt-1 text-[11px] font-semibold text-teal-800">
                                Comissão: {money(h.commissionAmount)} para {h.commissionRecipientName} · {h.commissionState === 'PENDING' || selectedAppointment.services.some(s => s.id === h.appointmentServiceId && s.chargedSaleId) ? 'registrada' : 'aguardando cobrança'}
                                {h.previousOperatorName && h.previousOperatorName !== h.commissionRecipientName ? (
                                  <span className="ml-1 text-[10px] font-normal text-amber-800">
                                    (transferida de {h.previousOperatorName})
                                  </span>
                                ) : null}
                              </p>
                            )}
                            {h.operatorName && (
                              <p className="mt-1 text-[11px] font-semibold text-teal-800">
                                Etapa executada por {h.operatorName}
                                {h.previousOperatorName && h.previousOperatorName !== h.operatorName ? (
                                  <span className="ml-1 text-[10px] font-normal text-amber-800">
                                    (transferido de {h.previousOperatorName})
                                  </span>
                                ) : null}
                              </p>
                            )}
                            {h.reason && <p className="text-[10px] text-amber-800 mt-0.5">{formatSwapText(h.reason)}</p>}
                            {h.notes && <p className="text-[11px] text-zinc-600 mt-0.5 italic">"{formatSwapText(h.notes)}"</p>}
                            {h.photoUrl && (
                              <div className="mt-2">
                                <a
                                  href={getFullUrl(h.photoUrl)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50/80 p-1.5 text-[11px] font-semibold text-teal-800 hover:bg-teal-100 transition"
                                >
                                  <img
                                    src={getFullUrl(h.photoUrl)}
                                    alt="Foto da etapa"
                                    className="h-10 w-10 rounded object-cover border border-teal-200"
                                  />
                                  <span className="flex items-center gap-1">
                                    <Camera size={12} /> Foto da etapa ({stageLabel})
                                  </span>
                                </a>
                              </div>
                            )}
                          </div>
                          <div className="flex flex-col items-end gap-1.5 shrink-0">
                            <span className="text-[10px] font-semibold text-zinc-400 tabular-nums mt-0.5">
                              {timeFormatted} · {dateFormatted}
                            </span>
                            {isCorrectableStage && (
                              <button
                                type="button"
                                onClick={() => openHistoryCommissionCorrection(selectedAppointment, h, stageLabel)}
                                className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50/80 px-2 py-1 text-[10px] font-bold text-teal-800 hover:bg-teal-100 transition cursor-pointer"
                                title={
                                  canManageCommissions
                                    ? 'Corrigir colaborador responsável e transferir comissão'
                                    : 'Requer PIN administrativo do Pet Shop para corrigir comissão'
                                }
                              >
                                {canManageCommissions ? <Coins size={11} /> : <Lock size={11} />}
                                <span>Corrigir comissão</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Histórico Completo do(s) Pacote(s) Vinculado(s) */}
            {(loadingLinkedPackages || linkedPackageContracts.length > 0) && (
              <div className="rounded-xl border border-teal-200/90 bg-teal-50/35 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-teal-950 uppercase tracking-wider flex items-center gap-1.5">
                    <PackageCheck size={14} className="text-teal-700" />
                    Histórico do Pacote
                  </span>
                  {loadingLinkedPackages && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-teal-700">
                      <Loader2 size={12} className="animate-spin" /> Carregando...
                    </span>
                  )}
                </div>

                {linkedPackageContracts.map(pkg => {
                  const statusMeta = getPackageStatusMeta(pkg);
                  const totalQty = pkg.items.reduce((s, i) => s + i.totalQuantity, 0);
                  const usedQty = pkg.items.reduce((s, i) => s + i.usedQuantity, 0);
                  const reservedQty = pkg.items.reduce((s, i) => s + i.reservedQuantity, 0);
                  const availQty = pkg.items.reduce((s, i) => s + i.availableQuantity, 0);

                  return (
                    <div key={pkg.id} className="rounded-xl border border-teal-200 bg-white p-3 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="text-sm font-bold text-zinc-900">{pkg.planNameSnapshot}</strong>
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}>
                              {statusMeta.label}
                            </span>
                            {pkg.status !== 'cancelled' && (
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  pkg.paymentStatus === 'paid'
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                                }`}
                              >
                                {pkg.paymentStatus === 'paid' ? 'Pago' : 'Pendente Caixa'}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-zinc-500 mt-0.5">
                            Vigência: {new Date(pkg.startDate).toLocaleDateString('pt-BR')} até{' '}
                            {new Date(pkg.expiresAt).toLocaleDateString('pt-BR')} ·{' '}
                            <strong>{usedQty}</strong>/{totalQty} realizadas · {reservedQty} agendadas · {availQty} livres
                            {pkg.createdByOperatorName ? ` · Criado por ${pkg.createdByOperatorName}` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => navigate(`/petshop/pacotes?contractId=${encodeURIComponent(pkg.id)}`)}
                          className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-800 hover:bg-teal-100 cursor-pointer shrink-0"
                        >
                          <span>Abrir pacote</span>
                          <ArrowRight size={12} />
                        </button>
                      </div>

                      {Array.isArray(pkg.scheduledAppointments) && pkg.scheduledAppointments.length > 0 && (
                        <div className="space-y-1.5 border-t border-zinc-100 pt-2">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                            Sessões do Pacote ({pkg.scheduledAppointments.length})
                          </p>
                          <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                            {pkg.scheduledAppointments.map((sess, sIdx) => {
                              const isCurrent = sess.id === selectedAppointment.id;
                              const sessExecutors = extractStageOperatorsSummary(sess.stageHistory, sess.customStages);
                              const sessIsDone =
                                sess.status === 'delivered' ||
                                sess.services.every(s => s.coverageStatus === 'consumed');
                              return (
                                <div
                                  key={sess.id}
                                  className={`rounded-lg border p-2 ${
                                    isCurrent
                                      ? 'border-teal-400 bg-teal-50/60'
                                      : 'border-zinc-200 bg-zinc-50/50'
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <span className="font-semibold text-zinc-800">
                                      Sessão {sIdx + 1} · {dateTime(sess.startsAt)}
                                      {pkg.isShared ? ` · ${sess.pet.name}` : ''}
                                      {isCurrent && (
                                        <span className="ml-1.5 rounded bg-teal-700 px-1.5 py-0.5 text-[9px] font-bold text-white">
                                          Atual
                                        </span>
                                      )}
                                    </span>
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                        sessIsDone
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : sess.status === 'cancelled' || sess.status === 'no_show'
                                            ? 'bg-rose-100 text-rose-800'
                                            : 'bg-sky-100 text-sky-800'
                                      }`}
                                    >
                                      {sessIsDone ? 'Realizada' : statusLabelMap[sess.status] || sess.status}
                                    </span>
                                  </div>
                                  {sessExecutors.length > 0 ? (
                                    <div className="mt-1 flex flex-wrap gap-1">
                                      {sessExecutors.map(ex => (
                                        <span
                                          key={ex.status}
                                          className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-zinc-700"
                                        >
                                          {ex.label}: <strong>{ex.userName}</strong>
                                        </span>
                                      ))}
                                    </div>
                                  ) : sess.professional?.name ? (
                                    <p className="mt-0.5 text-[10px] text-zinc-500">
                                      Profissional: <strong className="text-zinc-700">{sess.professional.name}</strong>
                                    </p>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {Array.isArray(pkg.ledgerEvents) && pkg.ledgerEvents.length > 0 && (
                        <div className="space-y-1.5 border-t border-zinc-100 pt-2">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                            Histórico de Movimentações ({pkg.ledgerEvents.length})
                          </p>
                          <div className="space-y-1 max-h-36 overflow-y-auto pr-1">
                            {pkg.ledgerEvents.map(ev => {
                              const evMeta = PACKAGE_EVENT_TYPE_LABELS[ev.eventType] || {
                                label: ev.eventType,
                                color: 'bg-slate-100 text-slate-700 border-slate-200',
                              };
                              return (
                                <div
                                  key={ev.id}
                                  className="flex items-start justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50/70 px-2 py-1.5 text-[11px]"
                                >
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {ev.eventType.startsWith('SERVICE_SWAP') && (
                                        <RefreshCw size={11} className="shrink-0 text-indigo-700" aria-hidden="true" />
                                      )}
                                      <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold ${evMeta.color}`}>
                                        {evMeta.label}
                                      </span>
                                      {ev.operatorName && (
                                        <span className="text-zinc-500">
                                          por <strong className="text-zinc-700">{ev.operatorName}</strong>
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-zinc-700 mt-0.5 truncate">
                                      {formatSwapText(ev.reason) || 'Movimentação registrada'}
                                    </p>
                                  </div>
                                  <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">
                                    {dateTime(ev.createdAt)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Botões de Ação */}
            {/* Rodapé de Ações do Modal de Detalhes */}
            <div className={`flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-200 ${selectedAppointment.status === 'ready' ? '' : 'justify-between'}`}>
              <div className={selectedAppointment.status === 'ready' ? 'contents' : 'flex items-center gap-1.5 flex-wrap'}>
                <button
                  type="button"
                  onClick={() => openStageModal(selectedAppointment)}
                  className="order-1 flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-3 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 transition cursor-pointer"
                >
                  <Camera size={14} className="text-teal-700" />
                  {selectedAppointment.stagePhotoUrl ? 'Trocar Foto' : 'Enviar Foto'}
                </button>

                {!(selectedAppointment.status === 'ready' && hasTaxiDogReturn(selectedAppointment)) && <button
                  type="button"
                  disabled={notifyingId === selectedAppointment.id}
                  onClick={() => notifyTutorWhatsApp(selectedAppointment)}
                  className={`order-2 flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                    selectedAppointment.status === 'ready'
                      ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs'
                      : 'border border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100'
                  }`}
                >
                  {selectedAppointment.status === 'ready' ? <BellRing size={14} /> : <MessageCircle size={14} />}
                  {notifyingId === selectedAppointment.id
                    ? 'Preparando…'
                    : selectedAppointment.status === 'ready'
                      ? 'Avisar: Pode Buscar!'
                      : 'Avisar Tutor'}
                </button>}

                {/* Botão de Reagendar / Ajustar Data Fácil */}
                {!['cancelled', 'no_show'].includes(selectedAppointment.status) && (
                  <button
                    type="button"
                    onClick={() => setAppointmentToReschedule(selectedAppointment)}
                    className="flex items-center gap-1.5 rounded-xl border border-teal-300 bg-teal-50/70 px-3 py-2 text-xs font-bold text-teal-900 hover:bg-teal-100 transition cursor-pointer"
                    title={selectedAppointment.status === 'delivered' ? 'Este atendimento está concluído — ajustar dia ou horário' : 'Mudar data, horário ou profissional'}
                  >
                    <CalendarDays size={14} className="text-teal-700" />
                    {selectedAppointment.status === 'delivered' ? 'Ajustar data' : 'Reagendar'}
                  </button>
                )}

                {/* Botão de Cancelar Fácil */}
                {selectedAppointment.status !== 'delivered' && selectedAppointment.status !== 'cancelled' && (
                  <button
                    type="button"
                    onClick={() => setAppointmentToCancel(selectedAppointment)}
                    className="order-5 flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50/60 px-2.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition cursor-pointer"
                    title="Cancelar agendamento ou marcar no-show"
                  >
                    <XCircle size={14} className="text-rose-600" />
                    Cancelar
                  </button>
                )}
              </div>

              <div className={selectedAppointment.status === 'ready' ? 'contents' : 'flex flex-wrap items-center gap-2'}>
                {selectedAppointment.status === 'delivered' ? (() => {
                  const deliveredPendingAddon = amountToCharge(selectedAppointment);
                  const coveredByPkgOnly = selectedAppointment.services
                    .filter(s => !s.comboParentId)
                    .every(s => s.coverageStatus === 'reserved' || s.coverageStatus === 'consumed') &&
                    !(
                      selectedAppointment.transport?.enabled &&
                      !selectedAppointment.transport.coveredByPackage &&
                      Number(selectedAppointment.transport.fee || 0) > 0
                    );
                  if (deliveredPendingAddon > 0) {
                    return (
                      <>
                        <button
                          type="button"
                          disabled={chargingId === selectedAppointment.id}
                          onClick={() => handleChargeAppointment(selectedAppointment, false)}
                          className="order-3 flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-bold text-white ring-2 ring-teal-400/40 transition hover:bg-teal-700 cursor-pointer active:scale-95"
                          title="Cobrar diferença / serviço adicional deste atendimento no caixa"
                        >
                          {chargingId === selectedAppointment.id ? <Loader2 size={15} className="animate-spin" /> : <CreditCard size={15} />}
                          <span>Cobrar adicional ({money(deliveredPendingAddon)})</span>
                        </button>
                        {appointmentPayment && (
                          <button
                            type="button"
                            onClick={() => {
                              setReverseReason('');
                              setReversePaymentOpen(true);
                            }}
                            className="order-3 flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 transition cursor-pointer"
                            title="Estornar pagamento registrado e voltar para não pago"
                          >
                            <RotateCcw size={14} />
                            <span>Estornar pago</span>
                          </button>
                        )}
                      </>
                    );
                  }
                  return (
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-800 shadow-2xs">
                        <CheckCircle2 size={15} className="text-emerald-600" />
                        <span>
                          {appointmentPayment
                            ? '✓ Já Cobrado e Concluído'
                            : coveredByPkgOnly
                              ? '✓ Concluído (Pacote)'
                              : '✓ Concluído'}
                        </span>
                      </div>
                      {appointmentPayment ? (
                        <button
                          type="button"
                          onClick={() => {
                            setReverseReason('');
                            setReversePaymentOpen(true);
                          }}
                          className="flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 transition cursor-pointer"
                          title="Estornar pagamento e voltar para pendente de cobrança"
                        >
                          <RotateCcw size={14} />
                          <span>Estornar pago</span>
                        </button>
                      ) : !isRestrictedStaff && (
                        <button
                          type="button"
                          onClick={() => {
                            setReopenReason('');
                            setReopenModalTarget(selectedAppointment);
                          }}
                          className="flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 transition cursor-pointer"
                          title="Reabrir atendimento concluído para Pronto"
                        >
                          <RotateCcw size={14} />
                          <span>Reabrir</span>
                        </button>
                      )}
                    </div>
                  );
                })() : selectedAppointment.status === 'cancelled' ? (
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800 shadow-2xs">
                      <XCircle size={14} className="text-rose-600" />
                      <span>Atendimento Cancelado</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAppointmentToReschedule(selectedAppointment)}
                      className="flex items-center gap-1 rounded-xl border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-900 hover:bg-teal-100 transition cursor-pointer"
                    >
                      <CalendarDays size={13} />
                      Reativar / Reagendar
                    </button>
                  </div>
                ) : (() => {
                  const pendingAmount = amountToCharge(selectedAppointment);
                  const canEarlyCharge = canChargeExtraEarly(selectedAppointment);
                  const footerPrepay =
                    !canEarlyCharge && ['requested', 'scheduled'].includes(selectedAppointment.status);
                  const footerAddonOnly =
                    canEarlyCharge && !['ready', 'delivered'].includes(selectedAppointment.status);
                  const allServicesCoveredByPkg =
                    selectedAppointment.services
                      .filter(s => !s.comboParentId)
                      .every(s => s.coverageStatus === 'reserved' || s.coverageStatus === 'consumed') &&
                    !(
                      selectedAppointment.transport?.enabled &&
                      !selectedAppointment.transport.coveredByPackage &&
                      Number(selectedAppointment.transport.fee || 0) > 0
                    );
                  const isPackageSettled = allServicesCoveredByPkg && pendingAmount <= 0;
                  const isPrepaidSettled = !isPackageSettled && Boolean(appointmentPayment || selectedAppointment.paidAmount != null || selectedAppointment.isPaid) && pendingAmount <= 0;
                  const pendingPkg = isPackageSettled ? getPendingPackageContract(selectedAppointment) : null;
                  const paidPkgContract = isPackageSettled
                    ? linkedPackageContracts.find(pkg => pkg.paymentStatus === 'paid' && pkg.status !== 'cancelled') || null
                    : null;
                  const showChargeAction =
                    selectedAppointment.status === 'ready' || pendingAmount > 0;
                  const canTriggerFooterCharge =
                    selectedAppointment.status === 'ready' ||
                    (pendingAmount > 0 && (['requested', 'scheduled'].includes(selectedAppointment.status) || canEarlyCharge));
                  return (
                    <>
                      {appointmentPayment && (
                        <button
                          type="button"
                          onClick={() => {
                            setReverseReason('');
                            setReversePaymentOpen(true);
                          }}
                          className="order-3 flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 transition cursor-pointer"
                          title="Desfazer pagamento registrado neste atendimento"
                        >
                          <RotateCcw size={14} />
                          <span>Estornar pago</span>
                        </button>
                      )}
                      {showChargeAction ? (
                        <button
                          type="button"
                          disabled={chargingId === selectedAppointment.id || !canTriggerFooterCharge}
                          onClick={() => handleChargeAppointment(selectedAppointment, footerPrepay, footerAddonOnly)}
                          className={`order-3 flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition shadow-sm cursor-pointer active:scale-95 disabled:opacity-50 ${
                            canTriggerFooterCharge
                              ? 'bg-teal-600 text-white hover:bg-teal-700 ring-2 ring-teal-400/40'
                              : 'bg-zinc-800 text-white hover:bg-zinc-900'
                          }`}
                          title="Cobrar atendimento no Frente de Caixa (PDV) ou concluir via pacote"
                        >
                          {chargingId === selectedAppointment.id ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : selectedAppointment.status === 'ready' && isPackageSettled ? (
                            <PackageCheck size={15} />
                          ) : (
                            <CreditCard size={15} />
                          )}
                          <span>
                            {selectedAppointment.status === 'ready' && isPackageSettled
                              ? 'Concluir (Pacote)'
                              : selectedAppointment.status === 'ready' && isPrepaidSettled
                              ? 'Concluir entrega'
                              : ['requested', 'scheduled'].includes(selectedAppointment.status) && !canEarlyCharge
                              ? `Cobrar agora (${money(pendingAmount)})`
                              : `Cobrar ${money(pendingAmount)}`}
                          </span>
                        </button>
                      ) : isPrepaidSettled ? (
                        <span className="order-3 inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                          <CheckCircle2 size={14} className="text-emerald-600" />
                          <span>Pago antecipado</span>
                        </span>
                      ) : isPackageSettled ? (
                        pendingPkg ? (
                          <button
                            type="button"
                            onClick={() => navigate(`/petshop/pacotes?contractId=${encodeURIComponent(pendingPkg.id)}`)}
                            className="order-3 inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                            title="Pacote com pagamento pendente no caixa — abrir contrato"
                          >
                            <PackageCheck size={14} className="text-amber-700" />
                            <span>Pacote pendente</span>
                          </button>
                        ) : paidPkgContract && !isRestrictedStaff && !appointmentPayment ? (
                          <button
                            type="button"
                            onClick={() => navigate(`/petshop/pacotes?contractId=${encodeURIComponent(paidPkgContract.id)}`)}
                            className="order-3 inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                            title="Atendimento pago dentro do pacote. Clique para abrir o contrato e voltar para pendente."
                          >
                            <RotateCcw size={14} />
                            <span>Estornar no pacote</span>
                          </button>
                        ) : (
                          <span className="order-3 inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                            <PackageCheck size={14} className="text-emerald-600" />
                            <span>Coberto pelo pacote</span>
                          </span>
                        )
                      ) : null}
                    </>
                  );
                })()}

                <button
                  type="button"
                  onClick={() => setSelectedAppointment(null)}
                  className="order-4 rounded-xl border border-zinc-200 bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-200 cursor-pointer"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {reversePaymentOpen && selectedAppointment && appointmentPayment && (
        <Modal
          title={`Estornar pagamento · ${selectedAppointment.pet?.name || 'Atendimento'}`}
          onClose={() => { if (!reversingPayment) { setReversePaymentOpen(false); setReverseReason(''); } }}
          maxWidth="sm:max-w-lg"
        >
          <form className="grid gap-4" onSubmit={async event => {
            event.preventDefault();
            if (reverseReason.trim().length < 15 || reversingPayment) return;
            setReversingPayment(true);
            try {
              const targetId = selectedAppointment.id;
              await api.post(`/petshop/appointments/${targetId}/reverse-payment`, { reason: reverseReason.trim() });
              const [freshList, nextPayRes] = await Promise.all([
                loadAppointments(false),
                api.get(`/petshop/appointments/${targetId}/payment`).catch(() => ({ data: null })),
              ]);
              setAppointmentPayment(nextPayRes?.data?.saleId ? nextPayRes.data : null);
              const freshTarget = Array.isArray(freshList) ? freshList.find(item => item.id === targetId) : null;
              if (freshTarget) {
                setSelectedAppointment(freshTarget);
              } else {
                setSelectedAppointment(curr => (
                  curr
                    ? {
                        ...curr,
                        isPaid: false,
                        paidAmount: null,
                        paidAt: null,
                        status: curr.status === 'delivered' ? 'ready' : curr.status,
                      }
                    : null
                ));
              }
              setReversePaymentOpen(false);
              setReverseReason('');
              toast.success('Pagamento estornado e atendimento reaberto para cobrança. Confira separadamente a devolução de PIX ou cartão.');
            } catch (error: any) {
              toast.error(error.response?.data?.message || 'Não foi possível estornar o pagamento.');
            } finally { setReversingPayment(false); }
          }}>
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-5 font-medium text-amber-950">
              Venda de <strong>{money(appointmentPayment.total)}</strong>. Ao confirmar, o atendimento deixa de constar como pago e fica aberto para nova cobrança (caso já estivesse concluído, volta para <strong>Pronto</strong>). Confira separadamente a devolução em PIX/cartão ao cliente.
            </p>
            {appointmentPayment.nfceStatus === 'autorizada' && (
              <p className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs font-semibold text-rose-900">
                Cancele primeiro a NFC-e autorizada na Gestão Fiscal.
              </p>
            )}
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-zinc-800">Motivo rápido ou descrição (mínimo 15 caracteres) *</span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'Salvo como pago sem querer',
                  'Forma de pagamento errada (corrigir)',
                  'Cliente ainda vai pagar no caixa',
                ].map(preset => (
                  <button
                    key={preset}
                    type="button"
                    disabled={reversingPayment}
                    onClick={() => setReverseReason(preset)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                      reverseReason === preset
                        ? 'border-amber-600 bg-amber-50 text-amber-900 font-semibold'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <textarea
                value={reverseReason}
                onChange={event => setReverseReason(event.target.value)}
                minLength={15}
                required
                autoFocus
                rows={3}
                className="w-full rounded-lg border border-zinc-300 p-3 text-sm font-normal"
                placeholder="Descreva o motivo (mínimo de 15 caracteres)"
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={secondaryButton} onClick={() => { setReversePaymentOpen(false); setReverseReason(''); }} disabled={reversingPayment}>Voltar</button>
              <button type="submit" className="min-h-11 rounded-lg bg-rose-700 px-4 text-sm font-semibold text-white disabled:opacity-50 cursor-pointer" disabled={reversingPayment || reverseReason.trim().length < 15 || appointmentPayment.nfceStatus === 'autorizada'}>
                {reversingPayment ? 'Processando...' : 'Confirmar estorno'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {reopenModalTarget && (
        <Modal
          title={`Reabrir atendimento · ${reopenModalTarget.pet?.name || 'Pet'}`}
          onClose={() => { if (!reopeningId) { setReopenModalTarget(null); setReopenReason(''); } }}
          maxWidth="sm:max-w-lg"
        >
          <form
            className="grid gap-4"
            onSubmit={event => {
              event.preventDefault();
              void reopenAppointment(reopenModalTarget);
            }}
          >
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
              Reabre este atendimento de <strong>Concluído</strong> para <strong>Pronto</strong>, permitindo corrigir cobrança, serviços ou Táxi Dog.
            </p>
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-zinc-800">Motivo da reabertura (mínimo 10 caracteres) *</span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'Marcado como concluído por engano',
                  'Corrigir pagamento ou serviços',
                  'Incluir Táxi Dog ou ajuste no atendimento',
                ].map(preset => (
                  <button
                    key={preset}
                    type="button"
                    disabled={Boolean(reopeningId)}
                    onClick={() => setReopenReason(preset)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                      reopenReason === preset
                        ? 'border-amber-600 bg-amber-50 text-amber-900 font-semibold'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                value={reopenReason}
                onChange={event => setReopenReason(event.target.value)}
                minLength={10}
                maxLength={300}
                required
                autoFocus
                placeholder="Informe o motivo (mínimo 10 caracteres)"
                className={inputClass}
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className={secondaryButton}
                disabled={Boolean(reopeningId)}
                onClick={() => { setReopenModalTarget(null); setReopenReason(''); }}
              >
                Voltar
              </button>
              <button
                type="submit"
                disabled={Boolean(reopeningId) || reopenReason.trim().length < 10}
                className="min-h-11 rounded-lg bg-amber-800 px-4 text-sm font-semibold text-white hover:bg-amber-900 disabled:opacity-50 cursor-pointer"
              >
                {reopeningId === reopenModalTarget.id ? 'Reabrindo...' : 'Reabrir para Pronto'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {paymentItem && <PaymentModal key={paymentItem.appointment.id} isOpen onClose={() => {
        const wasPaid = paymentSucceededRef.current;
        paymentSucceededRef.current = false;
        setPaymentItem(null);
        if (wasPaid && pendingChargeQueue.length > 0) {
          void startChargeQueue(pendingChargeQueue);
        } else {
          setPendingChargeQueue([]);
        }
      }} isOnline={navigator.onLine} tenantConfig={tenant}
        petshopReceipt={{ customer: `${paymentItem.appointment.customer.name}${paymentItem.appointment.pet?.name ? ` · ${paymentItem.appointment.pet.name}` : ''}`, total: paymentItem.total, submit: async (payments, discount) => { const { data } = await api.post(`/petshop/appointments/${paymentItem.appointment.id}/receive`, { payments, prepay: paymentItem.prepay, addonOnly: paymentItem.addonOnly, ...(discount ? { discount: discount.amount, discountPin: discount.pin } : {}) }); return data; } }}
        onSuccess={() => { paymentSucceededRef.current = true; setSelectedAppointment(null); loadAppointments(false); toast.success('Pagamento registrado.'); }} />}

      {stageAssignment && (
        <Modal
          title={
            stageAssignment.fromHistory
              ? `Corrigir comissão · ${stageAssignment.label} (${stageAssignment.appointment.pet?.name})`
              : `Apontar ${stageAssignment.label} · ${stageAssignment.appointment.pet?.name}`
          }
          onClose={() => { if (!savingStageAssignment) setStageAssignment(null); }}
        >
          <form onSubmit={event => { event.preventDefault(); void saveStageAssignment(); }} className="space-y-4">
            {stageAssignment.previousOperatorName && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-950 space-y-1">
                <p className="font-semibold">
                  Responsável atual: <strong>{stageAssignment.previousOperatorName}</strong>
                </p>
                <p>
                  Ao confirmar, o valor da comissão será <strong>removido de {stageAssignment.previousOperatorName}</strong> e <strong>transferido para o novo colaborador</strong> selecionado abaixo.
                </p>
              </div>
            )}
            <p className="text-sm text-zinc-600">
              {stageAssignment.advance
                ? `Ao confirmar, o atendimento avança para ${stageAssignment.label} e a comissão da etapa é atribuída ao funcionário escolhido.`
                : 'O status e a cobrança do atendimento permanecem como estão. O responsável e a comissão desta etapa/serviço serão atualizados no histórico e no relatório de comissões.'}
            </p>
            <label className="block text-sm font-semibold text-zinc-800">
              {stageAssignment.fromHistory ? 'Transferir comissão / execução para *' : 'Funcionário que executou a etapa *'}
              <select value={stageAssigneeId} onChange={event => setStageAssigneeId(event.target.value)}
                required className="mt-1.5 h-11 w-full rounded-xl border border-zinc-300 bg-white px-3 font-normal">
                <option value="">Selecione o funcionário</option>
                {operators.filter(op => op.active).map(op => <option key={op.id} value={op.id}>{op.name}{op.jobTitle ? ` · ${op.jobTitle}` : ''}</option>)}
              </select>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className={secondaryButton} disabled={savingStageAssignment} onClick={() => setStageAssignment(null)}>Cancelar</button>
              <button type="submit" className={primaryButton} disabled={!stageAssigneeId || savingStageAssignment}>
                {savingStageAssignment
                  ? 'Salvando...'
                  : stageAssignment.fromHistory
                    ? 'Confirmar transferência'
                    : 'Confirmar apontamento'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* 9. MODAL DE FOTO E RECADO DA ETAPA */}
      {stageModalItem && (
        <Modal
          title={`Foto e Recado · ${stageModalItem.pet?.name}`}
          onClose={() => setStageModalItem(null)}
        >
          <form onSubmit={submitStageModal} className="grid gap-4">
            <div className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5">
              <PetAvatar pet={stageModalItem.pet} size="md" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-zinc-900">{stageModalItem.pet?.name}</p>
                <p className="text-xs text-zinc-600">
                  Tutor(a): {stageModalItem.customer?.name} · {stageModalItem.customer?.phone}
                </p>
              </div>
            </div>

            <label>
              <span className={labelClass}>Etapa atual do pet *</span>
              <select
                className={inputClass}
                value={stageForm.status}
                onChange={e => setStageForm({ ...stageForm, status: e.target.value })}
              >
                {statuses.map(([val, label]) => (
                  <option key={val} value={val}>
                    {val === 'ready' && hasTaxiDogReturn(stageModalItem) ? 'Pronto p/ levar' : label}
                  </option>
                ))}
              </select>
            </label>

            {canManageCommissions && stageForm.status !== stageModalItem.status && trackedStageKeys.has(stageForm.status) && (
              <label>
                <span className={labelClass}>Funcionário que executou a etapa *</span>
                <select className={inputClass} value={stagePhotoAssigneeId} required
                  onChange={event => setStagePhotoAssigneeId(event.target.value)}>
                  <option value="">Selecione o funcionário</option>
                  {operators.filter(op => op.active).map(op => <option key={op.id} value={op.id}>{op.name}</option>)}
                </select>
              </label>
            )}

            <PhotoUploadField
              label="Foto do pet nesta etapa (aparece no painel do tutor)"
              subjectName={stageModalItem.pet?.name || 'Pet'}
              value={stageForm.stagePhotoUrl}
              onChange={url => setStageForm({ ...stageForm, stagePhotoUrl: url })}
              circular={false}
            />

            <label>
              <span className={labelClass}>Recado carinhoso para o tutor (opcional)</span>
              <textarea
                className={inputClass}
                rows={2}
                placeholder="Ex: Tomou banho quentinho, comportou super bem e já está secando!"
                value={stageForm.stageNotes}
                onChange={e => setStageForm({ ...stageForm, stageNotes: e.target.value })}
              />
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs font-medium text-zinc-800">
              <input
                type="checkbox"
                checked={stageForm.notifyTutor}
                onChange={e => setStageForm({ ...stageForm, notifyTutor: e.target.checked })}
                disabled={!stageForm.stagePhotoUrl}
              />
              <span>
                Enviar a foto desta etapa pelo WhatsApp conectado para <strong>{stageModalItem.customer?.name?.split(' ')[0]}</strong>
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setStageModalItem(null)} className={secondaryButton}>
                Cancelar
              </button>
              <button disabled={savingStage} className={primaryButton}>
                {savingStage ? 'Salvando…' : 'Salvar etapa e foto'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* 10. MODAL DE NOVO AGENDAMENTO */}
      {openReception && <ReceptionRegistrationModal includePet onClose={() => setOpenReception(false)} onSaved={result => {
        if (result.pet) {
          const selection = resolveReceptionBookingSelection(result, selectedTutor?.id, pets);
          ++petsRequest.current;
          transportEdited.current = false;
          setPets(selection.pets);
          setSelectedTutor(selection.selectedTutor);
          setAvailablePackages([]);
          setPackageSelections({});
          resetMultiPetState();
          if (selection.petId) setSelectedPetIds([selection.petId]);
          setForm(current => ({
            ...current,
            petId: selection.petId,
            serviceIds: [],
            transportEnabled: false,
            transportMode: 'both',
            transportFee: taxiDefaultFee,
            transportCoveredByPackage: false,
            ...selection.addressFields,
            transportNotes: '',
          }));
        } else if (result.tutor?.id) {
          void chooseTutor(result.tutor);
        }
        setOpenReception(false);
      }} />}
      {openNew && (
        <Modal title="Novo agendamento" onClose={() => setOpenNew(false)} suspended={openReception} maxWidth="sm:max-w-5xl">
          <div className="mx-auto -mt-2 mb-3 h-1 w-12 rounded-full bg-zinc-300 sm:hidden" />

          <form onSubmit={submitNew} className="space-y-4">
            {/* 1. TOPO: CLIENTE OU PET NOVO? */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3">
              <div className="flex items-center gap-2 text-xs font-medium text-zinc-700">
                <UserRound size={15} className="text-[#0d6e5a]" />
                <span>Cliente ou pet novo?</span>
              </div>
              <button
                type="button"
                className="text-xs font-bold text-[#0d6e5a] hover:underline cursor-pointer"
                onClick={() => setOpenReception(true)}
              >
                + Cadastrar tutor e pet
              </button>
            </div>

            <section aria-label="Seleção de tutor" className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs">
              <div className="mb-3 flex items-center gap-2.5">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#0d6e5a] text-xs font-bold text-white">1</span>
                <div>
                  <h3 className="text-sm font-bold text-zinc-900">Encontre o tutor</h3>
                  <p className="text-xs text-zinc-500">Busque pelo nome ou telefone cadastrado</p>
                </div>
              </div>
              {selectedTutor ? (
                <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                  <div aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white text-sm font-bold text-[#0d6e5a]">{selectedTutor.name.slice(0, 2).toUpperCase()}</div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-zinc-900">{selectedTutor.name}</p>
                    <p className="text-xs text-zinc-600">{selectedTutor.phone}</p>
                  </div>
                  <button type="button" className="min-h-11 shrink-0 rounded-lg px-2 text-sm font-semibold text-[#0d6e5a] hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d6e5a]" onClick={() => {
                    ++petsRequest.current;
                    bookingPetsController.current?.abort();
                    setSelectedTutor(null);
                    setTutorQuery('');
                    setSearchedTutorQuery('');
                    setPets([]);
                    setLoadingBookingPets(false);
                    setBookingPetsError(false);
                    setAvailablePackages([]);
                    setPackageSelections({});
                    resetMultiPetState();
                    setForm(current => ({
                      ...current,
                      petId: '',
                      serviceIds: [],
                      transportEnabled: false,
                      transportCoveredByPackage: false,
                      transportFee: taxiDefaultFee,
                      customerStreet: '',
                      customerNeighborhood: '',
                      customerReference: '',
                      transportNotes: '',
                      saveAddressToCustomer: true,
                    }));
                  }}>Trocar</button>
                </div>
              ) : (
                <>
                  <label htmlFor="booking-tutor-search" className="mb-1.5 block text-sm font-medium text-zinc-700">Nome ou telefone</label>
                  <div className="relative">
                    <Search size={18} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input id="booking-tutor-search" type="search" inputMode="search" autoComplete="off" className="min-h-12 w-full rounded-xl border border-zinc-300 bg-white py-3 pl-11 pr-4 text-base text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-[#0d6e5a] focus:ring-2 focus:ring-emerald-100" value={tutorQuery} onChange={event => {
                      setTutorQuery(event.target.value);
                      setSearchedTutorQuery('');
                      setTutorResults([]);
                      setTutorSearchError(false);
                    }} placeholder="Ex.: Ana Souza ou (11) 99999-9999" />
                  </div>
                  {tutorQuery.trim().length < 2 && <p className="mt-2 text-xs text-zinc-500">Digite pelo menos 2 caracteres para buscar.</p>}
                  <div aria-live="polite" className="mt-2 text-xs text-zinc-600">
                    {searchingTutors && <span className="inline-flex items-center gap-1.5"><Loader2 size={14} className="animate-spin" aria-hidden="true" />Buscando tutores…</span>}
                    {tutorSearchError && <span className="text-rose-700">Não foi possível buscar. Edite a busca e tente novamente.</span>}
                    {!searchingTutors && !tutorSearchError && tutorQuery.trim().length >= 2 && searchedTutorQuery === tutorQuery.trim() && tutorResults.length === 0 && <span>Nenhum tutor encontrado. Confira o nome ou cadastre um novo tutor.</span>}
                  </div>
                  {tutorResults.length > 0 && <div className="mt-2 space-y-1" aria-label="Resultados da busca de tutores">
                    {tutorResults.map(tutor => <button key={tutor.id} type="button" className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-left transition hover:border-emerald-300 hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d6e5a]" onClick={() => void chooseTutor(tutor)}>
                      <div aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-50 text-xs font-bold text-[#0d6e5a]">{tutor.name.slice(0, 2).toUpperCase()}</div>
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-zinc-900">{tutor.name}</span><span className="block text-xs text-zinc-600">{tutor.phone}</span></span>
                      <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-zinc-400" />
                    </button>)}
                  </div>}
                </>
              )}
            </section>

            {!selectedTutor && tutorQuery.trim().length < 2 && <section aria-label="Clientes com mais movimentação" className="space-y-3">
              {!showTutorDirectory ? <>
                <div className="flex items-center gap-3 text-[#0d6e5a]">
                  <span className="h-px min-w-4 flex-1 bg-zinc-200" />
                  <PawPrint size={19} aria-hidden="true" className="shrink-0" />
                  <h3 className="text-center text-sm font-bold text-zinc-800 sm:text-base">Clientes com mais movimentação</h3>
                  <span className="h-px min-w-4 flex-1 bg-zinc-200" />
                </div>
                {loadingFrequentTutors && <div role="status" className="grid gap-3 sm:grid-cols-2">{Array.from({ length: 4 }, (_, index) => <div key={index} className="h-24 animate-pulse rounded-2xl border border-zinc-200 bg-zinc-50" />)}</div>}
                {!loadingFrequentTutors && frequentTutorsError && <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">Não foi possível carregar os clientes frequentes. <button type="button" className="font-semibold underline" onClick={() => setFrequentRetry(current => current + 1)}>Tentar novamente</button></div>}
                {!loadingFrequentTutors && !frequentTutorsError && frequentTutors.length === 0 && <p className="rounded-xl bg-zinc-50 p-3 text-sm text-zinc-600">Ainda não há atendimentos registrados para sugerir clientes.</p>}
                {!loadingFrequentTutors && !frequentTutorsError && frequentTutors.length > 0 && <div className="grid gap-3 sm:grid-cols-2">
                  {frequentTutors.map(tutor => <button key={tutor.id} type="button" onClick={() => void chooseTutor(tutor)} className="flex min-h-24 min-w-0 items-center gap-3 rounded-2xl border border-zinc-200 bg-white p-3 text-left shadow-xs transition hover:border-emerald-300 hover:bg-emerald-50/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d6e5a]">
                    <div className="relative shrink-0">
                      {tutor.pet ? <PetAvatar pet={tutor.pet} size="lg" /> : <div aria-hidden="true" className="grid h-12 w-12 place-items-center rounded-full bg-emerald-50 text-[#0d6e5a]"><UserRound size={22} /></div>}
                      <span aria-hidden="true" className="absolute -bottom-1 -right-1 grid h-6 w-6 place-items-center rounded-full border-2 border-white bg-[#0d6e5a] text-[9px] font-bold text-white">{tutor.name.slice(0, 2).toUpperCase()}</span>
                    </div>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-zinc-900">{tutor.name}</span>
                      <span className="flex items-center gap-1 truncate text-sm font-semibold text-[#0d6e5a]"><PawPrint size={14} aria-hidden="true" className="shrink-0" />{tutor.pet?.name || 'Pet não informado'}</span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-600"><span className="rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-900">{tutor.appointmentsCount} {tutor.appointmentsCount === 1 ? 'atendimento' : 'atendimentos'}</span><span>Última visita: {new Date(tutor.lastVisitAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', timeZone: 'America/Sao_Paulo' }).replace('.', '')}</span></span>
                    </span>
                    <ChevronRight size={19} aria-hidden="true" className="shrink-0 text-[#0d6e5a]" />
                  </button>)}
                </div>}
                <button type="button" onClick={() => { setShowTutorDirectory(true); void loadBookingTutorDirectory(1); }} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-50 px-3 text-sm font-bold text-[#0d6e5a] hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d6e5a]"><UserRound size={17} aria-hidden="true" />Ver todos os clientes<ChevronRight size={17} aria-hidden="true" /></button>
              </> : <>
                <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-bold text-zinc-900">Todos os clientes</h3><button type="button" className="min-h-11 px-2 text-sm font-semibold text-[#0d6e5a]" onClick={() => { directoryController.current?.abort(); setShowTutorDirectory(false); }}>Voltar</button></div>
                {directoryTutors.length > 0 && <div className="grid gap-2 sm:grid-cols-2">{directoryTutors.map(tutor => <button key={tutor.id} type="button" onClick={() => void chooseTutor(tutor)} className="flex min-h-14 min-w-0 items-center gap-3 rounded-xl border border-zinc-200 bg-white p-3 text-left hover:border-emerald-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d6e5a]"><span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-50 text-xs font-bold text-[#0d6e5a]">{tutor.name.slice(0, 2).toUpperCase()}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-zinc-900">{tutor.name}</span><span className="block text-xs text-zinc-600">{tutor.phone}</span></span><ChevronRight size={18} aria-hidden="true" className="shrink-0 text-zinc-400" /></button>)}</div>}
                {loadingDirectory && <p role="status" className="flex items-center gap-2 text-sm text-zinc-600"><Loader2 size={16} className="animate-spin" />Carregando clientes…</p>}
                {directoryError && <div className="text-sm text-rose-800">Não foi possível carregar os clientes. <button type="button" className="font-semibold underline" onClick={() => void loadBookingTutorDirectory(directoryPage || 1)}>Tentar novamente</button></div>}
                {!loadingDirectory && !directoryError && directoryTutors.length === 0 && <p className="text-sm text-zinc-600">Nenhum cliente cadastrado.</p>}
                {!loadingDirectory && !directoryError && directoryHasMore && <button type="button" onClick={() => void loadBookingTutorDirectory(directoryPage + 1)} className="min-h-11 w-full rounded-xl border border-zinc-200 text-sm font-semibold text-[#0d6e5a] hover:bg-emerald-50">Carregar mais</button>}
              </>}
            </section>}

            {selectedTutor && <section aria-label="Seleção de pet" className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#0d6e5a] text-xs font-bold text-white">2</span>
                  <div>
                    <h3 className="text-sm font-bold text-zinc-900">{pets.length >= 2 ? 'Escolha o(s) pet(s)' : 'Escolha o pet'}</h3>
                    <p className="text-xs text-zinc-500">
                      Pets de {selectedTutor.name}
                      {pets.length >= 2 ? ' · Marque 1 ou mais pets para criar 1 agendamento para cada' : ''}
                    </p>
                  </div>
                </div>
                {!loadingBookingPets && !bookingPetsError && pets.length >= 2 && (
                  <button
                    type="button"
                    onClick={selectAllBookingPets}
                    className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      selectedPetIds.length === pets.length
                        ? 'border-zinc-300 bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                        : 'border-teal-300 bg-teal-50 text-[#0d6e5a] hover:bg-teal-100'
                    }`}
                  >
                    {selectedPetIds.length === pets.length ? 'Limpar seleção' : `Selecionar todos (${pets.length})`}
                  </button>
                )}
              </div>
              {loadingBookingPets && <p role="status" className="flex items-center gap-2 py-3 text-sm text-zinc-600"><Loader2 size={16} className="animate-spin" aria-hidden="true" />Carregando pets…</p>}
              {!loadingBookingPets && bookingPetsError && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-800"><span>Não foi possível carregar os pets.</span><button type="button" className="min-h-11 font-semibold underline" onClick={() => void chooseTutor(selectedTutor)}>Tentar novamente</button></div>}
              {!loadingBookingPets && !bookingPetsError && pets.length === 0 && <p className="rounded-xl bg-zinc-50 p-3 text-sm text-zinc-600">Nenhum pet ativo encontrado para este tutor. Use “Cadastrar tutor e pet” acima para adicionar um pet.</p>}
              {!loadingBookingPets && !bookingPetsError && pets.length > 0 && <div className="grid gap-2 sm:grid-cols-2">
                {pets.map(pet => {
                  const selectedIdx = selectedPetIds.indexOf(pet.id);
                  const selected = selectedIdx !== -1;
                  return <button key={pet.id} type="button" aria-pressed={selected} onClick={() => toggleBookingPet(pet)} className={`flex min-h-16 w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d6e5a] ${selected ? 'border-[#0d6e5a] bg-emerald-50 ring-1 ring-[#0d6e5a]' : 'border-zinc-200 bg-white hover:border-emerald-300 hover:bg-emerald-50/50'}`}>
                    <PetAvatar pet={pet} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-bold text-zinc-900">{pet.name}</span>
                        {selected && isMultiPetMode && (
                          <span className="shrink-0 rounded-full bg-[#0d6e5a] px-1.5 py-0.2 text-[10px] font-bold text-white">
                            #{selectedIdx + 1}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-xs text-zinc-600">{pet.breed || (pet.species === 'cat' ? 'Gato' : 'Cão')}{pet.size ? ` · ${sizeLabel(pet.size)}` : ''}</span>
                    </span>
                    <span aria-hidden="true" className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border ${selected ? 'border-[#0d6e5a] bg-[#0d6e5a] text-white' : 'border-zinc-300 text-transparent'}`}><Check size={14} /></span>
                  </button>;
                })}
              </div>}
            </section>}

            {isMultiPetMode && (
              <>
                <MultiPetBookingSection
                  selectedPets={selectedBookingPets}
                  drafts={petDrafts}
                  onChangeDrafts={updater => setPetDrafts(prev => updater(prev))}
                  defaultStartsAt={form.startsAt}
                  defaultProfessionalId={form.professionalId}
                  onChangeDefaultStartsAt={value => {
                    setForm(prev => ({ ...prev, startsAt: value }));
                    setPetDrafts(prev =>
                      prev.map(d => (d.startsAtCustomized ? d : { ...d, startsAt: value })),
                    );
                  }}
                  onChangeDefaultProfessionalId={value => {
                    setForm(prev => ({ ...prev, professionalId: value }));
                    setPetDrafts(prev =>
                      prev.map(d => (d.professionalCustomized ? d : { ...d, professionalId: value })),
                    );
                  }}
                  onApplyDefaultsToAll={() =>
                    setPetDrafts(prev =>
                      prev.map(d => ({
                        ...d,
                        startsAt: form.startsAt,
                        startsAtCustomized: false,
                        professionalId: form.professionalId,
                        professionalCustomized: false,
                      })),
                    )
                  }
                  services={services}
                  operators={operators}
                  packagesByPet={multiPackagesByPet}
                  loadingPackagesByPet={loadingMultiPackagesByPet}
                  packagesErrorByPet={multiPackagesErrorByPet}
                  onRetryPackages={() => retryPackages(n => n + 1)}
                  resolveService={getEffectiveServicePrice}
                  transportConfig={{
                    enabled: form.transportEnabled,
                    mode: form.transportMode,
                    singleFee: form.transportFee,
                    splitMode: taxiSplitMode,
                    chargePetId: taxiChargePetId,
                    street: form.customerStreet,
                    neighborhood: form.customerNeighborhood,
                    reference: form.customerReference,
                    notes: form.transportNotes,
                  }}
                  onToggleTransportEnabled={enabled => {
                    transportEdited.current = true;
                    setForm(prev => {
                      if (enabled && !prev.customerStreet.trim() && !prev.customerNeighborhood.trim()) {
                        const firstCustomer = selectedBookingPets[0]?.customer || selectedTutor;
                        const addr = extractCustomerTaxiAddress(firstCustomer);
                        if (addr.customerStreet || addr.customerNeighborhood || addr.customerReference) {
                          return { ...prev, transportEnabled: true, ...addr };
                        }
                      }
                      return { ...prev, transportEnabled: enabled };
                    });
                  }}
                  onChangeTransportConfig={updater => {
                    transportEdited.current = true;
                    const currentConfig: MultiPetTransportConfig = {
                      enabled: form.transportEnabled,
                      mode: form.transportMode,
                      singleFee: form.transportFee,
                      splitMode: taxiSplitMode,
                      chargePetId: taxiChargePetId,
                      street: form.customerStreet,
                      neighborhood: form.customerNeighborhood,
                      reference: form.customerReference,
                      notes: form.transportNotes,
                    };
                    const next = updater(currentConfig);
                    setTaxiSplitMode(next.splitMode);
                    setTaxiChargePetId(next.chargePetId);
                    setForm(prev => ({
                      ...prev,
                      transportEnabled: next.enabled,
                      transportMode: next.mode,
                      transportFee: next.singleFee,
                      customerStreet: next.street,
                      customerNeighborhood: next.neighborhood,
                      customerReference: next.reference,
                      transportNotes: next.notes,
                    }));
                  }}
                  saveAddressToCustomer={form.saveAddressToCustomer}
                  onChangeSaveAddressToCustomer={val =>
                    setForm(prev => ({ ...prev, saveAddressToCustomer: val }))
                  }
                  onUpdatePetSize={async (petId, size) => {
                    try {
                      await api.patch(`/petshop/pets/${petId}`, { size });
                      toast.success(`Porte atualizado para ${sizeLabel(size)}!`);
                      setPets(curr => curr.map(p => (p.id === petId ? { ...p, size } : p)));
                      loadAppointments(false);
                    } catch {
                      toast.error('Erro ao salvar porte do pet.');
                    }
                  }}
                  sizeLabel={sizeLabel}
                  renderPetAvatar={pet => <PetAvatar pet={pet} size="md" />}
                  inputClass={inputClass}
                  tutorName={selectedTutor?.name || 'cliente'}
                  tutorHasSavedAddress={Boolean(
                    (selectedBookingPets[0]?.customer?.address || selectedTutor?.address || '').trim().length > 0,
                  )}
                />

                {petDrafts.some(d => d.serviceIds.length === 0) && (
                  <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                    Selecione pelo menos 1 serviço para:{' '}
                    {petDrafts
                      .filter(d => d.serviceIds.length === 0)
                      .map(d => selectedBookingPets.find(p => p.id === d.petId)?.name || 'Pet')
                      .join(', ')}
                  </p>
                )}

                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
                  <input type="checkbox" checked={chargeNow} onChange={event => setChargeNow(event.target.checked)} className="h-5 w-5 accent-[#0d6e5a]" />
                  Cobrar agora após criar os {selectedPetIds.length} agendamentos (1 por vez)
                </label>
                <button
                  disabled={
                    saving ||
                    petDrafts.length < 2 ||
                    petDrafts.some(
                      d =>
                        !d.startsAt ||
                        d.serviceIds.length === 0 ||
                        Boolean(loadingMultiPackagesByPet[d.petId]) ||
                        Boolean(multiPackagesErrorByPet[d.petId]),
                    )
                  }
                  className="w-full rounded-xl bg-[#0d6e5a] hover:bg-[#0a5747] text-white font-bold py-3.5 text-sm shadow-xs transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <CalendarDays size={16} />
                  <span>{saving ? `Criando ${selectedPetIds.length} agendamentos…` : `Confirmar ${selectedPetIds.length} agendamentos`}</span>
                </button>
              </>
            )}

            {!isMultiPetMode && form.petId && <>
            {/* 3. CARD DE DETALHES DO PET SELECIONADO (Fiel ao Mockup Image 3) */}
            {form.petId && (() => {
              const selectedPetObj = pets.find(p => p.id === form.petId);
              if (!selectedPetObj || selectedPetObj.size) return null;
              return (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-3 shadow-2xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <PetAvatar pet={selectedPetObj} size="md" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <strong className="text-zinc-900 font-bold text-sm truncate">{selectedPetObj.name}</strong>
                        {selectedPetObj.sex === 'male' && (
                          <span className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold bg-sky-50 text-sky-800 border border-sky-200">
                            ♂ Macho
                          </span>
                        )}
                        {selectedPetObj.sex === 'female' && (
                          <span className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold bg-pink-50 text-pink-800 border border-pink-200">
                            ♀ Fêmea
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-500 truncate mt-0.5">
                        {selectedPetObj.breed || 'SRD'} · Tutor: {selectedPetObj.customer?.name || 'Tutor não informado'}
                      </p>
                    </div>
                  </div>

                  <div className="text-left sm:text-right shrink-0">
                    <span className="block text-[11px] font-medium text-zinc-500 mb-1">Porte para cobrança:</span>
                      <div className="flex items-center gap-1.5">
                        <span className="text-amber-800 font-semibold text-[11px]">Sem porte!</span>
                        <select
                          className="rounded-lg border border-amber-400 bg-white px-2 py-1 text-xs font-semibold text-zinc-800"
                          defaultValue=""
                          onChange={async e => {
                            const val = e.target.value;
                            if (!val) return;
                            try {
                              await api.patch(`/petshop/pets/${selectedPetObj.id}`, { size: val });
                              toast.success(`Porte do pet atualizado para ${sizeLabel(val)}!`);
                              setPets(current => current.map(pet => pet.id === selectedPetObj.id ? { ...pet, size: val } : pet));
                              loadAppointments(false);
                            } catch {
                              toast.error('Erro ao salvar porte do pet.');
                            }
                          }}
                        >
                          <option value="">Definir porte agora...</option>
                          <option value="mini">Mini (até 5kg)</option>
                          <option value="small">Pequeno (5 a 10kg)</option>
                          <option value="medium">Médio (10 a 20kg)</option>
                          <option value="large">Grande (20 a 35kg)</option>
                          <option value="giant">Gigante (acima de 35kg)</option>
                        </select>
                      </div>
                  </div>
                </div>
              );
            })()}

            {/* 4. DATA/HORA & PROFISSIONAL (2 colunas) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label>
                <span className="block text-xs font-bold text-zinc-700 mb-1 flex items-center gap-1.5">
                  <CalendarDays size={13} className="text-teal-700" />
                  <span>Data e hora *</span>
                </span>
                <input
                  required
                  type="datetime-local"
                  className={inputClass}
                  value={form.startsAt}
                  onChange={e => setForm({ ...form, startsAt: e.target.value })}
                />
              </label>

              <label>
                <span className="block text-xs font-bold text-zinc-700 mb-1 flex items-center gap-1.5">
                  <UserRound size={13} className="text-teal-700" />
                  <span>Profissional</span>
                </span>
                <select
                  className={inputClass}
                  value={form.professionalId}
                  onChange={e => setForm({ ...form, professionalId: e.target.value })}
                >
                  <option value="">Definir depois</option>
                  {operators.map(op => (
                    <option key={op.id} value={op.id}>
                      {op.name} {op.jobTitle ? `(${op.jobTitle})` : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* 5. PACOTES PAGOS DESTE PET */}
            {form.petId && (
              <section className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3" aria-label="Pacotes pagos disponíveis">
                <div className="flex items-center gap-2 text-xs font-bold text-teal-950">
                  <PackageCheck size={16} className="text-teal-700" aria-hidden="true" />
                  <span>Pacotes pagos deste pet</span>
                </div>
                {loadingPackages ? (
                  <p className="mt-1 flex items-center gap-2 text-xs text-teal-800" role="status">
                    <Loader2 size={13} className="animate-spin" /> Consultando saldo e validade…
                  </p>
                ) : packagesError ? (
                  <div className="mt-1 text-xs text-rose-700" role="alert">
                    Não foi possível consultar os pacotes.{' '}
                    <button type="button" className="font-semibold underline" onClick={() => retryPackages(n => n + 1)}>
                      Tentar novamente
                    </button>
                  </div>
                ) : availablePackages.length ? (
                  <div className="mt-2.5 grid gap-2">
                    {availablePackages.map(pkg => (
                      <article key={pkg.id} className="min-w-0 rounded-lg border border-teal-200 bg-white p-2.5 shadow-2xs">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <h3 className="text-xs font-bold text-slate-900">{pkg.planNameSnapshot}</h3>
                          <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.2 text-[10px] font-bold text-emerald-800">
                            Pago
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          Válido até {new Date(pkg.expiresAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                          {pkg.isShared ? ' · Compartilhado entre pets do tutor' : ''}
                        </p>
                        <ul className="mt-1.5 space-y-1">
                          {pkg.items.filter(item => Number(item.availableQuantity) > 0).map(item => (
                            <li key={item.id} className="flex items-center justify-between text-[11px]">
                              <span className="text-slate-700">{item.serviceNameSnapshot || item.service?.name || 'Serviço do pacote'}</span>
                              <span className="font-bold tabular-nums text-teal-800">{item.availableQuantity} de {item.totalQuantity} sessões disponíveis</span>
                            </li>
                          ))}
                        </ul>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-xs text-slate-500">
                    Nenhum pacote pago com saldo disponível para esta data escolhida.
                  </p>
                )}
              </section>
            )}

            {/* 6. LISTA DE SERVIÇOS (Fiel ao Mockup Image 3) */}
            <fieldset className="space-y-2">
              <legend className="block text-xs font-bold text-zinc-700 mb-1 flex items-center gap-1.5">
                <Scissors size={13} className="text-teal-700" />
                <span>Serviços *</span>
              </legend>
              <div className="grid gap-2 sm:grid-cols-2 max-h-52 overflow-y-auto pr-1">
                {[...services].sort((a, b) => Number(coveredServiceIds.has(b.id)) - Number(coveredServiceIds.has(a.id))).map(svc => {
                  const isSelected = form.serviceIds.includes(svc.id);
                  const selectedPetObj = pets.find(p => p.id === form.petId);
                  const eff = getEffectiveServicePrice(svc, selectedPetObj);
                  const isCombo = svc.serviceType === 'COMBO';
                  const eligiblePackages = availablePackages.filter(pkg =>
                    pkg.items?.some(it => it.serviceId === svc.id && it.availableQuantity > 0),
                  );
                  const selectedPkgId = packageSelections[svc.id] || '';

                  return (
                    <div
                      key={svc.id}
                      className={`rounded-xl border p-2.5 transition ${
                        isSelected
                          ? isCombo
                            ? 'border-purple-500 bg-purple-50/70 ring-1 ring-purple-500'
                            : 'border-teal-500 bg-teal-50/70 ring-1 ring-teal-500'
                          : 'border-zinc-200 bg-white hover:border-zinc-300'
                      }`}
                    >
                      <label className="flex items-center gap-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          className="h-4 w-4 rounded accent-[#0d6e5a]"
                          onChange={e => {
                            const checked = e.target.checked;
                            setForm({
                              ...form,
                              serviceIds: checked
                                ? [...form.serviceIds, svc.id]
                                : form.serviceIds.filter(id => id !== svc.id),
                            });
                            if (checked && eligiblePackages.length > 0 && !packageSelections[svc.id]) {
                              setPackageSelections(prev => ({
                                ...prev,
                                [svc.id]: eligiblePackages[0].id,
                              }));
                            } else if (!checked && packageSelections[svc.id]) {
                              setPackageSelections(prev => {
                                const next = { ...prev };
                                delete next[svc.id];
                                return next;
                              });
                            }
                          }}
                        />
                        <div className="flex-1 min-w-0">
                          <span className="text-xs font-bold text-zinc-900 block truncate">
                            {svc.name}
                          </span>
                          <span className="text-[11px] text-zinc-500">
                            {eff.duration} min ·{' '}
                            {isSelected && selectedPkgId ? (
                              <span className="font-bold text-teal-700">Coberto por pacote (R$ 0,00)</span>
                            ) : (
                              <>
                                <strong className="font-bold text-zinc-800">{money(eff.price)}</strong>
                                {eff.variantLabel && (
                                  <span className="ml-1 text-[10px] text-teal-700 font-semibold">({eff.variantLabel})</span>
                                )}
                              </>
                            )}
                          </span>
                        </div>
                      </label>

                      {isSelected && eligiblePackages.length > 0 && (
                        <div className="mt-2 border-t border-teal-200/80 pt-2">
                          <label className="block text-[10px] font-bold uppercase tracking-wider text-teal-800 mb-1">
                            Cobertura de Pacote Disponível
                          </label>
                          <select
                            aria-label={`Cobertura de ${svc.name}`}
                            className="min-h-10 w-full min-w-0 rounded-lg border border-teal-300 bg-white px-2 py-1 text-xs font-semibold text-zinc-800 outline-none"
                            value={selectedPkgId}
                            onChange={e =>
                              setPackageSelections(prev => ({
                                ...prev,
                                [svc.id]: e.target.value,
                              }))
                            }
                          >
                            <option value="">Cobrar avulso ({money(eff.price)})</option>
                            {eligiblePackages.map(pkg => {
                              const item = pkg.items?.find(i => i.serviceId === svc.id);
                              return (
                                <option key={pkg.id} value={pkg.id}>
                                  Abater de: {pkg.planNameSnapshot} ({item?.availableQuantity} de {item?.totalQuantity} livres)
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </fieldset>

            {/* 7. TRANSPORTE DO ANIMAL (TÁXI DOG - Fiel ao Mockup Image 3) */}
            {form.petId && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/30 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-zinc-800">
                    <input
                      type="checkbox"
                      checked={form.transportEnabled}
                      onChange={e => {
                        const enabled = e.target.checked;
                        transportEdited.current = true;
                        setForm(prev => {
                          if (enabled && !prev.customerStreet.trim() && !prev.customerNeighborhood.trim()) {
                            const selectedPetObj = pets.find(p => p.id === prev.petId);
                            const customerAddressFields = extractCustomerTaxiAddress(selectedPetObj?.customer || selectedTutor);
                            if (
                              customerAddressFields.customerStreet ||
                              customerAddressFields.customerNeighborhood ||
                              customerAddressFields.customerReference
                            ) {
                              return {
                                ...prev,
                                transportEnabled: true,
                                ...customerAddressFields,
                              };
                            }
                          }
                          return {
                            ...prev,
                            transportEnabled: enabled,
                          };
                        });
                      }}
                      className="h-4 w-4 rounded accent-[#0d6e5a]"
                    />
                    <span>🚐 Incluir Transporte do Animal (Táxi Dog) neste agendamento</span>
                  </label>
                  {form.transportEnabled && (
                    <span className="rounded-full bg-amber-100 border border-amber-200 px-2.5 py-0.5 text-xs font-bold text-amber-900">
                      {form.transportCoveredByPackage ? 'Incluso no Pacote' : `+ ${money(Number(form.transportFee || 0))}`}
                    </span>
                  )}
                </div>

                {form.transportEnabled && (() => {
                  const selectedPetObj = pets.find(p => p.id === form.petId);
                  const customerHasSavedAddress = Boolean(selectedPetObj?.customer?.address && selectedPetObj.customer.address.trim().length > 0);

                  return (
                    <div className="space-y-3 pt-2.5 border-t border-amber-200/70">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label>
                          <span className="block text-xs font-medium text-zinc-600 mb-1">Modalidade do Transporte *</span>
                          <select
                            value={form.transportMode}
                            onChange={e => { transportEdited.current = true; setForm(prev => ({ ...prev, transportMode: e.target.value as any })); }}
                            className={inputClass}
                          >
                            <option value="both">Buscar e Levar (Ida e Volta)</option>
                            <option value="pickup">Apenas Buscar (Coleta)</option>
                            <option value="dropoff">Apenas Levar (Entrega)</option>
                          </select>
                        </label>

                        <label>
                          <span className="block text-xs font-medium text-zinc-600 mb-1">Valor do Transporte (R$) – Fixo ou por Distância</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={form.transportCoveredByPackage}
                            value={form.transportCoveredByPackage ? '0' : form.transportFee}
                            onChange={e => { transportEdited.current = true; setForm(prev => ({ ...prev, transportFee: e.target.value })); }}
                            className={inputClass}
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <label className="sm:col-span-2">
                          <span className="block text-xs font-medium text-zinc-600 mb-1">Endereço (Rua, Av. e Número) *</span>
                          <input
                            type="text"
                            required={form.transportEnabled}
                            placeholder="Ex: Heitor de Andrada campos, 274"
                            value={form.customerStreet}
                            onChange={e => setForm(prev => ({ ...prev, customerStreet: e.target.value }))}
                            className={inputClass}
                          />
                        </label>
                        <label>
                          <span className="block text-xs font-medium text-zinc-600 mb-1">Bairro *</span>
                          <input
                            type="text"
                            required={form.transportEnabled}
                            placeholder="Ex: Jd prudencia"
                            value={form.customerNeighborhood}
                            onChange={e => setForm(prev => ({ ...prev, customerNeighborhood: e.target.value }))}
                            className={inputClass}
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <label>
                          <span className="block text-xs font-medium text-zinc-600 mb-1">Ponto de Referência / Compl.</span>
                          <input
                            type="text"
                            placeholder="Ex: Próximo ao Campo Orlandão, Ap 12"
                            value={form.customerReference}
                            onChange={e => setForm(prev => ({ ...prev, customerReference: e.target.value }))}
                            className={inputClass}
                          />
                        </label>
                        <label>
                          <span className="block text-xs font-medium text-zinc-600 mb-1">Observação do Transporte</span>
                          <input
                            type="text"
                            placeholder="Ex: Interfone estragado, chamar no portão..."
                            value={form.transportNotes}
                            onChange={e => setForm(prev => ({ ...prev, transportNotes: e.target.value }))}
                            className={inputClass}
                          />
                        </label>
                      </div>

                      {!customerHasSavedAddress && (
                        <div className="pt-2 border-t border-amber-200/60">
                          <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-amber-50/90 border border-amber-300 cursor-pointer text-xs text-amber-950 font-medium hover:bg-amber-100/70 transition">
                            <input
                              type="checkbox"
                              checked={form.saveAddressToCustomer}
                              onChange={e => setForm(prev => ({ ...prev, saveAddressToCustomer: e.target.checked }))}
                              className="mt-0.5 rounded text-teal-800 focus:ring-teal-700"
                            />
                            <div>
                              <span className="font-bold block text-[11px]">
                                Cadastrar este endereço na ficha de {selectedPetObj?.customer?.name || 'cliente'}?
                              </span>
                              <span className="text-[10px] text-amber-800 leading-tight block">
                                Este cliente ainda não possui endereço registrado. Marque para salvar permanentemente no cadastro dele.
                              </span>
                            </div>
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {/* 8. VALOR ADICIONAL A RECEBER (Fiel ao Mockup Image 3) */}
            {form.petId && (
              <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 p-3 shadow-2xs flex items-center justify-between" aria-live="polite">
                <div className="flex items-center gap-2">
                  <Coins size={16} className="text-[#0d6e5a] shrink-0" />
                  <span className="font-bold text-xs text-zinc-800">Valor adicional a receber:</span>
                </div>
                <strong className="text-base font-black tabular-nums text-teal-900">
                  {money(
                    form.serviceIds.reduce((sum, serviceId) => {
                      if (packageSelections[serviceId]) return sum;
                      const service = services.find(s => s.id === serviceId);
                      return sum + (service ? getEffectiveServicePrice(service, pets.find(p => p.id === form.petId)).price : 0);
                    }, 0) + (form.transportEnabled && !form.transportCoveredByPackage ? Math.max(0, Number(form.transportFee || 0)) : 0)
                  )}
                </strong>
              </div>
            )}

            {/* 9. OBSERVAÇÕES */}
            <label className="block">
              <span className="block text-xs font-bold text-zinc-700 mb-1 flex items-center gap-1.5">
                <MessageSquare size={13} className="text-teal-700" />
                <span>Observações</span>
              </span>
              <textarea
                className={inputClass}
                rows={2}
                placeholder="Ex: Alergia a lâmina, pelo embolado, pet agitado..."
                value={form.notes}
                onChange={e => setForm({ ...form, notes: e.target.value })}
              />
            </label>

            {/* 10. BOTÃO DE CONFIRMAR AGENDAMENTO */}
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">
              <input type="checkbox" checked={chargeNow} onChange={event => setChargeNow(event.target.checked)} className="h-5 w-5 accent-[#0d6e5a]" />
              Cobrar agora após criar o agendamento
            </label>
            <button
              disabled={saving || loadingPackages || packagesError || !form.petId || !form.startsAt || form.serviceIds.length === 0}
              className="w-full rounded-xl bg-[#0d6e5a] hover:bg-[#0a5747] text-white font-bold py-3.5 text-sm shadow-xs transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CalendarDays size={16} />
              <span>{saving ? 'Agendando…' : 'Confirmar agendamento'}</span>
            </button>
            </>}
          </form>
        </Modal>
      )}

      {/* MODAL DE CANCELAMENTO FÁCIL */}
      {appointmentToCancel && (
        <CancelAppointmentModal
          appointment={appointmentToCancel}
          onClose={() => setAppointmentToCancel(null)}
          onSuccess={updated => {
            setItems(curr => curr.map(row => (row.id === updated.id ? updated : row)));
            if (selectedAppointment?.id === updated.id) {
              setSelectedAppointment(updated);
            }
            loadAppointments(false);
          }}
        />
      )}

      {/* MODAL DE REAGENDAMENTO FÁCIL */}
      {appointmentToReschedule && (
        <RescheduleAppointmentModal
          appointment={appointmentToReschedule}
          operators={operators}
          onClose={() => setAppointmentToReschedule(null)}
          onSuccess={updated => {
            const visibleUpdate = keepPaymentStatus(updated, selectedAppointment?.id === updated.id ? selectedAppointment : updated);
            setItems(curr => curr.map(row => (row.id === visibleUpdate.id ? visibleUpdate : row)));
            if (selectedAppointment?.id === visibleUpdate.id) {
              setSelectedAppointment(visibleUpdate);
            }
            loadAppointments(false);
          }}
        />
      )}
      <ExchangePackageServiceModal
        target={exchangeTarget}
        services={services}
        operators={operators}
        onClose={() => setExchangeTarget(null)}
        onSuccess={({ appointment, differenceAmount, chargeMode, payNow }) => {
          setExchangeTarget(null);
          if (appointment) {
            const updated = keepPaymentStatus(appointment, selectedAppointment || appointment);
            setItems(curr => curr.map(row => (row.id === updated.id ? updated : row)));
            setSelectedAppointment(curr => (curr?.id === updated.id ? updated : curr));
            if (payNow || (chargeMode === 'charge_now' && differenceAmount > 0)) {
              void handleChargeAppointment(updated, false, true);
            }
          }
          void loadAppointments(false);
        }}
      />
      <SwapStandaloneServiceModal
        target={swapStandaloneTarget}
        services={services}
        operators={operators}
        onClose={() => setSwapStandaloneTarget(null)}
        onSuccess={({ appointment, payNow }) => {
          setSwapStandaloneTarget(null);
          if (appointment) {
            const hadPostPaymentExtras = Boolean(
              selectedAppointment?.isPaid || appointmentPayment,
            );
            const updated = keepPaymentStatus(appointment, selectedAppointment || appointment);
            setItems(curr => curr.map(row => (row.id === updated.id ? updated : row)));
            setSelectedAppointment(curr => (curr?.id === updated.id ? updated : curr));
            if (payNow) {
              void handleChargeAppointment(updated, false, hadPostPaymentExtras);
            }
          }
          void loadAppointments(false);
        }}
      />
      <EditAppointmentServicePriceModal
        target={editPriceTarget}
        onClose={() => setEditPriceTarget(null)}
        onSuccess={(updatedAppointment, meta) => {
          setEditPriceTarget(null);
          if (updatedAppointment) {
            const visibleUpdate = keepPaymentStatus(updatedAppointment, selectedAppointment || updatedAppointment);
            setItems(curr => curr.map(row => (row.id === visibleUpdate.id ? visibleUpdate : row)));
            setSelectedAppointment(curr => (curr?.id === visibleUpdate.id ? visibleUpdate : curr));
          }
          if (meta.isBundledIntoPackage) {
            setLinkedPackageRefreshSeq(seq => seq + 1);
          }
          void loadAppointments(false);
        }}
      />
      <PendingReceivablesModal
        open={openPendingReceivables}
        isRestrictedStaff={isRestrictedStaff}
        chargingId={chargingId}
        onClose={() => setOpenPendingReceivables(false)}
        onOpenAppointment={apt => setSelectedAppointment(apt)}
        onChargeAppointment={async (apt, prepay, addonOnly) => {
          await handleChargeAppointment(apt, prepay, addonOnly);
        }}
      />
      <PortalBookingConfigModal
        open={openPortalConfig}
        onClose={() => setOpenPortalConfig(false)}
      />
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  BedDouble,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Clock3,
  HeartPulse,
  LayoutDashboard,
  MessageCircle,
  Phone,
  Plus,
  Receipt,
  RefreshCw,
  ScanLine,
  Stethoscope,
  Ticket,
  UserCheck,
  UserPlus,
  UsersRound,
  Video,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {
  ErrorNotice,
  LoadingNotice,
  StageBadge,
  VitalSignsBadge,
} from '@/components/healthcare/healthcareUi';
import { AddToQueueModal } from '@/components/healthcare/AddToQueueModal';
import { PatientRegistrationModal } from '@/components/healthcare/PatientRegistrationModal';
import { TriageVitalsModal } from '@/components/healthcare/TriageVitalsModal';
import { isPathAllowedForRole, usePermissions } from '@/hooks/usePermissions';
import { useHealthcareBranchSelection } from '@/hooks/useHealthcareBranchSelection';
import { HealthcareBranchSelect } from '@/components/healthcare/HealthcareBranchSelect';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import {
  advanceVisitStage,
  checkInAppointment,
  countVisitsByStage,
  createHealthcareAppointment,
  getHealthcareAnalyticsStats,
  listActiveVisits,
  listHealthcareAppointments,
  listPatients,
  nextVisitStage,
  rescheduleHealthcareAppointment,
  updateHealthcareAppointmentStatus,
  type PatientVisit,
  type QueueCounters,
} from '@/services/healthcareService';
import type { HealthcareAppointment } from '@/types/healthcare';
import { listClinicDoctors } from '@/services/doctorFeeService';
import { getWardsAndBeds } from '@/services/inpatientService';
import { getBatchExpiryStatus, listMedicationBatches } from '@/services/pharmacyService';
import { listInsuranceClaims } from '@/services/insuranceService';
import { formatCurrency } from '@/lib/formatters';
import { smsShareLink, whatsappShareLink } from '@/lib/phone';
import { formatDateValue, hasVitals, patientDisplayName } from '@/lib/healthcare/format';

const COUNTER_STAGES: Array<keyof QueueCounters> = [
  'registered',
  'triaged',
  'with_doctor',
  'in_lab',
  'at_pharmacy',
  'in_billing',
];

const COUNTER_STYLES: Record<string, string> = {
  registered: 'border-slate-200 bg-slate-50 text-slate-700',
  triaged: 'border-sky-200 bg-sky-50 text-sky-700',
  with_doctor: 'border-violet-200 bg-violet-50 text-violet-700',
  in_lab: 'border-amber-200 bg-amber-50 text-amber-800',
  at_pharmacy: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  in_billing: 'border-rose-200 bg-rose-50 text-rose-700',
};

/**
 * Clinic hub: live queue board across every station, with the quick actions a
 * receptionist, nurse or doctor needs at the start of a shift.
 */
export function HealthcareWorkspacePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currentBusiness = useAppStore((state) => state.currentBusiness);
  const business = currentBusiness?.business ?? null;
  const businessId = business?.id ?? null;
  const { canWrite, clinicalRole } = usePermissions();
  const canOpenDashboard = isPathAllowedForRole(currentBusiness?.role ?? null, '/dashboard', clinicalRole);
  const branchSelection = useHealthcareBranchSelection(businessId);

  const [showRegistration, setShowRegistration] = useState(false);
  const [showAddToQueue, setShowAddToQueue] = useState(false);
  const [triageVisit, setTriageVisit] = useState<PatientVisit | null>(null);
  const [selectedVisitId, setSelectedVisitId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [advancingId, setAdvancingId] = useState<string | null>(null);
  const [advanceError, setAdvanceError] = useState<string | null>(null);
  const [hubTab, setHubTab] = useState<'queue' | 'appointments' | 'analytics'>('queue');

  // Appointments & Doctor Calendar state
  const [apptDate, setApptDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [apptDoctorFilter, setApptDoctorFilter] = useState('');
  const [newApptPatientId, setNewApptPatientId] = useState('');
  const [newApptDoctorId, setNewApptDoctorId] = useState('');
  const [newApptTime, setNewApptTime] = useState('09:00');
  const [newApptType, setNewApptType] = useState<'in_person' | 'follow_up' | 'telemedicine'>('in_person');
  const [newApptReason, setNewApptReason] = useState('');
  const [newApptChannel, setNewApptChannel] = useState<'none' | 'sms' | 'whatsapp'>('whatsapp');
  const [savingAppt, setSavingAppt] = useState(false);
  const [rescheduleTarget, setRescheduleTarget] = useState<HealthcareAppointment | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  const [rescheduleDoctorId, setRescheduleDoctorId] = useState('');
  const [savingReschedule, setSavingReschedule] = useState(false);
  const currency = business?.base_currency ?? 'MWK';

  const queueQuery = useQuery({
    queryKey: ['healthcare', 'queue', businessId],
    queryFn: () => listActiveVisits(businessId as string),
    enabled: Boolean(businessId),
    staleTime: 15_000,
    refetchInterval: 20_000,
  });

  const doctorsQuery = useQuery({
    queryKey: ['healthcare', 'doctors', businessId],
    queryFn: () => listClinicDoctors(businessId as string),
    enabled: Boolean(businessId) && hubTab === 'appointments',
    staleTime: 60_000,
  });

  const patientsQuery = useQuery({
    queryKey: ['healthcare', 'patients', businessId],
    queryFn: () => listPatients(businessId as string),
    enabled: Boolean(businessId) && hubTab === 'appointments',
    staleTime: 30_000,
  });

  const appointmentsQuery = useQuery({
    queryKey: ['healthcare', 'appointments', businessId, apptDate, apptDoctorFilter],
    queryFn: () =>
      listHealthcareAppointments(businessId as string, {
        date: apptDate || undefined,
        doctorId: apptDoctorFilter || undefined,
      }),
    enabled: Boolean(businessId) && hubTab === 'appointments',
    staleTime: 10_000,
  });

  const analyticsWardsQuery = useQuery({
    queryKey: ['healthcare', 'inpatient', 'wards', businessId],
    queryFn: () => getWardsAndBeds(businessId as string),
    enabled: Boolean(businessId) && hubTab === 'analytics',
    staleTime: 30_000,
  });

  const analyticsBatchesQuery = useQuery({
    queryKey: ['healthcare', 'pharmacy', 'batches', businessId, 'all'],
    queryFn: () => listMedicationBatches(businessId as string),
    enabled: Boolean(businessId) && hubTab === 'analytics',
    staleTime: 30_000,
  });

  const analyticsClaimsQuery = useQuery({
    queryKey: ['healthcare', 'insurance', 'claims', businessId],
    queryFn: () => listInsuranceClaims(businessId as string),
    enabled: Boolean(businessId) && hubTab === 'analytics',
    staleTime: 30_000,
  });

  const analyticsConsultsQuery = useQuery({
    queryKey: ['healthcare', 'analytics', 'diagnoses', businessId],
    queryFn: () => getHealthcareAnalyticsStats(businessId as string),
    enabled: Boolean(businessId) && hubTab === 'analytics',
    staleTime: 30_000,
  });

  const visits = useMemo(() => queueQuery.data ?? [], [queueQuery.data]);
  const counters = useMemo(() => countVisitsByStage(visits), [visits]);
  const selectedVisit = visits.find((visit) => visit.id === selectedVisitId) ?? null;

  const analyticsSummary = useMemo(() => {
    const allBeds = (analyticsWardsQuery.data ?? []).flatMap((w) => w.beds ?? []);
    const occupiedBeds = allBeds.filter((b) => b.status === 'occupied').length;
    const occupancyPct = allBeds.length > 0 ? Math.round((occupiedBeds / allBeds.length) * 100) : 0;

    const batches = analyticsBatchesQuery.data ?? [];
    const expiringStockValue = batches
      .filter((b) => getBatchExpiryStatus(b) === 'near_expiry' && b.quantity_on_hand > 0)
      .reduce((sum, b) => sum + b.quantity_on_hand * (b.unit_cost || 0), 0);
    const totalStockValue = batches
      .filter((b) => getBatchExpiryStatus(b) !== 'expired' && b.quantity_on_hand > 0)
      .reduce((sum, b) => sum + b.quantity_on_hand * (b.unit_cost || 0), 0);

    const claims = analyticsClaimsQuery.data ?? [];
    const claimsByPayer = new Map<
      string,
      { name: string; total: number; rejected: number; claimed: number; disallowed: number }
    >();
    for (const c of claims) {
      const name = c.provider?.name ?? 'Unknown Payer';
      const entry = claimsByPayer.get(name) ?? {
        name,
        total: 0,
        rejected: 0,
        claimed: 0,
        disallowed: 0,
      };
      entry.total += 1;
      if (c.status === 'rejected') entry.rejected += 1;
      entry.claimed += c.insurer_claim_amount || 0;
      entry.disallowed += c.disallowance_amount || 0;
      claimsByPayer.set(name, entry);
    }

    const diagCounts = new Map<string, number>();
    for (const c of analyticsConsultsQuery.data?.consults ?? []) {
      const label = [c.icd10_code, c.diagnosis].filter(Boolean).join(' · ').trim();
      if (!label) continue;
      diagCounts.set(label, (diagCounts.get(label) ?? 0) + 1);
    }
    const topDiagnoses = [...diagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);

    const triageWaits: number[] = [];
    const totalTurnarounds: number[] = [];
    for (const v of analyticsConsultsQuery.data?.recentVisits ?? []) {
      if (v.created_at && v.triaged_at) {
        const mins = (new Date(v.triaged_at).getTime() - new Date(v.created_at).getTime()) / 60_000;
        if (mins >= 0 && mins < 1440) triageWaits.push(mins);
      }
      if (v.created_at && v.completed_at) {
        const mins = (new Date(v.completed_at).getTime() - new Date(v.created_at).getTime()) / 60_000;
        if (mins >= 0 && mins < 10_080) totalTurnarounds.push(mins);
      }
    }
    const avgTriageWaitMins =
      triageWaits.length > 0
        ? Math.round(triageWaits.reduce((a, b) => a + b, 0) / triageWaits.length)
        : 0;
    const avgVisitMins =
      totalTurnarounds.length > 0
        ? Math.round(totalTurnarounds.reduce((a, b) => a + b, 0) / totalTurnarounds.length)
        : 0;

    return {
      totalBeds: allBeds.length,
      occupiedBeds,
      occupancyPct,
      expiringStockValue,
      totalStockValue,
      payerRates: [...claimsByPayer.values()],
      topDiagnoses,
      avgTriageWaitMins,
      avgVisitMins,
    };
  }, [
    analyticsBatchesQuery.data,
    analyticsClaimsQuery.data,
    analyticsConsultsQuery.data,
    analyticsWardsQuery.data,
  ]);

  // Realtime queue: another station moving a patient must show up here without
  // a manual refresh. The 20s poll stays as a fallback for a dropped socket.
  useEffect(() => {
    if (!businessId) return;
    const channel = supabase
      .channel(`healthcare-visits-${businessId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'patient_visits',
          filter: `business_id=eq.${businessId}`,
        },
        () => {
          void queryClient.invalidateQueries({
            queryKey: ['healthcare', 'queue', businessId],
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [businessId, queryClient]);

  const invalidateClinic = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['healthcare', 'queue', businessId] }),
      queryClient.invalidateQueries({ queryKey: ['healthcare', 'visit'] }),
    ]);
  };

  const openConsultation = (visitId?: string | null) => {
    navigate(visitId ? `/healthcare/consultation?visitId=${visitId}` : '/healthcare/consultation');
  };

  const openBilling = (visitId?: string | null) => {
    navigate(visitId ? `/healthcare/billing?visitId=${visitId}` : '/healthcare/billing');
  };

  const advance = async (visit: PatientVisit) => {
    if (!visit.id) return;
    const nextStage = nextVisitStage(visit.stage);
    if (!nextStage) return;
    setAdvanceError(null);
    setAdvancingId(visit.id);
    try {
      await advanceVisitStage(visit.id, nextStage);
      await invalidateClinic();
      setStatusMessage(t('healthcare.workspace.stageUpdated', {
        patient: patientDisplayName(visit.patient),
        stage: t(`healthcare.queueStage.${nextStage}`),
      }));
    } catch (error) {
      setAdvanceError(
        error instanceof Error ? error.message : t('healthcare.workspace.advanceError'),
      );
    } finally {
      setAdvancingId(null);
    }
  };

  const handleCreateAppointment = async () => {
    if (!businessId || !newApptPatientId || !apptDate || !newApptTime) return;
    setSavingAppt(true);
    setAdvanceError(null);
    try {
      await createHealthcareAppointment({
        businessId,
        patientId: newApptPatientId,
        doctorId: newApptDoctorId || null,
        appointmentDate: apptDate,
        startTime: newApptTime,
        visitType: newApptType,
        reason: newApptReason || null,
        reminderChannel: newApptChannel,
      });
      setNewApptReason('');
      setStatusMessage(t('healthcare.appointments.created'));
      await queryClient.invalidateQueries({ queryKey: ['healthcare', 'appointments', businessId] });
    } catch (err) {
      setAdvanceError(err instanceof Error ? err.message : t('healthcare.appointments.createError'));
    } finally {
      setSavingAppt(false);
    }
  };

  const openRescheduleDialog = (appt: HealthcareAppointment) => {
    setRescheduleTarget(appt);
    setRescheduleDate(appt.appointment_date);
    setRescheduleTime(appt.start_time.slice(0, 5));
    setRescheduleDoctorId(appt.doctor_id ?? '');
  };

  const handleRescheduleAppointment = async () => {
    if (!businessId || !rescheduleTarget || !rescheduleDate || !rescheduleTime) return;
    setSavingReschedule(true);
    setAdvanceError(null);
    try {
      await rescheduleHealthcareAppointment({
        businessId,
        appointmentId: rescheduleTarget.id,
        appointmentDate: rescheduleDate,
        startTime: rescheduleTime,
        doctorId: rescheduleDoctorId || null,
      });
      setRescheduleTarget(null);
      setStatusMessage(t('healthcare.appointments.rescheduled'));
      await queryClient.invalidateQueries({ queryKey: ['healthcare', 'appointments', businessId] });
    } catch (err) {
      setAdvanceError(
        err instanceof Error ? err.message : t('healthcare.appointments.rescheduleError'),
      );
    } finally {
      setSavingReschedule(false);
    }
  };

  const handleCancelAppointment = async (appointmentId: string) => {
    if (!businessId) return;
    setAdvanceError(null);
    try {
      await updateHealthcareAppointmentStatus(businessId, appointmentId, 'cancelled');
      setStatusMessage(t('healthcare.appointments.cancelled'));
      await queryClient.invalidateQueries({ queryKey: ['healthcare', 'appointments', businessId] });
    } catch (err) {
      setAdvanceError(
        err instanceof Error ? err.message : t('healthcare.appointments.cancelError'),
      );
    }
  };

  if (!businessId) {
    return (
      <div className="ledgr-specialised-workspace healthcare-workspace mx-auto max-w-[1200px] px-4 py-6">
        <ErrorNotice message={t('healthcare.workspace.noBusiness')} />
      </div>
    );
  }

  return (
    <div className="ledgr-specialised-workspace healthcare-workspace mx-auto max-w-[1200px] px-4 py-6">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
            <Stethoscope className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-xl font-semibold text-gray-900">{t('healthcare.title')}</h1>
            <p className="text-sm text-gray-500">
              {business?.name} · {t('healthcare.subtitle')}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canOpenDashboard && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate('/dashboard')}
            >
              <LayoutDashboard className="h-3.5 w-3.5" aria-hidden />
              {t('healthcare.dashboard.openPlatformDashboard', 'Platform Dashboard')}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void queueQuery.refetch()}
            disabled={queueQuery.isFetching}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${queueQuery.isFetching ? 'animate-spin' : ''}`} aria-hidden />
            {t('healthcare.workspace.refresh')}
          </Button>
          {canWrite && (
            <Button size="sm" onClick={() => setShowRegistration(true)}>
              <UserPlus className="h-3.5 w-3.5" aria-hidden />
              {t('healthcare.patients.registerNew')}
            </Button>
          )}
        </div>
      </header>

      <section aria-label={t('healthcare.workspace.countersAria')} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {COUNTER_STAGES.map((stage) => (
          <div key={stage} className={`rounded-xl border px-3 py-2.5 ${COUNTER_STYLES[stage]}`}>
            <p className="text-[11px] font-semibold uppercase tracking-wide opacity-80">
              {t(`healthcare.queueStage.${stage}`)}
            </p>
            <p className="mt-0.5 text-2xl font-semibold">{counters[stage]}</p>
          </div>
        ))}
      </section>

      <div role="tablist" className="mt-5 flex flex-wrap gap-1.5 border-b border-gray-200 pb-2">
        {(
          [
            { key: 'queue', icon: Stethoscope, labelKey: 'healthcare.workspace.tabs.queue' },
            { key: 'appointments', icon: CalendarDays, labelKey: 'healthcare.workspace.tabs.appointments' },
            { key: 'analytics', icon: BarChart3, labelKey: 'healthcare.workspace.tabs.analytics' },
          ] as const
        ).map(({ key, icon: Icon, labelKey }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={hubTab === key}
            onClick={() => setHubTab(key)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
              hubTab === key
                ? 'bg-brand-600 text-white shadow-sm'
                : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            {t(labelKey)}
          </button>
        ))}
      </div>

      {hubTab === 'appointments' && (
        <div className="mt-5 space-y-4">
          {advanceError && <ErrorNotice message={advanceError} />}
          {branchSelection.error && <ErrorNotice message={branchSelection.error instanceof Error ? branchSelection.error.message : t('healthcare.branch.loadError', 'Could not load branches.')} />}
          <HealthcareBranchSelect branches={branchSelection.branches} value={branchSelection.branchId} required={branchSelection.requiresSelection} disabled={branchSelection.isLoading || branchSelection.locked} onChange={branchSelection.setBranchId} />
          <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
              <CalendarDays className="h-4 w-4 text-brand-600" aria-hidden />
              {t('healthcare.appointments.scheduleTitle')}
            </h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <label className="text-xs font-semibold text-gray-600 lg:col-span-2">
                {t('healthcare.appointments.patient')}
                <select
                  value={newApptPatientId}
                  onChange={(e) => setNewApptPatientId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                >
                  <option value="">{t('healthcare.appointments.selectPatient')}</option>
                  {(patientsQuery.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.first_name} {p.last_name} ({p.mrn})
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-semibold text-gray-600">
                {t('healthcare.appointments.doctor')}
                <select
                  value={newApptDoctorId}
                  onChange={(e) => setNewApptDoctorId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                >
                  <option value="">{t('healthcare.appointments.anyDoctor')}</option>
                  {(doctorsQuery.data ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-semibold text-gray-600">
                {t('healthcare.appointments.date')}
                <input
                  type="date"
                  value={apptDate}
                  onChange={(e) => setApptDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                />
              </label>
              <label className="text-xs font-semibold text-gray-600">
                {t('healthcare.appointments.time')}
                <input
                  type="time"
                  value={newApptTime}
                  onChange={(e) => setNewApptTime(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                />
              </label>
              <label className="text-xs font-semibold text-gray-600">
                {t('healthcare.appointments.visitType')}
                <select
                  value={newApptType}
                  onChange={(e) =>
                    setNewApptType(e.target.value as 'in_person' | 'follow_up' | 'telemedicine')
                  }
                  className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                >
                  <option value="in_person">{t('healthcare.visitType.in_person')}</option>
                  <option value="follow_up">{t('healthcare.visitType.follow_up')}</option>
                  <option value="telemedicine">{t('healthcare.visitType.telemedicine')}</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-gray-600 lg:col-span-3">
                {t('healthcare.appointments.reason')}
                <input
                  value={newApptReason}
                  onChange={(e) => setNewApptReason(e.target.value)}
                  placeholder={t('healthcare.appointments.reasonPlaceholder')}
                  className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                />
              </label>
              <label className="text-xs font-semibold text-gray-600">
                {t('healthcare.appointments.reminderChannel')}
                <select
                  value={newApptChannel}
                  onChange={(e) =>
                    setNewApptChannel(e.target.value as 'none' | 'sms' | 'whatsapp')
                  }
                  className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                >
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                  <option value="none">{t('healthcare.appointments.noReminder')}</option>
                </select>
              </label>
              <div className="flex items-end lg:col-span-2">
                <Button
                  type="button"
                  onClick={() => void handleCreateAppointment()}
                  isLoading={savingAppt}
                  disabled={!canWrite || !newApptPatientId}
                  className="w-full"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  {t('healthcare.appointments.bookButton')}
                </Button>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-gray-900">
                {t('healthcare.appointments.calendarTitle', { date: apptDate })}
              </h3>
              <select
                value={apptDoctorFilter}
                onChange={(e) => setApptDoctorFilter(e.target.value)}
                className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="">{t('healthcare.appointments.allDoctors')}</option>
                {(doctorsQuery.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            {appointmentsQuery.isLoading && <LoadingNotice label={t('healthcare.workspace.loading')} />}
            {appointmentsQuery.isSuccess && (appointmentsQuery.data ?? []).length === 0 && (
              <p className="py-8 text-center text-xs text-gray-500">
                {t('healthcare.appointments.empty')}
              </p>
            )}
            <ul className="divide-y divide-gray-100">
              {(appointmentsQuery.data ?? []).map((appt) => {
                const phone = appt.patient?.phone ?? '';
                const reminderText = `Reminder: you have an upcoming appointment at ${business?.name ?? 'our clinic'}. Please reply or call the clinic desk if you need to confirm or reschedule.`;
                return (
                  <li key={appt.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                    <div>
                      <p className="font-semibold text-gray-900">
                        <span className="mr-2 font-mono text-brand-700">{appt.start_time.slice(0, 5)}</span>
                        {appt.patient ? `${appt.patient.first_name} ${appt.patient.last_name}` : '—'}
                        <span className="ml-2 font-mono text-xs text-gray-400">{appt.patient?.mrn}</span>
                      </p>
                      <p className="text-xs text-gray-500">
                        {t(`healthcare.visitType.${appt.visit_type}`)}
                        {appt.reason ? ` · ${appt.reason}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-semibold uppercase text-gray-700">
                        {appt.status}
                      </span>
                      {phone && (appt.status === 'scheduled' || appt.status === 'confirmed') && (
                        <>
                          <a
                            href={whatsappShareLink(phone, reminderText) ?? '#'}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() =>
                              void updateHealthcareAppointmentStatus(businessId, appt.id, 'confirmed', {
                                reminderSentAt: new Date().toISOString(),
                              }).then(() => invalidateClinic())
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                          >
                            <MessageCircle className="h-3 w-3" aria-hidden />
                            WhatsApp
                          </a>
                          <a
                            href={smsShareLink(phone, reminderText) ?? '#'}
                            onClick={() =>
                              void updateHealthcareAppointmentStatus(businessId, appt.id, 'confirmed', {
                                reminderSentAt: new Date().toISOString(),
                              }).then(() => invalidateClinic())
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100"
                          >
                            <Phone className="h-3 w-3" aria-hidden />
                            SMS
                          </a>
                        </>
                      )}
                      {(appt.status === 'scheduled' || appt.status === 'confirmed') && canWrite && (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void (async () => {
                              setAdvanceError(null);
                              if (!appt.branch_id && branchSelection.requiresSelection && !branchSelection.branchId) {
                                setAdvanceError(t('healthcare.branch.required', 'Select a healthcare branch before continuing.'));
                                return;
                              }
                              try {
                                await checkInAppointment(appt, branchSelection.branchId);
                                setStatusMessage(t('healthcare.appointments.checkedInSuccess'));
                                await Promise.all([
                                  invalidateClinic(),
                                  queryClient.invalidateQueries({ queryKey: ['healthcare', 'appointments', businessId] }),
                                ]);
                              } catch (error) {
                                setAdvanceError(error instanceof Error ? error.message : t('healthcare.appointments.checkInError', 'Could not check in appointment.'));
                              }
                            })()}
                          >
                            <UserCheck className="h-3.5 w-3.5" aria-hidden />
                            {t('healthcare.appointments.checkIn')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openRescheduleDialog(appt)}
                          >
                            <Clock3 className="h-3.5 w-3.5 text-brand-600" aria-hidden />
                            {t('healthcare.appointments.reschedule')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void updateHealthcareAppointmentStatus(businessId, appt.id, 'no_show').then(() =>
                                queryClient.invalidateQueries({
                                  queryKey: ['healthcare', 'appointments', businessId],
                                }),
                              )
                            }
                          >
                            <XCircle className="h-3.5 w-3.5 text-amber-600" aria-hidden />
                            {t('healthcare.appointments.noShow')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void handleCancelAppointment(appt.id)}
                          >
                            <XCircle className="h-3.5 w-3.5 text-rose-600" aria-hidden />
                            {t('healthcare.appointments.cancel')}
                          </Button>
                        </>
                      )}
                      {appt.status === 'checked_in' && (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden />
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {rescheduleTarget && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label={t('healthcare.appointments.rescheduleTitle')}
                className="mt-4 rounded-xl border border-brand-200 bg-brand-50/40 p-4"
              >
                <h4 className="text-sm font-semibold text-gray-900">
                  {t('healthcare.appointments.rescheduleTitle')}
                </h4>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <label className="text-xs font-semibold text-gray-600">
                    {t('healthcare.appointments.date')}
                    <input
                      type="date"
                      value={rescheduleDate}
                      onChange={(e) => setRescheduleDate(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="text-xs font-semibold text-gray-600">
                    {t('healthcare.appointments.time')}
                    <input
                      type="time"
                      value={rescheduleTime}
                      onChange={(e) => setRescheduleTime(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                    />
                  </label>
                  <label className="text-xs font-semibold text-gray-600">
                    {t('healthcare.appointments.doctor')}
                    <select
                      value={rescheduleDoctorId}
                      onChange={(e) => setRescheduleDoctorId(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                    >
                      <option value="">{t('healthcare.appointments.anyDoctor')}</option>
                      {(doctorsQuery.data ?? []).map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setRescheduleTarget(null)}
                  >
                    {t('healthcare.common.cancel')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    isLoading={savingReschedule}
                    onClick={() => void handleRescheduleAppointment()}
                  >
                    {t('healthcare.appointments.saveReschedule')}
                  </Button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {hubTab === 'analytics' && (
        <div className="mt-5 space-y-4">
          {(analyticsWardsQuery.isError || analyticsBatchesQuery.isError || analyticsClaimsQuery.isError || analyticsConsultsQuery.isError) ? (
            <ErrorNotice message={t('healthcare.analytics.loadError', 'Unable to load analytics. Please retry.')} />
          ) : <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                {t('healthcare.analytics.bedOccupancy')}
              </p>
              <p className="mt-1 text-2xl font-bold text-gray-900">
                {analyticsSummary.occupancyPct}%
              </p>
              <p className="mt-0.5 text-xs text-gray-500">
                {analyticsSummary.occupiedBeds} / {analyticsSummary.totalBeds}{' '}
                {t('healthcare.analytics.bedsOccupied')}
              </p>
            </div>
            <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                {t('healthcare.analytics.avgWaitTime')}
              </p>
              <p className="mt-1 text-2xl font-bold text-gray-900">
                {analyticsSummary.avgTriageWaitMins} min
              </p>
              <p className="mt-0.5 text-xs text-gray-500">
                {t('healthcare.analytics.avgTurnaround', { mins: analyticsSummary.avgVisitMins })}
              </p>
            </div>
            <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                {t('healthcare.analytics.expiringStockValue')}
              </p>
              <p className="mt-1 text-2xl font-bold text-amber-700">
                {formatCurrency(analyticsSummary.expiringStockValue, currency)}
              </p>
              <p className="mt-0.5 text-xs text-gray-500">
                {t('healthcare.analytics.totalPharmacyStock', {
                  amount: formatCurrency(analyticsSummary.totalStockValue, currency),
                })}
              </p>
            </div>
            <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                {t('healthcare.analytics.activeQueue')}
              </p>
              <p className="mt-1 text-2xl font-bold text-brand-700">{visits.length}</p>
              <p className="mt-0.5 text-xs text-gray-500">
                {t('healthcare.analytics.activeQueueHint')}
              </p>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-semibold text-gray-900">
                {t('healthcare.analytics.topDiagnoses')}
              </h3>
              {analyticsSummary.topDiagnoses.length === 0 ? (
                <p className="mt-3 text-xs text-gray-400">{t('healthcare.analytics.noData')}</p>
              ) : (
                <ul className="mt-3 divide-y divide-gray-100 text-xs">
                  {analyticsSummary.topDiagnoses.map(([label, count]) => (
                    <li key={label} className="flex items-center justify-between py-2">
                      <span className="font-medium text-gray-800">{label}</span>
                      <span className="rounded-full bg-brand-50 px-2.5 py-0.5 font-semibold text-brand-700">
                        {count}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
              <h3 className="text-sm font-semibold text-gray-900">
                {t('healthcare.analytics.hmoRejectionRates')}
              </h3>
              {analyticsSummary.payerRates.length === 0 ? (
                <p className="mt-3 text-xs text-gray-400">{t('healthcare.analytics.noData')}</p>
              ) : (
                <table className="mt-3 min-w-full divide-y divide-gray-100 text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase text-gray-400">
                      <th className="py-1.5">{t('healthcare.insurance.payer')}</th>
                      <th className="py-1.5 text-right">{t('healthcare.analytics.claims')}</th>
                      <th className="py-1.5 text-right">{t('healthcare.analytics.rejectionRate')}</th>
                      <th className="py-1.5 text-right">{t('healthcare.analytics.disallowed')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {analyticsSummary.payerRates.map((p) => {
                      const rejPct = p.total > 0 ? Math.round((p.rejected / p.total) * 100) : 0;
                      return (
                        <tr key={p.name}>
                          <td className="py-2 font-medium text-gray-800">{p.name}</td>
                          <td className="py-2 text-right">{p.total}</td>
                          <td className="py-2 text-right font-semibold text-rose-700">{rejPct}%</td>
                          <td className="py-2 text-right">
                            {formatCurrency(p.disallowed, currency)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          </div>
          </>}
        </div>
      )}

      {hubTab === 'queue' && (
        <>

      <section className="mt-5 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">{t('healthcare.workspace.quickActions')}</h2>
            <p className="text-xs text-gray-500">{t('healthcare.workspace.quickActionsHint')}</p>
          </div>
          {!canWrite && (
            <span className="rounded-full bg-gray-100 px-2.5 py-1 text-[11px] font-medium text-gray-500">
              {t('healthcare.workspace.readOnly')}
            </span>
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => setShowRegistration(true)} disabled={!canWrite}>
            <UserPlus className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.workspace.registerPatient')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setShowAddToQueue(true)}
            disabled={!canWrite}
            title={t('healthcare.addToQueue.subtitle')}
          >
            <Ticket className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.workspace.addToQueue')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!canWrite || !selectedVisit}
            onClick={() => selectedVisit && setTriageVisit(selectedVisit)}
          >
            <Activity className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.workspace.recordVitals')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => openConsultation(selectedVisit?.id)}>
            <ClipboardList className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.workspace.newConsultation')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => navigate('/healthcare/triage')}>
            <HeartPulse className="h-3.5 w-3.5" aria-hidden />
            {t('nav.nurseTriage')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => navigate('/healthcare/radiology')}>
            <ScanLine className="h-3.5 w-3.5" aria-hidden />
            {t('nav.radiologyStation')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => navigate('/healthcare/telemedicine')}>
            <Video className="h-3.5 w-3.5" aria-hidden />
            {t('nav.telemedicine')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => openBilling(selectedVisit?.id)}>
            <Receipt className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.workspace.viewBilling')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => navigate('/healthcare/wards')}>
            <BedDouble className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.wards.title')}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => navigate('/healthcare/admissions')}>
            <UsersRound className="h-3.5 w-3.5" aria-hidden />
            {t('healthcare.inpatient.title')}
          </Button>
          {!selectedVisit && (
            <span className="self-center text-[11px] text-gray-400">
              {t('healthcare.workspace.selectVisitHint')}
            </span>
          )}
        </div>
      </section>

      <section className="mt-5">
        <div className="mb-2 flex items-end justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-gray-900">{t('healthcare.workspace.queueTitle')}</h2>
            <p className="text-xs text-gray-500">{t('healthcare.workspace.queueSubtitle')}</p>
          </div>
          <span className="text-xs text-gray-400">
            {t('healthcare.workspace.inQueue', { count: visits.length })}
          </span>
        </div>

        {queueQuery.isLoading && <LoadingNotice label={t('healthcare.workspace.loading')} />}
        {queueQuery.isError && (
          <ErrorNotice
            message={
              queueQuery.error instanceof Error
                ? queueQuery.error.message
                : t('healthcare.workspace.loadError')
            }
          />
        )}
        {advanceError && <div className="mt-2"><ErrorNotice message={advanceError} /></div>}
        {statusMessage && (
          <p className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">
            {statusMessage}
          </p>
        )}

        {queueQuery.isSuccess && visits.length === 0 && (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white px-6 py-10 text-center">
            <Stethoscope className="mx-auto h-8 w-8 text-gray-300" aria-hidden />
            <p className="mt-2 text-sm font-medium text-gray-700">{t('healthcare.workspace.emptyQueue')}</p>
            <p className="mt-1 text-xs text-gray-500">{t('healthcare.workspace.emptyQueueHint')}</p>
            {canWrite && (
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => setShowAddToQueue(true)}>
                  <Ticket className="h-3.5 w-3.5" aria-hidden />
                  {t('healthcare.workspace.addToQueue')}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setShowRegistration(true)}>
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  {t('healthcare.workspace.registerPatient')}
                </Button>
              </div>
            )}
          </div>
        )}

        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visits.map((visit) => {
            const selected = visit.id === selectedVisitId;
            const nextStage = nextVisitStage(visit.stage);
            return (
              <li key={visit.id}>
                <article
                  className={`h-full rounded-2xl border bg-white p-4 shadow-sm transition ${
                    selected ? 'border-brand-400 ring-2 ring-brand-100' : 'border-gray-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => setSelectedVisitId(selected ? null : visit.id ?? null)}
                        aria-pressed={selected}
                        className="block truncate text-left text-sm font-semibold text-gray-900 hover:text-brand-700"
                      >
                        {patientDisplayName(visit.patient) || t('healthcare.workspace.unknownPatient')}
                      </button>
                      <p className="mt-0.5 font-mono text-[11px] text-gray-500">
                        {visit.patient?.mrn ?? '—'} · {visit.visit_number}
                      </p>
                    </div>
                    <StageBadge stage={visit.stage} />
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">
                      {t(`healthcare.visitType.${visit.visit_type}`)}
                    </span>
                    <VitalSignsBadge visit={visit} />
                  </div>

                  <p className="mt-2 flex items-center gap-1 text-[11px] text-gray-400">
                    <Clock3 className="h-3 w-3" aria-hidden />
                    {formatDateValue(visit.visit_date)} · {visit.visit_date === new Date().toISOString().slice(0, 10)
                      ? t('healthcare.workspace.today')
                      : t('healthcare.workspace.visitDate')}
                  </p>

                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-gray-100 pt-3">
                    {visit.stage === 'registered' && canWrite ? (
                      <Button size="sm" variant="secondary" onClick={() => setTriageVisit(visit)}>
                        <Activity className="h-3.5 w-3.5" aria-hidden />
                        {t('healthcare.workspace.triageNow')}
                      </Button>
                    ) : nextStage && canWrite ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        isLoading={advancingId === visit.id}
                        onClick={() => void advance(visit)}
                      >
                        {t('healthcare.workspace.advanceTo', {
                          stage: t(`healthcare.queueStage.${nextStage}`),
                        })}
                      </Button>
                    ) : null}
                    {visit.stage !== 'registered' && (
                      <Button size="sm" variant="ghost" onClick={() => openConsultation(visit.id)}>
                        {t('healthcare.workspace.openConsultation')}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => openBilling(visit.id)}>
                      {t('healthcare.workspace.billing')}
                    </Button>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      </section>

      {selectedVisit && !hasVitals(selectedVisit) && selectedVisit.stage === 'registered' && (
        <p className="mt-3 text-xs text-gray-400">{t('healthcare.workspace.vitalsRequiredHint')}</p>
      )}
      </>
      )}

      {showRegistration && (
        <PatientRegistrationModal
          businessId={businessId}
          onClose={() => setShowRegistration(false)}
          onSaved={async (patient) => {
            setShowRegistration(false);
            setStatusMessage(
              t('healthcare.workspace.patientRegistered', {
                patient: patientDisplayName(patient),
                mrn: patient.mrn,
              }),
            );
            await queryClient.invalidateQueries({ queryKey: ['healthcare', 'patients', businessId] });
          }}
        />
      )}

      {triageVisit && (
        <TriageVitalsModal
          visit={triageVisit}
          onClose={() => setTriageVisit(null)}
          onSaved={async () => {
            setTriageVisit(null);
            setStatusMessage(t('healthcare.triage.success'));
            await invalidateClinic();
          }}
        />
      )}

      {showAddToQueue && businessId && (
        <AddToQueueModal
          businessId={businessId}
          onClose={() => setShowAddToQueue(false)}
          onAdded={async (visit) => {
            setShowAddToQueue(false);
            setStatusMessage(
              t('healthcare.addToQueue.success', {
                patient: patientDisplayName(visit.patient),
                token: visit.queue_token ?? '—',
              }),
            );
            setSelectedVisitId(visit.id ?? null);
            await invalidateClinic();
          }}
        />
      )}
    </div>
  );
}

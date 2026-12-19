import { useDeferredValue, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Search, Ticket, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorNotice, LoadingNotice } from '@/components/healthcare/healthcareUi';
import { HealthcareBranchSelect } from '@/components/healthcare/HealthcareBranchSelect';
import { useHealthcareBranchSelection } from '@/hooks/useHealthcareBranchSelection';
import {
  checkInPatient,
  findOpenVisitToday,
  type ClinicalFlowVisit,
} from '@/services/clinicalFlowService';
import { searchPatients, type PatientRecord } from '@/services/healthcareService';
import { calculateAge, patientDisplayName } from '@/lib/healthcare/format';

interface AddToQueueModalProps {
  businessId: string;
  onClose: () => void;
  /** Fired with the freshly created visit so the caller can select it and refresh its queue. */
  onAdded: (visit: ClinicalFlowVisit) => void | Promise<void>;
}

/**
 * Reception "add patient to queue" picker. Searches the patient registry,
 * checks the selected patient in for today (allocating the visit number and
 * Q-token through the hospital-flow service) and hands the new visit back to
 * the caller — the triage station selects it immediately so the nurse can
 * record vitals without leaving the queue screen.
 */
export function AddToQueueModal({ businessId, onClose, onAdded }: AddToQueueModalProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const branchSelection = useHealthcareBranchSelection(businessId);

  const deferredSearch = useDeferredValue(search);

  const patientsQuery = useQuery({
    queryKey: ['healthcare', 'patients', 'add-to-queue', businessId, deferredSearch],
    queryFn: () => searchPatients(businessId, deferredSearch),
    staleTime: 10_000,
  });

  const selectedPatient =
    (patientsQuery.data ?? []).find((patient) => patient.id === selectedPatientId) ?? null;

  // Guard against checking the same patient in twice on the same day: if an
  // open visit already exists, surface it and block the duplicate check-in.
  const openVisitQuery = useQuery({
    queryKey: ['healthcare', 'open-visit-today', businessId, selectedPatientId],
    queryFn: () => findOpenVisitToday(businessId, selectedPatientId as string),
    enabled: Boolean(selectedPatientId),
  });
  const openVisit = openVisitQuery.data ?? null;

  const patients = patientsQuery.data ?? [];
  const registryEmpty = !deferredSearch.trim() && patientsQuery.isSuccess && patients.length === 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (branchSelection.requiresSelection && !branchSelection.branchId) {
      setError(t('healthcare.branch.required', 'Select a healthcare branch before continuing.'));
      return;
    }
    if (branchSelection.error) {
      setError(branchSelection.error instanceof Error ? branchSelection.error.message : t('healthcare.branch.loadError', 'Could not load branches.'));
      return;
    }
    if (!selectedPatient?.id) {
      setError(t('healthcare.addToQueue.selectFirst'));
      return;
    }
    if (openVisit) return;

    setIsSubmitting(true);
    try {
      const visit = await checkInPatient(businessId, { patientId: selectedPatient.id, branchId: branchSelection.branchId });
      await onAdded(visit);
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : t('healthcare.addToQueue.checkInError'),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-to-queue-title"
    >
      <form
        onSubmit={(event) => void submit(event)}
        className="my-6 flex max-h-[85vh] w-full max-w-xl flex-col rounded-2xl bg-white shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 p-5 pb-4">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
              <Ticket className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <h2 id="add-to-queue-title" className="text-lg font-semibold text-gray-900">
                {t('healthcare.addToQueue.title')}
              </h2>
              <p className="text-sm text-gray-500">{t('healthcare.addToQueue.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        <div className="px-5 pt-4">
          {branchSelection.error && <ErrorNotice message={branchSelection.error instanceof Error ? branchSelection.error.message : t('healthcare.branch.loadError', 'Could not load branches.')} />}
          <HealthcareBranchSelect branches={branchSelection.branches} value={branchSelection.branchId} required={branchSelection.requiresSelection} disabled={branchSelection.isLoading || branchSelection.locked} onChange={branchSelection.setBranchId} />
          <div className="relative mt-3">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('healthcare.addToQueue.searchPlaceholder')}
              aria-label={t('healthcare.addToQueue.searchPlaceholder')}
              autoFocus
              className="w-full rounded-xl border border-gray-300 bg-white py-2.5 pl-9 pr-3 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
          </div>
        </div>

        {error && (
          <div className="px-5 pt-3">
            <ErrorNotice message={error} />
          </div>
        )}

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto border-t border-gray-100">
          {patientsQuery.isLoading && (
            <div className="p-5">
              <LoadingNotice label={t('healthcare.addToQueue.loading')} />
            </div>
          )}
          {patientsQuery.isError && (
            <div className="p-5">
              <ErrorNotice
                message={
                  patientsQuery.error instanceof Error
                    ? patientsQuery.error.message
                    : t('healthcare.addToQueue.loadError')
                }
              />
            </div>
          )}

          {registryEmpty && (
            <div className="px-6 py-10 text-center">
              <p className="text-sm font-medium text-gray-700">
                {t('healthcare.addToQueue.noPatients')}
              </p>
              <p className="mt-1 text-xs text-gray-500">{t('healthcare.addToQueue.registerFirst')}</p>
            </div>
          )}

          {patientsQuery.isSuccess && !registryEmpty && patients.length === 0 && (
            <div className="px-6 py-10 text-center">
              <p className="text-sm font-medium text-gray-700">
                {t('healthcare.addToQueue.noResults')}
              </p>
              <p className="mt-1 text-xs text-gray-500">{t('healthcare.addToQueue.registerFirst')}</p>
            </div>
          )}

          {patients.length > 0 && (
            <ul className="divide-y divide-gray-100">
              {patients.map((patient: PatientRecord) => {
                const isSelected = patient.id === selectedPatientId;
                const age = calculateAge(patient.date_of_birth);
                return (
                  <li key={patient.id}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedPatientId(isSelected ? null : (patient.id ?? null))}
                      className={`flex w-full items-center gap-3 px-5 py-3 text-left transition ${
                        isSelected ? 'bg-brand-50/80 ring-1 ring-inset ring-brand-200' : 'hover:bg-gray-50'
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-gray-900">
                          {patientDisplayName(patient) || t('healthcare.workspace.unknownPatient')}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-gray-500">
                          {[
                            patient.mrn,
                            age === null ? null : t('healthcare.patients.ageYears', { age }),
                            patient.phone ?? null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      {isSelected && (
                        <span className="shrink-0 rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-700">
                          {t('healthcare.addToQueue.selected')}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {selectedPatient && openVisitQuery.isLoading && (
          <p className="px-5 pt-2 text-[11px] text-gray-400">
            {t('healthcare.addToQueue.checkingOpenVisit')}
          </p>
        )}
        {openVisit && (
          <div
            role="alert"
            className="mx-5 mt-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
            <span>
              {t('healthcare.addToQueue.alreadyInQueue', {
                patient: openVisit.patient ? patientDisplayName(openVisit.patient) : '',
                token: openVisit.queue_token ?? '—',
                stage: t(`healthcare.queueStage.${openVisit.stage}`),
              })}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 p-5">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isSubmitting}>
            {t('healthcare.addToQueue.cancel')}
          </Button>
          <Button
            type="submit"
            isLoading={isSubmitting}
            disabled={!selectedPatient || Boolean(openVisit) || openVisitQuery.isLoading}
          >
            <Ticket className="h-4 w-4" aria-hidden />
            {isSubmitting ? t('healthcare.addToQueue.checkingIn') : t('healthcare.addToQueue.checkIn')}
          </Button>
        </div>
      </form>
    </div>
  );
}
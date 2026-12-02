import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ClipboardPlus, Pill } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ErrorNotice, Field } from '@/components/healthcare/healthcareUi';
import { HealthcareModal } from '@/components/healthcare/HealthcareModal';
import { addInpatientCareLog } from '@/services/inpatientService';
import { useAppStore } from '@/store/useAppStore';
import { formatDateValue, patientDisplayName } from '@/lib/healthcare/format';
import { CARE_LOG_LABEL_KEYS, CARE_LOG_TYPES } from '@/lib/healthcare/inpatient';
import type { CareLogType, InpatientCareLog, PatientAdmission } from '@/types/healthcare';

const INPUT_CLASS =
  'mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:bg-gray-50 disabled:text-gray-500';

export interface InpatientCareLogModalProps {
  open: boolean;
  businessId: string | null;
  admission: PatientAdmission | null;
  canWrite: boolean;
  onClose: () => void;
  onSaved: (log: InpatientCareLog) => void;
}

export function InpatientCareLogModal(props: InpatientCareLogModalProps) {
  if (!props.open) return null;
  return <InpatientCareLogModalBody key={props.admission?.id ?? 'none'} {...props} />;
}

function InpatientCareLogModalBody({
  businessId,
  admission,
  canWrite,
  onClose,
  onSaved,
}: InpatientCareLogModalProps) {
  const { t } = useTranslation();
  const userId = useAppStore((state) => state.currentUser?.id ?? null);
  const [logType, setLogType] = useState<CareLogType>('doctor_round');
  const [note, setNote] = useState('');
  const [medicationName, setMedicationName] = useState('');
  const [doseGiven, setDoseGiven] = useState('');
  const [route, setRoute] = useState('oral');
  const [administeredAt, setAdministeredAt] = useState(() => new Date().toISOString().slice(0, 16));
  const [systolic, setSystolic] = useState('');
  const [diastolic, setDiastolic] = useState('');
  const [heartRate, setHeartRate] = useState('');
  const [temperature, setTemperature] = useState('');
  const [respiratoryRate, setRespiratoryRate] = useState('');
  const [spo2, setSpo2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const submit = async () => {
    if (!businessId || !admission) return;
    setError(null);

    let finalNote = note.trim();
    if (logType === 'medication_admin') {
      if (!medicationName.trim()) {
        setError(t('healthcare.inpatient.careLog.medRequired'));
        return;
      }
      if (!finalNote) {
        finalNote = `Administered ${medicationName.trim()} ${doseGiven.trim() || ''} (${route.toUpperCase()})`.trim();
      }
    } else if (logType === 'vital_signs') {
      const parts = [
        systolic && diastolic ? `BP ${systolic}/${diastolic}` : null,
        heartRate ? `HR ${heartRate} bpm` : null,
        temperature ? `Temp ${temperature}°C` : null,
        respiratoryRate ? `RR ${respiratoryRate}/min` : null,
        spo2 ? `SpO2 ${spo2}%` : null,
      ].filter(Boolean);
      if (parts.length === 0 && !finalNote) {
        setError(t('healthcare.inpatient.careLog.vitalsRequired'));
        return;
      }
      if (!finalNote) finalNote = parts.join(' · ');
    } else if (!finalNote) {
      setError(t('healthcare.inpatient.careLog.noteRequired'));
      return;
    }

    if (!userId) {
      setError(t('healthcare.inpatient.careLog.userRequired'));
      return;
    }
    setIsSaving(true);
    try {
      const numOrNull = (val: string) => {
        const parsed = Number(val);
        return val.trim() !== '' && Number.isFinite(parsed) ? parsed : null;
      };
      const log = await addInpatientCareLog({
        businessId,
        admissionId: admission.id,
        recordedBy: userId,
        logType,
        note: finalNote,
        ...(logType === 'medication_admin'
          ? {
              medicationName: medicationName.trim(),
              doseGiven: doseGiven.trim() || null,
              route,
              administeredAt: administeredAt ? new Date(administeredAt).toISOString() : new Date().toISOString(),
            }
          : {}),
        ...(logType === 'vital_signs'
          ? {
              vitalsSnapshot: {
                systolic_bp: numOrNull(systolic),
                diastolic_bp: numOrNull(diastolic),
                heart_rate: numOrNull(heartRate),
                temperature: numOrNull(temperature),
                respiratory_rate: numOrNull(respiratoryRate),
                oxygen_saturation: numOrNull(spo2),
              },
            }
          : {}),
      });
      onSaved(log);
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : t('healthcare.inpatient.careLog.error'),
      );
    } finally {
      setIsSaving(false);
    }
  };

  const recentLogs = (admission?.care_logs ?? []).slice(0, 8);

  return (
    <HealthcareModal
      open
      titleId="inpatient-care-log-title"
      title={t('healthcare.inpatient.careLog.title')}
      subtitle={t('healthcare.inpatient.careLog.subtitle')}
      closeLabel={t('healthcare.inpatient.close')}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('healthcare.inpatient.cancel')}
          </Button>
          <Button type="button" onClick={() => void submit()} isLoading={isSaving} disabled={!canWrite}>
            <ClipboardPlus className="h-4 w-4" aria-hidden />
            {isSaving ? t('healthcare.inpatient.saving') : t('healthcare.inpatient.careLog.submit')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">
          <p className="font-semibold text-gray-900">
            {patientDisplayName(admission?.patient) || t('healthcare.inpatient.unknownPatient')}
          </p>
          <p className="text-xs text-gray-500">
            {admission?.admission_number} · {admission?.current_bed?.bed_number ?? '-'}
          </p>
        </div>

        <Field label={t('healthcare.inpatient.careLog.type')}>
          <select
            value={logType}
            onChange={(event) => setLogType(event.target.value as CareLogType)}
            className={INPUT_CLASS}
            disabled={!canWrite}
          >
            {CARE_LOG_TYPES.map((value) => (
              <option key={value} value={value}>
                {t(CARE_LOG_LABEL_KEYS[value])}
              </option>
            ))}
          </select>
        </Field>

        {logType === 'medication_admin' && (
          <div className="grid gap-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 sm:grid-cols-2">
            <Field label={t('healthcare.inpatient.mar.medication')}>
              <input
                value={medicationName}
                onChange={(e) => setMedicationName(e.target.value)}
                placeholder="e.g. Ceftriaxone"
                className={INPUT_CLASS}
                disabled={!canWrite}
              />
            </Field>
            <Field label={t('healthcare.inpatient.mar.dose')}>
              <input
                value={doseGiven}
                onChange={(e) => setDoseGiven(e.target.value)}
                placeholder="e.g. 1g"
                className={INPUT_CLASS}
                disabled={!canWrite}
              />
            </Field>
            <Field label={t('healthcare.inpatient.mar.route')}>
              <select
                value={route}
                onChange={(e) => setRoute(e.target.value)}
                className={INPUT_CLASS}
                disabled={!canWrite}
              >
                <option value="oral">Oral (PO)</option>
                <option value="iv">Intravenous (IV)</option>
                <option value="im">Intramuscular (IM)</option>
                <option value="sc">Subcutaneous (SC)</option>
                <option value="topical">Topical</option>
                <option value="inhaled">Inhaled</option>
              </select>
            </Field>
            <Field label={t('healthcare.inpatient.mar.administeredAt')}>
              <input
                type="datetime-local"
                value={administeredAt}
                onChange={(e) => setAdministeredAt(e.target.value)}
                className={INPUT_CLASS}
                disabled={!canWrite}
              />
            </Field>
          </div>
        )}

        {logType === 'vital_signs' && (
          <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-sky-200 bg-sky-50/40 p-3 sm:grid-cols-3">
            <Field label={t('healthcare.triage.systolic')}>
              <input type="number" value={systolic} onChange={(e) => setSystolic(e.target.value)} className={INPUT_CLASS} disabled={!canWrite} />
            </Field>
            <Field label={t('healthcare.triage.diastolic')}>
              <input type="number" value={diastolic} onChange={(e) => setDiastolic(e.target.value)} className={INPUT_CLASS} disabled={!canWrite} />
            </Field>
            <Field label={t('healthcare.triage.heartRate')}>
              <input type="number" value={heartRate} onChange={(e) => setHeartRate(e.target.value)} className={INPUT_CLASS} disabled={!canWrite} />
            </Field>
            <Field label={t('healthcare.triage.temperature')}>
              <input type="number" step="0.1" value={temperature} onChange={(e) => setTemperature(e.target.value)} className={INPUT_CLASS} disabled={!canWrite} />
            </Field>
            <Field label={t('healthcare.triage.respiratoryRate')}>
              <input type="number" value={respiratoryRate} onChange={(e) => setRespiratoryRate(e.target.value)} className={INPUT_CLASS} disabled={!canWrite} />
            </Field>
            <Field label={t('healthcare.triage.oxygenSaturation')}>
              <input type="number" step="0.1" value={spo2} onChange={(e) => setSpo2(e.target.value)} className={INPUT_CLASS} disabled={!canWrite} />
            </Field>
          </div>
        )}

        <Field label={t('healthcare.inpatient.careLog.note')}>
          <textarea
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className={INPUT_CLASS}
            placeholder={t('healthcare.inpatient.careLog.notePlaceholder')}
            disabled={!canWrite}
          />
        </Field>

        {error ? <ErrorNotice message={error} /> : null}

        {recentLogs.length > 0 && (
          <div className="border-t border-gray-200 pt-3">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
              {t('healthcare.inpatient.mar.recentHistory')} ({recentLogs.length})
            </h3>
            <ul className="max-h-48 space-y-2 overflow-y-auto pr-1">
              {recentLogs.map((item) => (
                <li key={item.id} className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-gray-800">
                      {item.log_type === 'medication_admin' && <Pill className="h-3 w-3 text-emerald-600" aria-hidden />}
                      {item.log_type === 'vital_signs' && <Activity className="h-3 w-3 text-sky-600" aria-hidden />}
                      {t(CARE_LOG_LABEL_KEYS[item.log_type])}
                    </span>
                    <span className="text-[11px] text-gray-400">
                      {formatDateValue(item.administered_at || item.recorded_at)}
                    </span>
                  </div>
                  <p className="mt-1 text-gray-700">{item.note}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </HealthcareModal>
  );
}

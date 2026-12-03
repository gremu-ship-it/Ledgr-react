import type { ClinicalRole } from '@/types/healthcare';

export interface ClinicalRoleDefinition {
  value: ClinicalRole;
  label: string;
  shortLabel: string;
  description: string;
  /**
   * Underlying `business_users.role` enum value automatically paired when
   * inviting this clinical role so operational/clinical writes succeed under
   * RLS without granting payroll, user-management, or accounting ledger admin.
   */
  recommendedBaseRole: 'supervisor' | 'accountant';
  homePath: string;
  allowedStations: readonly string[];
  stationLabels: readonly string[];
  canReadClinicalNotes: boolean;
  canWriteClinicalNotes: boolean;
  canViewFinance: boolean;
  canViewInventory: boolean;
  canViewReports: boolean;
  badgeClass: string;
}

export const ALL_CLINICAL_ROLES: readonly ClinicalRole[] = [
  'clinician',
  'nurse',
  'reception',
  'lab_tech',
  'radiologist',
  'pharmacist',
  'billing_clerk',
  'medical_director',
] as const;

export const CLINICAL_ROLE_CONFIG: Record<ClinicalRole, ClinicalRoleDefinition> = {
  clinician: {
    value: 'clinician',
    label: 'Doctor / Clinician',
    shortLabel: 'Doctor',
    description:
      'Consultations, SOAP notes, diagnoses, lab & imaging orders, prescriptions, telemedicine, triage, and inpatient care.',
    recommendedBaseRole: 'supervisor',
    homePath: '/healthcare/consultation',
    allowedStations: [
      '/healthcare',
      '/healthcare/patients',
      '/healthcare/triage',
      '/healthcare/consultation',
      '/healthcare/telemedicine',
      '/healthcare/radiology',
      '/healthcare/lab',
      '/healthcare/wards',
      '/healthcare/admissions',
    ],
    stationLabels: [
      'Clinic Hub & Queue',
      'Patients & Check-In',
      'Nurse Triage',
      'Doctor Consultation',
      'Telemedicine',
      'Laboratory',
      'Radiology',
      'Wards & Beds',
      'Inpatient Admissions',
    ],
    canReadClinicalNotes: true,
    canWriteClinicalNotes: true,
    canViewFinance: false,
    canViewInventory: true,
    canViewReports: false,
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
  },
  nurse: {
    value: 'nurse',
    label: 'Nurse / Triage',
    shortLabel: 'Nurse',
    description:
      'Patient check-in, nurse triage & vitals, ward beds, inpatient admissions, medication administration (MAR), and care logs.',
    recommendedBaseRole: 'supervisor',
    homePath: '/healthcare/triage',
    allowedStations: [
      '/healthcare',
      '/healthcare/patients',
      '/healthcare/triage',
      '/healthcare/wards',
      '/healthcare/admissions',
    ],
    stationLabels: [
      'Clinic Hub & Queue',
      'Patients & Check-In',
      'Nurse Triage',
      'Wards & Beds',
      'Inpatient Admissions',
    ],
    canReadClinicalNotes: true,
    canWriteClinicalNotes: false,
    canViewFinance: false,
    canViewInventory: true,
    canViewReports: false,
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200',
  },
  reception: {
    value: 'reception',
    label: 'Reception / Front Desk',
    shortLabel: 'Reception',
    description:
      'Patient registration, appointments, queue check-in, and front-desk flow. Clinical SOAP notes and finance ledgers stay hidden.',
    recommendedBaseRole: 'supervisor',
    homePath: '/healthcare/patients',
    allowedStations: ['/healthcare', '/healthcare/patients'],
    stationLabels: ['Clinic Hub & Queue', 'Patients & Check-In'],
    canReadClinicalNotes: false,
    canWriteClinicalNotes: false,
    canViewFinance: false,
    canViewInventory: false,
    canViewReports: false,
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
  },
  lab_tech: {
    value: 'lab_tech',
    label: 'Lab Technician',
    shortLabel: 'Lab Tech',
    description:
      'Specimen collection, laboratory workbench, and diagnostic test result entry. No access to billing or accounting.',
    recommendedBaseRole: 'supervisor',
    homePath: '/healthcare/lab',
    allowedStations: ['/healthcare', '/healthcare/patients', '/healthcare/lab'],
    stationLabels: ['Clinic Hub & Queue', 'Patients & Check-In', 'Laboratory'],
    canReadClinicalNotes: true,
    canWriteClinicalNotes: false,
    canViewFinance: false,
    canViewInventory: false,
    canViewReports: false,
    badgeClass: 'bg-violet-100 text-violet-800 border-violet-200',
  },
  radiologist: {
    value: 'radiologist',
    label: 'Radiologist',
    shortLabel: 'Radiologist',
    description:
      'Imaging queue, radiology scan reporting, findings, and impressions. No access to billing or accounting.',
    recommendedBaseRole: 'supervisor',
    homePath: '/healthcare/radiology',
    allowedStations: ['/healthcare', '/healthcare/patients', '/healthcare/radiology'],
    stationLabels: ['Clinic Hub & Queue', 'Patients & Check-In', 'Radiology'],
    canReadClinicalNotes: true,
    canWriteClinicalNotes: false,
    canViewFinance: false,
    canViewInventory: false,
    canViewReports: false,
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
  },
  pharmacist: {
    value: 'pharmacist',
    label: 'Pharmacist',
    shortLabel: 'Pharmacist',
    description:
      'Pharmacy dispensary, FEFO medication batches, drug & supply stock tracking, and medicine/service catalogue.',
    recommendedBaseRole: 'supervisor',
    homePath: '/healthcare/pharmacy',
    allowedStations: [
      '/healthcare',
      '/healthcare/patients',
      '/healthcare/pharmacy',
      '/healthcare/catalogue',
      '/healthcare/inventory',
    ],
    stationLabels: [
      'Clinic Hub & Queue',
      'Patients & Check-In',
      'Pharmacy & FEFO',
      'Drug & Service Catalogue',
      'Medical & Pharmacy Inventory',
    ],
    canReadClinicalNotes: true,
    canWriteClinicalNotes: false,
    canViewFinance: false,
    canViewInventory: true,
    canViewReports: false,
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
  billing_clerk: {
    value: 'billing_clerk',
    label: 'Billing & Insurance Clerk',
    shortLabel: 'Billing Clerk',
    description:
      'Patient billing, cash/card/mobile collections, HMO insurance claims, doctor fee settlements, catalogue pricing, and medical stock.',
    recommendedBaseRole: 'accountant',
    homePath: '/healthcare/billing',
    allowedStations: [
      '/healthcare',
      '/healthcare/patients',
      '/healthcare/billing',
      '/healthcare/insurance',
      '/healthcare/doctor-fees',
      '/healthcare/catalogue',
      '/healthcare/inventory',
    ],
    stationLabels: [
      'Clinic Hub & Queue',
      'Patients & Check-In',
      'Patient Billing',
      'Insurance & HMO',
      'Doctor Fees',
      'Drug & Service Catalogue',
      'Medical & Pharmacy Inventory',
    ],
    canReadClinicalNotes: false,
    canWriteClinicalNotes: false,
    canViewFinance: true,
    canViewInventory: true,
    canViewReports: true,
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
  },
  medical_director: {
    value: 'medical_director',
    label: 'Medical Director',
    shortLabel: 'Medical Director',
    description:
      'Full access across all clinical stations, SOAP notes, pharmacy & medical inventory, HMO claims, doctor fees, and clinic analytics.',
    recommendedBaseRole: 'accountant',
    homePath: '/healthcare',
    allowedStations: [
      '/healthcare',
      '/healthcare/patients',
      '/healthcare/triage',
      '/healthcare/consultation',
      '/healthcare/telemedicine',
      '/healthcare/lab',
      '/healthcare/radiology',
      '/healthcare/pharmacy',
      '/healthcare/catalogue',
      '/healthcare/inventory',
      '/healthcare/wards',
      '/healthcare/admissions',
      '/healthcare/billing',
      '/healthcare/insurance',
      '/healthcare/doctor-fees',
    ],
    stationLabels: ['All 15 Clinic & Hospital Stations'],
    canReadClinicalNotes: true,
    canWriteClinicalNotes: true,
    canViewFinance: true,
    canViewInventory: true,
    canViewReports: true,
    badgeClass: 'bg-teal-100 text-teal-800 border-teal-200',
  },
};

export const CLINICAL_ROLE_OPTIONS: ReadonlyArray<{
  value: ClinicalRole;
  label: string;
}> = ALL_CLINICAL_ROLES.map((role) => ({
  value: role,
  label: CLINICAL_ROLE_CONFIG[role].label,
}));

const CLINICAL_ROLE_ALIASES: Record<string, ClinicalRole> = {
  doctor: 'clinician',
  physician: 'clinician',
  clinician: 'clinician',
  md: 'clinician',
  nurse: 'nurse',
  triage_nurse: 'nurse',
  triage: 'nurse',
  reception: 'reception',
  receptionist: 'reception',
  front_desk: 'reception',
  lab_tech: 'lab_tech',
  lab_technician: 'lab_tech',
  laboratory: 'lab_tech',
  radiologist: 'radiologist',
  radiology_tech: 'radiologist',
  pharmacist: 'pharmacist',
  pharmacy: 'pharmacist',
  billing_clerk: 'billing_clerk',
  hmo_clerk: 'billing_clerk',
  insurance_clerk: 'billing_clerk',
  medical_director: 'medical_director',
};

export function normalizeClinicalRole(input: string | null | undefined): ClinicalRole | null {
  const normalized = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!normalized) return null;
  return CLINICAL_ROLE_ALIASES[normalized] ?? null;
}

export function getClinicalRoleConfig(
  clinicalRole: string | null | undefined,
): ClinicalRoleDefinition | null {
  const normalized = normalizeClinicalRole(clinicalRole);
  return normalized ? CLINICAL_ROLE_CONFIG[normalized] : null;
}

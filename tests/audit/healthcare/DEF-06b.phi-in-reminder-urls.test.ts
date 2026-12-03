import { describe, expect, it } from 'vitest';
import { buildSmsInviteUrl, buildWhatsAppInviteUrl } from '@/services/telemedicineService';
import { readRepoFile } from './support/schemaFetchHarness';

describe('DEF-06b: Outbound WhatsApp/SMS reminder links must not embed patient PHI in URLs', () => {
  it('omits patient name from WhatsApp and SMS invite URLs', () => {
    const waUrl = buildWhatsAppInviteUrl({
      phone: '+265991234567',
      patientName: 'Chisomo Phiri',
      doctorName: 'Dr. Banda',
      meetingUrl: 'https://meet.jit.si/Ledgr-abc-123',
    });
    const smsUrl = buildSmsInviteUrl({
      phone: '+265991234567',
      patientName: 'Chisomo Phiri',
      doctorName: 'Dr. Banda',
      meetingUrl: 'https://meet.jit.si/Ledgr-abc-123',
    });

    // FAILS against current code: embeds patient full name in query string
    expect(decodeURIComponent(waUrl)).not.toContain('Chisomo Phiri');
    expect(decodeURIComponent(smsUrl)).not.toContain('Chisomo Phiri');
  });

  it('avoids embedding patient name and appointment details in HealthcareWorkspacePage reminder links', () => {
    const src = readRepoFile('src/pages/healthcare/HealthcareWorkspacePage.tsx');
    const reminderLine = /const reminderText = `[^`]+`;/.exec(src);
    expect(reminderLine).not.toBeNull();
    // FAILS against current code: passes patient first_name + clinic + appointment date/time into whatsappShareLink/smsShareLink URLs
    expect(reminderLine?.[0]).not.toMatch(/first_name/);
  });
});

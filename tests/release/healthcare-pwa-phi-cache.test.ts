/**
 * WP-03 (DEF-05): Real-Chromium PWA PHI Cache Confidentiality & Tenant Switch Purge.
 *
 * Builds the production Vite PWA bundle targeting https://r094.invalid, serves
 * it over HTTP + HTTPS-intercepting PAC proxy with synthetic clinical data,
 * drives the 4-page clinical workflow (/healthcare/patients -> consultation ->
 * lab -> billing), switches Clinic A -> Clinic B, and logs out.
 *
 * Asserts 0 PHI markers in both Workbox CacheStorage (`ledgr-api-cache`) and
 * IndexedDB (`ledgr-rq-cache`) after the 4-page workflow, after switchBusiness,
 * and after logout.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execFileSync, execSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — ESM .mjs helper in tests/browser
import { launchBrowser } from '../browser/browser-runtime.mjs';

const ROOT = resolve(__dirname, '..', '..');
const DIST_DIR = join(ROOT, 'dist');
const HARNESS_HOST = 'r094.invalid';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const BIZ_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BIZ_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PAT_A = '22222222-2222-4222-8222-222222222222';
const VIS_A = '33333333-3333-4333-8333-333333333333';
const CONS_A = '44444444-4444-4444-8444-444444444444';
const LAB_A = '55555555-5555-4555-8555-555555555555';
const LAB_ITEM_A = '66666666-6666-4666-8666-666666666666';
const SPEC_A = '77777777-7777-4777-8777-777777777777';
const INV_A = '88888888-8888-4888-8888-888888888888';
const CONTACT_A = '99999999-9999-4999-8999-999999999999';

const PHI_MARKERS = [
  'SYNTH-MRN-9001',
  'Chisomo',
  'Penicillin',
  'Acute bronchitis J20',
  'WBC 11.4 SYNTH',
  'Synthetic fever 38.5C',
  'SMP-SYNTH-9001',
];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function makeFakeJwt(sub: string, email: string): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    aud: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 86400,
    sub,
    email,
    role: 'authenticated',
  })}.sig`;
}

async function ensureCert(dir: string) {
  const key = join(dir, 'r094.key.pem');
  const cert = join(dir, 'r094.cert.pem');
  await mkdir(dir, { recursive: true });
  try {
    await access(key);
    await access(cert);
    return { key, cert };
  } catch {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '2',
        '-subj',
        `/CN=${HARNESS_HOST}`,
        '-addext',
        `subjectAltName=DNS:${HARNESS_HOST}`,
      ],
      { stdio: 'ignore' },
    );
    return { key, cert };
  }
}

const bizARow = {
  id: BIZ_A,
  name: 'Clinic A Synthetic',
  business_type: 'HEALTHCARE',
  operating_models: ['HEALTHCARE'],
  currency: 'MWK',
  financial_year_start: '07-01',
  timezone: 'UTC',
  country: 'Malawi',
  plan_tier: 'enterprise',
  subscription_plan: 'enterprise',
  plan_expires_at: '2099-01-01',
  is_active: true,
  deleted_at: null,
  vat_registered: false,
  invoice_prefix: 'INV',
  expense_prefix: 'EXP',
  payment_prefix: 'PAY',
};
const bizBRow = {
  ...bizARow,
  id: BIZ_B,
  name: 'Clinic B Synthetic',
};

const syntheticDatasets: Record<string, Record<string, unknown>[]> = {
  user_profiles: [{ id: USER_ID, full_name: 'Dr Synthetic Gate', preferred_language: 'en' }],
  business_users: [
    { role: 'owner', clinical_role: 'medical_director', is_active: true, user_id: USER_ID, business_id: BIZ_A, business: bizARow },
    { role: 'owner', clinical_role: 'medical_director', is_active: true, user_id: USER_ID, business_id: BIZ_B, business: bizBRow },
  ],
  patients: [
    {
      id: PAT_A,
      business_id: BIZ_A,
      mrn: 'SYNTH-MRN-9001',
      first_name: 'Chisomo',
      last_name: 'Phiri',
      gender: 'female',
      date_of_birth: '1992-05-10',
      phone: '+265991000001',
      allergies: 'Penicillin',
      chronic_conditions: 'Hypertension',
      billing_type: 'cash',
      status: 'active',
      created_at: '2026-12-03T08:00:00Z',
    },
  ],
  patient_visits: [
    {
      id: VIS_A,
      business_id: BIZ_A,
      patient_id: PAT_A,
      visit_number: 'SYNTH-VIS-9001',
      visit_type: 'outpatient',
      stage: 'with_doctor',
      visit_date: '2026-12-03',
      triage_notes: 'Synthetic fever 38.5C',
      attending_doctor_id: USER_ID,
      invoice_id: INV_A,
      patient: {
        id: PAT_A,
        mrn: 'SYNTH-MRN-9001',
        first_name: 'Chisomo',
        last_name: 'Phiri',
        gender: 'female',
        date_of_birth: '1992-05-10',
        phone: '+265991000001',
        allergies: 'Penicillin',
        chronic_conditions: 'Hypertension',
        billing_type: 'cash',
      },
      created_at: '2026-12-03T08:05:00Z',
    },
  ],
  clinical_consultations: [
    {
      id: CONS_A,
      business_id: BIZ_A,
      visit_id: VIS_A,
      patient_id: PAT_A,
      doctor_id: USER_ID,
      chief_complaint: 'Persistent synthetic cough',
      diagnosis: 'Acute bronchitis J20',
      icd10_code: 'J20.9',
      treatment_plan: 'Amoxicillin 500mg TDS',
      created_at: '2026-12-03T08:15:00Z',
    },
  ],
  lab_orders: [
    {
      id: LAB_A,
      business_id: BIZ_A,
      visit_id: VIS_A,
      patient_id: PAT_A,
      doctor_id: USER_ID,
      status: 'completed',
      clinical_indication: 'Rule out synthetic pneumonia',
      created_at: '2026-12-03T08:20:00Z',
      patient: { id: PAT_A, mrn: 'SYNTH-MRN-9001', first_name: 'Chisomo', last_name: 'Phiri' },
      visit: { id: VIS_A, visit_number: 'SYNTH-VIS-9001', visit_date: '2026-12-03', stage: 'with_doctor' },
      items: [
        {
          id: LAB_ITEM_A,
          business_id: BIZ_A,
          lab_order_id: LAB_A,
          test_name: 'Full Blood Count',
          test_code: 'FBC',
          result_value: 'WBC 11.4 SYNTH',
          result_status: 'abnormal',
          unit_price: 25,
        },
      ],
    },
  ],
  lab_order_items: [
    {
      id: LAB_ITEM_A,
      business_id: BIZ_A,
      lab_order_id: LAB_A,
      test_name: 'Full Blood Count',
      test_code: 'FBC',
      result_value: 'WBC 11.4 SYNTH',
      result_status: 'abnormal',
      unit_price: 25,
    },
  ],
  lab_specimens: [
    {
      id: SPEC_A,
      business_id: BIZ_A,
      lab_order_id: LAB_A,
      specimen_barcode: 'SMP-SYNTH-9001',
      specimen_type: 'blood',
      status: 'processed',
      notes: 'Synthetic hemolysis-free sample',
    },
  ],
  contacts: [
    {
      id: CONTACT_A,
      business_id: BIZ_A,
      name: 'Chisomo Phiri (SYNTH-MRN-9001)',
      contact_type: 'customer',
      is_active: true,
    },
  ],
  invoices: [
    {
      id: INV_A,
      business_id: BIZ_A,
      contact_id: CONTACT_A,
      invoice_number: 'INV-SYNTH-9001',
      invoice_type: 'sales',
      status: 'sent',
      issue_date: '2026-12-03',
      due_date: '2026-12-03',
      currency: 'MWK',
      total_amount: 130,
      amount_paid: 50,
      amount_due: 80,
      notes: 'Patient visit SYNTH-VIS-9001 · MRN SYNTH-MRN-9001',
    },
  ],
  healthcare_appointments: [],
  prescriptions: [],
  prescription_items: [],
  medication_batches: [],
  dispensation_records: [],
  insurance_providers: [],
  insurance_claims: [],
  hospital_wards: [],
  hospital_beds: [],
  patient_admissions: [],
  radiology_orders: [],
  clinical_procedure_orders: [],
  products: [],
  departments: [],
  branches: [{ id: 'br-a1', business_id: BIZ_A, name: 'Clinic A Site 1', code: 'A1' }],
  accounts: [],
};

interface StorageSnap {
  swControlled: boolean;
  apiCachePhiHits: Array<{ url: string; marker: string }>;
  apiCacheClinicAHits: string[];
  apiCacheEntryCount: number;
  rqCachePhiHits: string[];
  rqCacheClinicAHits: boolean;
  rqCacheEntryCount: number;
}

async function inspectStorage(page: any): Promise<StorageSnap> {
  return page.evaluate(async ({ markers, bizA }: { markers: string[]; bizA: string }) => {
    let apiCachePhiHits: Array<{ url: string; marker: string }> = [];
    const apiCacheClinicAHits: string[] = [];
    let apiCacheEntryCount = 0;
    if (await caches.has('ledgr-api-cache')) {
      const c = await caches.open('ledgr-api-cache');
      const reqs = await c.keys();
      apiCacheEntryCount = reqs.length;
      for (const req of reqs) {
        const resp = await c.match(req);
        const text = resp ? await resp.clone().text() : '';
        if (req.url.includes(bizA) || text.includes(bizA)) {
          apiCacheClinicAHits.push(req.url);
        }
        for (const m of markers) {
          if (text.includes(m)) apiCachePhiHits.push({ url: req.url, marker: m });
        }
      }
    }

    let rqCachePhiHits: string[] = [];
    let rqCacheClinicAHits = false;
    let rqCacheEntryCount = 0;
    const dbs = (await indexedDB.databases?.()) ?? [];
    if (dbs.some((d) => d.name === 'ledgr-rq-cache')) {
      await new Promise<void>((resolve) => {
        const req = indexedDB.open('ledgr-rq-cache');
        req.onerror = () => resolve();
        req.onsuccess = () => {
          const idb = req.result;
          const stores = [...idb.objectStoreNames];
          if (!stores.includes('cache')) {
            idb.close();
            resolve();
            return;
          }
          const tx = idb.transaction(['cache'], 'readonly');
          const getAllReq = tx.objectStore('cache').getAll();
          getAllReq.onsuccess = () => {
            const rows = getAllReq.result ?? [];
            rqCacheEntryCount = rows.length;
            const serialized = JSON.stringify(rows);
            rqCachePhiHits = markers.filter((m) => serialized.includes(m));
            rqCacheClinicAHits = serialized.includes(bizA);
          };
          tx.oncomplete = () => {
            idb.close();
            resolve();
          };
          tx.onerror = () => {
            idb.close();
            resolve();
          };
        };
      });
    }

    return {
      swControlled: Boolean(navigator.serviceWorker.controller),
      apiCachePhiHits,
      apiCacheClinicAHits,
      apiCacheEntryCount,
      rqCachePhiHits,
      rqCacheClinicAHits,
      rqCacheEntryCount,
    };
  }, { markers: PHI_MARKERS, bizA: BIZ_A });
}

describe('WP-03 (DEF-05): PWA PHI cache policy & switchBusiness/logout purge', () => {
  let certDir: string;
  let httpServer: http.Server;
  let tlsServer: https.Server;
  let pacServer: http.Server;
  let browser: any;
  let baseUrl: string;
  let signedOut = false;

  let snapAfterWorkflow: StorageSnap;
  let snapAfterSwitchBusiness: StorageSnap;
  let snapAfterLogout: StorageSnap;
  let switchMechanism = 'not_found';
  let logoutMechanism = 'not_found';

  beforeAll(async () => {
    execSync('npx vite build', {
      cwd: ROOT,
      stdio: 'pipe',
      env: {
        ...process.env,
        VITE_SUPABASE_URL: `https://${HARNESS_HOST}`,
        VITE_SUPABASE_ANON_KEY: 'r094-anon-key',
      },
    });

    certDir = await mkdtemp(join(tmpdir(), 'hc-pwa-wp03-'));
    const { key, cert } = await ensureCert(certDir);
    const [keyPem, certPem] = await Promise.all([readFile(key), readFile(cert)]);

    const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://local');
      const reqPath = url.pathname;
      const json = (status: number, body: unknown, extra: Record<string, string> = {}) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          'access-control-allow-origin': '*',
          'access-control-allow-headers': '*',
          'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
          ...extra,
        });
        res.end(JSON.stringify(body));
      };

      if (req.method === 'OPTIONS') {
        json(200, {});
        return;
      }

      if (reqPath === '/auth/v1/user') {
        if (signedOut) {
          json(401, { code: 401, msg: 'signed out' });
          return;
        }
        json(200, {
          id: USER_ID,
          aud: 'authenticated',
          role: 'authenticated',
          email: 'dr.gate@example.invalid',
          user_metadata: { full_name: 'Dr Synthetic Gate' },
        });
        return;
      }
      if (reqPath === '/auth/v1/token') {
        json(200, {
          access_token: makeFakeJwt(USER_ID, 'dr.gate@example.invalid'),
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh-synth',
          user: { id: USER_ID, email: 'dr.gate@example.invalid', role: 'authenticated' },
        });
        return;
      }
      if (reqPath === '/auth/v1/logout') {
        signedOut = true;
        json(204, '');
        return;
      }
      if (reqPath.startsWith('/rest/v1/rpc/')) {
        const fn = reqPath.slice('/rest/v1/rpc/'.length);
        json(200, fn === 'get_business_usage' || fn === 'get_usage_summary' ? {} : []);
        return;
      }
      if (reqPath.startsWith('/rest/v1/')) {
        const table = reqPath.slice('/rest/v1/'.length);
        const rowsAll = syntheticDatasets[table] ?? [];
        const bizFilter = url.searchParams.get('business_id');
        const filtered =
          bizFilter && bizFilter.startsWith('eq.')
            ? rowsAll.filter((r) => !('business_id' in r) || r.business_id === bizFilter.slice(3))
            : rowsAll;
        const wantsObject = (req.headers.accept ?? '').includes('application/vnd.pgrst.object+json');
        if (wantsObject) {
          json(200, filtered[0] ?? null);
          return;
        }
        json(200, filtered, { 'content-range': `0-${Math.max(0, filtered.length - 1)}/${filtered.length}` });
        return;
      }

      const rel = reqPath === '/' ? 'index.html' : reqPath.slice(1);
      let filePath = resolve(join(DIST_DIR, rel));
      if (!filePath.startsWith(resolve(DIST_DIR))) {
        json(403, { error: 'forbidden' });
        return;
      }
      try {
        const st = await stat(filePath);
        if (!st.isFile()) throw new Error('not file');
      } catch {
        filePath = join(DIST_DIR, 'index.html');
      }
      const headers: Record<string, string> = {
        'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
      };
      if (rel === 'sw.js') {
        headers['cache-control'] = 'no-cache';
        headers['service-worker-allowed'] = '/';
      }
      res.writeHead(200, headers);
      res.end(await readFile(filePath));
    };

    httpServer = http.createServer(handler);
    tlsServer = https.createServer({ key: keyPem, cert: certPem }, handler);
    await new Promise<void>((r) => tlsServer.listen(0, '127.0.0.1', r));
    const tlsPort = (tlsServer.address() as net.AddressInfo).port;

    pacServer = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://pac');
      if (u.pathname === '/proxy.pac') {
        res.writeHead(200, { 'content-type': 'application/x-ns-proxy-autoconfig' });
        res.end(
          `function FindProxyForURL(url, host) { if (host === '${HARNESS_HOST}') return 'PROXY 127.0.0.1:${(pacServer.address() as net.AddressInfo).port}'; return 'DIRECT'; }`,
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    pacServer.on('connect', (req, clientSocket, head) => {
      const [host] = (req.url ?? '').split(':');
      if (host !== HARNESS_HOST) {
        clientSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        clientSocket.destroy();
        return;
      }
      const upstream = net.connect(tlsPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head?.length) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((r) => pacServer.listen(0, '127.0.0.1', r));
    const pacUrl = `http://127.0.0.1:${(pacServer.address() as net.AddressInfo).port}/proxy.pac`;

    await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(httpServer.address() as net.AddressInfo).port}`;

    browser = await launchBrowser({ pacUrl } as any);
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();

    const tokenKey = 'sb-r094-auth-token';
    const sessionObj = {
      access_token: makeFakeJwt(USER_ID, 'dr.gate@example.invalid'),
      refresh_token: 'refresh-synth',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: 'bearer',
      user: { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'dr.gate@example.invalid' },
    };
    await page.goto(`${baseUrl}/login`, { waitUntil: 'load' });
    await page.evaluate(
      ([k, v]: [string, string]) => {
        if (!localStorage.getItem(k)) localStorage.setItem(k, v);
      },
      [tokenKey, JSON.stringify(sessionObj)],
    );

    await page.goto(`${baseUrl}/healthcare/patients`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 15_000 });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);

    for (const route of ['/healthcare/patients', '/healthcare/consultation', '/healthcare/lab', '/healthcare/billing']) {
      const link = page.locator(`a[href="${route}"]:visible`).first();
      if ((await link.count()) > 0) {
        await link.click();
        await page.waitForTimeout(1200);
      } else {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(1000);
      }
    }
    await page.waitForTimeout(800);
    snapAfterWorkflow = await inspectStorage(page);

    const bizBtn = page.locator('button:visible', { hasText: 'Clinic A Synthetic' }).first();
    if ((await bizBtn.count()) > 0) {
      await bizBtn.click();
      await page.waitForTimeout(300);
      const bizBOption = page.locator('button:visible', { hasText: 'Clinic B Synthetic' }).first();
      if ((await bizBOption.count()) > 0) {
        await bizBOption.click();
        switchMechanism = 'ui_business_switcher';
      }
    }
    await page.waitForTimeout(1200);
    snapAfterSwitchBusiness = await inspectStorage(page);

    const userMenuBtn = page.locator('header button:visible').last();
    if ((await userMenuBtn.count()) > 0) {
      await userMenuBtn.click();
      await page.waitForTimeout(300);
    }
    const signOutBtn = page.locator('button:visible', { hasText: /sign out|log out/i }).first();
    if ((await signOutBtn.count()) > 0) {
      await signOutBtn.click();
      logoutMechanism = 'ui_signout_button';
    }
    await page.waitForTimeout(1200);
    snapAfterLogout = await inspectStorage(page);

    await ctx.close();
  });

  afterAll(async () => {
    await browser?.close();
    httpServer?.close();
    tlsServer?.close();
    pacServer?.close();
    if (certDir) await rm(certDir, { recursive: true, force: true });
  });

  it('stores 0 PHI markers in ledgr-api-cache and ledgr-rq-cache after 4-page clinical navigation', () => {
    expect(snapAfterWorkflow.swControlled).toBe(true);
    expect(snapAfterWorkflow.apiCachePhiHits).toEqual([]);
    expect(snapAfterWorkflow.rqCachePhiHits).toEqual([]);
  });

  it('purges ledgr-api-cache and ledgr-rq-cache on switchBusiness (Clinic A -> Clinic B) with 0 PHI markers remaining', () => {
    expect(switchMechanism).toBe('ui_business_switcher');
    expect(snapAfterSwitchBusiness.apiCachePhiHits).toEqual([]);
    expect(snapAfterSwitchBusiness.apiCacheClinicAHits).toEqual([]);
    expect(snapAfterSwitchBusiness.rqCachePhiHits).toEqual([]);
    expect(snapAfterSwitchBusiness.rqCacheClinicAHits).toBe(false);
  });

  it('keeps 0 PHI markers in ledgr-api-cache and ledgr-rq-cache after logout', () => {
    expect(logoutMechanism).toBe('ui_signout_button');
    expect(snapAfterLogout.apiCachePhiHits).toEqual([]);
    expect(snapAfterLogout.rqCachePhiHits).toEqual([]);
    expect(snapAfterLogout.apiCacheEntryCount).toBe(0);
    expect(snapAfterLogout.rqCacheEntryCount).toBe(0);
  });
});

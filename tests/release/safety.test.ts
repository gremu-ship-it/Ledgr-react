import { expect } from 'vitest';
import { mkdtemp, writeFile, mkdir, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertLocalOnly, removeOwnedDirectory } from './safety.mjs';
import { evidenceExit, suites } from './gate.mjs';
import { evidenceSuite, safeError } from './evidence';
import { readdirSync } from 'node:fs';
// @ts-ignore — ESM .mjs modules have no ambient declaration under this config
import { launchBrowser, launchPersistent } from '../browser/browser-runtime.mjs';
const test=evidenceSuite('harness-safety');
const meta=(id:string,expected:string)=>({id,expected,source:'tests/release/safety.mjs',remediation:'R13',productionVerificationRequired:false,layer:'local harness self-test'});
test(meta('HARNESS.LOCAL','Empty configuration is local only'),()=>expect(()=>assertLocalOnly({},[])).not.toThrow());
for(const environment of ['production','staging','test'])test(meta(`HARNESS.REFUSE.${environment}`,'No remote target is accepted even if named test/staging'),()=>expect(()=>assertLocalOnly({LEDGR_TEST_ENV:environment},[])).toThrow());
test(meta('HARNESS.REFUSE.URL','External database URL/host and extra command arguments refused'),()=>{
  for(const name of [
    'DATABASE_URL','PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGHOSTADDR','PGSERVICE','PGSERVICEFILE',
    'R13_DATABASE_URL','R13_SUPABASE_URL','POSTGRES_URL','POSTGRES_PRISMA_URL','POSTGRES_URL_NON_POOLING',
    'SUPABASE_URL','SUPABASE_DB_URL','SUPABASE_API_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_ACCESS_TOKEN','SUPABASE_DB_PASSWORD','SUPABASE_JWT_SECRET','VITE_SUPABASE_URL',
    'VITE_SUPABASE_ANON_KEY','VITE_SUPABASE_SERVICE_ROLE_KEY','NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_ANON_KEY',
  ]) expect(()=>assertLocalOnly({[name]:'synthetic'},[])).toThrow();
  expect(()=>assertLocalOnly({},['--production'])).toThrow();
});
test({...meta('HARNESS.BROWSER.PROXY-URL','The real-browser runtime rejects loopback proxy URLs with query strings or fragments, including empty delimiters, before Chromium can launch'),source:'tests/browser/browser-runtime.mjs',layer:'harness browser-egress self-test'},async()=>{
  for(const proxyUrl of ['http://127.0.0.1:54321/?unexpected=1','http://127.0.0.1:54321/?']) {
    await expect(launchBrowser({proxyUrl} as any))
      .rejects.toThrow('R13 browser runtime rejected a non-loopback proxy endpoint.');
  }
  for(const proxyUrl of ['http://127.0.0.1:54321/#unexpected','http://127.0.0.1:54321/#']) {
    await expect(launchPersistent('/synthetic-profile',{proxyUrl} as any))
      .rejects.toThrow('R13 browser runtime rejected a non-loopback proxy endpoint.');
  }
});
test(meta('HARNESS.CLEANUP','Only a generated direct child with matching owner marker can be removed'),async()=>{
  const parent=await mkdtemp(join(tmpdir(),'r13-safety-'));
  try {
    const own=await mkdtemp(join(parent,'ledgr-r13-'));await writeFile(join(own,'.r13-owner'),'synthetic-nonce');
    const foreign=join(parent,'foreign');await mkdir(foreign);await writeFile(join(foreign,'.r13-owner'),'synthetic-nonce');
    await expect(removeOwnedDirectory(foreign,parent,'synthetic-nonce')).rejects.toThrow();
    await expect(removeOwnedDirectory(own,parent,'wrong')).rejects.toThrow();
    await access(foreign);await access(own);
    await removeOwnedDirectory(own,parent,'synthetic-nonce');await expect(access(own)).rejects.toThrow();
    await access(foreign);
  } finally { await rm(parent,{recursive:true}); }
});
test(meta('HARNESS.GATE','A FAIL/blocked/missing/unknown/not-applicable-only result never gives green exit'),()=>{
  expect(evidenceExit([{status:'PASS'}])).toBe(0);
  expect(evidenceExit([{status:'PASS'},{status:'FAIL'}])).toBe(1);
  expect(evidenceExit([{status:'PASS'},{status:'BLOCKED'}])).toBe(2);
  expect(evidenceExit([])).toBe(2);expect(evidenceExit([{status:'NOT VERIFIED'}])).toBe(2);
  expect(evidenceExit([{status:'NOT APPLICABLE'}])).toBe(2);
});
test(meta('HARNESS.REDACTION','Unexpected error payloads are omitted; only SQLSTATE/numeric observations retained'),()=>{
  expect(safeError(new Error('synthetic-private-token-and-customer-payload'))).not.toContain('synthetic-private');
  expect(safeError({code:'42501',message:'synthetic-private'})).toBe('Database SQLSTATE 42501');
  expect(safeError({actual:'synthetic-private',expected:'another-private'})).not.toContain('private');
});
test(meta('HARNESS.DISCOVERY','Every release suite has an expected evidence artifact'),()=>{
  expect(Object.keys(suites).sort()).toEqual(
    readdirSync('tests/release').filter(n=>n.endsWith('.test.ts') && !n.startsWith('healthcare-')).sort(),
  );
});

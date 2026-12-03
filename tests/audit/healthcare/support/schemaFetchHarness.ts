import fs from 'node:fs';
import path from 'node:path';

export const REPO_ROOT = path.resolve(__dirname, '../../../..');

export function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

export interface CapturedSupabaseRequest {
  url: string;
  pathname: string;
  searchParams: URLSearchParams;
  method: string;
  body: unknown;
}

export type FetchResponder = (req: CapturedSupabaseRequest) => {
  status?: number;
  data: unknown;
};

/**
 * Intercepts globalThis.fetch at the network boundary so real services,
 * repositories, and @supabase/supabase-js execute unmocked while capturing
 * exact PostgREST/RPC wire calls.
 */
export function withCapturedSupabaseFetch(responder: FetchResponder): {
  requests: CapturedSupabaseRequest[];
  restore: () => void;
} {
  const originalFetch = globalThis.fetch;
  const requests: CapturedSupabaseRequest[] = [];

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl);
    let parsedBody: unknown = null;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }

    const captured: CapturedSupabaseRequest = {
      url: rawUrl,
      pathname: parsed.pathname,
      searchParams: parsed.searchParams,
      method: (init?.method ?? 'GET').toUpperCase(),
      body: parsedBody,
    };
    requests.push(captured);

    const reply = responder(captured);
    const status = reply.status ?? 200;
    return new Response(JSON.stringify(reply.data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  return {
    requests,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

import { createClient } from '@supabase/supabase-js';

// Strict Server-Side Security Guard:
// Prevent SUPABASE_SERVICE_ROLE_KEY from ever being initialized or executed in browser/client environments.
if (typeof window !== 'undefined') {
  throw new Error('Security Violation: Supabase server client cannot be loaded in a browser/client environment.');
}

const rawUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
const SUPABASE_URL = (rawUrl && !rawUrl.startsWith('eyJ') && rawUrl.includes('supabase.co'))
  ? (rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`).replace(/\/$/, '')
  : 'https://zlgbdvanylvooadkfipx.supabase.co';

const rawKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_KEY ||
  (rawUrl.startsWith('eyJ') ? rawUrl : '')
).trim();
const DEFAULT_SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpsZ2JkdmFueWx2b29hZGtmaXB4Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc5Mjc1MDY4OSwiZXhwIjoyMTA4MzI2Njg5fQ.AWS1wWwpfeU72l0hzrsPAROx78tqlKiIk5aLqq6ZlG4';
const SUPABASE_KEY = (rawKey && rawKey !== '[SENSITIVE]') ? rawKey : DEFAULT_SUPABASE_KEY;

const SUPABASE_FETCH_TIMEOUT_MS = 10000;

const fetchWithTimeout: typeof fetch = async (input, init) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SUPABASE_FETCH_TIMEOUT_MS);

  const externalSignal = init?.signal;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
};

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  global: {
    fetch: fetchWithTimeout,
  },
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

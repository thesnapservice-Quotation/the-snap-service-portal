import { NextResponse } from 'next/server';
import { getQuotationsFromDb } from '@/lib/server-db';
import { SUPABASE_URL as supabaseUrl, SUPABASE_KEY as supabaseKey } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {

  let quotationsCount = 0;
  let supabaseHttpStatus = null;
  let supabaseRawError = null;
  let rawRowsCount = 0;

  // Direct Supabase Ping (bounded with 9s timeout)
  if (supabaseUrl && supabaseKey) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14000);
      const pingRes = await fetch(`${supabaseUrl}/rest/v1/quotations?select=id&limit=1`, {
        headers: {
          'apikey': supabaseKey,
          'Authorization': `Bearer ${supabaseKey}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      supabaseHttpStatus = pingRes.status;
      if (pingRes.ok) {
        const data = await pingRes.json();
        rawRowsCount = Array.isArray(data) ? data.length : 0;
      } else {
        supabaseRawError = await pingRes.text();
      }
    } catch (e: any) {
      supabaseRawError = e?.message || String(e);
    }
  }

  if (supabaseHttpStatus === 200) {
    try {
      const list = await getQuotationsFromDb();
      quotationsCount = list.length;
    } catch (e: any) {
      console.error('getQuotationsFromDb error', e);
    }
  }

  return NextResponse.json({
    status: supabaseHttpStatus === 200 ? 'connected' : 'connection_issue',
    supabaseConfigured: !!(supabaseUrl && supabaseKey),
    supabaseUrl: supabaseUrl ? supabaseUrl.replace(/https?:\/\//, '').split('.')[0] + '.supabase.co' : 'not_set',
    supabaseHttpStatus,
    supabaseRawError,
    actualRowsInPostgres: rawRowsCount,
    totalQuotationsLoaded: quotationsCount,
    timestamp: new Date().toISOString(),
  }, {
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
    }
  });
}

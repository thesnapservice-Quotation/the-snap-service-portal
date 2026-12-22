import { NextResponse } from 'next/server';
import { Quotation } from '@/lib/types';
import { getQuotationsFromDb, saveQuotationToDb, DatabaseUnavailableError } from '@/lib/server-db';
import { handleConditionalGet } from '@/lib/http-cache';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
};

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const workspaceId =
      url.searchParams.get('workspaceId') ||
      request.headers.get('x-workspace-id') ||
      url.searchParams.get('userId') ||
      request.headers.get('x-user-id') ||
      undefined;

    const quotations = await getQuotationsFromDb(workspaceId);
    return handleConditionalGet(request, { success: true, quotations });
  } catch (err) {
    const status = err instanceof DatabaseUnavailableError ? 503 : 500;
    return NextResponse.json(
      { success: false, dbOffline: status === 503, error: 'Failed to fetch quotations from database' },
      { status, headers: NO_CACHE_HEADERS }
    );
  }
}

export async function POST(request: Request) {
  try {
    const quotation = (await request.json()) as Quotation;
    if (!quotation || (!quotation.id && !quotation.quotationNumber)) {
      return NextResponse.json({ error: 'Invalid quotation payload' }, { status: 400, headers: NO_CACHE_HEADERS });
    }

    const saved = await saveQuotationToDb(quotation);
    return NextResponse.json({ success: true, quotation: saved }, { headers: NO_CACHE_HEADERS });
  } catch (err) {
    const status = err instanceof DatabaseUnavailableError ? 503 : 500;
    return NextResponse.json(
      { success: false, dbOffline: status === 503, error: 'Failed to save quotation to database' },
      { status, headers: NO_CACHE_HEADERS }
    );
  }
}

import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  await context.params;
  return NextResponse.json({ cid: 'bafy-test-cid' });
}

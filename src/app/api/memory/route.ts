import { NextRequest, NextResponse } from 'next/server';
import { db, DEFAULT_USER_ID } from '@/lib/db';

export const runtime = 'nodejs';

export async function GET() {
  const userId = DEFAULT_USER_ID;
  const facts = db.prepare('SELECT id, text, created_at FROM memory_facts WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(userId);
  return NextResponse.json({ facts });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const rawText = typeof body?.text === 'string' ? body.text.trim() : '';

    if (rawText.length < 3 || rawText.length > 300) {
      return NextResponse.json({ error: 'Memory fact must be between 3 and 300 characters.' }, { status: 400 });
    }

    const userId = DEFAULT_USER_ID;
    const countRow = db.prepare('SELECT COUNT(*) as count FROM memory_facts WHERE user_id = ?').get(userId) as { count: number };
    if (countRow && countRow.count >= 30) {
      return NextResponse.json({ error: 'Memory storage limit reached (30 facts maximum).' }, { status: 409 });
    }

    const id = `mem_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    db.prepare('INSERT INTO memory_facts (id, user_id, text) VALUES (?, ?, ?)').run(id, userId, rawText);

    return NextResponse.json({ success: true, fact: { id, text: rawText } }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to save memory fact.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const userId = DEFAULT_USER_ID;
  const { searchParams } = new URL(req.url);
  const factId = searchParams.get('id');

  if (factId === 'all') {
    db.prepare('DELETE FROM memory_facts WHERE user_id = ?').run(userId);
    return NextResponse.json({ success: true, deleted: 'all' });
  }

  if (factId) {
    db.prepare('DELETE FROM memory_facts WHERE id = ? AND user_id = ?').run(factId, userId);
    return NextResponse.json({ success: true, deleted: factId });
  }

  return NextResponse.json({ error: 'Missing fact id' }, { status: 400 });
}

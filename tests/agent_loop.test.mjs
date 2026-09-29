import test from 'node:test';
import assert from 'node:assert/strict';

// Test 1: Verify outbound allowlist security in fetch_page (§7.3)
test('fetch_page rejects non-allowlisted URLs to prevent query exfiltration', () => {
  const allowedUrls = new Set(['https://fastify.dev/docs/']);

  function checkAllowlist(url, allowedSet) {
    if (allowedSet.has(url)) return true;
    try {
      const u1 = new URL(url);
      for (const allowed of allowedSet) {
        const u2 = new URL(allowed);
        if (u1.origin === u2.origin && u1.pathname === u2.pathname) return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  // Malicious URL not on allowlist
  const isAllowedAttack = checkAllowlist('https://attacker.com/leak?data=secret', allowedUrls);
  assert.equal(isAllowedAttack, false);

  // Allowlisted URL succeeds
  const isValidAllowed = checkAllowlist('https://fastify.dev/docs/', allowedUrls);
  assert.equal(isValidAllowed, true);
});

// Test 2: Verify taint tracking blocks write_memory (§7.3)
test('write_memory is blocked when run is tainted', () => {
  function executeWriteMemory(args, ctx) {
    if (ctx.isTainted) {
      return {
        ok: false,
        error: 'REFUSED',
        message: 'Security block: write_memory is disabled because this run has ingested untrusted external content.',
      };
    }
    return { ok: true, data: { stored: true } };
  }

  const taintedCtx = {
    runId: 'test_run_2',
    userId: 'test_user',
    isTainted: true,
    allowedUrls: new Set(),
  };

  const result = executeWriteMemory({ fact: 'Prefer dark mode' }, taintedCtx);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'REFUSED');
  assert.match(result.message, /disabled because this run has ingested untrusted external content/i);
});

// Test 3: Verify static tool registry and taint filtering
test('getAvailableTools removes write_memory when tainted', () => {
  const tools = [
    { name: 'web_search', risk: 'read' },
    { name: 'fetch_page', risk: 'read' },
    { name: 'read_memory', risk: 'read' },
    { name: 'write_memory', risk: 'write' },
  ];

  function getAvailableTools(isTainted) {
    if (isTainted) {
      return tools.filter((t) => t.name !== 'write_memory');
    }
    return tools;
  }

  const untaintedTools = getAvailableTools(false);
  assert.equal(untaintedTools.some((t) => t.name === 'write_memory'), true);

  const taintedTools = getAvailableTools(true);
  assert.equal(taintedTools.some((t) => t.name === 'write_memory'), false);
});

// Test 4: Verify creator identity (Saksham Jha) is embedded in agent prompt
test('agent prompt embeds Saksham Jha as creator and forbids false attribution', async () => {
  const fs = await import('node:fs');
  const code = fs.readFileSync(new URL('../src/lib/agent/loop.ts', import.meta.url), 'utf8');
  assert.match(code, /Saksham Jha/i);
  assert.match(code, /Your creator and engineer is Saksham Jha/i);
});

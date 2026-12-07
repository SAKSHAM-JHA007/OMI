import fs from 'node:fs';

/**
 * Loads Render Secret Files (/etc/secrets/render.env or /etc/secrets/.env) into process.env
 * if GEMINI_API_KEY is not already set via Environment Variables.
 */
export function loadRenderSecretsIfPresent(): void {
  if (process.env.GEMINI_API_KEY || process.env.PRIMARY_MODEL?.toLowerCase() === 'mock') {
    return;
  }
  const secretPaths = ['/etc/secrets/render.env', '/etc/secrets/.env'];
  for (const filePath of secretPaths) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        if (key && !process.env[key]) {
          process.env[key] = val;
        }
      }
    } catch {
      // ignore unreadable secret paths
    }
  }
}

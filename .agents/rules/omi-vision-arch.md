# OMI Vision & SmartCam Architecture Rules
1. **Stack Compliance:** Use Next.js (App Router or Pages Router matching existing repo), React, CSS/Tailwind matching the repo styling, and Node.js backend routes.
2. **Security Mandate:** NEVER expose `GEMINI_API_KEY` or OAuth tokens on the client. All Gemini API/SDK calls MUST run inside server-side API routes.
3. **Model Selection:** Use `gemini-3-flash` (or `gemini-4-hydrogen` if configured in `.env`) with Structured Outputs (`responseSchema`) and Google Search Grounding for hardware/product spec verification.
4. **UI/UX Consistency:** Match OMI's dark Jarvis aesthetic (`#050A14` / `#030405` background, `#00E5FF` subtle cyan reticle accents, clean sans-serif/monospace typography). No bloated cards or extra navigation bars.
5. **Non-Destructive Extension:** Do not refactor existing Email, Voice, or Memory core modules. Register Vision Search as a pluggable tool in the existing agent orchestrator.

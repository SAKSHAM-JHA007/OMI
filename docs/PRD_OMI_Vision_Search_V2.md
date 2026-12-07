# Product Requirements Document (PRD v2.0)
## Feature: OMI Vision Search & SmartCam Edge Intelligence
**Parent Product:** OMI — One Mind Intelligence  
**IDE Environment:** Google Antigravity IDE  
**Version:** 2.0 (Complete Technical & Implementation Blueprint)  
**Status:** Implemented on `Camfeature`  

---

## 1. Product Vision & Alignment
Extend OMI’s multimodal intelligence by integrating **OMI Vision Search** and **SmartCam** capabilities into OMI's existing personal AI operating assistant architecture (`Understand → Think → Plan → Execute → Respond`).

* **Core Capabilities:**
  1. **Instant Object & Specification Lookup (Cloud Multimodal):** Point the camera at any physical object, electronic component, hardware device, or botanical specimen to retrieve its exact **name, manufacturer/origin, category, and structured technical specifications** via Gemini Multimodal + Google Search Grounding.
  2. **Teachable Edge Vision (SmartCam Workflow):** Execute browser-based transfer/edge learning (*Define → Collect → Train → Test → Act*) for continuous, low-latency custom visual checks (e.g., waste sorting, PPE helmet checks, attendance, plant health), automatically escalating unknown objects (`< 70%` confidence) to Gemini Vision Search.
* **Architectural Preservation:**
  * Built strictly as a modular toolset and collapsible HUD lens within OMI’s existing **Next.js / React / Node.js** stack.
  * Preserves OMI’s dark, minimalist, cyan/blue (`#00E5FF`) Jarvis-inspired interface without adding dashboard clutter or modifying existing Email, Web Research, or Core Voice modules.

---

## 2. User Stories & Acceptance Criteria

| ID | User Story | Acceptance Criteria |
| :--- | :--- | :--- |
| **US-01** | As a user, I can trigger Vision Search via a HUD lens button or voice command (*"OMI, identify this"*). | Camera opens cleanly; voice trigger automatically activates frame capture. |
| **US-02** | As a user, I receive the exact object name and structured technical specifications after scanning. | Returns valid JSON with `object_name`, `manufacturer_or_origin`, `category`, `summary`, `≥ 3` key-value `specifications`, and `recommended_actions`. |
| **US-03** | As a user, I hear OMI verbally summarize the scanned object while viewing its spec card. | OMI speaks the 1–2 sentence `summary` via TTS and injects the text context into active conversation memory. |
| **US-04** | As a user, I can ask contextual follow-ups about a scanned item (*"Draft an email ordering 5 of these"*). | Agent retains scanned object specs in session memory and passes them to Email/Research tools. |
| **US-05** | As a user, I can teach OMI custom visual classes locally and trigger automated actions. | Users can define classes, capture webcam samples, train in-browser, and trigger voice/email alerts on detection with automatic escalation when `< 70%`. |

---

## 3. Technical Architecture & Data Contracts

### 3.1 API Contract: `POST /api/vision/identify`
* Accepts `{ imageBase64, userQuery }` (and backward-compatible `{ image, query }`), plus optional `conversationId` and `localPrediction`.
* Enforces `<= 4MB` JPEG/PNG payload validation and strictly server-side Gemini inference (`responseMimeType: "application/json"`, `responseSchema`, Google Search Grounding).
* Returns `{ object_name, manufacturer_or_origin, brand_or_origin, category, confidence, summary, specifications, recommended_actions, conversationId }`.

### 3.2 Agentic Tool Declaration
* Registers `trigger_omi_vision_search` (`{ focus_query, auto_capture }`) and `scan_object_with_camera` (`{ query, auto_capture }`) in `src/lib/agent/tools/index.ts`.

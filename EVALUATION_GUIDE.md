# ResolveAI — Evaluation Guide

## 30-second pitch

ResolveAI turns an IT support request written in plain language into a reviewable, role-checked workflow. It previews the actions, asks for approval before consequential changes, executes only server-allowlisted tools, verifies the resulting database state, and records an audit trail. OpenAI can improve command interpretation, while deterministic local mode keeps the demo usable without an API key.

## Rubric evidence

| Evaluation area | What ResolveAI demonstrates | Where to see it |
| --- | --- | --- |
| **Technical Implementation** | React/TypeScript client; Express API; MongoDB persistence; Zod schemas; HTTP-only sessions; role and organization checks; idempotency; bounded retries and checkpoints; Socket.IO progress; CSV/PDF reports. | `src/App.tsx`, `server/app.ts`, `server/auth.ts`, `server/intent.ts`, `server/workflows.ts`, `server/tools.ts`, `server/models.ts` |
| **Innovation & Originality** | Intent is converted into a typed plan before execution. The model cannot run arbitrary code or query MongoDB; the server chooses only allowlisted actions. The same documented intents work in deterministic local mode. | `server/intent.ts`, `server/workflows.ts`, Command Center **HOW IT WORKS** and **GUARDRAILS** panels |
| **Problem Solving & Impact** | One command can search and group tickets, identify SLA risk, recommend an engineer by skills and capacity, or create an operational report. This targets repeated helpdesk navigation and manual handoffs. | Dashboard, Tickets, Engineers, Reports, and Workflow Monitor pages |
| **User Experience** | The user sees the plan and action results, gets a clarification when needed, and can follow live progress. Navigation and views respect account roles; the interface also supports light/dark themes and narrow screens. | Sign in with each demo role; use the Command Center and Workflow Monitor |
| **Scalability & Feasibility** | Organization IDs scope records; Mongo indexes support common lookups; server modules separate authorization, planning, tools, persistence, and audit. The OpenAI provider is optional, so the core demo has no model-service dependency. | `server/models.ts`, `server/auth.ts`, `server/tools.ts`, `server/workflows.ts`, `.env.example` |
| **Presentation & Demo** | The workflow is easy to narrate end to end: request → plan → approval → execution → verification → audit. Seeded records make a repeatable local demonstration possible. | Follow the three-minute run of show below |

## Three-minute demo

### Before presenting

1. Start MongoDB, then run `npm install`, `npm run seed`, and `npm run dev` from the project folder.
2. Open `http://localhost:5173` and sign in as `manager@resolveai.demo` with password `ResolveAI!2026`.
3. Leave `OPENAI_API_KEY` unset for a predictable local demo. The Command Center labels the provider as **Local deterministic demo**.

### Run of show

1. **0:00–0:25 — Establish the problem.** Show the live queue, overdue count, and engineer capacity on Overview. Explain that a manager normally has to search, filter, and cross-check these views manually.
2. **0:25–0:55 — State the goal.** In Command Center enter: `Assign critical network tickets to available network engineers.` Select **Build workflow**.
3. **0:55–1:25 — Show the safety and planning.** Point out the typed plan, proposed steps, ticket preview, engineer recommendations, approval requirement, and the local provider label. Explain that generated intent cannot call arbitrary tools.
4. **1:25–2:00 — Execute with approval.** Select **Approve & execute**. Show the step states as they update, then the verified result.
5. **2:00–2:35 — Prove the change.** Open the resulting ticket or intent view, then Action History. Point to the actor, action, target, outcome, and timestamp.
6. **2:35–3:00 — Close on impact and feasibility.** Show Reports or the Workflow Monitor. Explain that the app runs locally with MongoDB and can use the OpenAI provider when a server-side key is configured.

## Claims to keep precise

- Describe expected operational benefits; there is no measured before/after time-saved benchmark in this project.
- OpenAI integration is optional and implemented server-side. A live provider request requires a valid API key and is not claimed as part of the local demo.
- The project demonstrates organization-scoped data and approval controls, but it is a challenge/demo application—not a turnkey integration with an external ticketing product.
- The automated API/workflow suite is in `tests/app.test.ts`; it requires a local MongoDB service. Run it with `npm test` when that service is available.

## Useful commands

```bash
npm run typecheck
npm test
npm run build
```

Do not run `npm run seed` against production data; it recreates the seeded `resolve-demo` organization.

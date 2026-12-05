# ResolveAI

ResolveAI is an intent based IT helpdesk application for the WD-05 WebIntentOS challenge. Staff can describe a helpdesk task in natural language, review the generated plan, approve consequential changes, and verify results against MongoDB.

> **Tagline:** Don’t navigate. Just tell ResolveAI what you need.

## What it does

- Interprets the documented helpdesk commands in a deterministic local demo mode. If `OPENAI_API_KEY` is configured, the server uses the official OpenAI Node SDK and Responses API to return a strict, validated intent object. The interface labels the active mode and reports a local fallback if the provider request fails.
- Turns the intent into a short workflow made only from server defined actions. Workflows are stored in MongoDB and show a preview, approval status, live step state, verification, and retry checkpoints.
- Enforces roles and organization scope in the API. Sessions use HTTP only, SameSite cookies; unsafe requests must come from the configured client origin.
- Includes helpdesk tickets, engineer capacity, SLA views, a workflow monitor, role administration, action history, analytics, and downloadable PDF and CSV reports.
- Seeds a realistic, immediately usable demo workspace with four roles, nine engineers, 30 tickets, and action history.

## Stack

React 19, Vite, TypeScript, Tailwind CSS, React Router, Zustand, TanStack Query, Recharts, Lucide, Socket.IO; Node.js, Express, TypeScript, MongoDB/Mongoose, Zod, JWT, bcryptjs, Helmet, rate limiting, PDFKit, Vitest, and Supertest.

## Architecture

```text
React app ── HTTP-only session cookie ── Express API ── MongoDB
    │                                      │
    └──── Socket.IO workflow progress ─────┤
                                           ├── strict intent provider
                                           ├── validated workflow planner
                                           ├── allowlisted action registry
                                           └── audit + state verification
```

The model can classify a command; it cannot run code or query the database. Server code validates the intent and constructs a workflow from the allowlisted registry. Every write is authorized again at execution time. Assignment recommendations use skill match, live availability, current active workload, remaining capacity, and a stable name tie break. Read-only steps can retry a bounded number of times. Completed steps are retained when a later step fails.

See the server modules in `server/` for the request flow, persistence models, role boundaries, and failure handling. The evaluation walkthrough and rubric mapping are in [EVALUATION_GUIDE.md](EVALUATION_GUIDE.md).

## Local setup

Requirements: Node.js 22 or newer, npm, and a reachable MongoDB instance. The default connection is `mongodb://127.0.0.1:27017/resolveai`.

```powershell
npm install
npm run seed
npm run dev
```

Open `http://localhost:5173`. The Vite server proxies `/api` and `/socket.io` to the Express API on port 4000. The seed command only clears and recreates records belonging to the `resolve-demo` organization; do not run it against a production database.

For environment overrides, copy `.env.example` to `.env` and set a long random `JWT_SECRET`. `OPENAI_API_KEY` is optional. Without it, the local deterministic demo provider is used. To configure the real provider, set `OPENAI_API_KEY` on the server and optionally set `OPENAI_MODEL`.

### Demo accounts

All accounts use the local demo password `ResolveAI!2026`.

| Role | Email |
| --- | --- |
| Admin | `admin@resolveai.demo` |
| IT Manager | `manager@resolveai.demo` |
| Engineer | `engineer@resolveai.demo` |
| Employee | `employee@resolveai.demo` |

These accounts and password are for local demonstrations only. Do not seed them into a production workspace.

## Useful commands

```powershell
npm run dev          # Vite and Express together
npm run seed         # Rebuild only the resolve-demo organization
npm run typecheck    # Client and server TypeScript checks
npm test             # MongoDB backed API/workflow integration tests
npm run build        # Frontend production build and server compilation
npm start            # Start compiled API (MongoDB and production env required)
```

## Environment

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | Express port | `4000` |
| `CLIENT_URL` | Allowed browser origin(s), comma separated | `http://localhost:5173` |
| `MONGODB_URI` | MongoDB connection string | local `resolveai` database |
| `JWT_SECRET` | Session signing secret | development fallback only; mandatory in production |
| `OPENAI_API_KEY` | Server side OpenAI key | unset; enables local demo mode |
| `OPENAI_MODEL` | Responses API model | `gpt-5.5` |
| `NODE_ENV` | Runtime mode | `development` |

Never commit `.env`. Production sessions require HTTPS so the cookie can be marked `Secure`; keep the API key and MongoDB credentials only in the server environment.

## Sample commands

- “Show all critical network tickets.”
- “Find tickets pending for more than 24 hours.”
- “Show unassigned tickets in the IT department.”
- “Find available network engineers.”
- “Assign critical network tickets to available network engineers.”
- “Show overdue tickets grouped by department.”
- “Show tickets assigned to me.”
- “Show all software installation issues.”
- “Generate today’s IT support report.”
- “Compare this week’s tickets with last week’s tickets.”
- “Find engineers with the highest active workload.”
- “Show tickets approaching their SLA deadline.”
- “Create a high-priority network support ticket.”
- “Add a technical note to ticket TKT-1001: router reset tested.”
- “Resolve my assigned ticket TKT-1002.”

The command center has more examples and shows a confirmation step for bulk assignments. Admins can arm development-only scenarios for an engineer becoming unavailable or a transient read failure.

## Tests and limitation

The automated suite runs against the local MongoDB service and checks authentication, role and organization scoping, blocked-action audit, clarification, approval, verified assignment, idempotency, transient retry, checkpoint recovery, command parsing, and PDF/CSV report endpoints. The suite does not include Playwright browser automation. A live OpenAI request also requires a user supplied API key, so the provider path is implemented but not claimed as live tested.

The integration test cases are in `tests/app.test.ts`. For setup, a three-minute judge flow, rubric evidence, and precise claim boundaries, see [EVALUATION_GUIDE.md](EVALUATION_GUIDE.md).

## Deployment outline

Build with `npm run build`, deploy `dist/` to a static host, and run `dist-server/index.js` on a Node 22 service. Configure the static host or reverse proxy to forward `/api` and `/socket.io` to the API origin, set `CLIENT_URL` to the exact browser origin, and configure MongoDB, `JWT_SECRET`, `NODE_ENV=production`, and optional OpenAI values in the server environment. Do not run the demo seed in production. The trust boundaries are enforced in `server/auth.ts`, `server/intent.ts`, and `server/workflows.ts`.

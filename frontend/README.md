# PrintSafe frontend

React 19, TypeScript, Vite, Tailwind CSS, TanStack Query, Zustand, and React-PDF.

The frontend serves the public customer flow and the authenticated operator dashboard. It talks to the backend over `/api` and Socket.IO. See the [repository README](../README.md) for the system overview and the [audit verification record](../docs/audit-verification.md) for current browser and release evidence.

## Setup

```bash
cp .env.example .env
npm ci
npm run dev
```

Vite serves the app on `http://localhost:5173` and proxies development API traffic when `VITE_API_PROXY` is set. Run the backend on the configured API origin before signing in.

The dev and preview servers are pinned to port 5173 with `strictPort` because the backend allowlists exactly `FRONTEND_URL`. If port 5173 is already in use, stop the other server instead of letting Vite move to 5174; an unlisted origin is rejected by CORS.

## Environment

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | Backend API base URL, including the `/api` suffix |
| `VITE_WS_URL` | Socket.IO server origin |
| `VITE_DEFAULT_SHOP_SLUG` | Shop slug used by `/dashboard` when none is supplied |
| `VITE_API_PROXY` | Optional Vite development proxy target |

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start the Vite development server |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run the TypeScript project build without emitting |
| `npm run build` | Type-check and produce the production bundle in `dist/` |
| `npm run verify` | Lint, type-check, and build |
| `npm run preview` | Serve the production bundle locally |

The repository release gate runs this frontend verification together with the backend checks:

```bash
node ../scripts/verify.js
```

## Structure

| Path | Role |
|---|---|
| `src/router.tsx` | Routes and protected operator navigation |
| `src/pages/` | Landing, login, operator dashboard, customer session, and live status pages |
| `src/features/queue/` | Queue, history, settings, and PDF preview components |
| `src/features/shop/` | Shop profile, settings, and auth hooks |
| `src/lib/apiClient.ts` | Axios client with cookie and bearer authentication |
| `src/store/` | Zustand auth, shop, and UI state |
| `src/sockets/SocketProvider.tsx` | Authenticated Socket.IO connection |

Browser checks are not part of `npm test`; there is no frontend test runner. Use the documented browser acceptance flows in the audit verification record when changing operator or customer workflows.

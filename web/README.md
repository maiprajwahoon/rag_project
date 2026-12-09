# DocChat Web UI

Next.js App Router frontend for uploading documents (`.pdf`, `.docx`, `.txt`, `.md`) and chatting with them using cited answers.

## Environment variables

Copy `.env.example` to `.env.local` and point it at the FastAPI backend:

```bash
cp .env.example .env.local
```

```env
NEXT_PUBLIC_API_URL=http://localhost:8000
```

Requests are sent directly from the browser to the backend (including `X-Session-Id`) so large file uploads bypass Next.js / serverless body limits.

## Development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Checks & Production Build

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

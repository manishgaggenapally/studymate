# 🧠 StudyMate v2

**StudyMate v2** is a 100% local, multi-user PDF summarizer, grounded AI Q&A assistant, and active-recall study studio (flashcards & practice quizzes).

All document parsing, vector search, reranking, and LLM inference run locally—no cloud LLM APIs (OpenAI, Anthropic, Google) are ever used. Each visitor automatically gets their own isolated browser workspace (`X-Workspace-Id`) with rate limiting and concurrency protection built in.

---

## 🛠️ Tech Stack

- **Frontend (`/frontend`)**: Next.js (App Router), TypeScript (strict), Tailwind CSS, shadcn/ui, `react-pdf`, `react-markdown`, `mermaid`
- **Backend (`/backend`)**: Python 3.11+, FastAPI, SQLModel, SQLite, Docling, LanceDB, FlashRank, `httpx`
- **Local AI**: Ollama (`nomic-embed-text` for embeddings + `llama3.1:8b` for streaming Q&A & structured JSON)
- **Public Deployment**: Docker Compose + Caddy reverse proxy (automatic HTTPS & unbuffered SSE streaming)

---

## 🌐 Deploy for Public Access (Anyone Can Use It)

### Option A: One-Command Docker Compose (Recommended for any VPS / Cloud VM)

1. Copy the environment template:
   ```bash
   cp .env.example .env
   ```
   *(Optional: set `SITE_ADDRESS=studymate.yourdomain.com` in `.env` for automatic Let's Encrypt HTTPS, or leave `:80` to serve over your server's IP address.)*

2. Launch all services (`ollama`, `ollama-init`, `backend`, `frontend`, `caddy`):
   ```bash
   docker compose up -d --build
   ```

3. Open `http://YOUR_SERVER_IP` (or `https://studymate.yourdomain.com`).
   - Visitors automatically get isolated private notebooks stored under their browser workspace ID (`studymate_workspace_id`).
   - Caddy routes `/api/*` and `/health` straight to FastAPI with `flush_interval -1` for real-time SSE token streaming.

*(If deploying on a GPU server, add Docker NVIDIA GPU reservation to the `ollama` service in `docker-compose.yml` for faster inference.)*

---

## 💻 Local Development Setup

### 1. Local Ollama Models

```powershell
ollama serve
ollama pull nomic-embed-text
ollama pull llama3.1:8b
```

### 2. Backend (`/backend`)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .
uvicorn app.main:app --reload --port 8000
```

Run backend tests:

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -v
```

### 3. Frontend (`/frontend`)

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`. Next.js automatically proxies `/api/*` and `/health` to `http://127.0.0.1:8000` (configured via `BACKEND_INTERNAL_URL` in `next.config.ts`), or you can set `NEXT_PUBLIC_API_URL` if hosting frontend and backend on separate domains.

Verify frontend lint, typecheck, and build:

```powershell
cd frontend
npm run lint
npm run typecheck
npm run build
```



## Copyright

© 2026 Manish Reddy. All rights reserved.

StudyMate is publicly available for portfolio and educational
evaluation. The source code may not be copied, modified,
redistributed, or commercially used without prior written
permission from the copyright owner.

For permission to use this project, please contact the author.


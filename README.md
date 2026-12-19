# Leetcode Senpai (V2)

A personal tool to rebuild LeetCode skills. It auto-logs your solves, then
**coaches** them: it grows your library with community-vetted problems, trains
pattern recognition, turns every free-text note into structured signal with
an LLM coach, and schedules what to do next with FSRS spaced repetition + topic and
mistake weighting.

Auto-logging works by polling LeetCode's GraphQL API for your accepted
submissions — no browser extension.

### What V2 adds over V1
- **Discover engine** — import curated packs (NeetCode 150, Blind 75, Grind 75)
  or browse the whole problem set filtered to only highly-liked problems
  (like-ratio + vote thresholds). Smart expansion suggests the next great
  problem when you clear a topic.
- **Coaching layer (OpenAI GPT-5.6 Luna by default, Gemini optional)** — classifies what went wrong,
  generates per-problem hint ladders, grades from-memory recall against your own
  past code, writes a weekly report and per-topic playbooks. All off the
  critical path; degrades gracefully with no API key.
- **Pattern-recognition training**: pattern sprints and approach-recall reviews
  instead of full re-solves for short-interval cards.
- **Insights** — review forecast, mastery radar (now vs 30 days ago), pace
  projection, time-to-solve trends, failure-mode breakdown, mock score trend.
- **Mock interviews + gamification** — weekly 3-problem timed gauntlet with a
  score trend; weekly goals, daily XP, mastery moments.
- **FSRS** scheduler (swappable back to SM-2 via `SCHEDULER=sm2`).

## Fasanara focus

One switch (Settings > Senpai, `fasanara_focus`, on by default until the final round on 21 Dec 2026). On: Codi asks only
multiple choice questions (A to D) from `server/fasanara_bank.yaml` (checked against the take-home submission, nothing
recorded in the knowledge base), a practice page at `/companies/fasanara/quiz` (in the Companies section, with the rest of the take-home prep) asks the same
bank with wrong and unseen ones first and shares what has been answered, at twice the usual pace within the usual hours, and the wallpaper
makes and shows only posters of that bank. Off: system design questions and the earlier posters return; nothing is
deleted. A syllabus page at `/companies/fasanara/syllabus` lists what to study in order of importance, with a saved
Low/Medium/High confidence per topic that nothing else reads. No automatic switch-off. Code: `server/fasanara.py`.

## Senpai (learning planner and teacher)

**Senpai** owns learning evidence, curriculum sequencing, practice sessions, teaching interventions and
learning-time allocation. **Job Scout** owns the career target, experience evidence, job requirements, employer
research, applications and interview context. Senpai reads Job Scout's bounded brief
(`GET /api/senpai/context`, see the Job Scout README) and never writes career records. Code: `server/senpai/`.

- **Career target** — synced from Job Scout (Settings there → Career target) and mirrored into
  `settings.target_job` with `target_job_source: job_scout`; editing it here is refused while synced. Without
  `JOB_SCOUT_URL`/`JOB_SCOUT_TOKEN` (e.g. on a laptop) the target typed in Settings is used. A Job Scout outage
  keeps the last good copy.
- **Plan** (`senpai/plan`, every revision in `senpai_plans`) — weekly minutes, an allocation across Coding (DSA),
  System design, Behavioural and Role stack (the last two are outside the app), protected minimums, at most a
  few focus capabilities, objectives (some protected), and temporary, expiring overlays such as an imminent
  interview. Focus nudges the Today queue's new-problem choice.
- **Authority** (`server/senpai/policy.py`, pure) — automatic: activity selection, sessions, checkpoints, small
  focus changes, interview overlays within limits, and allocation moves damped by a learning rate × confidence,
  capped per ISO week and floored at protected minimums. Needs approval: undamped allocation changes, protected
  objectives, time commitments, protections and Senpai's own limits. Market signals become a focus only after
  persisting for N weeks *with fresh postings* — the same vacancies seen again are not new evidence. Limits live in
  Settings → Senpai's limits; the Charter there shapes teaching style but grants no permissions.
- **Capabilities** — status per DSA skill and system-design category from recorded evidence only: untested,
  practised (solved, technique unconfirmed), stale, needs a check, overdue, developing, demonstrated. Inactivity is
  unknown, never weakness; CV claims, job fit and model interpretations are never mastery.
- **Sessions** — assembled each day (and on demand) from existing material: due reviews, new problems,
  application checks, recovery lessons, Quickfire, system-design lessons and checks, design cases. The budget is
  split by the effective allocation; retention checks come first; stale/untested capabilities get a quick
  diagnostic before remedial work. Modes: mixed, retrieval, learn, interview (unassisted, capped runs). No fixed
  recipe. Shown on Today and in the Senpai tab; blocks tick off from recorded evidence.
- **Daily** — the scheduled review (below) now also receives the plan, capability statuses, earlier advice with
  outcomes and the charter. Its one adjustment becomes a tracked intervention (targets + intended outcome); up to
  two plan changes go through policy; tomorrow's session is prepared. Regeneration never re-executes changes.
- **Weekly** (configurable day) — sync Job Scout, add interview overlays, update sustained signals, and (with the
  model) propose explained, validated plan changes and up to two questions only you can answer.
- **Teaching** — "Teach me" on any capability: diagnose, explain, scaffold, use your projects as context; modes
  learn / independent (conceptual hints) / interview (clarifications). Bounded tools (find resources, inspect
  evidence, schedule a checkpoint, propose a focus). Help is logged and recorded as assistance on a run in
  progress; generated exercises are labelled unvalidated and never count as evidence. Needs the model.
- **Follow-through** — each intervention records whether it was tried (from evidence) and, after its check date,
  whether it helped; ineffective advice is fed back so it is revised, not repeated.
- **History** — every decision (`senpai_decisions`) with rationale, evidence ids, plan revisions and follow-up;
  a Markdown snapshot is rendered from the structured state (`GET /api/senpai/snapshot.md`).

API: `/api/senpai` (overview), `/today`, `/session`, `/changes`, `/proposals/{id}/approve|reject`,
`/questions/{id}`, `/interventions/{id}`, `/checkpoints`, `/capabilities/{id}`, `/teach`, `/sync`, `/weekly`,
`/history`, `/snapshot.md`; daily reviews at `/api/senpai/daily` (and the old `/api/coach/daily`).

### Daily review

Senpai reviews the previous completed local day at the configured time (default 00:05 in your timezone),
including up to 13 preceding days for trend context; the browser need not be open, the server must be running.
After downtime it checks the latest eligible day rather than bursting historical calls. Manual generation can
review a selected day or a labelled partial-day preview of today. Only process metadata enters the prompt —
never raw code, answer text, chat transcripts or assessment rubrics. Imported historical solves are not new
practice; repeated assessments are not additional practice. Evidence is capped at 240 records. Missing goals,
missing model keys, empty days and provider errors produce explicit states, not invented reviews. Reviews live at
`users/{uid}/daily_reviews`.

## Storage: Firestore only
V2 is **Firestore-only** — there is no local JSON backend. The app requires
Firestore connectivity. Migrate any old `local_data.json` with
`scripts/migrate_local_to_firestore.py` (see below).

## Architecture
```
Browser ── Cloudflare Access ──► web  (Next.js, web/)  ── /api/* ──► api  (FastAPI, server/) ──► Firestore (Admin SDK, per-user data)
                                                                      │                      └► LLM API (enrichment, off critical path)
                                                                      └── calls LeetCode GraphQL using the stored cookie
```
- **Firestore is locked** (`firestore.rules` deny-all); all access is through the
  backend's Admin SDK.
- **Backend verifies** the Firebase ID token and checks the email allowlist on
  every request (`server/auth.py`).
- **The LeetCode session cookie and csrftoken** are saved on your Firestore user
  document, so every signed-in device shares them. Saving from any device
  overwrites the previous pair (last write wins); the values are never returned
  to the browser or logged.
- **LLM output is derived data**, never the source of truth. Raw notes/code
  are kept; enrichments are stamped with a prompt version and re-runnable.

```
server/           FastAPI backend (containerized for Cloud Run)
  main.py         routes + auth dependencies (API only; the pages are web/)
  auth.py         Firebase token verification + email allowlist
  store.py        Firestore store (Firestore-only)
  scheduler.py    pure queue/topic/mistake logic (no I/O)
  fsrs_engine.py  FSRS review engine (behind scheduler's interface)
  llm.py          provider-swappable extract() abstraction + task registry
  enrich.py       per-attempt enrichment pipeline + sweep
  coach.py        hints, recall grading, weekly report, playbooks
  insights.py     pure analytics for the Insights tab
  mock.py         mock-interview assembly + scoring
  gamify.py       mastery-moment detection
  packs.py        curated list packs + tag->category mapping
  importer.py     pack import, discover, history backfill
  poller.py       on-demand solve detection
  recording.py    pure change log of an in-app editor solve (deltas + checkpoints)
  leetcode.py     GraphQL client + run/submit judging (cookie passed in per call)
  neetcode150.py  the backbone list (slugs by category)
  config.py       env-driven app config
web/              Next.js + React + TypeScript frontend (its own container)
  src/app/        routes: (app) the shell and every page, (standalone) feed, wall, walk
  src/features/   one folder per area (leetcode, run, editor, senpai, readiness, ...)
  src/components/ shared UI: Modal, Charts, SectionHome, ReadinessCard, Palette, ...
  src/lib/        API client, stores, formatting
  src/legacy/     imperative modules (System Design, tracks, tutor, simulators) behind bridge.ts
  src/styles/     the app's CSS
  public/         prebuilt widgets, simulator and walkthrough data, icons
scripts/          migrate_local_to_firestore.py
tests/            pytest (scheduler, FSRS, discover, insights, API, llm)
```

## Run locally (Firestore-only)
Install [uv](https://docs.astral.sh/uv/getting-started/installation/), then run:

```bash
uv sync --locked
uv run run.py
```

`uv run` manages the project environment automatically; no activation is needed.
If the requested port is busy, local startup tries successive ports (8001, 8002,
and so on) and prints the selected URL. This also works with auto-reload and
`run_local_firestore.py`.

Python 3.12 is the default (`.python-version`). Dependencies live in
`pyproject.toml`, with exact resolutions committed in `uv.lock`. Test tools are
in the dev group; use `uv sync --locked --no-dev` for a runtime-only environment.
Use `uv add <package>` (or `uv add --dev <package>`) to update dependencies and
commit both files.

The app needs Firestore. For local dev, bypass browser auth but point at your
real Firestore data with a service-account key:
```bash
AUTH_MODE=local \
GOOGLE_APPLICATION_CREDENTIALS=/path/key.json \
GOOGLE_CLOUD_PROJECT=your-project \
DEV_UID=<your-firebase-uid> \
OPENROUTER_API_KEY=<optional — unlocks the coaching layer> \
LLM_PROVIDER=openrouter \
LLM_MODEL=openai/gpt-6-luna \
uv run run.py
```
That is the API. The pages are the web app, in a second terminal:
```bash
cd web && npm install && npm run dev      # http://127.0.0.1:3000, forwarding /api to http://127.0.0.1:8000
```
(Node 22. If the API took another port, `API_URL=http://127.0.0.1:8001 npm run dev`. To try the UI on seeded fake data
with no Firestore, run `uv run scripts/dev_fake_server.py` instead of `run.py`.)

Open http://127.0.0.1:3000. Without the selected provider's API key everything still works; the
LLM-powered features degrade gracefully. In **Settings** set your username,
coach provider/model, and
`LEETCODE_SESSION` cookie; in **Discover** import a pack and backfill history.

### OpenRouter coaching

Set `OPENROUTER_API_KEY` in the runtime environment (`.env.local` for local
runs and Docker Compose). The default model is `openai/gpt-6-luna`; override
it with `LLM_MODEL` or choose a model in **Settings → Coach model**.
The picker fetches OpenRouter's current text models with structured-output
support and caches the list for ten minutes. You can also enter a
`vendor/model` ID directly, including when the catalog is unavailable.

Dictated answers (the mic in answer boxes) are also re-transcribed through
OpenRouter before grading, with `STT_MODEL` (default `elevenlabs/scribe-v2`). Without
a key, dictation still works on the browser's own speech recognition.
A model must support strict JSON schema output to run coaching tasks.

The sparkle button in the top right opens a page-aware coach in both learning
spaces, outside the live coding editor (which keeps its own coach). Each message
includes up to 12,000 characters of current page text, visible drafts, selections
and feedback, plus the last eight chat turns. Settings and credential dialogs are
excluded. Chat stays in memory until refreshed or cleared with **New chat**.

Plain chat tries LocalRouter first when it serves the selected model, then falls back to OpenRouter.
When a Claude model is blocked on OpenRouter, chat and structured requests use `openai/gpt-6.2-sol` instead.
OpenRouter calls require `OPENROUTER_API_KEY`; core practice still works without it.
Settings → Notifications controls which server logs appear as toasts: None, Errors only (the default), Warnings and errors, or Info, warnings and errors. Routine model fallbacks are informational. If the live stream is interrupted, the app checks for new logs in the background. Logs are written to the server's stderr at every setting, so the container logs (`docker logs`, the whats dashboard) still show them.

API details: [OpenRouter structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs).

Wallpaper posters use [Nano Banana 3](https://openrouter.ai/google/gemini-nano-banana-3),
OpenRouter ID `google/gemini-nano-banana-3` (verified against its model catalogue on 11 December 2026),
with the existing `OPENROUTER_API_KEY`. Settings → AI models → Wall poster image selects the model;
`WALL_IMAGE_MODEL` supplies the default. The previous Nano Banana 2.1 choice, whether saved or supplied
by the environment, now resolves to Nano Banana 3; other explicit choices are preserved. Generation
and repair still request 2K, 9:16 images, with the same review, storage, rotation and cadence.
After deployment, check the effective model in Settings (or the authenticated `GET /api/models`,
area `wall_image`), then generate a poster on the Wall. `GET /api/wall/posters` records the model
returned by the provider for each new poster; existing posters keep their original model metadata.

### Run on startup

Docker makes the app package portable, but each operating system still needs a
local supervisor to start it after a restart.

#### Windows Task Scheduler

This is the simplest Windows-native option and does not require Docker Desktop.

```powershell
uv sync --locked
.\scripts\install-windows-startup-task.ps1
```

If Windows denies scheduled-task creation, the installer falls back to a
per-user Startup folder shortcut.

The default trigger is logon. To install a true machine startup trigger instead,
run PowerShell as Administrator and pass `-AtStartup`:

```powershell
.\scripts\install-windows-startup-task.ps1 -AtStartup
```

Logs are written to `logs/`. Remove the task with:

```powershell
.\scripts\uninstall-windows-startup-task.ps1
```

#### Docker Compose

The repo also includes a `Dockerfile` for the app image and `docker-compose.yml`
for Docker supervision.

1. Keep app secrets in `.env.local` as above (`GOOGLE_CLOUD_PROJECT`, `DEV_UID`,
   optional `OPENROUTER_API_KEY` and `LLM_MODEL`).
2. Copy `.env.example` to `.env` and set `FIREBASE_SERVICE_ACCOUNT_JSON` to the
   host path of your Firebase service-account key.
3. Start it:
   ```powershell
   docker compose up -d --build
   ```
4. Open http://127.0.0.1:8000.

Because the Compose service uses `restart: unless-stopped`, Docker will bring it
back after a restart as long as the Docker daemon is running. On Windows that
means Docker Desktop must be running and configured to start when you log in.
Stop it intentionally with:
```powershell
docker compose down
```

### Migrate old local_data.json
```bash
GOOGLE_APPLICATION_CREDENTIALS=/path/key.json GOOGLE_CLOUD_PROJECT=your-project \
DEV_UID=<your-firebase-uid> uv run scripts/migrate_local_to_firestore.py
```
(`--dry-run` first to preview counts. Your `local_data.json` is left as backup.)

### Tests
```bash
uv run --locked pytest                 # no Firestore/network needed
cd web && npm install && npm test      # vitest (components, stores, editor log) + the pure simulator/model tests
cd web && npm run typecheck
```

## Coding Practice (Practical Coding → Coding practice)

`/practical/coding`, code in `server/coding/` and `web/src/features/coding/`. There are two tabs, each with its own level (1 to 5) and history.

The workspace shares the LeetCode live editor’s resizable, collapsible Coach sidebar. Chat and the hint button use the same Socratic teaching rules, reading the current files and explanation without receiving the hidden answer or rubric. Replies offer clickable file/line references that highlight the code. Conversations resume with the attempt; coach help counts as assistance. The patch-writing assistant in AI-assisted exercises stays separate.

Service walkthroughs show code beside four separate answers, each with its exact question, dictation, references and an optional Done flag. You can jump between questions or review all answers before submitting. Autosave shows its status and offers a retry on failure; previous single-box answers remain available as an Earlier draft. Answers are stored separately and assembled into a labelled explanation for the coach and examiner. Switching files restores their scroll positions and reference highlights. Grading opens as a full-height review, initially expanded; Show code and feedback references reveal the source alongside it.

- **Code Reading** offers three kinds of exercise. In *comprehension* you trace what the code does, with no bug needed. In *bug localisation* you get a symptom-only report and explain the root cause. In *debug and repair* you edit the code, run the visible tests and submit; hidden tests run at submission. The viewer is read-only apart from repair. Clicking a line number drops a reference like `[worker.py:42-58]` into the explanation (shift-click makes a range), and so does selecting code. References are kept as text and parsed into `{path, start, end}` on both sides (`spec.parse_refs`). Chips under the box jump back to the code. The box is `data-dictate`, so you can speak the explanation instead of typing it.
- **AI-Assisted** covers *feature* and *bug fix* tasks with an assistant tab, editable code, the test runner, a diff of your changes and a soft time budget. In most sessions (`spec.NO_MISTAKE_SHARE` is 35% without one) a mistake is planted. The flawed patch is written with the exercise and checked by running it: it passes the visible tests and fails a hidden one. The first time you ask for code it is delivered as the assistant's reply. Every other turn is the model (`coding` area), which knows its patch is flawed and admits it once you show evidence. Applying a patch is recorded. Correctness (tests 65%, explanation 35%) and how you used the AI (five dimensions from the examiner) are marked separately. The review says whether a mistake was planted and whether you caught it.
- **Generation** (`generate.py`, `coding_gen` area, Claude through LocalRouter) asks for a fresh repository from a spec (`spec.choose`): difficulty dimensions, the weakest categories and skills from recent results, and a scenario not used recently. The model writes `<<<FILE|HIDDEN|FIX|FLAWED path>>>` blocks. Findings quote code, and their line numbers are computed here. Each finding is one claim (`spec.FINDING_COUNTS` sets how many per category), so a score means about the same across exercises of a kind. A comprehension exercise in Python or Java also comes with a small program, and one question asks exactly what it prints.
- **Validation** (`validate.py`, `runner.py`) runs before anything is served:
  - Files must parse, and no comment may give the answer away.
  - A fresh model, shown only what you see, has to reach the key findings. The examiner marks its answer.
  - A program whose output you predict is run twice in the sandbox: it must finish, print a short answer and print the same both times. That output is the expected answer; no model writes it.
  - Executable exercises are also run: the baseline works, the bug reproduces, hidden tests catch it, the reference fix passes everything, any flawed patch behaves as planned, and results repeat.
- **Queue** (`queue.py`) keeps about two validated exercises per mode in the `coding_ex` track store. Generation runs one at a time in the background after you open the page or start or submit an exercise. It never blocks starting one. Picking uses your latest results; an exercise made for a level two away is replaced. Hand-written exercises in `fallback.py` cover the case where nothing is ready or no model is configured.
- If a model reply hits the output limit, background generation pauses for that mode until a Coding Practice model choice changes or the server restarts. Ready and hand-written exercises remain playable.
- **Marking** (`grade.py`, `coding` area) checks meaning against hidden findings, not wording or line numbers. The model gives verdicts and the scores are computed from them. Each finding is met, partly met, missed or contradicted (a definite wrong claim costs marks), essential findings count double, and missing the central finding (a bug's root cause, a walkthrough's failure) caps correctness at 30, or 60 when partly reached. A predicted output is compared line by line with the real one. Reasoning is three working habits (followed the path in order, grounded claims in the code, checked the conclusion), judged together with what the attempt shows: references, runs, edits, hints and time. Time is shown against a target for the level. Without a model the attempt is still saved: reading exercises are self-marked against the findings, and repair is marked on the tests. Attempts (score, reasoning score, category, skills, hints used, misconceptions, AI signals) live in the `coding` track store and drive the level and the next choice.
- **Sandbox** (`sandbox.py`, `sandbox_boot.py`): generated and edited code runs only in a child process.
  - That process runs as `nobody`, in a throwaway directory, with a scrubbed environment and limits on CPU (15 s), memory (768 MB), files, processes and wall time (20 s). At most two run at once.
  - An audit hook refuses sockets, subprocesses, native code and file access outside the work directory.
  - The API container cannot create namespaces, so network isolation is the hook, not the kernel. A dedicated runner container with `--network none` would harden this.
  - Hidden tests, reference fixes, findings, rubrics and the assistant's plan are never in an API response before submission.

## Quickfire

The **Quickfire** tab (called Light practice in code, routes, and storage) is a stream of short exercises: breaking inputs, state
prediction, missing code, and approach choices. Clicking a kind of question (or
Mixed, optionally narrowed to a topic) starts a run with no fixed length. Each
answer is graded and explained as soon as it is submitted. Keys: `1`–`4` answer a
choice, `Enter` checks a typed answer and moves to the next question,
`Shift+Enter` adds a line, `Esc` stops. `server/practice_queue.py` picks each next
question: misses (including revealed answers) come back after a few others, new
questions lean toward topics you miss more, and correct answers return after 1, 3,
9… days.
The library contains 202 authored templates: 24 breaking-input exercises, 47 state
traces, 62 missing-code questions, and 69 approach choices, across all 18 topics.
Fifty-four templates generate visibly different numerical variations; the remaining
148 have fixed prompts (choice order is shuffled). Snippets use Python.

Questions and grading require no LLM calls. Counterexamples are evaluated by fixed
implementations, never by executing submitted code. Answers and reveals are saved
separately in `users/{uid}/light_practice`; each category shows how many questions
are waiting to be revisited. They do not advance FSRS or affect solve counts or mastery.
Core templates live in `server/practice.py`, additional authored choices in
`server/practice_bank.py`, and additional computed exercises in
`server/practice_generated.py`. All content was authored directly during development;
there is no runtime model generation. Tests execute the displayed trace code,
compare bug graders to the displayed implementations and independent references,
and check filled solutions against brute-force or structural expectations; for newer
missing-code questions, every distractor must also fail that check.
Retain versioned question semantics when changing templates so existing question
IDs can still be graded consistently.

## (Legacy) run locally against real Firestore data

Same Firestore data as the deployed app, but running on your machine with
auth bypassed. Needs a service account key instead of Google sign-in:

1. In the Firebase console: **Project settings → Service accounts → Generate
   new private key**. Save the JSON file somewhere outside the repo (it's
   gitignored, but keep it out anyway).
2. Find your Firebase UID (Firebase console → Authentication → Users, or from
   `/api/me` when signed in on the deployed app).
3. Run:
   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\path\to\key.json"
   $env:DEV_UID = "<your-firebase-uid>"
   uv run run_local_firestore.py
   ```

This binds to `127.0.0.1` only — don't port-forward it, since auth is
bypassed for whoever can reach it.

## Daily workflow (auto-fill)
1. **Today** tab shows reviews due + new problems from your weakest topics.
2. Click **Start** — it opens the LeetCode tab and starts a timer.
3. Solve it. On Accepted, the app detects it within a few seconds, stops the
   timer, and pops a quick form: confidence (Low/Med/High), how it went
   (solo / hints / read solution), optional notes.
4. That feeds the spaced-repetition schedule and topic stats.

## Where it runs

Two deployments, and they authenticate differently:

- **The laptop**, at `https://leetcode.nikhil.ing`. A Cloudflare Tunnel dials
  out from the box, with Cloudflare Access doing Google sign-in at the edge; the
  app verifies Access's signed assertion itself (`AUTH_MODE=access`) and renders
  no login page of its own. Pushing to `main` deploys it within two minutes.
  See `deploy/README.md`.
- **Cloud Run + Firebase Hosting**, which verifies a Firebase ID token against
  the email allowlist (`AUTH_MODE=firebase`). Set up below.

## Deploy to Firebase

**One-time prerequisites**
1. Create a Firebase project (console.firebase.google.com). Note the **project ID**.
2. Upgrade it to the **Blaze** plan (pay-as-you-go). Cloud Run + Firestore need
   it; the free tier covers a single user at ~$0/month. Requires a card on file.
3. Enable **Firestore** (Native mode) and **Authentication → Google** provider.
4. Add a **Web app** in Project settings; copy its config into
   a Firebase config (apiKey, authDomain, projectId, appId) for whatever client signs in.
5. Install tools: `npm i -g firebase-tools`, then `firebase login`.
6. `firebase use --add <your-project-id>`.

> The Firebase Hosting + Google sign-in path below predates the web app: `web/` supports `AUTH_MODE=local` and
> Cloudflare Access (`access`) only, and runs as its own container (see `web/Dockerfile`, `docker-compose.yml`).
> The API still verifies Firebase tokens if you send them.

**Set your allowlist + deploy the backend (Cloud Run)**
```bash
# Build & deploy the container. Region must match firebase.json (us-central1).
gcloud run deploy leetcode-revision \
  --source . --region us-central1 --allow-unauthenticated \
  --set-env-vars "STORE_BACKEND=firestore,ALLOWED_EMAILS=nikhilkunde1231@gmail.com"
```
(`--allow-unauthenticated` lets the browser reach it; the app enforces auth
itself via the Firebase token + allowlist. Cloud Run's service account has
Firestore access by default.)

**Deploy hosting + rules**
```bash
firebase deploy --only hosting,firestore:rules
```
Your app is now at `https://<project-id>.web.app`. Sign in with your Google
account; only allow-listed emails get through.

### Notes
- `firebase.json` rewrites `/api/**` to the Cloud Run service `leetcode-revision`
  in `us-central1` — keep the region/serviceId in sync if you change them.
- To rotate access, edit `ALLOWED_EMAILS` and redeploy the Cloud Run service.
- The GraphQL endpoint is unofficial; if LeetCode changes it, the queries in
  `server/leetcode.py` are the only thing to adjust.
- Want an extra bot-shield? Enable **Firebase App Check** and verify the token in
  `server/auth.py` — optional for a single user.


### Quickfire offline

Quickfire works without internet as long as the server runs locally with
`AUTH_MODE=local` (Firebase and Cloudflare Access sign-in need the network). Answers are
mirrored to `~/.leetcode-senpai/practice_offline.json` (`PRACTICE_OFFLINE_PATH`
overrides it). When Firestore is unreachable, reads come from that mirror and new
answers or guess marks are queued there. They replay once Firestore answers again: on
the next Quickfire request, or at server start. Replays are idempotent: if an answer is
already on the server, the server's copy wins, as with any retry. A queued write is
removed only after Firestore confirms it. `server/connectivity.py` probes reachability
(a cached TCP connect), so while offline every other API returns a fast 503 rather than
hanging on Firestore retries.

### Quickfire learning controls

Choose an endless stream or a five-/ten-question round, with adaptive, foundation,
standard, or stretch difficulty. Counterexample checks allow retries without
revealing the solution; a successful retry is saved as assisted. Enable “Recall first”
to hide choices before seeing a question. “Answer from memory”
supports trace states (JSON/Python literals) and missing code (matching parsed
structure, not arbitrary equivalent algorithms). No submitted code is executed.

Eight core choice templates have authored distractor feedback; other templates
retain their existing explanations. Twelve curated concept families link different
question formats, guide skill-level selection, and suggest full LeetCode problems
after two unassisted reps. “I guessed” preserves correctness but brings the skill
back sooner. Expandable value tables, completed snippets, and an end-of-round
takeaway provide optional review. Topic panels can launch a Quickfire warm-up.
These features make no LLM calls and do not alter full-solve mastery or FSRS.

An unfinished round can be resumed after refreshing the same browser tab. Its
question, draft, filters, and tally are kept in account-scoped session storage for
up to 24 hours. Resume checks the server's saved answer before retrying an
interrupted submission, so an answer is counted only once. Stopping, finishing,
discarding, or starting a new round clears the checkpoint. Practice still works
when browser storage is unavailable; only refresh recovery is disabled.

### System Design

Choose System Design from the switcher in the top-left app title. It has its own
navigation, separate from the LeetCode workspace (`/#/system-design`).
The section provides three authored cases: a read-heavy link service,
reliable asynchronous jobs, and reservations without double booking. Choose learning
or interview mode, save a structured design, and sketch connections with `A -> B`.
A case brief lets you choose guided or interview practice, time, and target depth.
The design workspace groups your answer into Scope, Architecture, and Trade-offs,
with the brief, coach, and feedback in a companion panel. Drafts are saved to
account-scoped Firestore records; pending edits are also retained
in the browser tab. Conflicting versions require an explicit choice before saving.

Six short lessons and twelve deterministic exercises support targeted repairs and
delayed checks. Revealed answers and lesson-assisted attempts remain marked as
assisted. Evidence summaries describe observed work, not mastery or hiring scores.

Coaching uses the existing OpenRouter key. `SD_TUTOR_MODEL` defaults to
`openai/gpt-6.2-sol` with medium reasoning; `SD_ASSESSOR_MODEL` defaults to
`openai/gpt-6.2-astra` with high reasoning. Full assessments run on an immutable copy
of the design and case contract. Feedback records the actual model and quotes the
saved answer; retries reuse that snapshot. These model defaults require evaluation
on representative candidate answers before treating assessment quality as validated.
Without coaching configured, saved designs, lessons, and exercises still work.

Assessment jobs run within the web process. After a restart, a pending job can be
retried after three minutes; no separate durable worker is required for this release.
System Design storage requires the server's normal Firestore connectivity.

### System Design curriculum and Quickfire

**Curriculum** is the learning map: eight categories, 32 ordered lessons, and
individual learning objectives with recorded check results. Prerequisites suggest
an order without locking topics. **Lessons** offers the same searchable course;
every lesson has a worked example, trade-off, misconception, further reading, and
three authored knowledge checks. Mark it read and attempt all three checks to
complete it. A perfect check is recorded separately; retakes retain their history.
The original six repair lessons now link into this course. Historical lesson
openings remain exposure, without invented completion or scores.

**System Design Quickfire** contains another 96 authored multiple-choice questions,
separate from the 96 lesson checks. Choose category, topic, beginner/standard/mixed
difficulty, adaptive/mistakes/learned practice, and five, ten, or continuous rounds.
Keys 1–3 select a choice, Enter checks/continues, and Escape stops. Reveals and
“I guessed” are recorded. Grading makes no model calls.

Lesson checks schedule separate application questions for later review. Review
state is per question/concept rather than the six broad design-assessment skills.
Misses, guesses, reveals, and supported work return sooner; clean answers on later
days extend the interval. Same-day feedback exposure marks repeat questions as
supported. Reading a related lesson also marks Quickfire within 24 hours as
supported. An unfinished Quickfire round and selected answer can be recovered
after refreshing the same tab for up to 24 hours; the server's saved answer wins
when a submission response was interrupted. Browser storage is optional.

**What you know** (the section's progress page) reads the knowledge base, not the question
ledger: see "Home, Practise and What you know" below.

Learning records share the account-scoped `system_design` collection, using
`course_lesson`, `quiz`, and `quickfire` record kinds. Started quizzes/questions
retain immutable grading contracts and stable choice IDs. Submission retries
reuse the same result. No migration or model key is needed. New profiles default
to foundation depth; saved profile choices are preserved. The System Design
sidebar chip shows its own tutor and assessor configurations; saved AI feedback
continues to identify the model that produced it.

### Knowledge ledger, papers and drills

Everything gradeable is a countable **item**: lesson-check and Quickfire questions, every
gradeable lesson block (predict, estimate, fill the gaps, sort, order, spot the bug, recall,
incident, missing-box diagrams, find-the-step timelines), the skill drills and the estimation
templates. `server/knowledge.py` is the section-agnostic engine (pure): a section declares
items and reports answer events; `server/system_design_items.py` is the system design adapter,
deriving events from existing records, so earlier history counts without a migration.

- **Knowledge number** — each item has a stability S and recall R(t) = (1 + t/9S)⁻¹. The number
  is the sum of R over items whose latest answer was clean: roughly how many you would get right
  today. Same-day repeats never grow S; misses shrink it. Shown with its 60-day history.
- **Past papers** — timed, mixed papers (short 15 / standard 30 / long 50 marks, about a minute
  a mark) composed toward shaky, fading and unseen items, two per topic, written answers last.
  Nothing is revealed until you finish. Deterministic items get partial credit (multi-select,
  order, estimates, blanks, sort items, bug lines). Written answers are marked by the model
  against their rubric points, and an examiner's report explains each lost mark; without the
  model you mark them yourself. Grade boundaries (A* 85, A 75, B 65, C 50, D 35) are described
  in interview terms. Review and mistakes papers are unranked.
- **Results slip** — after a paper, Quickfire round or drill sprint: marks, new items, items
  that became solid, the knowledge change and any personal bests broken.
- **Mistakes book** — latest answer wrong, revealed or guessed; an item clears only when answered
  correctly on a later day.
- **Estimation drills** — 13 parametric back-of-envelope templates, endless; Blitz (3 minutes) or
  Ten. Within 25% counts.
- **Practice calendar** — `GET /api/activity` merges LeetCode solves and system design marks into
  one calendar, shown at the foot of What you know.

Records are additive `paper` and `sprint` kinds in the `system_design` collection.

### Tutor (a conversation that leads you through a lesson)

`server/tutor/` and `web/src/legacy/tutor.js`. With the model on, every system design, Fundamentals and
AI Engineering lesson opens as a choice: learn it with the tutor (style: Teach me, I explain, Spot
the flaws, War room, Interview) or read the notes, which are hidden until chosen (choosing notes is
remembered in the browser). A session turns the lesson into a chat with the objectives as a checklist. The tutor brings in the
lesson's own activities (answers are recorded as in the lesson) and writes soft evidence and
misconceptions to the knowledge base, only when quoting your words. Sessions run at Ripple, a
fictional company whose size and milestones follow what you hold (`server/tutor/story.yaml`).

Each turn makes two calls at once (`server/tutor/session.py`, prompt version 5). The tutor talks:
a role prompt (an enthusiastic, warm tutor in Teach me; Jo, Marcus or Priya in the others), the
lesson as private notes, what you hold and what you have found slippery (background only, never
drilled), and the conversation as ordinary chat messages; it replies in plain text, ending with
`[[activity bN]]` to hand over one of the lesson's activities, and the role-play modes keep their
plan in `<private>…</private>`. It judges ideas, not wording: a right idea in loose words counts,
and it adds the crisper interview phrasing itself. The note-taker records what your latest words
show (objectives, evidence, misconceptions, the summary for next time) as structured output, kept
only when it quotes you. `TUTOR_MODEL` (default `deepseek/deepseek-v4.1-flash`, ~$0.0005 a turn)
talks and grades the Telegram drip, feed and walk answers; `TUTOR_NOTES_MODEL` (default
`openai/gpt-6-luna`) takes notes. DeepSeek won a 2026-10-31 bake-off against GPT-6 Luna, GPT-6.1 Terra and Gemini 3.8 Flash
with simulated learners (a beginner, a strong engineer, a distractible one). Needs the model;
without it there is no card and the lesson is the notes.
API: `GET /api/tutor`, `GET /api/tutor/lessons/{section}/{lesson}`, `POST /api/tutor/sessions`,
`POST /api/tutor/sessions/{id}/turns` (retry a failed reply with the same key), `/end`.

### One voice, and a cast with personalities

`server/voice.py` holds the tutor's voice (`TUTOR` for conversations, `FEEDBACK` for one-off
feedback: warm, upbeat, judges ideas rather than wording) and the cast's personalities, which live
in `server/tutor/story.yaml` (`personality` and `leads` per character). Every surface that teaches
starts from it: the tutor and its role-play modes (Jo, Marcus, Priya, with Sam chiming in), the
Telegram, feed and walk grader, in-lesson explanations, recall grading, the design-case coach,
the examiner's report and the track coaches.
Telegram uses the shared tutor voice for questions and follow-up chat, and the shared feedback
voice to explain why an answer was right or wrong. Both use the voice saved in Settings.
Cards have a plain question, optional review context and usually four options; reveals, skips
and self-grades use short, warm acknowledgements without character names or roleplay. The daily
Senpai and the LeetCode helpers keep their own voice.

### Ripple After Dark (the daily podcast)

`server/podcast_drama.py`. Each day's episode is an audio drama of 10 to 15 minutes about one lesson: the one
you hold worst (`wall.struggles`) that no episode covered in the last 21 days. It teaches by telling, not
quizzing: the lesson's ideas are facts the story must state correctly (in the reveal and a closing recap),
and your recorded mistakes on them become characters' wrong theories. The shape rotates through seven
formats (investigation, heist, confession, parallel world, inquiry, countdown, case files), least recently
used first, and the writer is told the last five titles, formats and products so it doesn't repeat them.

- **Writing.** Nothing makes an episode on a schedule; `/podcast` in Telegram is the only trigger, and it
  writes through LocalRouter (`LOCALROUTER_URL`, `anthropic/claude-opus-5.5` on Nikhil's Claude subscription, free,
  about a minute). Only if LocalRouter is down or out of quota does it use `anthropic/claude-opus-5.5` on
  OpenRouter (the one exception to the Anthropic ban, ~$0.20); the episode's `writer` says which one wrote it.
  `deploy/podcast-writer.sh` (run by hand: `systemctl --user start leetcode-senpai-podcast.service`) is the
  Claude Code route on Nikhil's subscription: `docker exec … python -m server.podcast_drama brief` gives the
  prompt, `claude -p --model opus` writes it (no tools), and `… submit` checks and voices it; if that fails
  it falls back to `… ensure`.
- **Voicing.** Gemini 3.8 Flash TTS on OpenRouter (~$0.15 an episode): one voice per character (narrator
  Sulafat, Marcus Puck, Priya Kore, Jo Leda, Sam Laomedeia, up to three guests), each line's acting note
  sent as `instructions`, and two speakers to a request so exchanges flow (the most Gemini takes). A clip
  much shorter than its text is cut off and redone. Terms voices misread are rewritten as said (`say_as`:
  "E-tag", "sequel", "four twelve"); the prompt asks the writer to do the same. Sound and music cues are
  short pauses for now.
- **Keeping.** The brief, script and status are in `podcast_episodes/{day}`, the MP3 in 700 KB chunks in
  `podcast_audio`, so a redeploy doesn't lose it. A script whose voicing failed is voiced again, not
  rewritten. `PODCAST_STYLE=quiz` (or no OpenRouter key, or a failure) gives the Piper questions episode.
- Delivery: `/podcast` makes and sends today's episode; the RSS feed only lists episodes that exist, titled with the episode's name.

The manual unit: `ln -s ~/infra/stacks/leetcode-senpai/src/deploy/leetcode-senpai-podcast.service
~/.config/systemd/user/ && systemctl --user daemon-reload`. Logs: `journalctl --user -u leetcode-senpai-podcast`.

### Home, Practise and What you know

System Design, Fundamentals and AI Engineering share one shell (`web/src/legacy/hub.js`): four sidebar
items, **Home · Learn · Practise · What you know**. Everything else (Quickfire, papers, drills,
skill drills, design cases, the mistakes book, the AI round) lives under Practise.

- **Home** shows one next step, chosen by `GET /api/tutor/next?section=` from the knowledge base
  (`server/knowledge_base/progress.py`, pure): resume an open tutor session; clear the newest open
  misconception or gap; review when 5+ ideas are slipping; a placement check before the first
  lesson of an area with nothing tested; the next lesson (a started one first; areas you are
  strong in, and lessons whose placement probe went well, wait); else a mixed review. Two
  alternatives sit under it, with last time's tutor note above. With the model on, lessons go
  through the tutor (`Tutor.queue` starts the session when the lesson opens); without it the
  same step opens the lesson.
- **What you know** (`GET /api/knowledge/report?section=`): of the ideas tested so far, how many
  you would get right today (mean recall), how much of the course has been tested, depth
  (explain/apply), this week's gains and slips, the open misconceptions, an 8-week trend, and
  each area and lesson with a level (Weak <40, Patchy <70, Good <85, Strong). Untested is shown as
  unknown, never as zero; under 3 tested ideas a level reads "too early to say". A lesson opens to
  each idea's status.
- **Placement** ("Find your level"): one question per lesson of an area with no answers yet.
  System Design runs it as a Quickfire round (`mode: "placement"`); the tracks use
  `POST /api/tracks/{track}/quickfire/next` with `placement` and `category`. Answers are ordinary
  graded answers, so they are hard evidence.

Answers to an older version of a question (`…-v1`) count for the points of the version the
catalog maps (`sources.mapped`).

### Telegram drip (questions wherever you are)

`server/drip/`: a background task in the app that sends about six questions a day on Telegram,
picked from the knowledge base in the tutor's voice, and grades text or voice replies
with the tutor model (or lets you self-grade without it). A partly-right answer opens a gap
(the missing piece and a question about it); the next card for that idea asks only that. Everything is recorded in the
knowledge base as source `telegram`. Off unless `TELEGRAM_BOT_TOKEN` is set; serves only
`TELEGRAM_CHAT_ID` (before that is set, /start replies with your chat id). Tuning:
`DRIP_PER_DAY` (6), `DRIP_WINDOW` (08:30-22:30, local time). Run it in one process only.

### Knowledge base (one model of what you know)

`server/knowledge_base/` sits above the item ledger. Its unit is a **knowledge point**: one
idea (fact, principle, mechanism, trade-off or procedure) with a claim, a recall prompt, its
subtopic, its prerequisites and the items that test it. Points for every system design,
Fundamentals and AI Engineering lesson live in `server/knowledge_base/points/` as reviewable
YAML, drafted with `scripts/generate_knowledge_points.py`: by default it exports prompts for
the agent running it and imports its answers (`--export DIR`, `--import DIR`); `--openrouter`
answers with the paid API instead.
Ids never change; retired points and aliases keep their history.

Every existing answer flows in through the item → point map with no migration. Other sources
post evidence to `/api/knowledge`, and every reader gets the same view:

- `GET /api/knowledge`: totals and the section → category → lesson → subtopic tree.
- `GET /api/knowledge/points`, `/points/{id}`, `/catalog`: per-point state (status, recall,
  depth reached, confirmed or only model-judged, exposures, misconceptions) and history.
- `GET /api/knowledge/next?mode=review|learn|any`: what to practise next, with the reason.
- `POST /api/knowledge/events`: answers (`clean`, `depth`, `strength` hard or soft, optional
  `failed`) and exposures (`kind: exposure`), idempotent per source key.
- `GET|POST /api/knowledge/misconceptions`, `PATCH /misconceptions/{key}`: open and resolve.

Services on the box authenticate with `KNOWLEDGE_SOURCE_TOKENS=name:token,…`; the token's
name is recorded as the source. Intent and roadmap: `docs/plans/tutor-and-knowledge.md` and
`docs/plans/ambient-learning.md`.

Relevant regression checks:

```bash
uv run --locked pytest tests/test_knowledge.py tests/test_knowledge_base.py tests/test_tutor.py tests/test_drip.py tests/test_system_design_items.py tests/test_system_design_papers.py tests/test_system_design_drills.py tests/test_activity.py
uv run --locked pytest tests/test_system_design.py tests/test_system_design_learning.py tests/test_daily_coach.py
(cd web && node --test tests/legacy/test_system_design_learning_frontend.cjs)
```

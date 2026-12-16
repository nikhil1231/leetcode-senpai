"""App-level configuration from environment variables.

User-level settings (username, tuning weights, goals) live per-user in the
store, not here. The LeetCode session cookie and CSRF token are stored per-user
in Firestore and shared by every device.

V2 note: storage is **Firestore only**. There is no local JSON backend; the app
requires Firestore connectivity. For local dev, run with AUTH_MODE=local plus a
service-account key (GOOGLE_APPLICATION_CREDENTIALS) and your real DEV_UID.
"""
import os

# Auth mode: "firebase" (verify ID token + allowlist), "access" (verify the
# Cloudflare Access assertion the edge attaches — the tunnelled deployment), or
# "local" (bypass, trusted caller — used for local dev against real Firestore).
AUTH_MODE = os.environ.get("AUTH_MODE", "firebase").lower()

# Comma-separated allowlist of Google emails permitted to use the app.
ALLOWED_EMAILS = [
    e.strip().lower()
    for e in os.environ.get("ALLOWED_EMAILS", "").split(",")
    if e.strip()
]

# ---- Cloudflare Access ----------------------------------------------------------
# Set when the app is reached through a Cloudflare Tunnel with an Access policy
# in front of it. The team domain and audience tag together identify which
# application's assertions to trust; leave either unset and nothing is enforced.
ACCESS_TEAM_DOMAIN = (os.environ.get("ACCESS_TEAM_DOMAIN") or "").strip().lower()
ACCESS_AUD = (os.environ.get("ACCESS_AUD") or "").strip()

# The Firebase uid whose Firestore data a verified Access caller reads and
# writes. Single-user app: a verified, allow-listed email *is* this account.
# Defaults to DEV_UID so one variable covers both non-Firebase modes.
# Cloudflare Access service tokens allowed to act as the owner, by client id (the JWT's
# common_name), comma-separated: phone shortcuts and scripts that cannot sign in.
ACCESS_SERVICE_TOKENS = {t.strip() for t in os.environ.get("ACCESS_SERVICE_TOKENS", "").split(",") if t.strip()}
ACCESS_UID = os.environ.get("ACCESS_UID") or os.environ.get("DEV_UID", "local-dev")

# GCP project (set automatically on Cloud Run; needed for Firestore).
GCP_PROJECT = os.environ.get("GOOGLE_CLOUD_PROJECT") or os.environ.get("GCLOUD_PROJECT")

# Path to a service account key JSON file. When set, Firebase Admin (and thus
# Firestore) authenticates with it explicitly instead of relying on ambient
# credentials. Required for AUTH_MODE=local; on Cloud Run leave unset and the
# service's attached identity is used instead.
GOOGLE_APPLICATION_CREDENTIALS = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")

# UID used when AUTH_MODE=local. Set this to your real Firebase UID so the app
# reads/writes your existing users/{uid} data.
DEV_UID = os.environ.get("DEV_UID", "local-dev")

# Quickfire results made while Firestore is unreachable wait here until they
# sync (see practice_offline.py). Outside the checkout, so a deploy's hard reset
# or clean can never take unsynced answers with it.
PRACTICE_OFFLINE_PATH = os.environ.get("PRACTICE_OFFLINE_PATH") or os.path.join(
    os.path.expanduser("~"), ".leetcode-senpai", "practice_offline.json")

# ---- LLM -----------------------------------------------------------------------
# Enrichment/coaching layer. Optional: when the OpenRouter API key is
# unset, every LLM-dependent feature degrades gracefully instead of erroring.
OPENROUTER_API_KEY = os.environ.get("OPENROUTER_API_KEY")
LLM_PROVIDER = "openrouter"
# OpenRouter model IDs include the model vendor (e.g. openai/ or google/).
LLM_MODEL = os.environ.get("LLM_MODEL", "openai/gpt-6-luna").strip()
# Re-transcribes dictated answers before grading. Scribe v2 led a 2026-10 bake-off on spoken
# DSA answers: ~1.5% WER, 1.2-2.1s a clip, ~$0.21/hour. gpt-4o-mini-transcribe was a touch
# more accurate but often took 4-6s; Nova-3 was fastest but misheard Dijkstra, Kadane, deque.
# OpenRouter takes no keyterm hints for any STT model yet.
STT_MODEL = os.environ.get("STT_MODEL", "elevenlabs/scribe-v2").strip()
# The tutor makes two calls a turn: TUTOR_MODEL talks (plain chat; DeepSeek V4.1 Flash won a
# 2026-10-31 bake-off on warmth and judgement against GPT-6 Luna, GPT-6.1 Terra, Gemini 3.8
# Flash and Mistral Large 4, at ~$0.0005 a turn) and TUTOR_NOTES_MODEL records what the learner
# showed (structured output, ~$0.0003). TUTOR_MODEL also grades the Telegram drip, feed and walk
# answers, in the voice of the cast member who asked, and phrases each Telegram card. For talking and
# phrasing its hidden reasoning is switched off: it was slow (20-90 s) and could use up the whole token
# budget, leaving no reply, while replies without it were just as good in testing. Grading keeps it
# (verdicts were worse without), with a large token budget. Never an Anthropic model through OpenRouter (CLAUDE.md).
TUTOR_MODEL = os.environ.get("TUTOR_MODEL", "deepseek/deepseek-v4.1-flash").strip()
TUTOR_NOTES_MODEL = os.environ.get("TUTOR_NOTES_MODEL", "openai/gpt-6-luna").strip()
# How long an Anthropic or Gemini tutor model keeps the prompt cached: blank is five minutes, "1h" an hour (dearer to
# write, but a pause to think or do an activity doesn't throw it away). Other models cache on their own.
TUTOR_CACHE_TTL = os.environ.get("TUTOR_CACHE_TTL", "").strip()

# The Telegram drip (server/drip). Only the process with a bot token runs it, so set the token
# in one place (the box). TELEGRAM_CHAT_ID is the one chat it serves; /start tells you yours.
TELEGRAM_BOT_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
TELEGRAM_CHAT_ID = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
TELEGRAM_API = os.environ.get("TELEGRAM_API", "https://api.telegram.org").rstrip("/")
DRIP_PER_DAY = int(os.environ.get("DRIP_PER_DAY", "6"))
DRIP_WINDOW = os.environ.get("DRIP_WINDOW", "08:30-22:30").strip()
# When the drip offers a short review of the day's misses before sleep ("" turns it off), and
# the app's public address for links in its messages.
DRIP_BEDTIME = os.environ.get("DRIP_BEDTIME", "21:45").strip()
APP_URL = os.environ.get("APP_URL", "https://leetcode.nikhil.ing").rstrip("/")
# Sundial, for last night's sleep (coarse: minutes asleep, sleep score, readiness only), so the
# drip asks less after a poor night. Unset: the drip never looks. On the box: http://sundial:8700
SUNDIAL_URL = os.environ.get("SUNDIAL_URL", "").rstrip("/")
# The daily podcast: where episodes are kept (derived, remade when missing), the Piper voices,
# and the secret in the RSS address a podcast app follows (unset: no feed; Telegram still works).
PODCAST_DIR = os.environ.get("PODCAST_DIR", os.path.join(os.path.expanduser("~"), ".cache", "senpai-podcast"))
PODCAST_VOICES = os.environ.get("PODCAST_VOICES", os.path.join(os.path.expanduser("~"), ".cache", "senpai-voices"))
PODCAST_TOKEN = os.environ.get("PODCAST_TOKEN", "").strip()
# LocalRouter, the box's OpenRouter-compatible endpoint over Nikhil's Claude subscription (free, text only, no key;
# ~/infra/docs/localrouter.md). Every chat call whose model it serves goes there first, OpenRouter on failure (llm._local_first);
# Ripple After Dark's script is written there first. Unset: OpenRouter only. From the container: http://localrouter:8787/api/v1.
LOCALROUTER_URL = os.environ.get("LOCALROUTER_URL", "").strip().rstrip("/")
# "drama" (Ripple After Dark, server/podcast_drama.py) or "quiz" (the Piper questions-and-answers episode,
# also what a drama falls back to when it cannot be made).
PODCAST_STYLE = os.environ.get("PODCAST_STYLE", "drama").strip().lower()
# The wall's wallpaper posters (server/wall_gen.py): an image model draws an infographic of a lesson
# you hold badly; WALL_REVIEW_MODEL writes its words and reviews it. A new poster at most every WALL_EVERY_HOURS, WALL_PER_DAY a day
# (each try about $0.06); the phone's poster changes every WALL_SLOT_HOURS within DRIP_WINDOW.
WALL_IMAGE_MODEL = os.environ.get("WALL_IMAGE_MODEL", "google/gemini-nano-banana-3").strip()
WALL_REVIEW_MODEL = os.environ.get("WALL_REVIEW_MODEL", "openai/gpt-6.1-terra").strip()
WALL_EVERY_HOURS = float(os.environ.get("WALL_EVERY_HOURS", "4"))
WALL_PER_DAY = int(os.environ.get("WALL_PER_DAY", "3"))
WALL_SLOT_HOURS = float(os.environ.get("WALL_SLOT_HOURS", "2"))
WALL_FRESH_HOURS = float(os.environ.get("WALL_FRESH_HOURS", "36"))   # a new poster takes the phone slots this long


# ---- Scheduler ------------------------------------------------------------------
# "fsrs" (modern, fits your review history) or "sm2" (legacy escape hatch).
SCHEDULER = os.environ.get("SCHEDULER", "fsrs").lower()

# Only auto-prompt to annotate freshly-solved problems. Older un-annotated
# attempts (the modal was dismissed, or the solve was days ago) are left alone so
# the "Solved!" modal doesn't nag on every page load. It also bounds how far back
# the untracked-solve sweep looks on its first run: a solve it can't prompt for
# is a solve it would log unrated, which is worse than not logging it.
PENDING_MAX_AGE_SEC = 12 * 3600

# Interview mode in the in-app editor: a plain editor and this many Runs, so the
# code gets traced by hand the way a whiteboard or shared doc makes you. Mocks
# always run this way.
INTERVIEW_RUN_LIMIT = 2
# Whether the LeetCode account has Premium. Without it, Premium problems are judged locally (server/premium).
LEETCODE_PREMIUM = os.environ.get("LEETCODE_PREMIUM", "").strip().lower() in ("1", "true", "yes")

# Interview pace: roughly what a solve of each difficulty gets in a real round.
# The run clock turns amber past it, and the process review reads the solve
# against it. (The plan's "time target" is a big-O, not minutes.)
SOLVE_PAR_SEC = {"Easy": 15 * 60, "Medium": 25 * 60, "Hard": 40 * 60}

# Job Scout owns the career target and career context; Senpai reads it, read-only.
# Unset JOB_SCOUT_URL (e.g. on a laptop) and Senpai keeps the locally saved target.
JOB_SCOUT_URL = os.environ.get("JOB_SCOUT_URL", "").rstrip("/")
JOB_SCOUT_TOKEN = os.environ.get("JOB_SCOUT_TOKEN", "")
JOB_SCOUT_PUBLIC_URL = os.environ.get("JOB_SCOUT_PUBLIC_URL", "https://jobs.nikhil.ing").rstrip("/")
# The Notion databases that hold your stories and question bank (Interviews → Behavioural), for "edit in Notion" links.
NOTION_STORIES_URL = os.environ.get("NOTION_STORIES_URL", "https://www.notion.so/422d0de69f6481aeb062cbd50a2f80a4")
NOTION_QUESTIONS_URL = os.environ.get("NOTION_QUESTIONS_URL", "https://www.notion.so/422d0de69f6481898a8de381780e383d")

# Services on the box (a Telegram bot, the Threads card, …) call /api/knowledge without a
# browser sign-in: "name:token,name2:token2". A token acts as the owner (ACCESS_UID) and its
# name becomes the source of what it records. Unset: browser sign-in only.
KNOWLEDGE_SOURCE_TOKENS = {
    name.strip(): token.strip()
    for name, token in (pair.split(":", 1) for pair in os.environ.get("KNOWLEDGE_SOURCE_TOKENS", "").split(",") if ":" in pair)
    if name.strip() and token.strip()}

SENPAI_CHARTER = """Teach me, don't just assign work. Prefer retrieval and explanation before more volume.
Diagnose before prescribing remedial work; an untouched topic is unknown, not weak.
Use my real projects as context when it helps. Keep advice to one change at a time.
Respect interview mode: no hints there unless I ask, and record any help as assistance."""

DEFAULT_SETTINGS = {
    "log_toast_level": "error",
    "target_job": "",
    # Where target_job came from: "local" (typed here) or "job_scout" (a synced copy).
    "target_job_source": "local",
    # When the interview is (YYYY-MM-DD). Blank: no countdown on the readiness overview.
    "interview_date": "",
    # The language Coding Practice is made in: mixed, java, python or kotlin (server/coding/spec.py LANGUAGE_CHOICES).
    "coding_language": "mixed",
    "senpai_charter": SENPAI_CHARTER,
    # The shared teaching voice (server/voice.py); blank uses the built-in one.
    "voice_tutor": "",
    "voice_feedback": "",
    "senpai_weekly_minutes": 420,
    "senpai_session_minutes": 60,
    "senpai_mode": "mixed",
    "senpai_depth": "balanced",
    "senpai_focus_note": "",
    "senpai_weekly_day": 7,  # ISO weekday of the weekly review (7 = Sunday)
    "senpai_learning_rate": 0.5,
    "senpai_max_weekly_shift": 0.10,
    "senpai_max_focus": 3,
    "senpai_focus_cooldown_days": 7,
    "senpai_min_evidence_weeks": 2,
    "daily_coach_enabled": True,
    "daily_coach_timezone": "UTC",
    "fasanara_focus": True,   # Codi and the wallpaper only about the Fasanara take-home; on at deploy, Nikhil switches it off
    "daily_coach_time": "00:05",
    "username": "kunde",
    "poll_interval_seconds": 20,
    "review_limit": 5,
    "new_limit": 2,
    "drill_limit": 3,
    "drill_min_signal": 0.35,
    # Days a problem stays off the drill / sprint lane after it's been practiced
    # there, so a just-completed rep doesn't immediately re-serve.
    "drill_cooldown_days": 7,
    "sprint_cooldown_days": 7,
    "weakness_weight": 0.6,
    "breadth_weight": 0.4,
    "mistake_weight": 0.2,
    # Weekly goals (gamification).
    "goal_reviews_per_week": 20,
    "goal_new_per_week": 5,
    # Discover defaults.
    "discover_min_like_ratio": 0.85,
    "discover_min_votes": 500,
    # LLM provider/model selection. API keys still come from environment vars.
    "llm_provider": LLM_PROVIDER,
    "llm_model": LLM_MODEL,
}


def local_mode() -> bool:
    """True when browser authentication is bypassed (AUTH_MODE=local)."""
    return AUTH_MODE == "local"


def access_mode() -> bool:
    """True when Cloudflare Access assertions authenticate every request."""
    return AUTH_MODE == "access"


def signin_required() -> bool:
    """True when the page must render its own Google sign-in gate.

    Local mode has no gate, and under Access the edge has already signed the
    caller in before the request reaches us — a second gate would just be a
    second login.
    """
    return not (local_mode() or access_mode())


def init_firebase_admin():
    """Idempotently initialize the Firebase Admin SDK.

    Uses GOOGLE_APPLICATION_CREDENTIALS as an explicit service account key
    file when set (local runs); otherwise falls back to the ambient
    credentials Cloud Run provides.
    """
    import firebase_admin
    try:
        return firebase_admin.get_app()
    except ValueError:
        pass
    cred = None
    if GOOGLE_APPLICATION_CREDENTIALS:
        from firebase_admin import credentials
        cred = credentials.Certificate(GOOGLE_APPLICATION_CREDENTIALS)
    options = {"projectId": GCP_PROJECT} if GCP_PROJECT else None
    try:
        return firebase_admin.initialize_app(cred, options)
    except ValueError:
        return firebase_admin.get_app()

# Rollback keeps additive readers and stored evidence. All switches default on;
# set LEARNING_<NAME>=false to disable one.
LEARNING_FEATURES = {
    name: os.environ.get('LEARNING_' + name.upper(), default).lower() == 'true'
    for name, default in [('taxonomy', 'true'), ('assessment', 'true'),
        ('evidence', 'true'), ('recovery', 'true'), ('quickfire', 'true')]
}
